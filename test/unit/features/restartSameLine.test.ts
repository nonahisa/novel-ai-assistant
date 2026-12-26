import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 同じ語が並ぶ行で1つ当てて VS Code を起こし直したあと（設計書6.8.9・6.96.5）。
 *
 * 当てた書き換えの控え（`sessionLineEdits`）は起動のあいだしか無い。行を書き換えたのが製品自身
 * なのか作者なのかを、置き場（`findings.jsonl`）だけで見分けられることを見る。
 */

/** 偽の本文。書き込みのたびに置き換わる */
let text = "";
/** 偽のディスク（`findings.jsonl` と `ai-verdicts.jsonl` はここに溜まる） */
const files = new Map<string, Uint8Array>();
/** 読み書き1回にかける間（割り込みを試すときだけ、0より大きくする） */
const lag = vi.hoisted(() => ({
  ticks: 0,
  async wait(): Promise<void> {
    for (let tick = 0; tick < this.ticks; tick++) await new Promise((resolve) => setImmediate(resolve));
  },
}));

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
      createOutputChannel: () => ({
        appendLine: noop,
        show: noop,
        dispose: noop,
      }),
    },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
      textDocuments: [],
      fs: {
        readFile: vi.fn(async (uri: { fsPath: string }) => {
          await lag.wait();
          const bytes = files.get(uri.fsPath);
          if (!bytes) throw Object.assign(new Error("FileNotFound"), { code: "FileNotFound" });
          return bytes;
        }),
        writeFile: vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
          await lag.wait();
          files.set(uri.fsPath, bytes);
        }),
        createDirectory: vi.fn(async () => undefined),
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
  readTextFile: vi.fn(async () => ({
    text,
    hash: "h",
    encoding: "utf8",
    eol: "\n",
    bom: false,
  })),
  sameFilePath: () => false,
  writeTextFilePreservingFormat: vi.fn(async (_path: string, next: string) => {
    await lag.wait();
    text = next;
    return { ok: true };
  }),
}));

vi.mock("../../../src/core/fileLockStore", () => ({
  FileLockStore: class {
    async lockFor(): Promise<undefined> {
      return undefined;
    }
  },
}));

vi.mock("../../../src/core/actorContext", () => ({
  isEditorMode: () => false,
  manualActor: () => "author",
  recordEdit: vi.fn(async () => undefined),
}));

vi.mock("../../../src/features/sceneMemoPanel", () => ({
  refreshSceneMemoFindings: vi.fn(async () => undefined),
}));

import { ProposalPanel, type ProposalViewItem } from "../../../src/features/proposalPanel";
import { renameIssuesOf } from "../../../src/features/nameRename";
import { primeAppliedFindings, primeSavedFindings } from "../../../src/features/primeFindings";
import { acceptProposal } from "../../../src/features/reviewProposals";
import { ProposalStore } from "../../../src/core/proposalStore";
import { sessionLineEdits } from "../../../src/core/lineEditJournal";
import { FindingStore } from "../../../src/features/findingStore";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";

const work: WorkEntry = { id: "w1", title: "作品", folderPath: absPath("小説", "作品"), registeredAt: "2026-10-03T00:00:00.000Z" };
const FILE_PATH = absPath("小説", "作品", "本文", "003.txt");
const NOTATION = "表記ゆれ";
const TAIL = "\n　夜が明けた。\n";

function newPanel(): ProposalPanel {
  const panel = new ProposalPanel();
  const view = {
    webview: { options: {}, html: "", cspSource: "", onDidReceiveMessage: () => ({ dispose() {} }), postMessage: () => Promise.resolve(true) },
    onDidDispose: () => ({ dispose() {} }),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  panel.resolveWebviewView(view as any);
  return panel;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const itemsOf = (panel: ProposalPanel): ProposalViewItem[] => (panel as any).items;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const send = (panel: ProposalPanel, message: unknown): Promise<void> => (panel as any).handleMessage(message);
const settle = async (): Promise<void> => {
  for (let round = 0; round < 30; round++) await new Promise((resolve) => setImmediate(resolve));
};
/** 起こし直す：起動のあいだの控えが消え、置き場から並べ直す */
async function restart(): Promise<ProposalPanel> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (sessionLineEdits as any).entries.length = 0;
  const panel = newPanel();
  await primeSavedFindings(work, panel);
  await primeAppliedFindings(work, panel);
  return panel;
}
const storedText = (): string => {
  const raw = [...files].find(([name]) => name.endsWith("findings.jsonl"));
  return raw ? new TextDecoder().decode(raw[1]) : "";
};
/** いちばん新しく採った指摘の番号 */
async function lastAccepted(known: Iterable<string>): Promise<string> {
  const before = new Set(known);
  const found = (await new FindingStore(work).load()).filter((view) => view.status === "accepted" && !before.has(view.id));
  return found.length === 1 ? found[0].id : `採った指摘が${found.length}件`;
}
const storedLines = () => storedText().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { kind: string; id?: string });

