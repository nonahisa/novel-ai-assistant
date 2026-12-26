import { describe, expect, test } from "vitest";
import { judgeEditorProgress } from "../../../src/core/editorProgress";
import { MENU_SEARCH_LIMIT, searchMenu } from "../../../src/core/mainMenuModel";
import {
  buildMainMenuView,
  buildMenuFound,
  locateMenuCommand,
  menuInputOf,
  type MainMenuState,
  type MenuToScreen,
} from "../../../src/core/mainMenuView";
import { buildMainMenuHtml, MAIN_MENU_CSS, MAIN_MENU_SCRIPT } from "../../../src/views/mainMenuHtml";
import { MiniDocument, type MiniElement, type MiniEvent } from "../support/miniDom";

/**
 * メニューの画面（設計書6.124.5 の 2-2 イ）。本物の HTML の台本を、小さな DOM の上で丸ごと動かす。
 * 渡す物も、本物の部品（`core/mainMenuView.ts`）で組む。
 */

const LONG = "ハイエルフ未亡人のお気楽資産運用～食っちゃ寝しているだけなのに、金融の女王と呼ばれてます～";
const EVIL = '<script>alert(1)</script>"><img src=x onerror=alert(2)>';

const state = (over: Partial<MainMenuState> = {}): MainMenuState => ({
  mode: "author",
  runtimeAllowsProcesses: true,
  aiGray: () => undefined,
  works: [
    { id: "ame", title: "雨の駅", note: "4話" },
    { id: "tsuki", title: LONG },
    { id: "evil", title: EVIL },
  ],
  selectedId: "ame",
  ...over,
});

function screen(options: { saved?: unknown } = {}) {
  const html = buildMainMenuHtml("NONCE123", "vscode-resource:");
  const document = new MiniDocument();
  document.load(html.slice(html.indexOf("<body>") + 6, html.indexOf("<script")));
  const script = html.match(/<script nonce="NONCE123">([\s\S]*?)<\/script>/)?.[1] ?? "";
  const sent: Array<Record<string, unknown>> = [];
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const window = {
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, [...(listeners.get(type) ?? []), listener]),
  };
  let saved = options.saved;
  const api = {
    postMessage: (message: Record<string, unknown>) => sent.push(message),
    getState: () => saved,
    setState: (value: unknown) => {
      saved = JSON.parse(JSON.stringify(value));
    },
  };
  new Function("document", "window", "acquireVsCodeApi", script)(document, window, () => api);

  const q = document.getElementById("q") as MiniElement;
  const by = (key: string): MiniElement | undefined => document.all().find((el) => el.getAttribute("data-key") === key);
  const get = (key: string): MiniElement => {
    const el = by(key);
    if (!el) throw new Error(`${key} がありません`);
    return el;
  };
  const receive = (message: MenuToScreen): void => {
    // 本物と同じく、写しで渡る
    const data = JSON.parse(JSON.stringify(message)) as MenuToScreen;
    for (const listener of listeners.get("message") ?? []) listener({ data });
  };
  let now = state();
  return {
    document,
    q,
    sent,
    by,
    get,
    receive,
    saved: () => saved,
    show: (over: Partial<MainMenuState> = {}) => {
      now = state(over);
      receive({ type: "view", view: buildMainMenuView(now) });
    },
    spotlight: (command: string) => {
      const spot = locateMenuCommand(command, buildMainMenuView(now), now);
      if (!spot) throw new Error(`${command} の場所がありません`);
      receive({ type: "spotlight", spot });
    },
    answer: (query: string) =>
      receive({ type: "found", found: buildMenuFound(query, searchMenu(query, menuInputOf(now)), now) }),
    click: (key: string) => {
      get(key).focus();
      get(key).fire("click");
    },
    type: (value: string, event: Partial<MiniEvent> = {}) => {
      q.value = value;
      q.fire("input", event);
    },
    key: (key: string, over: Partial<MiniEvent> = {}) => {
      const on = document.activeElement;
      const event = on.fire("keydown", { key, ...over });
      // ブラウザは、止められなければ Enter と Space でボタンを押す
      if (!event.defaultPrevented && on.tagName === "BUTTON" && (key === "Enter" || key === " ")) on.fire("click");
      return event;
    },
    active: () => document.activeElement.getAttribute("data-key") ?? document.activeElement.id,
    text: (id: string) => document.getElementById(id)?.textContent ?? "",
    isHidden: (id: string) => document.getElementById(id)?.hidden === true,
  };
}
const shown = (over: Partial<MainMenuState> = {}, options: { saved?: unknown } = {}) => {
  const s = screen(options);
  s.show(over);
  s.sent.length = 0;
  return s;
};

