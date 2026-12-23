import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 同じ指摘・提案を続けて2度押しても、1度しか効かないこと（設計書6.96.5）。
 *
 * 押した行に印が付くのは、本文への書き込みと記録が済んだあとである。その間に届いた2度めが、書いた
 * あとの本文へもう一度当たると、直した文がまだ原文を含む指摘（「頭が痛」→「頭が痛い」）で「痛いい」に
 * なる。読み書きをわざと遅らせ、1度めの途中のいろいろな所で2度めを届ける。
 *
 * **別の行の操作は、止めも捨てもしない**——モバイル版は、パネル全体の「作業中」の印が描き直しの
 * 間も残り、次の行の［採る］が黙って捨てられていた。
 */

let text = "";
/** 直近の書き込みの回数 */
let writes = 0;
/** 1度だけ投げる（途中で失敗したあとに、行が押せないまま残らないかを見る） */
let failOnce: "read" | "write" | undefined;
/** 編集者が校閲中の話 */
let lockedFile: string | undefined;
const files = new Map<string, Uint8Array>();
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const ticks = async (count: number): Promise<void> => {
  for (let i = 0; i < count; i++) await tick();
};

vi.mock("vscode", () => {
  const noop = () => undefined;
  return {
    commands: { executeCommand: vi.fn() },
    window: {
      showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
      showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
      showErrorMessage: vi.fn(),
      showTextDocument: vi.fn(),
      visibleTextEditors: [],
      createOutputChannel: () => ({ appendLine: noop, show: noop, dispose: noop }),
    },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
      textDocuments: [],
      fs: {
        readFile: vi.fn(async (uri: { fsPath: string }) => {
          await ticks(1);
          const bytes = files.get(uri.fsPath);
          if (!bytes) throw Object.assign(new Error("FileNotFound"), { code: "FileNotFound" });
          return bytes;
        }),
        writeFile: vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
          await ticks(2);
          files.set(uri.fsPath, bytes);
        }),
        createDirectory: vi.fn(async () => tick()),
      },
    },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    EventEmitter: class {
      event = () => ({ dispose: noop });
      fire = noop;
    },
    FileSystemError: class extends Error {},
    ThemeIcon: class {},
    ThemeColor: class {},
    MarkdownString: class {},
    Range: class {},
    Position: class {},
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    ViewColumn: { One: 1 },
  };
});

vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async () => {
    await ticks(2);
    if (failOnce === "read") {
      failOnce = undefined;
      throw new Error("読めない");
    }
    return { text, hash: text, encoding: "utf8", eol: "\n", bom: false };
  }),
  sameFilePath: () => false,
  // 本物と同じく、照らしてから書くまでに間がある
  writeTextFilePreservingFormat: vi.fn(async (_path: string, next: string, _file: unknown, hash: string) => {
    await ticks(2);
    if (failOnce === "write") {
      failOnce = undefined;
      throw new Error("書けない");
    }
    if (text !== hash) return { ok: false, reason: "modified_externally" };
    await ticks(3);
    text = next;
    writes += 1;
    await ticks(1);
    return { ok: true };
  }),
}));
vi.mock("../../../src/core/fileLockStore", () => ({
  FileLockStore: class {
    async lockFor(file: string): Promise<unknown> {
      await ticks(1);
      return lockedFile !== undefined && file.endsWith(lockedFile)
        ? { file, holder: "編集部", holderKind: "editor", time: "2026-12-01T00:00:00.000Z", note: "" }
        : undefined;
    }
  },
}));
vi.mock("../../../src/core/actorContext", () => ({
  isEditorMode: () => false,
  manualActor: () => "author",
  recordEdit: vi.fn(async () => ticks(2)),
}));
vi.mock("../../../src/core/gitAttribution", () => ({ tryGitUserName: vi.fn(async () => "作者") }));
vi.mock("../../../src/core/memoMarkerStore", () => import("../support/memoMarkerStoreStub"));
vi.mock("../../../src/features/authorGithubLogin", async (original) => ({
  ...(await original<typeof import("../../../src/features/authorGithubLogin")>()),
  authorGithubLogin: vi.fn(async () => {
    await ticks(2);
    return undefined;
  }),
}));
vi.mock("../../../src/features/editingSite", () => ({ editorLoginForProposal: vi.fn(async () => undefined) }));
vi.mock("../../../src/features/editingAutomation", () => ({ returnDecisionsIfFinished: vi.fn(async () => "skipped") }));
vi.mock("../../../src/features/reloadAfterWrite", () => ({ reloadOpenDocumentAfterWrite: vi.fn(async () => ticks(3)) }));
vi.mock("../../../src/features/sceneMemoPanel", () => ({ refreshSceneMemoFindings: vi.fn(async () => ticks(3)) }));