/** 並ぶ語と、つなぎ。`now` は語ごとの、いまの形 */
interface Row {
  from: string;
  to: string;
  between: string;
  now: string[];
}
const render = (row: Row): string => row.now.join(row.between) + row.between + TAIL;
const KINDS = [["よい", "良い"], ["アリア", "アリアスタ"], ["アリアスタ", "ミナ"], ["ああ", "あああ"]] as const;
const BETWEENS = ["。", "、", "", "と", "、、"];
async function detected(row: Row): Promise<ProposalPanel> {
  files.clear();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (sessionLineEdits as any).entries.length = 0;
  text = render(row);
  const panel = newPanel();
  panel.showResults(work, renameIssuesOf(FILE_PATH, "c1", text, [{ from: row.from, to: row.to, kind: "full", enabled: true }]), NOTATION);
  await settle();
  return panel;
}
/** 総当たりの行。重なって読める並び（「ああ」をつなぎ無しで並べるなど）は、語の数が変わるので除く */
async function eachRow(run: (row: Row, panel: ProposalPanel, name: string) => Promise<void>, counts = [2, 3]): Promise<void> {
  for (const count of counts) {
    for (const [from, to] of KINDS) {
      for (const between of BETWEENS) {
        const row: Row = { from, to, between, now: Array(count).fill(from) };
        const panel = await detected(row);
        if (itemsOf(panel).length !== count) continue;
        await run(row, panel, `${from}→${to}「${between}」${count}つ`);
      }
    }
  }
}

beforeEach(() => {
  files.clear();
});

describe("1つ当てて起こし直す", () => {
  test("残りの指摘も、狙った語へ1つずつ当たる（毎回起こし直しても）", async () => {
    const problems: string[] = [];
    let pressed = 0;
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0]]) {
      await eachRow(async (row, first, name) => {
        const steps = order.filter((at) => at < row.now.length);
        await send(first, { type: "apply", id: itemsOf(first)[steps[0]].id });
        row.now[steps[0]] = row.to;
        // 並びは本文の順とは限らないので、残りは上から順に当てて、どれか1つだけが替わるのを見る
        for (let rest = 1; rest < steps.length; rest++) {
          const panel = await restart();
          const item = itemsOf(panel).find((candidate) => candidate.status === "pending");
          if (!item) {
            problems.push(`${name}：残りが並ばない`);
            break;
          }
          pressed += 1;
          await send(panel, { type: "apply", id: item.id });
          const at = row.now.findIndex((word, index) => {
            if (word !== row.from) return false;
            const next = { ...row, now: row.now.map((old, other) => (other === index ? row.to : old)) };
            return render(next) === text;
          });
          if (at === -1) {
            problems.push(`${name} ${order}：「${text.split("\n")[0]}」${item.statusDetail ?? ""}`);
            break;
          }
          row.now[at] = row.to;
        }
      });
    }
    expect(problems.length, `${pressed}回押して${problems.length}：${problems.slice(0, 4).join(" ／ ")}`).toBe(0);
    expect(pressed).toBeGreaterThan(150);
  });

  const hands: Array<[string, (line: string, row: Row) => string]> = [
    ["行の終わりに書き足す", (line) => `${line}そう言った。`],
    ["行の頭に書き足す", (line) => `　${line}`],
    ["残った語を1つ消す", (line, row) => line.replace(row.from, "")],
    ["当てた語を別の語にする", (line, row) => line.replace(row.to, "素敵")],
  ];
  test.each(hands)("作者が手で直していれば断る（%s）。製品が当てただけの行とは見分ける", async (_name, hand) => {
    const problems: string[] = [];
    let refused = 0;
    for (const alsoApplied of [true, false]) {
      await eachRow(async (row, first, name) => {
        if (alsoApplied) await send(first, { type: "apply", id: itemsOf(first)[0].id });
        const [line, ...rest] = text.split("\n");
        const edited = hand(line, row);
        if (edited === line) return;
        text = [edited, ...rest].join("\n");
        const before = text;
        const panel = await restart();
        for (const item of [...itemsOf(panel)]) {
          if (item.status !== "pending") continue;
          await send(panel, { type: "apply", id: item.id });
          refused += 1;
          if (text !== before) {
            problems.push(`${name}（当てて${alsoApplied ? "いる" : "いない"}）：「${before.split("\n")[0]}」→「${text.split("\n")[0]}」`);
            break;
          }
          if (!item.statusDetail) problems.push(`${name}：理由なし`);
        }
      });
    }
    expect(problems.length, problems.slice(0, 4).join(" ／ ")).toBe(0);
    expect(refused).toBeGreaterThan(0);
  });
});

describe("当てて起こし直したあとの［戻す］（「当てたもの」の欄）", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const appliedOf = (panel: ProposalPanel): Array<{ finding: { id: string }; note?: string }> => (panel as any).applied[0]?.rows ?? [];

  test("「よい。よい。」を2つ当て、1つめを手で直すと、1つめの［戻す］は隣の語を戻さない", async () => {
    const row: Row = { from: "よい", to: "良い", between: "。", now: ["よい", "よい"] };
    const first = await detected(row);
    const ids: string[] = [];
    for (const item of [...itemsOf(first)]) {
      await send(first, { type: "apply", id: item.id });
      ids.push(await lastAccepted(ids));
    }
    expect(text).toBe(`良い。良い。${TAIL}`);
    text = `素敵。良い。${TAIL}`;
    const panel = await restart();
    await send(panel, { type: "undoApplied", findingId: ids[0] });
    expect(text).toBe(`素敵。良い。${TAIL}`);
    await send(panel, { type: "undoApplied", findingId: ids[1] });
    expect(text).toBe(`素敵。よい。${TAIL}`);
  });

  test("手で直していなければ、どの順に当てても、戻した語だけが戻り、もう一度当てられる", async () => {
    const problems: string[] = [];
    for (const order of [[0, 1, 2], [2, 0, 1]]) {
      await eachRow(async (row, first, name) => {
        const steps = order.filter((at) => at < row.now.length);
        const ids = new Map<number, string>();
        const rows = [...itemsOf(first)];
        for (const at of steps) {
          await send(first, { type: "apply", id: rows[at].id });
          ids.set(at, await lastAccepted(ids.values()));
          row.now[at] = row.to;
        }
        if (text !== render(row)) return void problems.push(`${name}：全部は当たらない「${text.split("\n")[0]}」`);
        for (const at of steps) {
          const all = text;
          let panel = await restart();
          await send(panel, { type: "undoApplied", findingId: ids.get(at)! });
          const undone = render({ ...row, now: row.now.map((word, index) => (index === at ? row.from : word)) });
          if (text !== undone) {
            problems.push(`${name} ${order} ${at + 1}つめを戻す：「${text.split("\n")[0]}」${appliedOf(panel).map((entry) => entry.note ?? "").join()}`);
            text = all;
            continue;
          }
          panel = await restart();
          const item = itemsOf(panel).find((candidate) => candidate.status === "pending");
          if (item) await send(panel, { type: "apply", id: item.id });
          if (text !== all) problems.push(`${name} ${at + 1}つめをもう一度当てる：「${text.split("\n")[0]}」${item?.statusDetail ?? "並ばない"}`);
        }
      });
    }
    expect(problems.length, problems.slice(0, 4).join(" ／ ")).toBe(0);
  });
});

