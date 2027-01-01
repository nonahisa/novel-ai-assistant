import * as nodePath from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { createAbilityStore, createLocationStore, createOrganizationStore, createWorldStore } from "../../../src/core/abilityStore";
import { CharacterStore } from "../../../src/core/characterStore";
import type { SettingsKind } from "../../../src/core/settingsSummary";
import { SettingsPanel } from "../../../src/features/settingsPanel";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import { emptyCustomFieldSet } from "../../../src/models/customField";
import type { WorkEntry } from "../../../src/models/types";
import { buildSettingsPanelHtml } from "../../../src/views/settingsPanelHtml";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { runScriptOnPage, type TypingElement } from "../support/typingDom";
import { Uri, window, workspace } from "../support/vscodeStub";

/**
 * 設定資料パネルの画面と、書く側をつないで動かす（設計書5.5.5.1）。
 *
 * 画面は、AIの始まりと終わり・保存の答え・ほかの操作のたびに欄を作り直す。片側だけの試験では、
 * 「届いた知らせで欄が作り直され、打ってある字が消える」「その欄から打って、前の字を訊かずに消す」が見えない
 */
const work: WorkEntry = {
  id: "work_typed",
  title: "作品",
  folderPath: absPath("novels", "typed"),
  registeredAt: "2026-12-26T00:00:00.000Z",
};
const disk = new Map<string, Uint8Array>();
const HTML = buildSettingsPanelHtml("test-nonce", "vscode-resource:");
const OVERWRITE = "書いた内容で保存";

const asked: string[] = [];
function answerWith(answer: () => string | undefined | Promise<string | undefined>): void {
  window.showWarningMessage = (async (_message: string, options?: { detail?: string }) => {
    asked.push(options?.detail ?? "");
    return answer();
  }) as typeof window.showWarningMessage;
}

beforeEach(() => {
  disk.clear();
  asked.length = 0;
  answerWith(() => undefined);
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "nested" });
});

const ticks = async (count: number): Promise<void> => {
  for (let i = 0; i < count; i++) await Promise.resolve();
};

const KINDS: Array<[kind: SettingsKind, folder: string, prefix: string, make: (id: string, name: string) => object]> = [
  ["character", "characters", "char", emptyCharacter],
  ["ability", "abilities", "abil", emptyAbility],
];

interface Told {
  type: string;
  message?: string;
}

async function connect([kind, folder, prefix, make]: (typeof KINDS)[number], first: object = {}) {
  const id = `${prefix}_013`;
  const other = `${prefix}_020`;
  const at = (which: string, name: string) =>
    Uri.file(nodePath.join(work.folderPath, "設定", folder, `${which}_${name}.json`)).fsPath;
  const put = (extra: object, which = id, name = "乙") =>
    void disk.set(at(which, name), new TextEncoder().encode(`${JSON.stringify({ ...make(which, name), ...extra }, null, 2)}\n`));
  const read = (which = id, name = "乙") =>
    JSON.parse(new TextDecoder().decode(disk.get(at(which, name))!)) as Record<string, unknown> & {
      authorNotes: string;
      aiNotes: Array<{ text: string }>;
    };
  put({ authorNotes: "左利き", ...first });
  put({ authorNotes: "丙の元" }, other, "丙");

  const told: Told[] = [];
  /** 画面の下に出た文 */
  const said: string[] = [];
  const running: Array<Promise<unknown>> = [];
  const panel = Object.create(SettingsPanel.prototype) as SettingsPanel;
  const inner = panel as unknown as Record<string, unknown> & { handleMessage(message: unknown): Promise<void> };
  const view = runScriptOnPage(HTML, "test-nonce", (message) => {
    if (message.type !== "ready") running.push(inner.handleMessage(message));
  });
  Object.assign(inner, {
    work,
    characterStore: new CharacterStore(work),
    abilityStore: createAbilityStore(work),
    locationStore: createLocationStore(work),
    organizationStore: createOrganizationStore(work),
    worldStore: createWorldStore(work),
    systemStore: { load: async () => undefined },
    customFieldStore: { loadOrEmpty: async () => emptyCustomFieldSet() },
    loadWorkInfo: async () => ({ blurb: "", catchphrase: "", episodes: [] }),
    countPendingUpdates: async () => "",
    decideFirstPersonWork: async () => undefined,
    workInfoView: () => ({}),
    mergeCandidateViews: () => [],
    mergeBlockedNotice: () => "",
    ready: true,
    readyWaiters: [],
    showAllAddresses: true,
    manuscriptChapter: null,
    customFields: [],
    customFieldSet: emptyCustomFieldSet(),
    registry: { resolve: () => undefined },
    panel: {
      webview: {
        postMessage: async (message: Told) => {
          told.push(message);
          view.deliver(message);
          said.push(view.page.getElementById("status").textContent);
        },
      },
    },
  });
  const control = (key: string): TypingElement => {
    const found = view.page.body.all().find((one) => one.dataset.field === key);
    if (!found) throw new Error(`欄がありません：${key}`);
    return found;
  };
  const button = (label: string) => view.page.body.all().find((one) => one.tag === "button" && one.textContent === label);
  const connected = {
    ...view,
    id,
    other,
    told,
    said,
    inner,
    put,
    read,
    control,
    button,
    type: (key: string, value: string) => {
      control(key).value = value;
      control(key).fire("input");
    },
    press: (label: string) => button(label)?.fire("click"),
    /** 見出しの字で、作者が打つ欄を引く（後から足した欄には、項目の印が無い） */
    labelled: (label: string): TypingElement => {
      // 一覧の上に出る「戻す先の無い書きかけ」にも同じ見出しがあるので、右の欄だけから引く
      const wrap = view.page.getElementById("detail").all().find(
        (one) => one.className.startsWith("field") && one.children.some((child) => child.tag === "label" && child.textContent.includes(label))
      );
      const found = wrap?.all().find((one) => one.tag === "input" || one.tag === "textarea");
      if (!found) throw new Error(`欄がありません：${label}`);
      return found;
    },
    title: () => view.page.body.all().find((one) => one.tag === "h2")?.textContent ?? "",
    tab: (name: string) =>
      view.page.body.all().find((one) => one.tag === "button" && one.textContent.startsWith(name))?.fire("click"),
    /** ほかのパソコンで名前が変わった */
    renameOutside: async (name: string) => {
      const record = read();
      disk.delete(at(id, "乙"));
      put({ ...record, name }, id, name);
      await panel.refreshFromDisk();
    },
    save: () => button("保存")?.fire("click"),
    row: (name: string) =>
      view.page.body.all().find((one) => one.className.startsWith("item") && one.textContent.startsWith(name))?.fire("click"),
    /** AIの処理の始まりと終わり */
    busy: () => {
      view.deliver({ type: "busy", busy: true, label: "調べています" });
      view.deliver({ type: "busy", busy: false, label: "" });
    },
    draft: (text: string) => view.deliver({ type: "draft", topic: "過去", text, model: "m" }),
    show: () => panel.showRecord(kind, id),
    /** ほかのパソコンの直しが届く（画面の欄は描き直されない） */
    receive: async (extra: object, which = id, name = "乙") => {
      put(extra, which, name);
      running.push(panel.refreshFromDisk());
      await Promise.resolve();
    },
    settle: async () => {
      while (running.length > 0) await Promise.allSettled(running.splice(0));
    },
  };
  await panel.refreshFromDisk();
  await connected.show();
  told.length = 0;
  return connected;
}