import * as vscode from "vscode";
import { ProposalPanel, type ProposalViewItem } from "../../../src/features/proposalPanel";
import { applyFindingFromMemo, undoFindingFromMemo } from "../../../src/features/primeFindings";
import { decideEditorProposal, loadEditorProposalsForMemo } from "../../../src/features/reviewProposals";
import { FindingStore } from "../../../src/features/findingStore";
import { ProposalStore } from "../../../src/core/proposalStore";
import { recordEdit } from "../../../src/core/actorContext";
import type { WorkEntry } from "../../../src/models/types";

let works = 0;
let work: WorkEntry;
beforeEach(() => {
  works += 1;
  // 控え（`sessionLineEdits`）は起動のあいだ残るので、試験ごとに作品を替える
  work = { id: `w${works}`, title: "作品", folderPath: `C:/小説/作品${works}`, registeredAt: "2026-10-03T00:00:00.000Z" };
  files.clear();
  writes = 0;
  failOnce = undefined;
  lockedFile = undefined;
  vi.mocked(recordEdit).mockClear();
});

const bodyPath = () => `${work.folderPath}/本文/001.txt`;
const issue = (original: string, target: string, suggestion: string, line = 1) => ({
  filePath: bodyPath(), chunkHash: "h1", line, original, target, suggestion, reason: "脱字", confidence: "high" as const,
});
/** 当てたあとの文が、まだ原文を含む指摘 */
const PAIN = () => issue("頭が痛", "痛", "痛い");
const BODY = "頭が痛。姉が来た。\n夜が明けた。\n";