describe("置き場の書き方", () => {
  const row = (): Row => ({ from: "よい", to: "良い", between: "、", now: ["よい", "よい", "よい"] });

  test("足すだけで、前の行は1バイトも変えない。指摘の行は増えず、番号も変わらない", async () => {
    const panel = await detected(row());
    const before = storedText();
    const ids = (await new FindingStore(work).load()).map((finding) => finding.id);
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    const after = storedText();
    expect(after.startsWith(before)).toBe(true);
    const added = storedLines().slice(before.split("\n").length - 1);
    // 書き換えの控え1行と、採った判断。古い版は知らない種類の行（edit）を読み飛ばす
    expect(added.map((line) => line.kind)).toEqual(["edit", "decision"]);
    expect((await new FindingStore(work).load()).map((finding) => finding.id)).toEqual(ids);
  });

  test("開く・読み直す・本文の知らせでは書かない。当てた・戻したときだけ、1回に1行だけ増える", async () => {
    const panel = await detected(row());
    for (let round = 0; round < 5; round++) {
      await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
      await send(panel, { type: "undo", id: itemsOf(panel)[0].id });
    }
    // 1回につき、控え1行＋判断1行
    expect(storedLines().length).toBe(3 + 10 * 2);
    const before = storedText();
    const reopened = await restart();
    await reopened.noteManuscriptEdited(work, [FILE_PATH]);
    await restart();
    expect(storedText()).toBe(before);
  });

  test("見送った指摘は、隣を当てて起こし直しても見送りのまま", async () => {
    const panel = await detected(row());
    const [first, second] = itemsOf(panel);
    await send(panel, { type: "dismiss", id: second.id });
    await send(panel, { type: "apply", id: first.id });
    const reopened = await restart();
    expect(itemsOf(reopened)).toHaveLength(1);
    const statuses = (await new FindingStore(work).load()).map((finding) => finding.status);
    expect(statuses.sort()).toEqual(["accepted", "dismissed", "pending"]);
  });

  test("編集者の提案を採っても、同じ行のAIの指摘が起こし直したあとに当たる。提案の台帳に足すのは採否だけ", async () => {
    files.clear();
    text = `姉ががなった。${TAIL}`;
    const panel = newPanel();
    panel.showResults(work, [{ filePath: FILE_PATH, chunkHash: "c1", line: 1, original: "姉ががなった。", target: "がが", suggestion: "が", reason: "衍字", confidence: "high" }]);
    await settle();
    const proposal = { id: "p1", time: "2026-12-01T00:00:00.000Z", proposer: "編集部", file: "本文/003.txt", line: 1, original: "姉が", target: "姉", suggestion: "兄", reason: "", category: "編集部の直し" };
    await new ProposalStore(work).propose([proposal]);
    expect(await acceptProposal(work, proposal)).toMatchObject({ ok: true });
    const ledger = new TextDecoder().decode([...files].find(([name]) => name.endsWith("proposals.jsonl"))![1]);
    expect(ledger.split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { kind: string }).kind)).toEqual(["proposal", "decision"]);
    const reopened = await restart();
    await send(reopened, { type: "apply", id: itemsOf(reopened)[0].id });
    expect(text).toBe(`兄がなった。${TAIL}`);
  });
});