test("同じ題の作品を見分ける字は、選んだあとの作品名の所にも出て、読み上げにも入る", () => {
  const s = shown({ works: [{ id: "ame", title: "雨の駅", note: "控え/雨の駅" }, { id: "2", title: "雨の駅", note: "書庫/雨の駅" }] });
  expect(s.get("work").textContent).toContain("控え/雨の駅");
  expect(s.get("work").getAttribute("aria-label")).toBe("作品：雨の駅（控え/雨の駅）");
  // 題は、画面の自動テストがいちばん上の作品名として読む
  expect(s.get("work").getAttribute("title")).toBe("雨の駅");
});

test("光らせて出した1件を消すときは、探す欄に入れた字も消して分類へ戻す。作者が打ち替えた字は残す", () => {
  const s = shown();
  s.spotlight("novelai.addWork");
  const word = s.q.value;
  expect(s.isHidden("cats")).toBe(true);
  s.receive({ type: "spotlightOff", drop: word });
  expect(s.q.value).toBe("");
  expect([s.isHidden("cats"), s.isHidden("found")]).toEqual([false, true]);

  s.spotlight("novelai.addWork");
  s.type("統計");
  s.receive({ type: "spotlightOff", drop: word });
  expect(s.q.value).toBe("統計");
});

describe("作品の選び手", () => {
  test("用意ができたら知らせる。並びが届くまでは、押す物が無い", () => {
    const s = screen();
    expect(s.sent).toEqual([{ type: "ready", fresh: true, query: "" }]);
    expect(s.document.all().filter((el) => el.tagName === "BUTTON")).toEqual([]);
  });

  test("押すと一覧が開き、選ぶと知らせて閉じる。題は、替わった知らせが来るまで前のまま", () => {
    const s = shown();
    expect(s.isHidden("works")).toBe(true);
    s.click("work");
    expect(s.isHidden("works")).toBe(false);
    expect(s.get("work").getAttribute("aria-expanded")).toBe("true");
    // いまの作品から始まる
    expect(s.active()).toBe("pick:ame");
    expect(s.get("pick:ame").getAttribute("aria-current")).toBe("true");
    s.click("pick:tsuki");
    expect(s.sent).toEqual([{ type: "selectWork", id: "tsuki" }]);
    expect(s.isHidden("works")).toBe(true);
    expect(s.active()).toBe("work");
    expect(s.get("work").textContent).toBe("雨の駅4話");
    s.show({ selectedId: "tsuki" });
    expect(s.get("work").textContent).toBe(LONG);
    // 省いた題の全部は、重ねるか読み上げで分かる
    expect(s.get("work").getAttribute("title")).toBe(LONG);
  });

  test("いまの作品を選び直しても、知らせは出さない", () => {
    const s = shown();
    s.click("work");
    s.click("pick:ame");
    expect(s.sent).toEqual([]);
    expect(s.isHidden("works")).toBe(true);
  });

  test("［×］でも、一覧の下からでも閉じられる。見せていた作品を添える", () => {
    const s = shown();
    s.click("close");
    s.click("work");
    s.click("pick-close");
    expect(s.sent).toEqual([
      { type: "closeWork", workId: "ame" },
      { type: "closeWork", workId: "ame" },
    ]);
    s.show({ selectedId: undefined });
    expect(s.by("close")).toBeUndefined();
    expect(s.get("work").textContent).toBe("作品選択");
  });

  test("Esc で閉じて、元のボタンへ焦点が戻る", () => {
    const s = shown();
    s.click("work");
    s.key("ArrowDown");
    expect(s.active()).toBe("pick:tsuki");
    s.key("Escape");
    expect(s.isHidden("works")).toBe(true);
    expect(s.active()).toBe("work");
    expect(s.sent).toEqual([]);
  });

  test("題に HTML が入っていても、字として出す", () => {
    const s = shown({ selectedId: "evil" });
    s.click("work");
    expect(s.get("work").textContent).toBe(EVIL);
    expect(s.get("pick:evil").textContent).toBe(EVIL);
    expect(s.document.all().some((el) => el.tagName === "SCRIPT" || el.tagName === "IMG")).toBe(false);
    expect(MAIN_MENU_SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
});

describe("分類の開き閉じ", () => {
  test("開くのは1つだけ。もう一度押すと閉じる。開いた分類は覚える", () => {
    const s = shown();
    // まだ触っていなければ先頭が開いている
    expect(s.get("cat:執筆データ").getAttribute("aria-expanded")).toBe("true");
    s.click("cat:自己校正");
    expect(s.get("cat:執筆データ").getAttribute("aria-expanded")).toBe("false");
    expect(s.by("item:novelai.checkTypos")).toBeDefined();
    expect(s.text("list")).toMatch(/^自己校正/);
    // 小分類の見出しも出る
    expect(s.document.all().filter((el) => el.getAttribute("class") === "cap").length).toBeGreaterThan(1);

    const again = shown({}, { saved: s.saved() });
    expect(again.get("cat:自己校正").getAttribute("aria-expanded")).toBe("true");
    again.click("cat:自己校正");
    expect(again.text("list")).toBe("");
    const closed = shown({}, { saved: again.saved() });
    expect(closed.text("list")).toBe("");
  });

  test("覚えた分類がいまの並びに無い間は先頭を出し、また並んだら戻す", () => {
    const s = shown({}, { saved: { cat: "自己校正" } });
    s.show({ selectedId: undefined });
    expect(s.by("cat:自己校正")).toBeUndefined();
    expect(s.text("list")).not.toBe("");
    s.show();
    expect(s.get("cat:自己校正").getAttribute("aria-expanded")).toBe("true");
  });

  test("壊れた覚えでも開ける", () => {
    expect(shown({}, { saved: { cat: 3, steps: "x" } }).text("list")).not.toBe("");
  });

  test("件数は、操作にも、閉じている分類にも出る", () => {
    const s = shown({ counts: () => 2 });
    const withCount = s.document
      .all()
      .filter((el) => (el.getAttribute("data-key") ?? "").startsWith("cat:") && el.textContent !== "");
    expect(withCount.length).toBeGreaterThan(0);
    expect(withCount[0].getAttribute("aria-label")).toMatch(/、\d+件$/);
  });
});

describe("選んだ作品に合わない操作（作者の決定 2026-12-26、台帳 D0084）", () => {
  test("灰色で並び、わけは押したときにだけ出る。もう一度押すと消える。拡張機能へは何も送らない", () => {
    const s = shown({ kind: "lyrics" }, { saved: { cat: "自己校正" } });
    const key = "item:novelai.checkForeshadows";
    const button = s.get(key);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("class")).toContain("gray");
    // 同じわけの行が何十も並ばないように、名前の後ろには書かない。読み上げと、重ねたときの説明には入る
    expect(s.text("list")).not.toContain("この作品では使いません");
    expect(button.getAttribute("aria-label")).toContain("この作品では使いません");
    expect(button.getAttribute("title")).toContain("この作品では使いません");
    s.click(key);
    expect(s.text("list")).toContain("この作品では使いません");
    expect(s.text("list")).toContain("「作品の種類」で変えられます");
    s.click(key);
    expect(s.text("list")).not.toContain("この作品では使いません");
    expect(s.sent).toEqual([]);
  });
});

describe("押した操作", () => {
  test("コマンド名と、画面が見せていた作品の ID を送る", () => {
    const s = shown();
    s.click("item:novelai.showWritingStats");
    s.show({ selectedId: undefined });
    s.click("quick:novelai.openChat");
    expect(s.sent).toEqual([
      { type: "run", command: "novelai.showWritingStats", workId: "ame" },
      { type: "run", command: "novelai.openChat", workId: null },
    ]);
  });

  test("押せない物は送らず、わけと次にすることを画面の中に出す。もう一度押すと閉じる", () => {
    const s = shown({ selectedId: undefined });
    s.type("誤字脱字検知");
    s.answer("誤字脱字検知");
    s.sent.length = 0;
    const key = "found:novelai.checkTypos";
    expect(s.get(key).getAttribute("aria-disabled")).toBe("true");
    // 灰色でも焦点は当たり、読み上げの名前にわけが入る
    s.get(key).focus();
    expect(s.active()).toBe(key);
    expect(s.get(key).getAttribute("aria-label")).toContain("作品を選ぶと使えます");
    s.key("Enter");
    expect(s.sent).toEqual([]);
    expect(s.text("found")).toContain("作品を選んでください");
    expect(s.text("live")).toContain("作品を選んでください");
    s.key(" ");
    expect(s.text("found")).not.toContain("作品を選んでください");
  });

  test("AI に届かない灰色は、わけを添えて出し、押せば送る", () => {
    const s = shown({ aiGray: () => "unreachable" }, { saved: { cat: "自己校正" } });
    const button = s.get("item:novelai.checkTypos");
    expect(button.getAttribute("class")).toContain("gray");
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(button.textContent).toContain("AIに届かない");
    s.click("item:novelai.checkTypos");
    expect(s.sent).toEqual([{ type: "run", command: "novelai.checkTypos", workId: "ame" }]);
  });

  test("動かさなかったわけを出し、次に何かを押したら消す", () => {
    const s = shown();
    s.receive({ type: "refused", refusal: { reason: "work", title: "作品が替わった", nextStep: "もう一度" } });
    expect(s.text("notice")).toBe("作品が替わったもう一度");
    s.click("cat:ヘルプ");
    expect(s.text("notice")).toBe("");
  });
});

describe("探す欄", () => {
  test("打つと知らせ、答えが出ている間は分類を隠す。消すと戻る", () => {
    const s = shown();
    s.type(" 統計 ");
    expect(s.sent).toEqual([{ type: "search", query: "統計" }]);
    s.answer("統計");
    expect(s.isHidden("cats")).toBe(true);
    expect(s.by("found:novelai.showWritingStats")).toBeDefined();
    s.type("");
    expect(s.isHidden("cats")).toBe(false);
    expect(s.isHidden("found")).toBe(true);
    expect(s.sent[1]).toEqual({ type: "search", query: "" });
  });

  test("遅れて届いた、前の字の答えは出さない", () => {
    const s = shown();
    s.type("統");
    s.type("誤字");
    s.answer("統");
    expect(s.text("found")).toBe("");
    s.answer("誤字");
    expect(s.text("found")).toContain("誤字脱字検知");
  });

  test("見つからないとき・多すぎるときは、そう言う", () => {
    const s = shown();
    s.type("ぬるぽ");
    s.answer("ぬるぽ");
    expect(s.text("found")).toBe("見つかりません。別の言葉でも探せます");
    s.type("の");
    s.answer("の");
    expect(s.text("found")).toContain(`${MENU_SEARCH_LIMIT}件まで出しています`);
  });

  test("変換中は知らせず、描き直しが来ても欄に触らない。確定してから探す", () => {
    const s = shown();
    s.q.focus();
    s.q.fire("compositionstart");
    s.type("ごじ", { isComposing: true });
    s.show({ counts: () => 5 });
    s.spotlight("novelai.checkTypos");
    expect(s.sent).toEqual([]);
    expect(s.q.value).toBe("ごじ");
    expect(s.active()).toBe("q");
    // 変換中の矢印は、候補を選ぶための物
    s.key("ArrowDown", { isComposing: true });
    expect(s.active()).toBe("q");
    s.q.value = "誤字";
    s.q.fire("compositionend");
    expect(s.sent[0]).toEqual({ type: "search", query: "誤字" });
    // 待たせていた光は、確定のあとに付く
    expect(s.get("item:novelai.checkTypos").getAttribute("class")).toContain("lit");
  });

  test("変換の終わりの知らせが落ちても、次の字から探せる", () => {
    const s = shown();
    s.q.fire("compositionstart");
    s.type("統計");
    expect(s.sent).toEqual([{ type: "search", query: "統計" }]);
  });
});

describe("描き直し", () => {
  test("中身が同じなら、何も書き換えない", () => {
    const s = shown({}, { saved: { cat: "自己校正" } });
    s.document.writes = 0;
    s.show();
    expect(s.document.writes).toBe(0);
  });

  test("件数が替わっても、焦点・開いた分類・打ちかけの字・送った位置が残り、要素も同じまま", () => {
    const s = shown({}, { saved: { cat: "自己校正" } });
    const button = s.get("item:novelai.checkTypos");
    button.focus();
    s.document.scrollingElement.scrollTop = 120;
    s.show({ counts: () => 3, aiGray: () => "unset" });
    expect(s.get("item:novelai.checkTypos")).toBe(button);
    expect(s.document.activeElement).toBe(button);
    expect(s.document.scrollingElement.scrollTop).toBe(120);
    expect(s.get("cat:自己校正").getAttribute("aria-expanded")).toBe("true");
    s.type("誤");
    s.show();
    expect(s.q.value).toBe("誤");
    expect(s.isHidden("cats")).toBe(true);
  });

  test("焦点のあった操作が並びから消えたら、同じ並びの入口へ焦点を移す", () => {
    const s = shown({}, { saved: { cat: "自己校正" } });
    s.get("item:novelai.checkTypos").focus();
    s.show({ selectedId: undefined });
    expect(s.active()).toMatch(/^item:/);
  });

  test("ほかの所に焦点があるときは、描き直しで奪わない", () => {
    const s = shown();
    s.show({ selectedId: undefined });
    expect(s.document.activeElement).toBe(s.document.body);
  });

  test("隠れて戻った画面は、欄の字を添えて返事をする", () => {
    const s = shown();
    s.type("統計");
    s.sent.length = 0;
    s.receive({ type: "hello" });
    expect(s.sent).toEqual([{ type: "ready", fresh: false, query: "統計" }]);
  });
});

describe("キーだけで押せる", () => {
  const tabStops = (s: ReturnType<typeof shown>, area: string): string[] =>
    s.document
      .all(s.document.getElementById(area) as MiniElement)
      .filter((el) => el.tagName === "BUTTON" && el.getAttribute("tabindex") === "0")
      .map((el) => el.getAttribute("data-key") ?? "");

  test("欄から下で分類へ、下でその中へ入り、全部の分類の全部の操作に矢印だけで届く", () => {
    const s = shown();
    s.q.focus();
    s.key("ArrowDown");
    s.key("Home");
    const reached = new Set<string>();
    const categories = buildMainMenuView(state()).categories;
    for (const category of categories) {
      expect(s.active()).toBe(`cat:${category.label}`);
      expect(tabStops(s, "cats")).toEqual([`cat:${category.label}`]);
      s.key("ArrowDown");
      for (;;) {
        const at = s.active();
        reached.add(at);
        s.key("ArrowDown");
        if (s.active() === at) break;
      }
      expect(tabStops(s, "list")).toHaveLength(1);
      s.key("Home");
      s.key("ArrowUp");
      s.key("ArrowRight");
    }
    const every = categories.flatMap((c) => c.sections.flatMap((section) => section.items.map((item) => item.key)));
    expect([...reached].sort()).toEqual([...new Set(every)].sort());
    // 押すところまで
    s.click("cat:自己校正");
    s.key("ArrowDown");
    s.key("End");
    s.key("Enter");
    expect(s.sent.at(-1)).toMatchObject({ type: "run", workId: "ame" });
  });

  test("Enter で分類を開く。探した答えにも下で移り、上で欄へ戻る", () => {
    const s = shown();
    s.get("cat:執筆データ").focus();
    s.key("ArrowRight");
    s.key("Enter");
    expect(s.document.activeElement.getAttribute("aria-expanded")).toBe("true");
    s.type("統計");
    s.answer("統計");
    s.q.focus();
    s.key("ArrowDown");
    expect(s.active()).toMatch(/^found:/);
    s.key("ArrowUp");
    expect(s.active()).toBe("q");
  });

  test("Ctrl や Alt と一緒のキーは、VS Code に渡す", () => {
    const s = shown();
    s.get("cat:執筆データ").focus();
    expect(s.key("ArrowRight", { ctrlKey: true }).defaultPrevented).toBe(false);
  });
});

describe("光らせる", () => {
  test("並びにある操作：分類を開き、そこまで送って光らせる。描き直しても光は残り、消せば消える", () => {
    const s = shown();
    s.spotlight("novelai.checkTypos");
    const button = s.get("item:novelai.checkTypos");
    expect(button.getAttribute("class")).toContain("lit");
    expect(button.scrolled).toBe(1);
    // 焦点は動かさない。作者は相談の欄で読みながら押す
    expect(s.document.activeElement).toBe(s.document.body);
    const first = button.getAttribute("class");
    s.show({ counts: () => 1 });
    expect(button.getAttribute("class")).toBe(first);
    // もう一度頼むと、また瞬く（印の名前が替わる）
    s.spotlight("novelai.checkTypos");
    expect(button.getAttribute("class")).not.toBe(first);
    s.receive({ type: "spotlightOff" });
    expect(button.getAttribute("class")).not.toContain("lit");
  });

  test("探している間に並びの操作を光らせたら、探すのをやめて見せる", () => {
    const s = shown();
    s.type("統計");
    s.answer("統計");
    s.spotlight("novelai.checkTypos");
    expect(s.isHidden("cats")).toBe(false);
    expect(s.q.value).toBe("");
    expect(s.sent.at(-1)).toEqual({ type: "search", query: "" });
  });

  test("並びに無い操作：欄に名前を入れた形で1件だけ出し、わけを添えて光らせる", () => {
    const s = shown({ selectedId: undefined });
    s.spotlight("novelai.checkTypos");
    expect(s.q.value).toBe("誤字脱字検知");
    const hits = s.document
      .all(s.document.getElementById("found") as MiniElement)
      .filter((el) => el.tagName === "BUTTON");
    expect(hits.map((el) => el.getAttribute("data-key"))).toEqual(["found:novelai.checkTypos"]);
    expect(hits[0].getAttribute("class")).toContain("gray");
    expect(hits[0].getAttribute("class")).toContain("lit");
    expect(hits[0].textContent).toContain("作品を選ぶと使えます");
  });

  test("並びが届く前に頼まれたら、届いてから光らせる", () => {
    const s = screen();
    s.spotlight("novelai.checkTypos");
    expect(s.by("item:novelai.checkTypos")).toBeUndefined();
    s.show();
    expect(s.get("item:novelai.checkTypos").getAttribute("class")).toContain("lit");
  });
});

describe("編集者モード", () => {
  const progress = judgeEditorProgress({
    sync: { behind: 2, ahead: 0, dirty: 0 },
    myLocks: [],
    myProposals: [],
    seenDecisions: new Set(),
  });
  const editor: Partial<MainMenuState> = {
    mode: "editor",
    editor: { progress, lines: [{ label: "校閲中の話", value: "まだ選んでいません", icon: "lock" }] },
  };

  test("状態の行と、印の付いた手順を出す。よく使う4つは出さない", () => {
    const s = shown(editor);
    expect(s.text("quick")).toBe("");
    expect(s.text("editor")).toContain("校閲中の話：まだ選んでいません");
    expect(s.get("step:receive").textContent).toContain("次はここ・作者の新しい原稿があります（未取得 2）");
    expect(s.get("step:receive").getAttribute("aria-label")).toContain("次はここ");
    s.click("step:receive");
    expect(s.sent).toEqual([{ type: "run", command: "novelai.saveAndSync", workId: "ame" }]);
  });

  test("中の操作が複数の手順は、右で開き左で閉じる。開いた手順は覚える", () => {
    const s = shown(editor);
    s.get("step:detect").focus();
    s.key("ArrowRight");
    expect(s.by("step:detect:novelai.checkTypos")).toBeDefined();
    expect(shown(editor, { saved: s.saved() }).by("step:detect:novelai.checkTypos")).toBeDefined();
    s.key("ArrowRight");
    expect(s.active()).toMatch(/^step:detect:/);
    s.get("step:detect").focus();
    s.key("ArrowLeft");
    expect(s.by("step:detect:novelai.checkTypos")).toBeUndefined();
  });

  test("作品の一覧の下に、追加と登録解除がある。作品が無ければ、追加が見える所に出る", () => {
    const s = shown(editor);
    s.click("work");
    expect(s.text("works")).toContain("招待から作品を追加");
    expect(s.text("works")).toContain("校閲を終えた作品の登録解除");
    const none = shown({ ...editor, works: [], selectedId: undefined });
    expect(none.text("quick")).toBe("招待から作品を追加");
    expect(none.text("editor")).not.toContain("校閲中の話");
  });

  test("手順の中の操作も、開いてから光る", () => {
    const s = shown(editor);
    s.spotlight("novelai.listPlacedProposals");
    expect(s.get("step:review:novelai.listPlacedProposals").getAttribute("class")).toContain("lit");
    s.spotlight("novelai.removeWork");
    expect(s.isHidden("works")).toBe(false);
  });
});

describe("見た目の決まり（CSS の見張り）", () => {
  test("色はテーマの変数だけ。横へ送らせない。動きは「減らす」に従う", () => {
    expect(MAIN_MENU_CSS).not.toMatch(/#[0-9a-f]{3,8}\s*[;,)]|rgba?\(|hsla?\(|light-dark\(/i);
    expect(MAIN_MENU_CSS).toContain("overflow-x: hidden");
    expect(MAIN_MENU_CSS).toMatch(/\* \{ box-sizing: border-box; min-width: 0; \}/);
    expect(MAIN_MENU_CSS).toMatch(/\.nm \{[^}]*text-overflow: ellipsis/);
    expect(MAIN_MENU_CSS).toMatch(/\.chip \{[^}]*max-width: 100%[^}]*overflow-wrap: anywhere/);
    const outside = MAIN_MENU_CSS.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/, "");
    expect(outside).not.toMatch(/animation\s*:|transition\s*:/);
  });

  test("埋める台本に、バッククォートと差し込みの形が無い。style 属性も使わない（CSP が捨てる）", () => {
    expect(MAIN_MENU_SCRIPT).not.toContain("`");
    expect(MAIN_MENU_SCRIPT).not.toContain("${");
    expect(MAIN_MENU_SCRIPT).not.toMatch(/\bstyle\b/);
    expect(buildMainMenuHtml("N", "c")).not.toMatch(/ style="/);
  });
});