describe.each(KINDS)("%s", (...kind) => {
  const open = (first?: object) => connect(kind, first);

  describe("描き直しで、打ってある字を消さない", () => {
    test.each<[string, (panel: Awaited<ReturnType<typeof open>>) => void]>([
      ["AIの始まりと終わり", (panel) => panel.busy()],
      ["失敗の知らせ", (panel) => panel.deliver({ type: "error", message: "失敗" })],
      ["下書きができた", (panel) => panel.draft("下書き")],
      ["相談の答え", (panel) =>
        panel.deliver({ type: "chatAnswer", kind: kind[0], id: panel.id, name: "乙", text: "答え", html: "答え", question: "", model: "m" })],
      ["提案ができた", (panel) =>
        panel.deliver({ type: "proposal", kind: kind[0], id: panel.id, name: "乙", model: "m", misattributed: [], placeable: true, notice: "", proposals: [] })],
      ["呼び合いの絞りの切り替え", (panel) => panel.inner.handleMessage({ type: "addressScope", all: false, kind: kind[0], id: panel.id })],
    ])("%s：［保存］を押していない字が残り、保存もできる", async (_, happen) => {
      const panel = await open();
      panel.type("authorNotes", "左利き。打ちかけ");
      happen(panel);
      expect(panel.control("authorNotes").value).toBe("左利き。打ちかけ");
      // 「変更があります」の印も戻る（番号の付け替えの知らせが、この印で打ちかけを見分ける）
      expect(panel.page.body.querySelector(".row.saverow.dirty")).not.toBeNull();
      panel.save();
      await panel.settle();
      expect(panel.read()).toMatchObject({ authorNotes: "左利き。打ちかけ" });
      expect(asked).toEqual([]);
    });

    test("［保存］の答えが届く前に打ち足した字が残る。前の字は書けていて、続けて保存しても訊かない", async () => {
      const panel = await open();
      panel.type("authorNotes", "港");
      panel.save();
      await ticks(3);
      panel.type("authorNotes", "港。打ち足し");
      await panel.settle();
      expect(panel.read().authorNotes).toBe("港");
      expect(panel.control("authorNotes").value).toBe("港。打ち足し");
      panel.save();
      await panel.settle();
      expect(panel.read().authorNotes).toBe("港。打ち足し");
      expect(asked).toEqual([]);
    });

    test("［保存］のすぐあとに描き直しが入り、確かめの窓でやめても、書いた字は欄に残っている", async () => {
      const panel = await open();
      await panel.receive({ authorNotes: "両利き" });
      panel.type("authorNotes", "港");
      panel.save();
      panel.busy();
      await panel.settle();
      expect(asked).toHaveLength(1);
      expect(panel.told.at(-1)).toMatchObject({ type: "refused", message: expect.stringContaining("入力した文字は残しています") });
      expect(panel.control("authorNotes").value).toBe("港");
      expect(panel.read().authorNotes).toBe("両利き");
    });

    test("作品情報のタブへ切り替えて戻っても残る", async () => {
      const panel = await open();
      panel.type("authorNotes", "打ちかけ");
      panel.tab("作品情報");
      panel.busy();
      panel.tab(kind[0] === "character" ? "登場人物" : "能力");
      panel.busy();
      expect(panel.control("authorNotes").value).toBe("打ちかけ");
    });
  });

  test("引き継いだ字には、打ったときに見ていた値を添える。描き直しで届いた外の直しを、訊かずに消さない", async () => {
    const panel = await open({ reading: "おつ" });
    panel.type("authorNotes", "港");
    await panel.receive({ authorNotes: "両利き", reading: "きのと" });
    await panel.settle();
    await panel.show();
    expect(panel.control("authorNotes").value).toBe("港");
    // 触っていない欄は新しい値になる
    expect(panel.control("reading").value).toBe("きのと");
    panel.save();
    await panel.settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("両利き");
    expect(panel.read()).toMatchObject({ authorNotes: "両利き", reading: "きのと" });
  });

  test("番号の持ち主が別の資料に替わったら、打った字を引き継がない", async () => {
    const panel = await open();
    panel.type("authorNotes", "乙に書いた字");
    panel.deliver({
      type: "saved", groups: {}, notice: "",
      detail: { kind: kind[0], id: panel.id, name: "甲", autoGenerated: false, readOnly: [], reference: [], aiNotes: [],
        fields: [{ key: "authorNotes", label: "作者メモ", value: "甲のメモ", multiline: true }] },
    });
    expect(panel.control("authorNotes").value).toBe("甲のメモ");
  });

  test("書きかけが無ければ、一覧で選び直すと、いまの内容を見せる", async () => {
    const panel = await open();
    await panel.receive({ authorNotes: "両利き" });
    await panel.settle();
    expect(panel.control("authorNotes").value).toBe("左利き");
    panel.row("乙");
    await panel.settle();
    expect(panel.control("authorNotes").value).toBe("両利き");
  });

  test("自分の保存で名前が変わっても、打ち足した字は残る", async () => {
    const panel = await open();
    panel.type("name", "丁");
    panel.save();
    panel.type("authorNotes", "打ち足し");
    await panel.settle();
    expect(panel.read(panel.id, "丁").name).toBe("丁");
    expect(panel.control("name").value).toBe("丁");
    expect(panel.control("authorNotes").value).toBe("打ち足し");
  });

  test("提案の反映で名前が変わっても、打ちかけの字は残る", async () => {
    const panel = await open();
    panel.type("authorNotes", "打ちかけ");
    await panel.inner.handleMessage({
      type: "applyProposal", kind: kind[0], id: panel.id, openedName: "乙", values: { name: "丁" }, bases: { name: "乙" },
    });
    expect(panel.control("name").value).toBe("丁");
    expect(panel.control("authorNotes").value).toBe("打ちかけ");
  });

  test("保存したあと外で元へ戻った字を見て打ったら、また外で変わったことを保存の前に訊く", async () => {
    const panel = await open();
    panel.type("authorNotes", "両利き");
    panel.save();
    await panel.settle();
    await panel.receive({ authorNotes: "左利き" });
    await panel.settle();
    await panel.show();
    await panel.receive({ authorNotes: "両利き" });
    await panel.settle();
    panel.type("authorNotes", "左利き。短い");
    panel.save();
    await panel.settle();
    expect(asked).toHaveLength(1);
    expect(panel.read().authorNotes).toBe("両利き");
  });

  test("保存で形が整う欄は、整った値を見せる。「変更があります」を残さない", async () => {
    const panel = await open({ aliases: ["甲"] });
    panel.type("aliases", "きの,おと");
    panel.save();
    await panel.settle();
    expect(panel.read().aliases).toEqual(["きの", "おと"]);
    expect(panel.control("aliases").value).not.toBe("きの,おと");
    expect(panel.page.body.querySelector(".row.saverow.dirty")).toBeNull();
  });

  test("掘り下げの追記は、続けて押した［保存］が断られても下書きを片づける。もう一度押せない", async () => {
    const panel = await open();
    panel.draft("港の話");
    panel.press("追記する");
    panel.type("name", "");
    panel.save();
    await panel.settle();
    expect(panel.told.at(-1)?.type).toBe("refused");
    expect(panel.button("追記する")).toBeUndefined();
    expect(panel.read().aiNotes).toHaveLength(1);
    expect(panel.control("name").value).toBe("");
  });

  test("［保存］の答えは、まだ追記していない下書きを片づけない", async () => {
    const panel = await open();
    panel.draft("港の話");
    panel.type("authorNotes", "港");
    panel.save();
    await panel.settle();
    expect(panel.button("追記する")).toBeDefined();
  });

  test("書けた欄に触っていなければ、あとで外で変わっても、別の欄の保存で訊かない", async () => {
    const panel = await open();
    panel.type("authorNotes", "港");
    panel.save();
    panel.type("name", "");
    panel.save();
    await panel.settle();
    await panel.receive({ authorNotes: "両利き" });
    await panel.settle();
    answerWith(() => OVERWRITE);
    panel.type("name", "乙");
    panel.type("reading", "きのと");
    panel.save();
    await panel.settle();
    expect(asked).toEqual([]);
    expect(panel.read()).toMatchObject({ authorNotes: "両利き", reading: "きのと" });
  });

  test("保存のあとに別の資料へ移っていても、追記が済んだことを伝える", async () => {
    const panel = await open();
    panel.draft("港の話");
    panel.press("追記する");
    panel.save();
    panel.row("丙");
    await panel.settle();
    expect(panel.said.join("")).toContain("「乙」に掘り下げを追記しました。");
    expect(panel.read().aiNotes).toHaveLength(1);
  });

  test("追記のあとに別の資料へ移って打ち始めていたら、追記の答えで元の資料へ引き戻さない", async () => {
    const panel = await open();
    panel.draft("港の話");
    panel.press("追記する");
    panel.row("丙");
    await ticks(3);
    panel.type("authorNotes", "丙に打った字");
    await panel.settle();
    expect(panel.control("authorNotes").value).toBe("丙に打った字");
    expect(panel.said.join("")).toContain("「乙」に掘り下げを追記しました。");
  });

  describe("打っている最中の描き直し", () => {
    test("焦点・選んだ範囲・転がした位置を戻す", async () => {
      const panel = await open();
      const field = panel.control("authorNotes");
      field.focus();
      panel.type("authorNotes", "左利き。打ちかけ");
      field.setSelectionRange(2, 4);
      const pane = panel.page.getElementById("detail");
      pane.scrollTop = 120;
      panel.busy();
      const now = panel.control("authorNotes");
      expect(panel.page.activeElement).toBe(now);
      expect([now.selectionStart, now.selectionEnd, pane.scrollTop]).toEqual([2, 4, 120]);
    });

    test("相談の欄に打っているときも戻す。画面に焦点が無ければ、奪わない", async () => {
      const panel = await open();
      const questions = () => panel.page.body.all().filter((one) => one.dataset.slot === "question")[0];
      questions().focus();
      panel.busy();
      expect(panel.page.activeElement).toBe(questions());
      panel.page.focused = false;
      panel.busy();
      expect(panel.page.activeElement).toBe(panel.page.body);
    });

    test("変換しているあいだは描き直さず、終わってから描き直す", async () => {
      const panel = await open();
      const field = panel.control("authorNotes");
      field.focus();
      field.fire("compositionstart");
      panel.type("authorNotes", "左利きみなと");
      panel.deliver({ type: "busy", busy: true, label: "" });
      expect(panel.control("authorNotes")).toBe(field);
      panel.type("authorNotes", "左利き港");
      field.fire("compositionend");
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(panel.control("authorNotes")).not.toBe(field);
      expect(panel.control("authorNotes").value).toBe("左利き港");
      expect(panel.page.activeElement).toBe(panel.control("authorNotes"));
      expect(panel.button("保存")?.disabled).toBe(true);
    });

    test("変換を待つ間に外の直しが届いて保存したら、見ていた値を添えるので訊く", async () => {
      const panel = await open();
      const field = panel.control("authorNotes");
      field.fire("compositionstart");
      panel.type("authorNotes", "港");
      await panel.receive({ authorNotes: "両利き" });
      await panel.settle();
      await panel.show();
      panel.save();
      await panel.settle();
      expect(asked).toHaveLength(1);
      expect(panel.read().authorNotes).toBe("両利き");
    });

    test("変換を待つ間に別の資料が選ばれたら、その資料を描く", async () => {
      const panel = await open();
      panel.control("authorNotes").fire("compositionstart");
      panel.busy();
      panel.row("丙");
      await panel.settle();
      expect(panel.control("authorNotes").value).toBe("丙の元");
      panel.busy();
      expect(panel.control("authorNotes").value).toBe("丙の元");
    });
  });
});