describe("書き換えの控えの形（1回に1行）と、行の見分け方", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const appliedIds = (panel: ProposalPanel): string[] => ((panel as any).applied[0]?.rows ?? []).map((row: { finding: { id: string } }) => row.finding.id);
  const typo = (line: number, original: string) => ({
    filePath: FILE_PATH, chunkHash: "c2", line, original, target: "わ", suggestion: "は", reason: "助詞", confidence: "high" as const,
  });
  /** 表記ゆれ1件（よい→良い）を検知したパネル */
  async function opened(body: string): Promise<ProposalPanel> {
    files.clear();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (sessionLineEdits as any).entries.length = 0;
    text = body;
    const panel = newPanel();
    panel.showResults(work, renameIssuesOf(FILE_PATH, "c1", text, [{ from: "よい", to: "良い", kind: "full", enabled: true }]), NOTATION);
    await settle();
    return panel;
  }

  test.each([false, true])("当てた行の上に足した行へ別の指摘を当てても、［戻す］は足した行を戻さない（起こし直し：%s）", async (restarted) => {
    let panel = await opened("前の行。\nそれでよい。\n後の行。");
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    const id = await lastAccepted([]);
    text = "前の行。\n彼わ良い。\nそれで良い。\n後の行。";
    await panel.noteManuscriptEdited(work, [FILE_PATH]);
    if (restarted) panel = await restart();
    panel.showResults(work, [typo(2, "彼わ良い。")], "誤字脱字");
    await settle();
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    expect(text).toBe("前の行。\n彼は良い。\nそれで良い。\n後の行。");

    if (!restarted) {
      await send(panel, { type: "selectCategory", category: NOTATION });
      const row = itemsOf(panel).find((item) => item.status === "applied");
      if (row) await send(panel, { type: "undo", id: row.id });
      // 起動のあいだの行は行番号しか持たないので、断るだけでよい
      expect(text).toBe("前の行。\n彼は良い。\nそれで良い。\n後の行。");
    }
    // 置き場の控えにも誤りが残っていない：起こし直せば、当てた行だけが戻る
    const reopened = await restart();
    expect(appliedIds(reopened)).toContain(id);
    await send(reopened, { type: "undoApplied", findingId: id });
    expect(text).toBe("前の行。\n彼は良い。\nそれでよい。\n後の行。");
  });

  test("同じ行の残りは、作者が上に行を足しても、起こし直したあとに当たる", async () => {
    const panel = await opened("前の行。\nよい、よい、よい\n後の行。");
    await send(panel, { type: "apply", id: itemsOf(panel)[1].id });
    text = `足した行。\n${text}`;
    let reopened = await restart();
    await send(reopened, { type: "apply", id: itemsOf(reopened).filter((item) => item.status === "pending")[1].id });
    expect(text).toBe("足した行。\n前の行。\nよい、良い、良い\n後の行。");
    reopened = await restart();
    await send(reopened, { type: "apply", id: itemsOf(reopened)[0].id });
    expect(text).toBe("足した行。\n前の行。\n良い、良い、良い\n後の行。");
  });

  test("書き換え1回につき、足す控えは1行だけ（1行に60個並んでいても）", async () => {
    const count = 60;
    const panel = await opened(`前の行。\n${Array.from({ length: count }, (_, at) => `彼は${String.fromCharCode(0x3042 + at)}よいと言った、`).join("")}\n後の行。`);
    const before = storedText().length;
    for (const item of [...itemsOf(panel)]) await send(panel, { type: "apply", id: item.id });
    expect(text).not.toContain("よい");
    const notes = storedLines().filter((line) => line.kind !== "finding" && line.kind !== "decision");
    expect(notes).toHaveLength(count);
    // 控えは行の全文を1つずつ持つだけ。指摘の数を掛けた大きさにならない
    const lineLength = text.split("\n")[1].length;
    expect(storedText().length - before).toBeLessThan(count * (lineLength + 500));
  });

  test("続けて押した2件・当てている途中に届いた検知し直しが、どの間合いで重なっても、起こし直したあとに別の語へ当たらない", async () => {
    const problems: string[] = [];
    let applied = 0;
    let refused = 0;
    const tick = async (count: number): Promise<void> => {
      for (let round = 0; round < count; round++) await new Promise((resolve) => setImmediate(resolve));
    };
    const issues = (body: string) => renameIssuesOf(FILE_PATH, "c1", body, [{ from: "よい", to: "良い", kind: "full", enabled: true }]);
    for (const ticks of [1, 2]) {
      for (let first = 0; first < 24; first += 3) {
        for (let second = 0; second < 24; second += 4) {
          const name = `間${ticks}・検知${first}・2件め${second}`;
          const panel = await opened("前の行。\nよい、よい。よいとよい\n後の行。");
          lag.ticks = ticks;
          // 検知し直しは、押す前の本文を読んで始まっている
          const found = issues(text);
          const rows = [...itemsOf(panel)];
          const pressed = [send(panel, { type: "apply", id: rows[1].id })];
          await tick(first);
          panel.showResults(work, found, NOTATION);
          await tick(second);
          const next = itemsOf(panel).find((item) => item.status === "pending" && item.original === rows[2].original && item.targetOffset === rows[2].targetOffset);
          if (next) pressed.push(send(panel, { type: "apply", id: next.id }));
          await Promise.all(pressed);
          await settle();
          await settle();
          lag.ticks = 0;
          const line = text.split("\n")[1];
          if (line.replace(/良い/gu, "よい") !== "よい、よい。よいとよい") problems.push(`${name}：形が崩れた「${line}」`);
          // 起こし直して残りを順に押す。1回に1つの語だけが替わること
          for (let round = 0; round < 4; round++) {
            const reopened = await restart();
            const before = text.split("\n")[1];
            const item = itemsOf(reopened).filter((row) => row.status === "pending")[0];
            if (!item) break;
            await send(reopened, { type: "apply", id: item.id });
            const after = text.split("\n")[1];
            if (after === before) {
              refused += 1;
              break;
            }
            applied += 1;
            if (after.replace(/良い/gu, "よい") !== "よい、よい。よいとよい") {
              problems.push(`${name}：「${before}」→「${after}」`);
              break;
            }
          }
        }
      }
    }
    expect(problems.length, problems.slice(0, 4).join(" ／ ")).toBe(0);
    // 書き換えの前の本文を読んだ検知が後から置き場に入ると、残りは断る（もう一度検知すれば当たる）
    expect(applied).toBeGreaterThan(10);
    expect(refused).toBeGreaterThan(10);
  });
});