function newPanel(): ProposalPanel {
  const panel = new ProposalPanel();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  panel.resolveWebviewView({ webview: { options: {}, html: "", cspSource: "", onDidReceiveMessage: () => ({ dispose() {} }), postMessage: () => Promise.resolve(true) }, onDidDispose: () => ({ dispose() {} }) } as any);
  return panel;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rowsOf = (panel: ProposalPanel): ProposalViewItem[] => (panel as any).items;
const press = (panel: ProposalPanel, type: string, id: string): Promise<void> =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (panel as any).handleMessage({ type, id });
const decisionsOf = async () => (await new FindingStore(work).load()).flatMap((finding) => finding.decisions ?? []);

/** 2度めを、1度めの始まりから `after` 拍あとに届ける */
async function twice(first: () => Promise<unknown>, second: () => Promise<unknown>, after: number): Promise<unknown[]> {
  const one = first();
  await ticks(after);
  return Promise.all([one, second()]);
}
const TIMINGS = Array.from({ length: 46 }, (_, after) => after);

/** どの拍で届けても `check` が通るか。外れた拍を数えて言う */
async function atEveryTiming(run: (after: number) => Promise<string | undefined>): Promise<void> {
  const wrong: string[] = [];
  for (const after of TIMINGS) {
    works += 1;
    work = { ...work, id: `w${works}`, folderPath: `C:/小説/作品${works}` };
    files.clear();
    writes = 0;
    vi.mocked(recordEdit).mockClear();
    const problem = await run(after);
    if (problem) wrong.push(`${after}拍：${problem}`);
  }
  expect(wrong.length, `${TIMINGS.length}とおり中${wrong.length}：${wrong.slice(0, 3).join(" ／ ")}`).toBe(0);
}

describe("提案パネル", () => {
  async function opened(): Promise<{ panel: ProposalPanel; rows: ProposalViewItem[] }> {
    text = BODY;
    const panel = newPanel();
    panel.showResults(work, [PAIN(), issue("姉が来た", "姉", "兄"), issue("夜が明けた", "明けた", "更けた", 2)]);
    await ticks(40);
    return { panel, rows: [...rowsOf(panel)] };
  }

  test("［適用］の2度押し：1度だけ当たり、行は「適用済み」のまま", () =>
    atEveryTiming(async (after) => {
      const { panel, rows } = await opened();
      await twice(() => press(panel, "apply", rows[0].id), () => press(panel, "apply", rows[0].id), after);
      await ticks(30);
      if (text !== BODY.replace("痛", "痛い")) return `本文「${text.split("\n")[0]}」`;
      if (rowsOf(panel)[0].status !== "applied") return `行が${rowsOf(panel)[0].status}（${rowsOf(panel)[0].statusDetail}）`;
      const decided = (await decisionsOf()).length;
      return decided === 1 ? undefined : `採った記録が${decided}行`;
    }));

  test("［戻す］の2度押し：1度だけ戻る", () =>
    atEveryTiming(async (after) => {
      const { panel, rows } = await opened();
      await press(panel, "apply", rows[0].id);
      await twice(() => press(panel, "undo", rows[0].id), () => press(panel, "undo", rows[0].id), after);
      await ticks(30);
      if (text !== BODY) return `本文「${text.split("\n")[0]}」`;
      if (rowsOf(panel)[0].status !== "pending") return `行が${rowsOf(panel)[0].status}（${rowsOf(panel)[0].statusDetail}）`;
      const decided = (await decisionsOf()).length;
      return decided === 2 ? undefined : `判断の記録が${decided}行`;
    }));

  test("［見送る］の2度押し・［適用］のすぐあとの［見送る］：判断は1つ", () =>
    atEveryTiming(async (after) => {
      const { panel, rows } = await opened();
      await twice(() => press(panel, "dismiss", rows[0].id), () => press(panel, "dismiss", rows[0].id), after);
      await twice(() => press(panel, "apply", rows[1].id), () => press(panel, "dismiss", rows[1].id), after);
      await ticks(30);
      if (rowsOf(panel)[1].status !== "applied") return `当てた行が${rowsOf(panel)[1].status}`;
      const decided = (await decisionsOf()).length;
      return decided === 2 ? undefined : `判断の記録が${decided}行`;
    }));

  test("別の行を続けて押したら、どちらも当たる（同じ行の別の指摘でも）", () =>
    atEveryTiming(async (after) => {
      const { panel, rows } = await opened();
      await twice(() => press(panel, "apply", rows[0].id), () => press(panel, "apply", rows[1].id), after);
      await press(panel, "apply", rows[2].id);
      if (text !== "頭が痛い。兄が来た。\n夜が更けた。\n") {
        return `本文「${text}」（${rowsOf(panel).map((row) => row.statusDetail ?? row.status).join("・")}）`;
      }
      const decided = (await decisionsOf()).length;
      return decided === 3 ? undefined : `採った記録が${decided}行`;
    }));

  test("校閲中の話の窓から［連携を解除…］へ進み、それが終わらなくても、ほかの話の行は当たる", async () => {
    const { panel, rows } = await opened();
    const other = { ...issue("夜が明けた", "明けた", "更けた", 2), filePath: `${work.folderPath}/本文/002.txt` };
    panel.showResults(work, [other], "推敲");
    const [free] = rowsOf(panel);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (panel as any).switchTo("誤字脱字");
    lockedFile = "001.txt";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce("連携を解除…" as any);
    vi.mocked(vscode.commands.executeCommand).mockImplementationOnce(() => new Promise(() => undefined));
    void press(panel, "apply", rows[0].id);
    await ticks(10);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith("novelai.revokeEditorAccess", expect.anything());
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (panel as any).switchTo("推敲");
    void press(panel, "apply", free.id);
    await ticks(60);
    expect(text).toBe(BODY.replace("明けた", "更けた"));
  });

  test.each(["read", "write"] as const)("途中で失敗しても（%s）、行は押せるまま", async (where) => {
    const { panel, rows } = await opened();
    failOnce = where;
    await press(panel, "apply", rows[0].id).catch(() => undefined);
    expect(text).toBe(BODY);
    await press(panel, "apply", rows[0].id);
    expect(text).toBe(BODY.replace("痛", "痛い"));
    expect(rowsOf(panel)[0].status).toBe("applied");
  });
});

describe("校正・メモパネルの［直す］［戻す］", () => {
  async function stored() {
    text = BODY;
    newPanel().showResults(work, [PAIN(), issue("姉が来た", "姉", "兄")]);
    await ticks(60);
    return (await new FindingStore(work).load()).map((finding) => ({ ...finding, line: finding.hintLine }));
  }

  test("一覧が古いまま2度押しても、1度だけ当たる", () =>
    atEveryTiming(async (after) => {
      const [finding] = await stored();
      const panel = newPanel();
      const outcomes = await twice(
        () => applyFindingFromMemo(work, panel, finding),
        () => applyFindingFromMemo(work, panel, finding),
        after
      );
      if (text !== BODY.replace("痛", "痛い")) return `本文「${text.split("\n")[0]}」`;
      // 2度めに「当てられませんでした」と出さない
      if (outcomes.some((outcome) => (outcome as { reason?: string }).reason)) return JSON.stringify(outcomes);
      const decided = (await decisionsOf()).length;
      return decided === 1 ? undefined : `採った記録が${decided}行`;
    }));

  test("［戻す］の2度押し：1度だけ戻る", () =>
    atEveryTiming(async (after) => {
      const [finding] = await stored();
      const panel = newPanel();
      await applyFindingFromMemo(work, panel, finding);
      await twice(() => undoFindingFromMemo(work, panel, finding), () => undoFindingFromMemo(work, panel, finding), after);
      if (text !== BODY) return `本文「${text.split("\n")[0]}」`;
      const decided = (await decisionsOf()).length;
      return decided === 2 ? undefined : `判断の記録が${decided}行`;
    }));

  test("別の指摘を続けて押したら、どちらも当たる", () =>
    atEveryTiming(async (after) => {
      const [first, second] = await stored();
      const panel = newPanel();
      const outcomes = await twice(
        () => applyFindingFromMemo(work, panel, first),
        () => applyFindingFromMemo(work, panel, second),
        after
      );
      return text === "頭が痛い。兄が来た。\n夜が明けた。\n" ? undefined : `本文「${text.split("\n")[0]}」${JSON.stringify(outcomes)}`;
    }));
});

describe("編集者の提案の［採る］［見送る］", () => {
  const proposal = (id: string, original: string, target: string, suggestion: string) => ({
    id, time: "2026-12-01T00:00:00.000Z", proposer: "編集部", file: "本文/001.txt", line: 1, original, target, suggestion, reason: "脱字", category: "編集部の直し",
  });
  async function placed() {
    text = BODY;
    await new ProposalStore(work).propose([proposal("p1", "頭が痛", "痛", "痛い"), proposal("p2", "姉が来た", "姉", "兄")]);
    const rows = await loadEditorProposalsForMemo(work);
    const row = (id: string) => rows.find((item) => item.id === id)!;
    return { first: row("p1"), second: row("p2") };
  }
  const decided = async (): Promise<string[]> => {
    const raw = [...files].find(([name]) => name.endsWith("proposals.jsonl"));
    return new TextDecoder().decode(raw![1]).split("\n").filter((line) => line.includes('"decision"'));
  };

  test("［採る］の2度押し：1度だけ当たり、採否の行も1つ", () =>
    atEveryTiming(async (after) => {
      const { first } = await placed();
      const outcomes = await twice(() => decideEditorProposal(work, first, "accept"), () => decideEditorProposal(work, first, "accept"), after);
      if (text !== BODY.replace("痛", "痛い")) return `本文「${text.split("\n")[0]}」`;
      if (outcomes.some((outcome) => (outcome as { reason?: string }).reason)) return JSON.stringify(outcomes);
      const lines = (await decided()).length;
      return lines === 1 ? undefined : `採否の行が${lines}つ`;
    }));

  test("［見送る］の2度押し・［採る］のすぐあとの［見送る］：採否の行は1つずつ", () =>
    atEveryTiming(async (after) => {
      const { first, second } = await placed();
      await twice(() => decideEditorProposal(work, first, "reject"), () => decideEditorProposal(work, first, "reject"), after);
      await twice(() => decideEditorProposal(work, second, "accept"), () => decideEditorProposal(work, second, "reject"), after);
      if (text !== BODY.replace("姉", "兄")) return `本文「${text.split("\n")[0]}」`;
      const lines = await decided();
      return lines.length === 2 ? undefined : `採否の行が${lines.length}つ`;
    }));

  test("1件めを採った直後に、同じ行の別の1件を採ると、当たるか理由が出る（黙って捨てない）", () =>
    atEveryTiming(async (after) => {
      const { first, second } = await placed();
      const outcomes = (await twice(() => decideEditorProposal(work, first, "accept"), () => decideEditorProposal(work, second, "accept"), after)) as Array<{ ok: boolean; reason?: string }>;
      if (!outcomes[0].ok) return `1件めが落ちた：${outcomes[0].reason}`;
      if (!outcomes[1].ok && !outcomes[1].reason) return "2件めが黙って捨てられた";
      const expected = outcomes[1].ok ? "頭が痛い。兄が来た。" : "頭が痛い。姉が来た。";
      return text.split("\n")[0] === expected ? undefined : `本文「${text.split("\n")[0]}」`;
    }));

  test("AIの指摘の［直す］のすぐあとに、同じ行の提案を採っても、どちらの直しも消えない", () =>
    atEveryTiming(async (after) => {
      const { second } = await placed();
      const panel = newPanel();
      panel.showResults(work, [PAIN()]);
      await ticks(40);
      const [row] = rowsOf(panel);
      const [, outcome] = (await twice(() => press(panel, "apply", row.id), () => decideEditorProposal(work, second, "accept"), after)) as [void, { ok: boolean; reason?: string }];
      const line = text.split("\n")[0];
      if (rowsOf(panel)[0].status === "applied" && !line.includes("痛い")) return `［直す］が消えた「${line}」`;
      if (outcome.ok !== line.includes("兄")) return `採った結果と本文が合わない「${line}」`;
      return outcome.ok || outcome.reason ? undefined : "黙って捨てられた";
    }));

  test.each(["read", "write"] as const)("途中で失敗しても（%s）、もう一度採れる", async (where) => {
    const { first } = await placed();
    failOnce = where;
    await decideEditorProposal(work, first, "accept").catch(() => undefined);
    expect(text).toBe(BODY);
    expect(await decideEditorProposal(work, first, "accept")).toMatchObject({ ok: true });
    expect(text).toBe(BODY.replace("痛", "痛い"));
  });
});

describe("最後の1件の2度押し", () => {
  test("「決め終えた」の合図は1回だけ。戻してもう一度当てれば、また1回", () =>
    atEveryTiming(async (after) => {
      text = BODY;
      const panel = newPanel();
      const settled: string[] = [];
      panel.setOnCategorySettled((_work, category) => settled.push(category));
      panel.showResults(work, [PAIN()], "名前の付け替え");
      await ticks(40);
      const [row] = rowsOf(panel);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const receive = (type: string) => (panel as any).receive({ type, id: row.id });
      await twice(() => receive("apply"), () => receive("apply"), after);
      const first = settled.splice(0).length;
      if (first !== 1) return `合図が${first}回`;
      await receive("undo");
      await receive("apply");
      return settled.length === 1 ? undefined : `戻して当て直したあとの合図が${settled.length}回`;
    }));
});

describe("順番待ち・適用の途中で、別のタブや作品を開く", () => {
  const LINE = "頭が痛。姉が来た。犬が走る。\n夜が明けた。\n";
  const DONE = "頭が痛い。兄が来た。猫が走る。\n夜が明けた。\n";
  const select = (panel: ProposalPanel, category: string): Promise<void> =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (panel as any).handleMessage({ type: "selectCategory", category });
  /** 作品・分類を選んで行を引く（いま画面に出していない所も） */
  const rowsIn = (panel: ProposalPanel, target: WorkEntry, category: string): ProposalViewItem[] => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inside = panel as any;
    inside.stashCurrent();
    return inside.buckets.get(inside.keyOf(target)).categories.get(category).items;
  };
  async function opened(): Promise<{ panel: ProposalPanel; typo: ProposalViewItem[]; notation: ProposalViewItem[] }> {
    text = LINE;
    const panel = newPanel();
    panel.showResults(work, [issue("犬が走る", "犬", "猫")], "表記ゆれ");
    await ticks(30);
    panel.showResults(work, [PAIN(), issue("姉が来た", "姉", "兄")]);
    await ticks(40);
    return { panel, typo: [...rowsIn(panel, work, "誤字脱字")], notation: [...rowsIn(panel, work, "表記ゆれ")] };
  }

  test("2件続けて押し、別のタブを開いてそこで1件押しても、3件とも当たって「適用済み」になる", async () => {
    const wrong: string[] = [];
    let tried = 0;
    for (const after of TIMINGS) {
      for (let later = 0; later < 45; later += 4) {
        works += 1;
        work = { ...work, id: `w${works}`, folderPath: `C:/小説/作品${works}` };
        files.clear();
        tried += 1;
        const { panel, typo, notation } = await opened();
        const pressed = [press(panel, "apply", typo[0].id), press(panel, "apply", typo[1].id)];
        await ticks(after);
        await select(panel, "表記ゆれ");
        await ticks(later);
        await Promise.all([...pressed, press(panel, "apply", notation[0].id)]);
        const statuses = [...rowsIn(panel, work, "誤字脱字"), ...rowsIn(panel, work, "表記ゆれ")].map((row) => row.status);
        if (text !== DONE || statuses.join() !== "applied,applied,applied") {
          wrong.push(`${after}拍・${later}拍：「${text.split("\n")[0]}」${statuses}`);
        }
      }
    }
    expect(wrong.length, `${tried}とおり中${wrong.length}：${wrong.slice(0, 3).join(" ／ ")}`).toBe(0);
  }, 60_000);

  test("途中で別のタブを開いても、当てた行は「適用済み」になり、採った記録も残る。画面は開いたタブのまま", () =>
    atEveryTiming(async (after) => {
      const { panel, typo } = await opened();
      const shown: string[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (panel as any).view.webview.postMessage = (message: { type: string; category?: string }) => {
        if (message.type === "issues") shown.push(message.category ?? "");
        return Promise.resolve(true);
      };
      const pressed = press(panel, "apply", typo[0].id);
      await ticks(after);
      shown.length = 0;
      await select(panel, "表記ゆれ");
      await pressed;
      await ticks(20);
      const [row] = rowsIn(panel, work, "誤字脱字");
      if (text !== LINE.replace("痛", "痛い")) return `本文「${text.split("\n")[0]}」`;
      if (row.status !== "applied") return `行が${row.status}（${row.statusDetail ?? ""}）`;
      if (shown.some((category) => category !== "表記ゆれ")) return `画面が${shown.join("→")}と動いた`;
      const decided = (await decisionsOf()).length;
      return decided === 1 ? undefined : `採った記録が${decided}行`;
    }));

  test("途中で別の作品へ移っても、当てた行は「適用済み」になる", () =>
    atEveryTiming(async (after) => {
      const { panel, typo } = await opened();
      const first = work;
      const other = { ...work, id: `${work.id}別`, folderPath: `${work.folderPath}別` };
      panel.showResults(other, [{ ...issue("夜が明けた", "夜", "朝", 2), filePath: `${other.folderPath}/本文/002.txt` }]);
      await ticks(20);
      const pressed = [press(panel, "apply", typo[0].id), press(panel, "apply", typo[1].id)];
      await ticks(after);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (panel as any).handleMessage({ type: "switchWork", workId: other.id });
      await Promise.all(pressed);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if ((panel as any).work.id !== other.id) return "開いた作品から戻された";
      const statuses = rowsIn(panel, first, "誤字脱字").map((row) => row.status).join();
      return statuses === "applied,applied" ? undefined : statuses;
    }));

  test("校正・メモパネルの［直す］は、提案パネルで見ているタブを動かさない", () =>
    atEveryTiming(async (after) => {
      const { panel } = await opened();
      const stored = (await new FindingStore(work).load()).find((finding) => finding.target === "姉")!;
      await select(panel, "表記ゆれ");
      const fixing = applyFindingFromMemo(work, panel, { ...stored, line: stored.hintLine });
      await ticks(after);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const category = (panel as any).category as string;
      await fixing;
      if (category !== "表記ゆれ") return `途中の画面が${category}`;
      return text === LINE.replace("姉", "兄") ? undefined : `本文「${text.split("\n")[0]}」`;
    }));
});

describe("順番待ち・適用の途中に、検知し直した結果が届く", () => {
  const LINE = "頭が痛。姉が来た。犬が走る。\n夜が明けた。\n";
  async function opened(): Promise<{ panel: ProposalPanel; rows: ProposalViewItem[] }> {
    text = LINE;
    const panel = newPanel();
    panel.showResults(work, [PAIN(), issue("姉が来た", "姉", "兄")]);
    await ticks(40);
    vi.mocked(vscode.window.showWarningMessage).mockClear();
    return { panel, rows: [...rowsOf(panel)] };
  }
  /** 番号は同じだが、指す所の違う2件 */
  const replaced = () => [issue("犬が走", "走", "歩"), issue("姉が来た", "来", "去")];
  const warned = () => vi.mocked(vscode.window.showWarningMessage).mock.calls.map(([message]) => message);

  test("番号が同じでも、押していない直しは当たらない。当てなかったときは理由が出る", () =>
    atEveryTiming(async (after) => {
      const { panel, rows } = await opened();
      const pressed = [press(panel, "apply", rows[0].id), press(panel, "apply", rows[1].id)];
      await ticks(after);
      panel.showResults(work, replaced());
      await Promise.all(pressed);
      const line = text.split("\n")[0];
      if (line.includes("去") || line.includes("歩")) return `押していない直しが当たった「${line}」`;
      const missed = [line.includes("痛い"), line.includes("兄")].filter((done) => !done).length;
      return warned().length === missed ? undefined : `「${line}」理由${warned().length}件`;
    }));

  test("［見送る］［今後直さない］も、別の指摘を片づけない", () =>
    atEveryTiming(async (after) => {
      const { panel, rows } = await opened();
      const pressed = [press(panel, "apply", rows[0].id), press(panel, "dismiss", rows[1].id)];
      await ticks(after);
      panel.showResults(work, replaced());
      await Promise.all(pressed);
      const dismissed = rowsOf(panel).filter((row) => row.status === "dismissed");
      if (dismissed.some((row) => row.target !== "姉")) return `「${dismissed[0].target}」が見送りになった`;
      // 記録の途中で並びから消えた行も、見送りの記録は残る
      const decided = (await decisionsOf()).filter((decision) => decision.status === "dismissed").length;
      return decided + warned().length >= 1 ? undefined : "黙って捨てられた";
    }));

  test("同じ結果が届き直しただけなら、どちらも当たって「適用済み」になる（理由は出ない）", () =>
    atEveryTiming(async (after) => {
      const { panel, rows } = await opened();
      const pressed = [press(panel, "apply", rows[0].id), press(panel, "apply", rows[1].id)];
      await ticks(after);
      // 書き込みの前に読んだ本文の結果が、番号を変えて届く
      panel.showResults(work, [PAIN(), issue("姉が来た", "姉", "兄")].map((row) => ({ ...row, chunkHash: "h2" })));
      await Promise.all(pressed);
      if (text.split("\n")[0] !== "頭が痛い。兄が来た。犬が走る。") return `本文「${text.split("\n")[0]}」${warned().join()}`;
      // 当て終えたあとに届いたものは、新しい行として並んでよい（原文が無いので当たらない）
      const applied = rowsOf(panel).filter((row) => row.status === "applied").map((row) => row.target);
      return applied.sort().join() === ["姉", "痛"].sort().join() && warned().length === 0
        ? undefined
        : `${rowsOf(panel).map((row) => `${row.target}:${row.status}`)} ${warned().join()}`;
    }));

  test("描き直す前の画面で押しても（番号が同じ別の指摘に替わっていても）、押していない直しは当たらない", async () => {
    const { panel } = await opened();
    let shown: { workId: string; category: string; items: Array<ProposalViewItem & { rowKey?: number; rowAim?: string }> } | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inside = panel as any;
    inside.view.webview.postMessage = (message: { type: string }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (message.type === "issues") shown = structuredClone(message) as any;
      return Promise.resolve(true);
    };
    inside.postItems();
    const old = shown!;
    const click = (index: number) => {
      const { id, rowKey, rowAim } = old.items[index];
      return inside.handleMessage({ type: "apply", id, rowKey, rowAim, workId: old.workId, category: old.category });
    };
    panel.showResults(work, replaced());
    await click(1);
    expect(text).toBe(LINE);
    expect(warned().join()).toContain("何もしませんでした");
    // 別の分類へ移った直後に、前の画面の行を押した
    panel.showResults(work, [PAIN()].map((row) => ({ ...row, chunkHash: "h3" })));
    await ticks(10);
    panel.showResults(work, [issue("夜が明けた", "夜", "朝", 2)], "推敲");
    await click(0);
    expect(text).toBe(LINE.replace("痛", "痛い"));
  });
});