/** 画面の台本が待たせた描き直し（setTimeout）まで済ませる */
const waited = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe.each(KINDS)("%s：押しているあいだの描き直し", (...kind) => {
  test("変換中に描き直しが待っていても、［保存］は1回で効く（押すと変換が終わる）", async () => {
    const panel = await connect(kind);
    const field = panel.control("authorNotes");
    field.focus();
    field.fire("compositionstart");
    panel.type("authorNotes", "港");
    panel.busy();
    const release = panel.button("保存")!.pointerDown();
    field.fire("compositionend");
    await waited();
    release();
    await panel.settle();
    await waited();
    expect(panel.read().authorNotes).toBe("港");
    expect(panel.control("authorNotes")).not.toBe(field);
  });

  test("変換していなくても、押しているあいだは作り直さない", async () => {
    const panel = await connect(kind);
    panel.type("authorNotes", "港");
    const field = panel.control("authorNotes");
    const release = panel.button("保存")!.pointerDown();
    panel.busy();
    await waited();
    release();
    await panel.settle();
    await waited();
    expect(panel.read().authorNotes).toBe("港");
    expect(panel.control("authorNotes")).not.toBe(field);
  });

  test("押しているあいだに別の資料を開く知らせが来たら、押した時に見えていた資料へ効いてから開く", async () => {
    const panel = await connect(kind);
    panel.type("authorNotes", "港");
    const release = panel.button("保存")!.pointerDown();
    panel.row("丙");
    await panel.settle();
    release();
    await panel.settle();
    await waited();
    expect(panel.read().authorNotes).toBe("港");
    expect(panel.read(panel.other, "丙").authorNotes).toBe("丙の元");
    expect(panel.control("authorNotes").value).toBe("丙の元");
  });

  test("押しているあいだに提案が片づいても、反映は押した時の提案で送る", async () => {
    const panel = await connect(kind);
    const proposals = [{ key: "reading", label: "読み", before: "", after: "きのと", selected: true, multiline: false }];
    panel.deliver({ type: "proposal", kind: kind[0], id: panel.id, name: "乙", model: "m", misattributed: [], placeable: true, notice: "", proposals });
    const release = panel.button("選んだ項目を反映")!.pointerDown();
    await panel.show();
    release();
    await panel.settle();
    expect(panel.read().reading).toBe("きのと");
  });

  test.each<[string, (panel: Awaited<ReturnType<typeof connect>>) => void]>([
    ["取り消された", (panel) => panel.page.body.fire("pointercancel")],
    ["窓が前でなくなった", (panel) => panel.page.fireWindow({ type: "blur", target: panel.page.body })],
    ["外で離して戻ってきた", (panel) => panel.page.body.fire("pointermove", 0)],
    ["離した知らせが無いまま打ち始めた", (panel) => panel.control("authorNotes").fire("keydown")],
  ])("離した知らせが来なくても、待ったままにしない：%s", async (_, happen) => {
    const panel = await connect(kind);
    const field = panel.control("authorNotes");
    field.pointerDown();
    panel.busy();
    panel.page.body.fire("pointermove", 1);
    await waited();
    expect(panel.control("authorNotes")).toBe(field);
    happen(panel);
    await waited();
    expect(panel.control("authorNotes")).not.toBe(field);
  });
});

describe.each(KINDS)("%s：ほかの操作の答えが、打ってある字を消さない", (...kind) => {
  const open = (first?: object) => connect(kind, first);

  test.each<[string, (panel: Awaited<ReturnType<typeof open>>) => unknown]>([
    ["追記する", (panel) => panel.press("追記する")],
    ["呼び合いの切り替え", (panel) =>
      panel.inner.handleMessage({ type: "addressScope", all: false, kind: kind[0], id: panel.id, openedName: "乙" })],
    ["本文の用語から同じ資料を開く", (panel) => panel.show()],
  ])("外で名前が変わったあとも、同じ資料なら打ちかけの字は残る：%s", async (_, happen) => {
    const panel = await open({ exportNote: "港町で育った長い背景の文章がここにある" });
    panel.draft("港の話");
    panel.type("authorNotes", "打ちかけの字");
    await panel.renameOutside("丁");
    await happen(panel);
    await panel.settle();
    expect(panel.title()).toContain("丁");
    expect(panel.control("authorNotes").value).toBe("打ちかけの字");
    panel.save();
    await panel.settle();
    expect(panel.read(panel.id, "丁").authorNotes).toBe("打ちかけの字");
  });

  test("外で番号の持ち主が別の資料に替わったら、用語から開いても字を移さない", async () => {
    const panel = await open({ exportNote: "港町で育った長い背景の文章がここにある" });
    panel.type("authorNotes", "乙に打った字");
    const moved = panel.id.replace("013", "021");
    panel.put({ ...panel.read(), id: moved }, moved, "乙");
    disk.delete([...disk.keys()].find((path) => path.includes("013_乙"))!);
    panel.put({ authorNotes: "甲のメモ", exportNote: "山の砦を守る兵士。無口で酒に弱い" }, panel.id, "甲");
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
    await panel.show();
    expect(panel.title()).toContain("甲");
    expect(panel.control("authorNotes").value).toBe("甲のメモ");
  });

  test("呼び合いの答えの前に別の資料へ移っていたら、その資料のままにする", async () => {
    const panel = await open();
    const answer = { type: "addresses", workInfo: {},
      detail: { kind: kind[0], id: panel.id, name: "乙", autoGenerated: false, readOnly: [], reference: [], aiNotes: [], fields: [] } };
    panel.row("丙");
    await panel.settle();
    panel.type("authorNotes", "丙に打った字");
    panel.deliver(answer);
    expect(panel.control("authorNotes").value).toBe("丙に打った字");
  });

  test("取り下げの答えの前に別の資料へ移って打っていたら、その資料のままにする", async () => {
    const panel = await open();
    answerWith(() => "取り下げる");
    panel.press("取り下げる");
    await ticks(2);
    panel.row("丙");
    await ticks(3);
    panel.type("authorNotes", "丙に打った字");
    await panel.settle();
    expect(panel.control("authorNotes").value).toBe("丙に打った字");
    expect(panel.said.at(-1)).toContain("「乙」を取り下げました");
    panel.save();
    await panel.settle();
    expect(panel.read(panel.other, "丙").authorNotes).toBe("丙に打った字");
  });

  test("取り下げる資料に打ちかけの字があれば、確かめの窓で言う", async () => {
    const panel = await open();
    panel.press("取り下げる");
    await panel.settle();
    expect(asked[0]).not.toContain("保存していない");
    panel.type("authorNotes", "打ちかけ");
    panel.press("取り下げる");
    await panel.settle();
    expect(asked[1]).toContain("保存していない文字");
    expect(panel.control("authorNotes").value).toBe("打ちかけ");
  });

  test.each(["聞きたいこと", "留意点"])("追記のあとに別の資料へ移って「%s」を書いていたら、元の資料へ引き戻さない", async (label) => {
    const panel = await open();
    panel.draft("港の話");
    panel.press("追記する");
    panel.row("丙");
    await ticks(3);
    panel.labelled(label).value = "丙への書きかけ";
    panel.labelled(label).fire("input");
    await panel.settle();
    expect(panel.title()).toContain("丙");
    expect(panel.labelled(label).value).toBe("丙への書きかけ");
  });

  test("打っている欄を作り直すとき、画面の台本が例外を出さない", async () => {
    const panel = await open();
    panel.control("authorNotes").focus();
    panel.type("authorNotes", "打ちかけ");
    panel.busy();
    expect(panel.control("authorNotes").value).toBe("打ちかけ");
  });

  test("作品情報を見ているあいだに番号が直され、どちらの資料か決められなければ、字を残して知らせる", async () => {
    const panel = await open();
    panel.type("authorNotes", "打ちかけ");
    panel.tab("作品情報");
    panel.deliver({ type: "renumbered", records: [
      { kind: kind[0], name: "乙", oldId: panel.id, newId: panel.id },
      { kind: kind[0], name: "乙", oldId: panel.id, newId: `${panel.id}9` },
    ] });
    expect(panel.page.getElementById("status").textContent).toContain("同じ名前が2件");
    panel.tab(kind[0] === "character" ? "登場人物" : "能力");
    panel.busy();
    expect(panel.control("authorNotes").value).toBe("打ちかけ");
    expect(panel.page.body.textContent).toContain("ここからは保存できません");
  });
});