describe("起こし直したあとの一覧と［戻す］の欄（ほかの行・古いバージョンとの混ざり）", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const appliedRows = (panel: ProposalPanel): Array<{ finding: { id: string }; item: { line: number } }> => (panel as any).applied[0]?.rows ?? [];
  const pendingOf = (panel: ProposalPanel): ProposalViewItem[] => itemsOf(panel).filter((item) => item.status === "pending");
  const issuesOf = (body: string, to = "良い") =>
    renameIssuesOf(FILE_PATH, "c1", body, [{ from: "よい", to, kind: "full", enabled: true }]);
  async function opened(body: string): Promise<ProposalPanel> {
    files.clear();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (sessionLineEdits as any).entries.length = 0;
    text = body;
    const panel = newPanel();
    panel.showResults(work, issuesOf(text), NOTATION);
    await settle();
    return panel;
  }
  const storeName = (): string => [...files.keys()].find((name) => name.endsWith("findings.jsonl"))!;
  const addLine = (line: object): void => {
    files.set(storeName(), new TextEncoder().encode(`${storedText()}${JSON.stringify(line)}\n`));
  };
  /** 1.17.2 の［戻す］［適用］：本文を替えて、判断の行だけを足す（書き換えの控えは書かない） */
  async function byOldVersion(status: "pending" | "accepted", id: string, body: string): Promise<void> {
    // 時刻がミリ秒までなので、前の行より後にする
    await new Promise((resolve) => setTimeout(resolve, 2));
    text = body;
    addLine({ kind: "decision", findingId: id, time: new Date().toISOString(), status, note: status === "pending" ? "適用を戻した" : "" });
  }

  test("当てて検知し直し、起こし直しても、［戻す］は作者がもとから書いていた「良い」を戻さない", async () => {
    const panel = await opened("よい朝だ。\n彼は良い人だ。\n夜はよい。\n犬も良い。\n");
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    expect(text).toBe("良い朝だ。\n彼は良い人だ。\n夜はよい。\n犬も良い。\n");
    const id = await lastAccepted([]);
    panel.showResults(work, issuesOf(text), NOTATION);
    await settle();
    const reopened = await restart();
    expect(appliedRows(reopened).map((row) => row.item.line)).toEqual([1]);
    await send(reopened, { type: "undoApplied", findingId: id });
    expect(text).toBe("よい朝だ。\n彼は良い人だ。\n夜はよい。\n犬も良い。\n");
  });

  test.each([
    ["1つだけの語", "前の行。\n\nよい朝だ。\n後の行。\n", "前の行。\n\n良い朝だ。\n後の行。\n", 1],
    ["1行に2つ", "前の行。\n\nよい、よい朝だ。\n後の行。\n", "前の行。\n\n良い、よい朝だ。\n後の行。\n", 2],
  ])("1.17.2 で戻したあとに開くと、その行に並んで、また当てられる（%s）", async (_name, body, after, count) => {
    const panel = await opened(body);
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    expect(text).toBe(after);
    await byOldVersion("pending", await lastAccepted([]), body);
    let reopened = await restart();
    expect(itemsOf(reopened).map((item) => item.line)).toEqual(Array(count).fill(3));
    const first = itemsOf(reopened).find((item) => item.original !== "、よい朝" && !item.lineChanged)!;
    await send(reopened, { type: "apply", id: first.id });
    expect(text).toBe(after);
    if (count === 1) return;
    reopened = await restart();
    await send(reopened, { type: "apply", id: pendingOf(reopened)[0].id });
    expect(text).toBe("前の行。\n\n良い、良い朝だ。\n後の行。\n");
  });

  test("「採った」の行だけが欠けても、空の行には並ばない", async () => {
    const panel = await opened("前の行。\n\nよい朝だ。\n後の行。");
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    files.set(storeName(), new TextEncoder().encode(storedText().split("\n").filter((line) => !line.includes('"decision"')).join("\n")));
    expect(itemsOf(await restart())).toEqual([]);
  });

  test("新しいほうで当てて戻し、1.17.2 で当て直しても、［戻す］の欄に出て、その語が戻る", async () => {
    const panel = await opened("前の行。\nよい朝だ。\n後の行。");
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    const id = await lastAccepted([]);
    await send(panel, { type: "undo", id: itemsOf(panel)[0].id });
    await byOldVersion("accepted", id, "前の行。\n良い朝だ。\n後の行。");
    const reopened = await restart();
    expect(appliedRows(reopened).map((row) => row.item.line)).toEqual([2]);
    await send(reopened, { type: "undoApplied", findingId: id });
    expect(text).toBe("前の行。\nよい朝だ。\n後の行。");
  });

  /*
    表記ゆれの指摘は、どの行でも番号が同じ（`findingId`）。古いバージョンが当てたのが、新しいほうで当てて
    戻した行とは別の行のこともある。作者がもとから書いていた同じ文の行・手で打った字を戻さない
  */
  test.each([
    ["作者がもとから書いた同じ文が離れた行にある", "前の行。\nよい朝だ。\nよい夜だ。\n後の行。\n良い朝だ。\n", 2, 3, undefined],
    ["上の行に作者が同じ字を手で打った", "前の行。\nよい朝だ。\nよい夜だ。\n", 2, 3, "良い朝だ。"],
    ["同じ文の2行で、上の行に作者が同じ字を手で打った", "前の行。\n「よい？」\n彼は笑った。\n「よい？」\n後の行。\n", 2, 4, "「良い？」"],
  ])(
    "新しいほうで当てて戻し、1.17.2 が同じ番号の別の行へ当てても、［戻す］は作者の行を戻さない（%s）",
    async (_name, body, first, other, typed) => {
      const panel = await opened(body);
      const row = itemsOf(panel).find((item) => item.line === first)!;
      await send(panel, { type: "apply", id: row.id });
      const id = await lastAccepted([]);
      await send(panel, { type: "undo", id: row.id });
      expect(text).toBe(body);
      const lines = body.split("\n");
      lines[other - 1] = lines[other - 1].replace("よい", "良い");
      await byOldVersion("accepted", id, lines.join("\n"));
      if (typed !== undefined) lines[first - 1] = typed;
      text = lines.join("\n");
      const before = text;
      const reopened = await restart();
      // 新しいほうが当てて戻したあとの「採った」は、どの行のものか分からないので、欄に出さない（断る）
      expect(appliedRows(reopened)).toEqual([]);
      expect(text).toBe(before);
    }
  );

  test("番号を共有する2行で、新しいほうで当てて戻し、1.17.2 が同じ行へ当て直したときも、欄に出さない（上と見分けられない）", async () => {
    const body = "前の行。\nよい朝だ。\nよい夜だ。\n後の行。\n";
    const panel = await opened(body);
    const row = itemsOf(panel).find((item) => item.line === 2)!;
    await send(panel, { type: "apply", id: row.id });
    const id = await lastAccepted([]);
    await send(panel, { type: "undo", id: row.id });
    await byOldVersion("accepted", id, "前の行。\n良い朝だ。\nよい夜だ。\n後の行。\n");
    expect(appliedRows(await restart())).toEqual([]);
  });

  test("新しいほうは同じ行の別の語を当てただけで、1.17.2 が当てたものは、同じ番号の記録がほかの行にあっても、今までどおり欄に出て戻る", async () => {
    files.clear();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (sessionLineEdits as any).entries.length = 0;
    text = "前の行。\nよい朝だ。\nよい夜わ。\n後の行。\n";
    const rules = [
      { from: "よい", to: "良い", kind: "full" as const, enabled: true },
      { from: "わ", to: "は", kind: "full" as const, enabled: true },
    ];
    const panel = newPanel();
    panel.showResults(work, renameIssuesOf(FILE_PATH, "c1", text, rules), NOTATION);
    await settle();
    const wa = itemsOf(panel).find((item) => item.target === "わ")!;
    await send(panel, { type: "apply", id: wa.id });
    expect(text).toBe("前の行。\nよい朝だ。\nよい夜は。\n後の行。\n");
    // 表記ゆれの番号は、どの行でも同じ
    const id = JSON.parse(storedText().split("\n").find((line) => line.includes('"kind":"finding"') && line.includes('"target":"よい"'))!).id as string;
    await byOldVersion("accepted", id, "前の行。\nよい朝だ。\n良い夜は。\n後の行。\n");
    const reopened = await restart();
    const row = appliedRows(reopened).find((candidate) => candidate.finding.id === id)!;
    expect(row.item.line).toBe(3);
    await send(reopened, { type: "undoApplied", findingId: id });
    expect(text).toBe("前の行。\nよい朝だ。\nよい夜は。\n後の行。\n");
  });

  test.each([
    ["行番号だけが合う（前後の行を作者が直した）", (lines: string[]) => lines.splice(0, 3, "前を直した。", "良い朝だ。", "中を直した。"), 2],
    ["前の行だけが合う（上に行を足し、後の行を直した）", (lines: string[]) => lines.splice(0, 3, "足した行。", "前の行。", "良い朝だ。", "中を直した。"), 3],
    ["後の行だけが合う（上に行を足し、前の行を直した）", (lines: string[]) => lines.splice(0, 3, "足した行。", "前を直した。", "良い朝だ。", "中の行。"), 3],
  ])("控えのある指摘は、当てた直後の行が本文に1つだけなら、%s ときも欄に出て戻る", async (_name, change, line) => {
    const panel = await opened("前の行。\nよい朝だ。\n中の行。\n後の行。\n");
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    const lines = text.split("\n");
    change(lines);
    text = lines.join("\n");
    const reopened = await restart();
    expect(appliedRows(reopened).map((row) => row.item.line)).toEqual([line]);
    await send(reopened, { type: "undoApplied", findingId: appliedRows(reopened)[0].finding.id });
    expect(text.split("\n")[line - 1]).toBe("よい朝だ。");
  });

  test.each([
    ["書き換えた", (lines: string[]) => lines.splice(1, 1, "朝になった。"), 5],
    ["消した", (lines: string[]) => lines.splice(1, 1), 4],
  ])("新しいほうで当てた行を作者が%s。離れた行に同じ文があっても、［戻す］はそちらを戻さない", async (_name, change, far) => {
    const panel = await opened("前の行。\nよい朝だ。\n中の行。\n後の行。\n良い朝だ。\n");
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    expect(text).toBe("前の行。\n良い朝だ。\n中の行。\n後の行。\n良い朝だ。\n");
    const lines = text.split("\n");
    change(lines);
    text = lines.join("\n");
    const before = text;
    const reopened = await restart();
    expect(appliedRows(reopened).map((row) => row.item.line)).not.toContain(far);
    expect(appliedRows(reopened)).toEqual([]);
    expect(text).toBe(before);
  });

  const TWINS = "前の行。\n「よい？」\n彼は笑った。\n「よい？」\n後の行。";
  test.each([
    ["4行目→2行目", [1, 0], 2],
    ["2行目→4行目", [0, 1], 4],
    ["4行目だけ", [1], 4],
    ["2行目だけ", [0], 2],
  ])("同じ短い文が2行あっても、［戻す］の欄に出て、当てた行が戻る（%s）", async (_name, order, line) => {
    const panel = await opened(TWINS);
    const rows = [...itemsOf(panel)];
    expect(rows.map((row) => row.line)).toEqual([2, 4]);
    for (const at of order) await send(panel, { type: "apply", id: rows[at].id });
    const before = text.split("\n");
    let reopened = await restart();
    expect(appliedRows(reopened).map((row) => row.item.line)).toEqual([line]);
    await send(reopened, { type: "undoApplied", findingId: appliedRows(reopened)[0].finding.id });
    expect(text.split("\n")).toEqual(before.map((content, index) => (index === line - 1 ? "「よい？」" : content)));
    // 戻したあとも、その行に並んで、また当てられる
    reopened = await restart();
    expect(pendingOf(reopened).map((item) => item.line)).toEqual([line]);
    await send(reopened, { type: "apply", id: pendingOf(reopened)[0].id });
    expect(text.split("\n")).toEqual(before);
  });

  test("同じ語に2つの案があって片方を当てたら、もう直す語の無い片方は、起こし直すと並ばない", async () => {
    const panel = await opened("前の行。\nよい朝だ。\n後の行。");
    panel.showResults(work, [{ filePath: FILE_PATH, chunkHash: "c2", line: 2, original: "よい朝だ。", target: "よい", suggestion: "いい", reason: "好み", confidence: "high" }], "誤字脱字");
    await settle();
    await send(panel, { type: "selectCategory", category: NOTATION });
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    expect(text).toBe("前の行。\n良い朝だ。\n後の行。");
    expect(itemsOf(await restart())).toEqual([]);
  });

  test("片方の案で直す語が無くなったら、もう片方の案は、同じ字を含む別の行へ移らない", async () => {
    const panel = await opened("　よいと\n\n　よいと夜。");
    panel.showResults(work, [{ filePath: FILE_PATH, chunkHash: "c2", line: 1, original: "　よいと", target: "よい", suggestion: "いい", reason: "好み", confidence: "high" }], "誤字脱字");
    await settle();
    await send(panel, { type: "selectCategory", category: NOTATION });
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    expect(text).toBe("　良いと\n\n　よいと夜。");
    const reopened = await restart();
    await send(reopened, { type: "selectCategory", category: "誤字脱字" });
    expect(itemsOf(reopened).filter((item) => item.suggestion === "いい")).toEqual([]);
  });

  test("製品が隣を直したあと、作者が同じ行の離れた所に書き足しても、残りは当たる。指す語に触れていれば断り、理由は行が書き換わったこと", async () => {
    const run = async (hand: (line: string) => string): Promise<ProposalViewItem | undefined> => {
      const panel = await opened("前の行。\n彼はよい人で、姉ががいる。\n後の行。");
      panel.showResults(work, [{ filePath: FILE_PATH, chunkHash: "c2", line: 2, original: "彼はよい人で、姉ががいる。", target: "がが", suggestion: "が", reason: "衍字", confidence: "high" }], "誤字脱字");
      await settle();
      await send(panel, { type: "selectCategory", category: NOTATION });
      await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
      const lines = text.split("\n");
      lines[1] = hand(lines[1]);
      text = lines.join("\n");
      const reopened = await restart();
      const item = pendingOf(reopened)[0];
      if (item) await send(reopened, { type: "apply", id: item.id });
      return item;
    };
    await run((line) => `${line}みんなそう言う。`);
    expect(text).toBe("前の行。\n彼は良い人で、姉がいる。みんなそう言う。\n後の行。");
    const item = await run((line) => `${line.replace("良い人で", "良い人だが")}`);
    expect(text).toContain("姉ががいる。");
    expect(item?.statusDetail ?? "").not.toContain("2つ以上");
  });

  test.each([false, true])("当てた語のすぐ隣を、あとから別の指摘で直しても、先に当てたほうを戻せる（起こし直し：%s）", async (restarted) => {
    let panel = await opened("前の行。\n彼わよい人だった。\n後の行。");
    panel.showResults(work, [{ filePath: FILE_PATH, chunkHash: "c2", line: 2, original: "彼わよい人だった。", target: "わ", suggestion: "は", reason: "助詞", confidence: "high" }], "誤字脱字");
    await settle();
    await send(panel, { type: "selectCategory", category: "誤字脱字" });
    const first = itemsOf(panel)[0];
    await send(panel, { type: "apply", id: first.id });
    const id = await lastAccepted([]);
    await send(panel, { type: "selectCategory", category: NOTATION });
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    expect(text).toBe("前の行。\n彼は良い人だった。\n後の行。");
    if (restarted) {
      panel = await restart();
      await send(panel, { type: "undoApplied", findingId: id });
    } else {
      await send(panel, { type: "selectCategory", category: "誤字脱字" });
      await send(panel, { type: "undo", id: first.id });
    }
    expect(text).toBe("前の行。\n彼わ良い人だった。\n後の行。");
  });

  test("隣の行も製品が直していても、同じ文の2行を見分けて戻せる。上に行が足されても同じ", async () => {
    const panel = await opened("前の行。\n「よい？」\n彼わ笑った。\n「よい？」\n後の行。");
    panel.showResults(work, [{ filePath: FILE_PATH, chunkHash: "c2", line: 3, original: "彼わ笑った。", target: "わ", suggestion: "は", reason: "助詞", confidence: "high" }], "誤字脱字");
    await settle();
    await send(panel, { type: "selectCategory", category: NOTATION });
    const rows = [...itemsOf(panel)];
    await send(panel, { type: "apply", id: rows[1].id });
    await send(panel, { type: "apply", id: rows[0].id });
    const id = (await new FindingStore(work).load()).find((view) => view.status === "accepted")!.id;
    await send(panel, { type: "selectCategory", category: "誤字脱字" });
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    text = `\n${text}`;
    expect(text).toBe("\n前の行。\n「良い？」\n彼は笑った。\n「良い？」\n後の行。");
    await send(await restart(), { type: "undoApplied", findingId: id });
    expect(text).toBe("\n前の行。\n「よい？」\n彼は笑った。\n「良い？」\n後の行。");
  });

  const gaga = (line: number, original: string) => ({ filePath: FILE_PATH, chunkHash: "c2", line, original, target: "がが", suggestion: "が", reason: "衍字", confidence: "high" as const });

  test("同じ文の2行に当てたあと、片方の行のほかの語を直しても、もう片方の［戻す］は効く", async () => {
    const panel = await opened("前の行。\n「よい、よい」\n彼は笑った。\n「よい、よい」\n後の行。");
    const rows = [...itemsOf(panel)];
    expect(rows.map((row) => row.line)).toEqual([2, 2, 4, 4]);
    for (const at of [0, 2, 1]) await send(panel, { type: "apply", id: rows[at].id });
    expect(text).toBe("前の行。\n「良い、良い」\n彼は笑った。\n「良い、よい」\n後の行。");
    await send(panel, { type: "undo", id: rows[2].id });
    expect(text).toBe("前の行。\n「良い、良い」\n彼は笑った。\n「よい、よい」\n後の行。");
  });

  test("作者が当てた行と同じ文を上に書き足したら、同じ起動の［戻す］は、足した行を戻さずに断る", async () => {
    const panel = await opened("前の行。\nそれでよい。\n後の行。");
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    text = "前の行。\nそれで良い。\nそれで良い。\n後の行。";
    await send(panel, { type: "undo", id: itemsOf(panel)[0].id });
    expect(text).toBe("前の行。\nそれで良い。\nそれで良い。\n後の行。");
    expect(itemsOf(panel)[0].statusDetail).toContain("同じ文の行がほかにもあり");
  });

  test("起こし直した一覧で、間を置いて押しても、書き足された別の所には当てない", async () => {
    const panel = await opened("前の行。\n彼はよい人で、姉ががいる。\n後の行。");
    panel.showResults(work, [gaga(2, "彼はよい人で、姉ががいる。")], "誤字脱字");
    await settle();
    await send(panel, { type: "selectCategory", category: NOTATION });
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    const reopened = await restart();
    // 一覧を読んだあとに、同じ文を前へ書き足した
    text = "前の行。\n彼は良い人で、姉ががいる。彼は良い人で、姉ががいる。\n後の行。";
    const before = text;
    await send(reopened, { type: "apply", id: pendingOf(reopened)[0].id });
    expect(text).toBe(before);
  });

  test("起こし直した一覧で、同じ行の残りを両どなりから続けて当てても、間の1件が当たる", async () => {
    const panel = await opened("前の行。\nよい朝。姉ががいる。兄ががいる。母ががいる。\n後の行。");
    panel.showResults(work, ["姉", "兄", "母"].map((who) => gaga(2, `${who}ががいる。`)), "誤字脱字");
    await settle();
    await send(panel, { type: "selectCategory", category: NOTATION });
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    const reopened = await restart();
    for (const who of ["姉", "母", "兄"]) {
      await send(reopened, { type: "apply", id: itemsOf(reopened).find((item) => item.original.startsWith(who))!.id });
    }
    expect(text).toBe("前の行。\n良い朝。姉がいる。兄がいる。母がいる。\n後の行。");
  });

  test("「当てたもの」の欄を開いたまま同じ行の残りを当てても、欄の［戻す］は押した語を戻す", async () => {
    const panel = await opened("前の行。\nよい、よい、よい\n後の行。");
    await send(panel, { type: "apply", id: itemsOf(panel)[1].id });
    const id = await lastAccepted([]);
    const reopened = await restart();
    for (const item of pendingOf(reopened)) await send(reopened, { type: "apply", id: item.id });
    expect(text.split("\n")[1]).toBe("良い、良い、良い");
    await send(reopened, { type: "undoApplied", findingId: id });
    expect(text.split("\n")[1]).toBe("良い、よい、良い");
  });

  test("重なって写せなかった指摘は、起こし直しても並び、押すと「重なる」と断る", async () => {
    const panel = await opened("前の行。\nよい朝と、よい夜。\n後の行。");
    panel.showResults(work, [{ ...gaga(2, "よい朝と、よい夜。"), target: "よい朝", suggestion: "晴れの朝" }], "誤字脱字");
    await settle();
    await send(panel, { type: "selectCategory", category: NOTATION });
    await send(panel, { type: "apply", id: itemsOf(panel)[0].id });
    let reopened = await restart();
    await send(reopened, { type: "selectCategory", category: "誤字脱字" });
    // 直す語「よい朝」は行に無いので外れる
    expect(itemsOf(reopened).filter((item) => item.suggestion === "晴れの朝")).toEqual([]);
    const second = await opened("前の行。\nよい朝と、よい朝だ。\n後の行。");
    second.showResults(work, [{ ...gaga(2, "よい朝と、"), target: "よい朝", suggestion: "晴れの朝" }], "誤字脱字");
    await settle();
    await send(second, { type: "selectCategory", category: NOTATION });
    await send(second, { type: "apply", id: itemsOf(second)[0].id });
    const before = text;
    reopened = await restart();
    await send(reopened, { type: "selectCategory", category: "誤字脱字" });
    const item = itemsOf(reopened).find((row) => row.suggestion === "晴れの朝")!;
    await send(reopened, { type: "apply", id: item.id });
    expect(text).toBe(before);
    expect(item.statusDetail).toContain("重なる");
  });
});