describe.each(KINDS)("%s：行き先が無くなって番号を外した1件に、前に押した操作の答えが遅れて届く", (...kind) => {
  /** 押してから答えが届くまでに、番号が直されて、どちらの資料か決められなくなる */
  const strand = async (press: (panel: Awaited<ReturnType<typeof connect>>) => void, text = "残した字") => {
    const panel = await connect(kind);
    answerWith(() => "取り下げる");
    press(panel);
    panel.type("authorNotes", text);
    panel.deliver({ type: "renumbered", records: [
      { kind: kind[0], name: "乙", oldId: panel.id, newId: panel.id },
      { kind: kind[0], name: "乙", oldId: panel.id, newId: `${panel.id}9` },
    ] });
    expect(panel.page.body.textContent).toContain("ここからは保存できません");
    await panel.settle();
    return panel;
  };

  test.each<[string, (panel: Awaited<ReturnType<typeof connect>>) => void, string]>([
    ["追記", (panel) => {
      panel.draft("港の話");
      panel.press("追記する");
    }, "掘り下げを追記しました"],
    ["反映", (panel) => {
      panel.deliver({ type: "proposal", kind: kind[0], id: panel.id, name: "乙", model: "m", misattributed: [], placeable: true, notice: "",
        proposals: [{ key: "reading", label: "読み", before: "", after: "きのと", selected: true, multiline: false }] });
      panel.press("選んだ項目を反映");
    }, "1 項目を反映しました"],
    ["保存", (panel) => {
      panel.type("reading", "きのと");
      panel.save();
    }, "保存しました"],
    ["取り下げ", (panel) => panel.press("取り下げる"), "取り下げました"],
  ])("%s の答えは一覧だけを新しくして、残した字を消さない", async (_, press, notice) => {
    const panel = await strand(press);
    expect(panel.said.join("")).toContain(notice);
    expect(panel.control("authorNotes").value).toBe("残した字");
    expect(panel.page.body.textContent).toContain("ここからは保存できません");
  });

  test("一覧で選び直したら、いまの内容で開き直す", async () => {
    const panel = await strand((one) => {
      one.draft("港の話");
      one.press("追記する");
    });
    panel.row("乙");
    await panel.settle();
    expect(panel.control("authorNotes").value).toBe("左利き");
    expect(panel.page.body.textContent).not.toContain("ここからは保存できません");
  });
});

describe.each(KINDS)("%s：別の資料へ移っても、書きかけは残る", (...kind) => {
  const open = (first?: object) => connect(kind, first);
  type Panel = Awaited<ReturnType<typeof open>>;
  const write = (panel: Panel, label: string, text: string): void => {
    panel.labelled(label).value = text;
    panel.labelled(label).fire("input");
  };
  const go = async (panel: Panel, name: string): Promise<void> => {
    panel.row(name);
    await panel.settle();
  };
  const rowOf = (panel: Panel, name: string) =>
    panel.page.body.all().find((one) => one.className.startsWith("item") && one.textContent.startsWith(name))?.textContent;

  test("一覧で別の資料を選んで戻ると、欄・相談・留意点・下書きが戻り、保存していないと分かる", async () => {
    const panel = await open();
    panel.type("authorNotes", "乙に打った字");
    write(panel, "聞きたいこと", "乙への問い");
    write(panel, "留意点", "乙の留意点");
    panel.draft("乙の下書き");
    await go(panel, "丙");
    expect(panel.control("authorNotes").value).toBe("丙の元");
    expect(panel.labelled("聞きたいこと").value).toBe("");
    expect(panel.labelled("留意点").value).toBe("");
    expect(panel.button("追記する")).toBeUndefined();
    expect(rowOf(panel, "乙")).toContain("書きかけ");

    await go(panel, "乙");
    expect(panel.control("authorNotes").value).toBe("乙に打った字");
    expect(panel.labelled("聞きたいこと").value).toBe("乙への問い");
    expect(panel.labelled("留意点").value).toBe("乙の留意点");
    expect(panel.button("追記する")).toBeDefined();
    expect(panel.page.body.querySelector(".row.saverow.dirty")).not.toBeNull();
    expect(panel.page.getElementById("status").textContent).toContain("保存していない");
    expect(rowOf(panel, "乙")).not.toContain("書きかけ");
    panel.save();
    await panel.settle();
    expect(panel.read().authorNotes).toBe("乙に打った字");
    expect(panel.read(panel.other, "丙").authorNotes).toBe("丙の元");
    expect(asked).toEqual([]);
  });

  test.each<[string, (panel: Panel) => Promise<unknown>]>([
    ["作品情報の項目", async (panel) => {
      panel.tab("作品情報");
      panel.row("作品紹介文");
      panel.busy();
      panel.tab(kind[0] === "character" ? "登場人物" : "能力");
      await go(panel, "乙");
    }],
    ["同じ資料の選び直し", (panel) => go(panel, "乙")],
    ["本文の用語から別の資料", async (panel) => {
      await (panel.inner as unknown as SettingsPanel).showRecord(kind[0], panel.other);
      expect(panel.control("authorNotes").value).toBe("丙の元");
      await panel.show();
    }],
    ["本文の用語から同じ資料", (panel) => panel.show()],
  ])("%s を通っても残る", async (_, pass) => {
    const panel = await open();
    panel.type("authorNotes", "打ちかけ");
    write(panel, "聞きたいこと", "問い");
    write(panel, "留意点", "留意点の字");
    panel.draft("下書き");
    await pass(panel);
    expect(panel.title()).toContain("乙");
    expect(panel.control("authorNotes").value).toBe("打ちかけ");
    expect(panel.labelled("聞きたいこと").value).toBe("問い");
    expect(panel.labelled("留意点").value).toBe("留意点の字");
    expect(panel.button("追記する")).toBeDefined();
  });

  test("留守のあいだに外で変わった欄は、古い字で上書きせず、保存の前に訊く。触っていない欄は新しい値を見せる", async () => {
    const panel = await open({ reading: "おつ" });
    panel.type("authorNotes", "港");
    await go(panel, "丙");
    await panel.receive({ authorNotes: "両利き", reading: "きのと" });
    await panel.settle();
    await go(panel, "乙");
    expect(panel.control("authorNotes").value).toBe("港");
    expect(panel.control("reading").value).toBe("きのと");
    panel.save();
    await panel.settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("両利き");
    expect(panel.read()).toMatchObject({ authorNotes: "両利き", reading: "きのと" });
  });

  test("［保存］の答えが届く前に移っていたら、戻ったときに書けた字を書きかけに数えない", async () => {
    const panel = await open();
    panel.type("authorNotes", "港");
    panel.save();
    panel.row("丙");
    await panel.settle();
    expect(panel.read().authorNotes).toBe("港");
    expect(rowOf(panel, "乙")).not.toContain("書きかけ");
    await go(panel, "乙");
    expect(panel.page.body.querySelector(".row.saverow.dirty")).toBeNull();
    panel.type("authorNotes", "港。続き");
    panel.save();
    await panel.settle();
    expect(panel.read().authorNotes).toBe("港。続き");
    expect(asked).toEqual([]);
  });

  test("［追記する］の答えが届く前に移っていたら、戻ったときに同じ下書きを出さない（2度追記させない）", async () => {
    const panel = await open();
    panel.draft("港の話");
    panel.press("追記する");
    panel.row("丙");
    await panel.settle();
    await go(panel, "乙");
    expect(panel.button("追記する")).toBeUndefined();
    expect(panel.read().aiNotes).toHaveLength(1);
  });

  test("留守のあいだに外で名前が変わっても、同じ資料なら戻る", async () => {
    const panel = await open({ exportNote: "港町で育った長い背景の文章がここにある" });
    panel.type("authorNotes", "打ちかけ");
    await go(panel, "丙");
    await panel.renameOutside("丁");
    await go(panel, "丁");
    expect(panel.title()).toContain("丁");
    expect(panel.control("authorNotes").value).toBe("打ちかけ");
  });

  test("留守のあいだに番号の持ち主が別の資料に替わったら、欄へは入れず、書いた字を写せるように出す", async () => {
    const panel = await open({ exportNote: "港町で育った長い背景の文章がここにある" });
    panel.type("authorNotes", "乙に打った字");
    await go(panel, "丙");
    const moved = panel.id.replace("013", "021");
    panel.put({ ...panel.read(), id: moved }, moved, "乙");
    disk.delete([...disk.keys()].find((path) => path.includes("013_乙"))!);
    panel.put({ authorNotes: "甲のメモ", exportNote: "山の砦を守る兵士。無口で酒に弱い" }, panel.id, "甲");
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
    await go(panel, "甲");
    expect(panel.control("authorNotes").value).toBe("甲のメモ");
    const shown = () => panel.page.getElementById("list").all().map((one) => one.value).join("");
    expect(shown()).toContain("乙に打った字");
    // 甲を保存しても、乙の字は甲の書きかけにならない
    panel.type("authorNotes", "甲の続き");
    panel.save();
    await panel.settle();
    await go(panel, "丙");
    await go(panel, "甲");
    expect(panel.control("authorNotes").value).toBe("甲の続き");
    expect(shown()).toContain("乙に打った字");
    panel.press("片づける");
    expect(shown()).not.toContain("乙に打った字");
  });

  test("留守のあいだに番号の重なりが直されたら、新しい番号の資料へ戻す", async () => {
    const panel = await open();
    panel.type("authorNotes", "乙に打った字");
    await go(panel, "丙");
    const moved = panel.id.replace("013", "021");
    panel.put({ authorNotes: "左利き" }, moved, "乙");
    disk.delete([...disk.keys()].find((path) => path.includes("013_乙"))!);
    panel.put({ authorNotes: "甲のメモ" }, panel.id, "甲");
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
    panel.deliver({ type: "renumbered", records: [
      { kind: kind[0], name: "乙", oldId: panel.id, newId: moved },
      { kind: kind[0], name: "甲", oldId: panel.id, newId: panel.id },
    ] });
    await go(panel, "甲");
    expect(panel.control("authorNotes").value).toBe("甲のメモ");
    await go(panel, "乙");
    expect(panel.control("authorNotes").value).toBe("乙に打った字");
  });

  test("［書きかけを捨てる］で、いまの内容になる。押し間違えても戻せる", async () => {
    const panel = await open();
    await panel.receive({ authorNotes: "両利き" });
    await panel.settle();
    expect(panel.button("書きかけを捨てる")?.hidden).toBe(true);
    panel.type("authorNotes", "港");
    expect(panel.button("書きかけを捨てる")?.hidden).toBe(false);
    panel.press("書きかけを捨てる");
    await panel.settle();
    expect(panel.control("authorNotes").value).toBe("両利き");
    expect(panel.button("書きかけを捨てる")?.hidden).toBe(true);
    panel.press("捨てた書きかけを戻す");
    expect(panel.control("authorNotes").value).toBe("港");
    // 戻した字も、打ったときに見ていた値を覚えている
    panel.save();
    await panel.settle();
    expect(asked).toHaveLength(1);
    expect(panel.read().authorNotes).toBe("両利き");
  });

  test("取り下げた資料の書きかけは、一覧にも残さない", async () => {
    const panel = await open();
    answerWith(() => "取り下げる");
    panel.type("authorNotes", "要らない字");
    panel.press("取り下げる");
    await panel.settle();
    expect(panel.button("片づける")).toBeUndefined();
    await go(panel, "丙");
    expect(panel.button("片づける")).toBeUndefined();
  });

  test("頼んだあとに別の資料へ移っても、相談の答えと提案は頼んだ資料に出る", async () => {
    const panel = await open();
    await go(panel, "丙");
    panel.type("authorNotes", "丙の字");
    panel.deliver({ type: "chatAnswer", kind: kind[0], id: panel.id, name: "乙", text: "乙の答え", html: "", question: "", model: "m" });
    panel.deliver({ type: "proposal", kind: kind[0], id: panel.id, name: "乙", model: "m", misattributed: [], placeable: true, notice: "",
      proposals: [{ key: "reading", label: "読み", before: "", after: "きのと", selected: true, multiline: false }] });
    expect(panel.page.getElementById("detail").textContent).not.toContain("乙の答え");
    expect(panel.button("選んだ項目を反映")).toBeUndefined();
    expect(rowOf(panel, "乙")).toContain("AIの答えあり");
    await go(panel, "乙");
    expect(panel.page.getElementById("detail").textContent).toContain("乙の答え");
    panel.press("選んだ項目を反映");
    await panel.settle();
    expect(panel.read().reading).toBe("きのと");
  });

  test("別の資料の新しい提案が届いたら、前の提案の、はじいた記述の行き先は選べなくする（番号が新しい提案の物を指す）", async () => {
    const panel = await open();
    const made = (id: string, name: string) => ({ type: "proposal", kind: kind[0], id, name, model: "m", placeable: true, notice: "",
      misattributed: [{ index: 0, belongsTo: "丙", value: name + "ではじいた記述", evidence: "", placed: undefined, destination: { kind: "existing", id: "x", name: "丙" } }],
      proposals: [{ key: "reading", label: "読み", before: "", after: "きのと", selected: true, multiline: false }] });
    panel.deliver(made(panel.id, "乙"));
    await go(panel, "丙");
    panel.deliver(made(panel.other, "丙"));
    await go(panel, "乙");
    expect(panel.button("選んだ項目を反映")).toBeDefined();
expect(panel.page.getElementById("detail").textContent).not.toContain("乙ではじいた記述");
  });

  /** 一覧の上に、写せる形で出ている字 */
  const copies = (panel: Panel) => panel.page.getElementById("list").all().map((one) => one.value).filter(Boolean).join("／");
  const LONG = { exportNote: "港町で育った長い背景の文章がここにある" };
  /** 番号の重なりを直したが、同じ名前が2件あって、どちらを開いていたか決められない */
  const undecided = (panel: Panel) =>
    panel.deliver({ type: "renumbered", records: [panel.id, panel.id.replace("013", "021")].map((newId) => ({ kind: kind[0], name: "乙", oldId: panel.id, newId })) });
  /** 拡張側の答えを遅らせる（本物は、押してから届くまでに間がある） */
  const slow = (panel: Panel) => {
    const real = panel.inner.handleMessage.bind(panel.inner);
    panel.inner.handleMessage = async (message) => {
      await ticks(3);
      await real(message);
    };
  };
  /** 番号の持ち主が「甲」に替わった */
  const replaceOwner = async (panel: Panel, extra: object = {}) => {
    disk.delete([...disk.keys()].find((path) => path.includes("013_乙"))!);
    panel.put({ authorNotes: "甲のメモ", exportNote: "山の砦を守る兵士。無口で酒に弱い", ...extra }, panel.id, "甲");
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
  };
  const proposalFor = (panel: Panel, name = "乙") => ({ type: "proposal", kind: kind[0], id: name === "乙" ? panel.id : panel.other, name, model: "m",
    misattributed: [], placeable: true, notice: "",
    proposals: [{ key: "reading", label: "読み", before: "", after: "提案の読み", selected: true, multiline: false }] });

  // AI を待つ間に番号の持ち主が替わると、拡張側は番号を空にして渡す（features/settingsPanelAnswerOwner.test.ts）
  const nameless = (panel: Panel) => {
    panel.deliver({ ...proposalFor(panel), id: "" });
    panel.deliver({ type: "chatAnswer", kind: kind[0], id: "", name: "乙", text: "乙の答え", html: "", question: "", model: "m" });
  };

  test.each([["いまの持ち主", "甲"], ["別の資料", "丙"]])("持ち主の替わった番号への答えは、開いている%sの欄に出さず、写せる形で出す", async (_, opened) => {
    const panel = await open();
    await replaceOwner(panel);
    await go(panel, opened);
    panel.type("authorNotes", "打ちかけ");
    nameless(panel);
    expect(panel.page.getElementById("detail").textContent).not.toContain("乙の答え");
    expect(panel.button("選んだ項目を反映")).toBeUndefined();
    expect(copies(panel)).toBe("提案の読み／乙の答え");
    expect(panel.control("authorNotes").value).toBe("打ちかけ");
  });

  test("持ち主の替わった番号への相談の答えだけでも、写せる形で出し、片づけられる", async () => {
    const panel = await open();
    await replaceOwner(panel);
    await go(panel, "甲");
    panel.deliver({ type: "chatAnswer", kind: kind[0], id: "", name: "乙", text: "乙の答え", html: "", question: "", model: "m" });
    expect(copies(panel)).toBe("乙の答え");
    panel.press("片づける");
    expect(copies(panel)).toBe("");
  });

  test("頼んだ資料を開いたままなら、番号の無い答えもその資料に出る。書き込みは止まる", async () => {
    const panel = await open();
    await replaceOwner(panel);
    nameless(panel);
    expect(panel.title()).toContain("乙");
    expect(panel.page.getElementById("detail").textContent).toContain("乙の答え");
    panel.press("選んだ項目を反映");
    await panel.settle();
    expect(panel.read(panel.id, "甲")).not.toMatchObject({ reading: "提案の読み" });
  });

  test("書きかけを残して移ったあとに番号の無い答えが届いたら、その書きかけと一緒に写せる", async () => {
    const panel = await open();
    panel.type("authorNotes", "乙に打った字");
    await go(panel, "丙");
    await replaceOwner(panel);
    nameless(panel);
    expect(copies(panel)).toBe("乙に打った字／提案の読み／乙の答え");
    await go(panel, "甲");
    expect(panel.control("authorNotes").value).toBe("甲のメモ");
    expect(copies(panel)).toBe("乙に打った字／提案の読み／乙の答え");
  });

  test("番号を決められなくなった下書きは、別の資料で［追記する］を押しても消えない", async () => {
    const panel = await open();
    panel.draft("乙の下書き");
    await go(panel, "丙");
    undecided(panel);
    panel.draft("丙の下書き");
    panel.press("追記する");
    await panel.settle();
    expect(panel.read(panel.other, "丙").aiNotes).toHaveLength(1);
    expect(panel.button("追記する")).toBeUndefined();
    expect(copies(panel)).toContain("乙の下書き");
  });

  test("番号を決められなくなった1件を開いたまま、別の資料への追記が書けても、開いている下書きは消えない", async () => {
    const panel = await open();
    panel.draft("乙の下書き");
    undecided(panel);
    panel.deliver({ type: "saved", closes: "draft", groups: {}, notice: "追記しました。",
      detail: { kind: kind[0], id: panel.other, name: "丙", autoGenerated: false, readOnly: [], reference: [], aiNotes: [], fields: [] } });
    expect(panel.title()).toContain("乙");
    expect(panel.page.getElementById("detail").all().map((one) => one.value + one.textContent).join("")).toContain("乙の下書き");
  });

  test("番号の持ち主が替わったあと、その番号の資料へ追記しても、取り下げても、前の資料の字は消えない", async () => {
    const panel = await open();
    panel.draft("乙の下書き");
    await go(panel, "丙");
    await replaceOwner(panel);
    await go(panel, "甲");
    panel.draft("甲の下書き");
    panel.press("追記する");
    await panel.settle();
    expect(panel.read(panel.id, "甲").aiNotes).toHaveLength(1);
    expect(copies(panel)).toContain("乙の下書き");
    answerWith(() => "取り下げる");
    panel.press("取り下げる");
    await panel.settle();
    expect(copies(panel)).toContain("乙の下書き");
  });

  test("番号の外れた1件で［書きかけを捨てる］を押したら、捨てるのは欄の字だけ", async () => {
    const panel = await open();
    panel.type("authorNotes", "捨てる字");
    write(panel, "聞きたいこと", "乙への問い");
    write(panel, "留意点", "乙の留意点");
    panel.draft("乙の下書き");
    panel.deliver(proposalFor(panel));
    undecided(panel);
    panel.press("書きかけを捨てる");
    for (const text of ["乙への問い", "乙の留意点", "乙の下書き", "提案の読み"]) expect(copies(panel)).toContain(text);
    expect(copies(panel)).not.toContain("捨てる字");
    await go(panel, "丙");
    expect(copies(panel)).toContain("乙の下書き");
  });

  test("相談の答えと提案だけが残る1件でも、［書きかけを捨てる］のあとに写せる", async () => {
    const panel = await open();
    panel.type("authorNotes", "捨てる字");
    panel.deliver(proposalFor(panel));
    panel.deliver({ type: "chatAnswer", kind: kind[0], id: panel.id, name: "乙", text: "乙の答え", html: "", question: "", model: "m" });
    undecided(panel);
    panel.press("書きかけを捨てる");
    expect(copies(panel)).toBe("提案の読み／乙の答え");
  });

  test("［書きかけを捨てる］の前に資料が無くなっていたら、あとでその資料が戻って開いても、字を捨てない", async () => {
    const panel = await open();
    panel.type("authorNotes", "乙に打った字");
    const before = panel.read();
    disk.delete([...disk.keys()].find((path) => path.includes("013_乙"))!);
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
    panel.press("書きかけを捨てる");
    await panel.settle();
    panel.put(before);
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
    await go(panel, "乙");
    expect(panel.control("authorNotes").value).toBe("乙に打った字");
  });

  test.each([["一覧の行", false], ["［書きかけを捨てる］", true]] as const)("%s を押し、答えの前に作品情報へ移って戻っても、相談の物は残る", async (_, drops) => {
    const panel = await open();
    if (drops) panel.type("authorNotes", "捨てる字");
    write(panel, "聞きたいこと", "乙への問い");
    panel.draft("乙の下書き");
    panel.deliver(proposalFor(panel));
    panel.deliver({ type: "chatAnswer", kind: kind[0], id: panel.id, name: "乙", text: "乙の答え", html: "", question: "", model: "m" });
    slow(panel);
    if (drops) panel.press("書きかけを捨てる");
    else panel.row("乙");
    panel.tab("作品情報");
    await panel.settle();
    panel.busy();
    panel.tab(kind[0] === "character" ? "登場人物" : "能力");
    panel.busy();
    expect(panel.control("authorNotes").value).toBe("左利き");
    expect(panel.labelled("聞きたいこと").value).toBe("乙への問い");
    expect(panel.button("追記する")).toBeDefined();
    expect(panel.button("選んだ項目を反映")).toBeDefined();
    expect(panel.page.getElementById("detail").textContent).toContain("乙の答え");
    if (!drops) return;
    panel.press("捨てた書きかけを戻す");
    expect(panel.control("authorNotes").value).toBe("捨てる字");
  });

  test("［書きかけを捨てる］の答えを描く前に別の資料へ移ったら、相談の物を移った先へ持ち込まない", async () => {
    const panel = await open();
    panel.type("authorNotes", "乙に打った字");
    write(panel, "聞きたいこと", "乙への問い");
    slow(panel);
    panel.press("書きかけを捨てる");
    panel.tab("作品情報");
    await panel.settle();
    await (panel.inner as unknown as SettingsPanel).showRecord(kind[0], panel.other);
    expect(panel.title()).toContain("丙");
    expect(panel.labelled("聞きたいこと").value).toBe("");
    await go(panel, "乙");
    expect(panel.labelled("聞きたいこと").value).toBe("乙への問い");
  });

  test.each(["聞きたいこと", "留意点"])("%s だけがある1件の番号を決められなくなったら、その番号の別の資料へ入れず、写せるように出す", async (label) => {
    const panel = await open();
    write(panel, label, "乙に書いた字");
    undecided(panel);
    await go(panel, "乙");
    expect(panel.labelled(label).value).toBe("");
    expect(copies(panel)).toContain("乙に書いた字");
  });

  test("外で名前が変わっていても、［書きかけを捨てる］は1回で効く", async () => {
    const panel = await open(LONG);
    panel.type("authorNotes", "捨てる字");
    await panel.renameOutside("丁");
    panel.press("書きかけを捨てる");
    await panel.settle();
    expect(panel.title()).toContain("丁");
    expect(panel.control("authorNotes").value).toBe("左利き");
    panel.press("捨てた書きかけを戻す");
    expect(panel.control("authorNotes").value).toBe("捨てる字");
  });

  test("捨てたあとに番号や名前が変わっても、捨てた書きかけを、同じ資料へ戻せる", async () => {
    const panel = await open(LONG);
    panel.type("authorNotes", "捨てた字");
    panel.press("書きかけを捨てる");
    await panel.settle();
    write(panel, "聞きたいこと", "乙への問い");
    const moved = panel.id.replace("013", "021");
    panel.deliver({ type: "renumbered", records: [{ kind: kind[0], name: "乙", oldId: panel.id, newId: moved }] });
    panel.deliver({ type: "written", kind: kind[0], id: moved, name: "丁", was: "乙", values: {} });
    expect(panel.button("捨てた書きかけを戻す")?.hidden).toBe(false);
    panel.press("捨てた書きかけを戻す");
    expect(panel.title()).toContain("丁");
    expect(panel.control("authorNotes").value).toBe("捨てた字");
    expect(panel.labelled("聞きたいこと").value).toBe("乙への問い");
    expect(copies(panel)).toBe("");
  });

  describe("移った先を描くのを待っているあいだ（ボタンを押したまま）", () => {
    const hold = async () => {
      const panel = await open();
      return { panel, move: async () => {
        panel.page.getElementById("detail").fire("pointerdown");
        panel.row("丙");
        await panel.settle();
        expect(panel.title()).toContain("乙");
      }, release: async () => {
        panel.page.fireWindow({ type: "pointerup" } as Parameters<typeof panel.page.fireWindow>[0]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(panel.title()).toContain("丙");
      } };
    };

    test("番号が変わったら、前の1件の字は新しい番号の資料へ戻る", async () => {
      const { panel, move, release } = await hold();
      panel.type("authorNotes", "乙に打った字");
      write(panel, "聞きたいこと", "乙への問い");
      await move();
      const moved = panel.id.replace("013", "021");
      panel.put({ authorNotes: "左利き" }, moved, "乙");
      await replaceOwner(panel);
      panel.deliver({ type: "renumbered", records: [
        { kind: kind[0], name: "乙", oldId: panel.id, newId: moved }, { kind: kind[0], name: "甲", oldId: panel.id, newId: panel.id },
      ] });
      await release();
      await go(panel, "甲");
      expect(panel.control("authorNotes").value).toBe("甲のメモ");
      expect(copies(panel)).toBe("");
      await go(panel, "乙");
      expect(panel.control("authorNotes").value).toBe("乙に打った字");
      expect(panel.labelled("聞きたいこと").value).toBe("乙への問い");
    });

    test("前の1件の［保存］が書けて名前が変わったら、残りの字はその資料へ戻る", async () => {
      const { panel, move, release } = await hold();
      panel.type("name", "丁");
      panel.save();
      panel.type("authorNotes", "打ち足し");
      await move();
      await release();
      await go(panel, "丁");
      expect(panel.control("name").value).toBe("丁");
      expect(panel.control("authorNotes").value).toBe("打ち足し");
      expect(copies(panel)).toBe("");
      panel.save();
      await panel.settle();
      expect(asked).toEqual([]);
      expect(panel.read(panel.id, "丁").authorNotes).toBe("打ち足し");
    });
  });
});

describe("重複の候補の片づけ", () => {
  const open = async () => {
    const panel = await connect(KINDS[0], { aliases: ["港の人"] });
    panel.put({ authorNotes: "丙の元", aliases: ["港の人"] }, panel.other, "丙");
    panel.put({ authorNotes: "丁の元" }, "char_030", "丁");
    delete panel.inner.mergeCandidateViews;
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
    const tidy = (which: "open" | "close"): void => panel.page.getElementById(`tidy-${which}`).fire("click");
    tidy("open");
    // 候補は「資料の整理」の列に並ぶ。ほかの人物は一覧へ戻って選び、また整理の列へ来る
    const row = (name: string): void => {
      tidy("close");
      panel.row(name);
      tidy("open");
    };
    return { ...panel, row };
  };

  test.each(["「丙」を残してまとめる", "別人"])("［%s］の答えの前に別の人物へ移って打っていたら、その人物のままにする", async (label) => {
    const panel = await open();
    panel.press(label);
    await ticks(2);
    panel.row("丁");
    await ticks(3);
    panel.type("authorNotes", "丁に打った字");
    await panel.settle();
    expect(panel.told.map((one) => one.type)).toContain("mergeResolved");
    expect(panel.title()).toContain("丁");
    expect(panel.control("authorNotes").value).toBe("丁に打った字");
    expect(panel.button("別人")).toBeUndefined();
  });

  test("番号の持ち主が替わって欄へ戻せない字は、いまの持ち主のまとめを止めない", async () => {
    const panel = await open();
    panel.put({ authorNotes: "左利き", aliases: ["港の人"], exportNote: "港町で育った長い背景の文章がここにある" });
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
    await panel.show();
    panel.type("authorNotes", "乙に打った字");
    panel.row("丁");
    await panel.settle();
    disk.delete([...disk.keys()].find((path) => path.includes("013_乙"))!);
    panel.put({ authorNotes: "甲のメモ", aliases: ["港の人"], exportNote: "山の砦を守る兵士。無口で酒に弱い" }, panel.id, "甲");
    await (panel.inner as unknown as SettingsPanel).refreshFromDisk();
    panel.row("甲");
    await panel.settle();
    panel.row("丁");
    await panel.settle();
    panel.press("「丙」を残してまとめる");
    expect(panel.page.getElementById("status").textContent).not.toContain("まとめていません");
    await panel.settle();
    expect(panel.told.map((one) => one.type)).toContain("mergeResolved");
    expect(panel.page.getElementById("list").all().map((one) => one.value).join("")).toContain("乙に打った字");
  });

  test("まとめると無くなる人物に打ちかけの字があれば、まとめずに断る。残す側なら字を残してまとめる", async () => {
    const panel = await open();
    panel.type("authorNotes", "乙に打った字");
    panel.press("「丙」を残してまとめる");
    await panel.settle();
    expect(panel.page.getElementById("status").textContent).toContain("まとめていません");
    expect(panel.control("authorNotes").value).toBe("乙に打った字");
    expect(panel.read(panel.other, "丙").name).toBe("丙");
    panel.press("「乙」を残してまとめる");
    await panel.settle();
    expect(panel.control("authorNotes").value).toBe("乙に打った字");
    expect(panel.button("別人")).toBeUndefined();
  });

  test("まとめているあいだに、無くなる人物へ打った字は、写せるように残す", async () => {
    const panel = await open();
    panel.press("「丙」を残してまとめる");
    panel.type("authorNotes", "間に合わなかった字");
    await panel.settle();
    expect(panel.control("authorNotes").value).toBe("間に合わなかった字");
    expect(panel.page.body.textContent).toContain("ここからは保存できません");
  });
});

describe("語り手の印と範囲", () => {
  const late = (id: string) => ({ type: "narratorFields", fields: { [id]: [
    { key: "narrates", label: "地の文の語り手", value: "", check: true, multiline: false },
  ] } });

  test("印を付けずに範囲だけ書いて保存したら、断って、字を残す", async () => {
    const panel = await connect(KINDS[0]);
    panel.inner.firstPersonWork = true;
    await panel.show();
    panel.labelled("空欄はすべて").value = "第3話〜第5話";
    panel.labelled("空欄はすべて").fire("input");
    panel.save();
    await panel.settle();
    expect(panel.told.at(-1)).toMatchObject({ type: "refused", message: expect.stringContaining("印を付けて") });
    expect(panel.labelled("空欄はすべて").value).toBe("第3話〜第5話");
  });

  test("印を外して保存したあと、ほかの欄の保存を止めない", async () => {
    const panel = await connect(KINDS[0], { narrates: { fromChapter: 3, untilChapter: 5 } });
    panel.inner.firstPersonWork = true;
    await panel.show();
    const mark = panel.labelled("地の文の語り手");
    mark.checked = false;
    mark.fire("change");
    panel.save();
    panel.type("authorNotes", "港");
    panel.save();
    await panel.settle();
    expect(panel.told.filter((one) => one.type === "refused")).toEqual([]);
    expect(panel.read()).toMatchObject({ authorNotes: "港" });
    expect(panel.read()).not.toHaveProperty("narrates");
  });

  test("変換の終わりを待つあいだに足された欄が、描き直しても残る", async () => {
    const panel = await connect(KINDS[0]);
    const field = panel.control("authorNotes");
    field.fire("compositionstart");
    await panel.inner.handleMessage({ type: "addressScope", all: false, kind: "character", id: panel.id, openedName: "乙" });
    panel.deliver(late(panel.id));
    panel.labelled("地の文の語り手").checked = true;
    panel.labelled("地の文の語り手").fire("change");
    field.fire("compositionend");
    await waited();
    expect(panel.control("authorNotes")).not.toBe(field);
    expect(panel.labelled("地の文の語り手").checked).toBe(true);
  });
});

describe.each(KINDS)("%s：名前を別名から選んで保存したすぐあとの別名の欄", (...kind) => {
  test.each<[string, (panel: Awaited<ReturnType<typeof connect>>) => void, string[]]>([
    ["足した", (panel) => panel.type("aliases", "甲、きの"), ["乙", "きの"]],
    ["消した", (panel) => panel.type("aliases", "きの"), ["乙", "きの"]],
    ["答えの前に続けて保存した", (panel) => {
      panel.type("aliases", "甲、きの");
      panel.save();
      panel.type("aliases", "甲、きの、さき");
    }, ["乙", "きの", "さき"]],
  ])("保存が足した元の名前のことは訊かず、両方を残す：%s", async (_, write, after) => {
    const panel = await connect(kind, { aliases: ["甲"] });
    panel.press("甲");
    panel.save();
    write(panel);
    await panel.settle();
    panel.save();
    await panel.settle();
    expect(asked).toEqual([]);
    expect(panel.read(panel.id, "甲").aliases).toEqual(after);
    // 足した名前が欄に出てから消したら、作者が消したものとして書く
    panel.type("aliases", "きの");
    panel.save();
    await panel.settle();
    expect(panel.read(panel.id, "甲").aliases).toEqual(["きの"]);
    expect(asked).toEqual([]);
  });

  test("同じ間に外でも別名が変わっていたら、訊く", async () => {
    const panel = await connect(kind, { aliases: ["甲"] });
    panel.press("甲");
    panel.save();
    panel.type("aliases", "甲、きの");
    await panel.settle();
    await panel.receive({ ...panel.read(panel.id, "甲"), aliases: ["乙", "外の名"] }, panel.id, "甲");
    await panel.settle();
    panel.save();
    await panel.settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("外の名");
    expect(asked[0]).toContain("乙、きの");
  });
});

test("案を反映した欄の打ちかけを保存するとき、別の所で変わったとだけは言わない", async () => {
  const panel = await connect(KINDS[0]);
  const questions: string[] = [];
  window.showWarningMessage = (async (message: string) => void questions.push(message)) as typeof window.showWarningMessage;
  panel.type("personality", "私の背景");
  panel.deliver({ type: "proposal", kind: "character", id: panel.id, name: "乙", model: "m", misattributed: [], placeable: true, notice: "",
    proposals: [{ key: "personality", label: "性格", before: "", after: "案の背景", selected: true, multiline: true }] });
  panel.press("選んだ項目を反映");
  await panel.settle();
  panel.save();
  await panel.settle();
  expect(questions).toHaveLength(1);
  expect(questions[0]).toContain("案の反映");
});

test("帯の［戻す］は、処理が失敗で終わったら、もう一度押せる", async () => {
  const panel = await connect(KINDS[0]);
  panel.page.getElementById("tidy-open").fire("click");
  panel.deliver({ type: "mergeResolved", groups: {}, band: "まとめました。", undoable: true, notice: "" });
  panel.inner.mergeUndo = { ticket: {}, band: "まとめました。" };
  panel.inner.loadAll = async () => {
    throw new Error("読めません");
  };
  panel.press("戻す");
  await panel.settle();
  expect(panel.told.at(-1)?.type).toBe("error");
  expect(panel.button("戻す")?.disabled).toBe(false);
});

/**
 * 打つ・保存・外の直し・選び直し・描き直し・追記を、でたらめな間合いで重ねる。1つずつの形を並べても、
 * 抜けた形は見えない（この画面の直しは、直すたびに別の形が見つかった）
 */
export async function shake(kind: (typeof KINDS)[number], seeds: number, acts = 17) {
  const found = { 消えた字: 0, 外の直しで訊いた: 0, 自分の字で訊いた: 0, 訊かずに消えた外の直し: 0, 二重のメモ: 0, 止まった: 0 };
  const examples: string[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    let state = seed * 7919;
    const random = (n: number): number => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return (state >> 8) % n;
    };
    disk.clear();
    asked.length = 0;
    const panel = await connect(kind, { exportNote: "港町で育った長い背景の文章がここにある" });
    const { id, other } = panel;
    const log: string[] = [];
    // 取り下げの確かめは断る（取り下げると、そこから先は何も重ならない。答えの前に移る形は別の試験）
    answerWith(async () => {
      await ticks(random(30));
      return random(2) ? OVERWRITE : undefined;
    });
    /** 外の改名で、いまのファイルの名前が変わる */
    let mine = "乙";
    let release: (() => void) | undefined;

    // 書いた物を全部見る：見せも訊きもしていない外の直しが、別の字に替わったら数える
    const seen = new Set<string>();
    const look = (): void => {
      const field = panel.page.body.all().find((one) => one.dataset.field === "authorNotes");
      if (field) seen.add(field.value);
    };
    const now = new Map([[id, "左利き"], [other, "丙の元"]]);
    const written = new Set<string>();
    let outside = false;
    let lost = false;
    const real = disk.set.bind(disk);
    disk.set = (path, bytes) => {
      if (bytes.length > 0 && /_(013|020)_[^\\/]*\.json$/.test(path) && !path.includes(".novelai-recovery")) {
        const record = JSON.parse(new TextDecoder().decode(bytes)) as { id: string; authorNotes: string };
        const before = now.get(record.id)!;
        if (!outside && before !== record.authorNotes && before.startsWith("外") && !seen.has(before) && !asked.some((one) => one.includes(before))) {
          lost = true;
        }
        now.set(record.id, record.authorNotes);
        written.add(record.authorNotes);
      }
      return real(path, bytes);
    };

    let count = 0;
    /** 資料ごとに、欄に最後に打った字と、書きかけの問い。別の資料へ移っても残る */
    const typed: Record<"乙" | "丙", { last?: string; question?: string }> = { 乙: {}, 丙: {} };
    /** いま右に見えている資料（外の改名のあとの丁も、乙と同じ資料） */
    const here = () => typed[panel.title().startsWith("丙") ? "丙" : "乙"];
    let waiting: string | undefined;
    let pressed: string | undefined;
    for (let step = 0; step < 10; step++) {
      const act = random(acts);
      // 押しているあいだに作者はほかの操作をできない。届く知らせ（外の直し・描き直し）だけを重ねる
      if (release && ![5, 7, 11, 14, 16].includes(act)) {
        release();
        release = undefined;
        await waited(); // 離したあとの描き直しは、次に手を動かすより先に済む
        look(); // 描き直しで外の直しが見えていれば、作者は見てから打っている
        log.push("離す");
      }
      if (act <= 2) {
        const text = `字${++count}`;
        here().last = text;
        panel.type("authorNotes", text);
        log.push(text);
      } else if (act <= 4) {
        panel.save();
        log.push("保存");
      } else if (act === 5) {
        const at: [string, string] = random(3) > 0 ? [id, mine] : [other, "丙"];
        let aiNotes: unknown;
        try {
          ({ aiNotes } = panel.read(...at));
        } catch {
          continue; // ちょうど書いている途中で、まだ空
        }
        outside = true;
        await panel.receive({ authorNotes: `外${++count}`, aiNotes }, ...at);
        outside = false;
        log.push(`外${count}(${at[1]})`);
      } else if (act === 6) {
        const name = random(2) ? mine : "丙";
        panel.row(name);
        log.push(`選ぶ${name}`);
      } else if (act === 7) {
        panel.busy();
        log.push("描き直し");
      } else if (act === 8) {
        panel.type("name", random(2) ? "" : panel.page.body.all().find((one) => one.tag === "h2")?.textContent.slice(0, 1) ?? "乙");
        log.push("名前");
      } else if (act === 9) {
        if (panel.button("追記する")) continue;
        waiting = `下書き${++count}`;
        panel.draft(waiting);
        log.push(waiting);
      } else if (act === 11) {
        if (release) {
          release();
          release = undefined;
          await waited();
          log.push("離す");
        } else {
          release = panel.button("保存")?.pointerDown();
          log.push("押す");
        }
        if (random(2)) await waited();
      } else if (act === 12) {
        const field = panel.control("authorNotes");
        field.fire("compositionstart");
        if (random(2)) panel.busy();
        const text = `字${++count}`;
        here().last = text;
        panel.type("authorNotes", text);
        const letGo = random(2) ? panel.button("保存")?.pointerDown() : undefined;
        field.fire("compositionend");
        await waited();
        letGo?.();
        await waited();
        log.push(`変換${letGo ? "中に保存" : ""}(${text})`);
      } else if (act === 13) {
        const question = `問い${++count}`;
        here().question = question;
        panel.labelled("聞きたいこと").value = question;
        panel.labelled("聞きたいこと").fire("input");
        log.push(question);
      } else if (act === 14) {
        if (mine !== "乙") continue;
        try {
          await panel.renameOutside("丁");
        } catch {
          continue; // ちょうど書いている途中
        }
        mine = "丁";
        log.push("外の改名");
      } else if (act === 15) {
        panel.press("取り下げる");
        log.push("取り下げをやめる");
      } else if (act === 16) {
        // 画面は、開いている資料の番号と、開いたときの名前を添えて送る
        const openedName = panel.title().slice(0, 1);
        void panel.inner.handleMessage({
          type: "addressScope", all: false, kind: kind[0], id: openedName === "丙" ? other : id, openedName,
        });
        log.push("呼び合い");
      } else {
        // 済んだのに下書きが残っていれば、作者はもう一度押す
        if (pressed && pressed === waiting) await ticks(3000);
        const append = panel.button("追記する");
        if (!append) continue;
        append.fire("click");
        pressed = waiting;
        log.push("追記");
      }
      look();
      await ticks(random(4) ? random(60) : 2000);
      look();
    }
    release?.();
    const done = await Promise.race([
      panel.settle().then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
    ]);
    await waited();
    disk.set = real;

    const say = (what: keyof typeof found): void => {
      found[what]++;
      if (examples.length < 6) examples.push(`${what} [${seed}] ${log.join(" ")}`);
    };
    if (!done) say("止まった");
    if (lost) say("訊かずに消えた外の直し");
    for (const [name, { last, question }] of Object.entries(typed)) {
      panel.row(name === "乙" ? mine : name);
      await panel.settle();
      // 外の改名と書き直しが重なると、同じ資料とは決められない。そのときは一覧の上に、写せる形で残る
      const copyable = panel.page.getElementById("list").all().map((one) => one.value);
      const remains = (text: string, control: TypingElement): boolean => control.value === text || copyable.includes(text);
      if (last !== undefined && !written.has(last) && !remains(last, panel.control("authorNotes"))) say("消えた字");
      if (question !== undefined && !remains(question, panel.labelled("聞きたいこと"))) say("消えた字");
    }
    const notes = [panel.read(id, mine), panel.read(other, "丙")].flatMap((one) => one.aiNotes.map((note) => note.text));
    if (new Set(notes).size !== notes.length) say("二重のメモ");
    // 1つの問いに並ぶ欄のうち、いまの内容が外から来た字かどうかで分ける
    const asks = asked.filter((one) => one.includes("いまの内容："));
    const outsideAsks = asks.filter((one) => /いまの内容：(外|丁)/.test(one)).length;
    found.外の直しで訊いた += outsideAsks;
    found.自分の字で訊いた += asks.length - outsideAsks;
    if (asks.length > outsideAsks) examples.push(`自分の字 [${seed}] ${asks.find((one) => !/いまの内容：(外|丁)/.test(one))?.slice(0, 90).replace(/\n/g, "/")} ${log.join(" ")}`);
  }
  return { found, examples };
}

// 書き込みの最中に外が同じファイルを書く隙間は残っている（docs/実装の残り.md）ので、外の直しはここでは見ない
test.each(KINDS)("でたらめに重ねても、字が消えず、メモが二重にならず、止まらない（%s）", async (...kind) => {
  const { found, examples } = await shake(kind, 60);
  expect([found.消えた字, found.二重のメモ, found.止まった, examples.filter((one) => !one.startsWith("訊かずに"))]).toEqual([0, 0, 0, []]);
}, 60_000);
