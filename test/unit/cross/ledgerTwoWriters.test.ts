import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createAbilityStore } from "../../../src/core/abilityStore";
import { setOneStepReplaceForTests } from "../../../src/core/atomicWrite";
import { EditHistory } from "../../../src/core/editHistory";
import { FileLockStore } from "../../../src/core/fileLockStore";
import { ProposalStore } from "../../../src/core/proposalStore";
import { ProposerLoginStore } from "../../../src/core/proposerLogins";
import { appendAiActionLog } from "../../../src/core/typoIssueHistory";
import { FindingStore } from "../../../src/features/findingStore";
import { appendVerdict } from "../../../src/features/verdictStore";
import { emptyAbility } from "../../../src/models/ability";
import type { WorkEntry } from "../../../src/models/types";
import { workspace } from "../support/vscodeStub";
import { useRealFilesAndScreen } from "../support/twoMachines";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 1行1件の台帳と設定資料を、**別の窓や外部のAI（MCP）が同時に書いても、どちらの行も残る**（設計書5.6）。
 *
 * 順番待ち（`core/ledgerQueue.ts`）は1つの窓の中だけに効く。全文を読んで書き戻す形だと、読んでから書くまでの
 * 間に別の窓が足した行が消えていた。**本物のディスク**で、読みと書きの間へもう片方の行を差し込んで見る
 */

let folder = "";
let work: WorkEntry;
const at = (relative: string): string => nodePath.join(folder, relative);
const linesOf = (relative: string): string[] => (fs.existsSync(at(relative)) ? fs.readFileSync(at(relative), "utf8").split("\n").filter((line) => line !== "") : []);

const screen = useRealFilesAndScreen();
beforeEach(() => {
  screen.reset();
  setOneStepReplaceForTests(undefined);
  folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-two-writers-"));
  work = { id: "w", title: "作品", folderPath: folder, registeredAt: "2026-12-01T00:00:00.000Z" };
});
afterEach(() => {
  setOneStepReplaceForTests(false);
  removeTempFolder(folder);
});

/** 製品が `relative` を読んだ・書くために動いたすぐあとに、別の窓が1行を足す。返すのは、足した行 */
function otherWindow(relative: string, line: (n: number) => string, most = 3): string[] {
  const added: string[] = [];
  const same = (file: string): boolean => nodePath.resolve(file).toLowerCase() === nodePath.resolve(at(relative)).toLowerCase();
  const read = workspace.fs.readFile as unknown as (uri: { fsPath: string }) => Promise<Uint8Array>;
  workspace.fs.readFile = (async (uri: { fsPath: string }) => {
    const answer = await read(uri).catch((error: unknown) => ({ error }));
    if (same(uri.fsPath) && added.length < most) {
      const one = line(added.length);
      fs.mkdirSync(nodePath.dirname(uri.fsPath), { recursive: true });
      fs.appendFileSync(uri.fsPath, `${one}\n`);
      added.push(one);
    }
    if ("error" in answer) throw answer.error;
    return answer;
  }) as never;
  return added;
}

const entry = (n: number) => ({ time: new Date(Date.UTC(2026, 11, 25) + n * 1_000).toISOString(), actor: "author", actorName: "作者", action: `操作${n}`, file: "第1話.txt", detail: "" });
const finding = (id: string, time = "2026-12-25T00:00:00.000Z") => ({ id, time, file: "第1話.txt", line: 1, original: "元の文", target: "元", suggestion: "本", feature: "typo", providerId: "p", model: "m", reason: "" });
const other = (n: number): string => JSON.stringify({ kind: "decision", other: n, proposalId: `よそ${n}`, findingId: `よそ${n}`, time: "2026-12-25T00:00:00.000Z", status: "dismissed", decidedBy: "", note: "", actor: "author" });

/** 台帳ごとの、置き場と「1件を足す」 */
const ledgers: Array<[string, string, (n: number) => Promise<unknown>]> = [
  ["編集履歴", ".aiwriter/history/edits.jsonl", (n) => new EditHistory(work).append(entry(n) as never)],
  ["編集履歴の取り込み", ".aiwriter/history/edits.jsonl", (n) => new EditHistory(work).mergeIncomingEditorLines(`${JSON.stringify({ ...entry(n), actor: "editor" })}\n`, "someone")],
  ["提案の採否", ".aiwriter/proposals/proposals.jsonl", (n) => new ProposalStore(work).decide([{ proposalId: `p${n}`, time: entry(n).time, decidedBy: "", status: "accepted", note: "" } as never])],
  ["提案の取り込み", ".aiwriter/proposals/proposals.jsonl", (n) => new ProposalStore(work).mergeIncoming(`${JSON.stringify({ kind: "decision", proposalId: `q${n}`, time: entry(n).time, decidedBy: "", status: "accepted", note: "" })}\n`)],
  ["校閲中の印", ".aiwriter/locks/locks.jsonl", (n) => new FileLockStore(work).acquire([`第${n}話.txt`], "編集者", "editor", "")],
  ["校閲中の印の取り込み", ".aiwriter/locks/locks.jsonl", (n) => new FileLockStore(work).mergeIncoming(`${JSON.stringify({ kind: "lock", n, file: `第${n}話.txt`, time: entry(n).time })}\n`)],
  ["提案した人の名前", ".aiwriter/proposals/editor-logins.jsonl", (n) => new ProposerLoginStore(work).remember([`p${n}`], "someone")],
  ["検知の指摘", ".aiwriter/findings.jsonl", (n) => new FindingStore(work).record([finding(`f${n}`) as never])],
  ["採否の数", ".aiwriter/history/ai-verdicts.jsonl", (n) => appendVerdict(work, { time: entry(n).time, subject: `s${n}`, providerId: "p", model: "m", feature: "typo", status: "applied" } as never)],
  ["操作のログ", ".aiwriter/logs/ai_actions.log", (n) => appendAiActionLog(work, { action: "applied", file: "第1話.txt", line: n, target: "元", suggestion: "本" } as never)],
];

describe("1行1件の台帳へ、別の窓が同時に書く", () => {
  test.each(ledgers)("%s：どちらの行も残る", async (_, relative, add) => {
    await add(1);
    // 置き場の名前が違えば、別の窓の行は1つも割り込まない。見本の書き間違いに気づけるように
    expect(linesOf(relative)).toHaveLength(1);
    const added = otherWindow(relative, other);
    await add(2);
    await add(3);
    expect(linesOf(relative)).toHaveLength(3 + added.length);
    for (const line of added) expect(linesOf(relative)).toContain(line);
  });

  test.each(ledgers)("%s：別の窓が書き続けていても、どちらの行も残る", async (_, relative, add) => {
    await add(0);
    let foreign = 0;
    let busy = true;
    const hammer = (async () => {
      while (busy) {
        fs.appendFileSync(at(relative), `${other(1_000 + foreign)}\n`);
        foreign++;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    })();
    let mine = 0;
    while (mine < 20 || foreign < 10) {
      await add(++mine);
      await new Promise((resolve) => setImmediate(resolve));
    }
    busy = false;
    await hammer;
    expect(linesOf(relative)).toHaveLength(1 + mine + foreign);
  });

  test("1回で1MBを越えて足しても、途中に別の窓の行が割り込まない", async () => {
    const relative = ".aiwriter/findings.jsonl";
    const store = new FindingStore(work);
    fs.mkdirSync(nodePath.dirname(at(relative)), { recursive: true });
    let busy = true;
    let foreign = 0;
    const hammer = (async () => {
      while (busy) {
        fs.appendFileSync(at(relative), `${other(foreign++)}\n`);
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    for (let round = 0; round < 5; round++) {
      await store.record(Array.from({ length: 40 }, (_, n) => ({ ...finding(`大${round}-${n}`), original: "長い文".repeat(5_000) }) as never));
    }
    busy = false;
    await hammer;
    const lines = linesOf(relative);
    expect(lines).toHaveLength(200 + foreign);
    for (const line of lines) expect(() => JSON.parse(line) as unknown).not.toThrow();
  }, 120_000);

  test("期限切れの指摘を片づける間に、別の窓が足した指摘は消えない", async () => {
    const store = new FindingStore(work);
    await store.record([finding("古い", "2026-01-01T00:00:00.000Z") as never, finding("新しい") as never]);
    const added = otherWindow(".aiwriter/findings.jsonl", (n) => JSON.stringify({ kind: "finding", ...finding(`よそ${n}`) }));
    await store.prune(3, new Date("2026-12-25T12:00:00.000Z"));
    const ids = linesOf(".aiwriter/findings.jsonl").map((line) => (JSON.parse(line) as { id: string }).id);
    expect(added.length).toBeGreaterThan(0);
    expect(ids).toEqual(expect.arrayContaining(["新しい", ...added.map((line) => (JSON.parse(line) as { id: string }).id)]));
    expect(ids).not.toContain("古い");
  });

  test("行の途中で切れた台帳へ足しても、足した行は読める", async () => {
    await ledgers[0][2](1);
    fs.appendFileSync(at(ledgers[0][1]), '{"切れた');
    await ledgers[0][2](2);
    expect((await new EditHistory(work).load()).map((one) => one.action)).toEqual(["操作2", "操作1"]);
  });
});

describe("設定資料をまとめて保存する途中で、別の窓が後ろの資料を書き換えた", () => {
  test("書き換えられた資料は上書きせず、止めて知らせる", async () => {
    const [first, second] = [emptyAbility("abil_001", "炎"), emptyAbility("abil_002", "氷")];
    await createAbilityStore(work).saveAll([first, second]);
    const store = createAbilityStore(work);
    const { records, errors } = await store.loadAll();
    expect(errors).toEqual([]);
    expect(records.map((one) => one.name).sort()).toEqual(["氷", "炎"]);
    const target = fs.readdirSync(at("設定/abilities")).map((name) => at(`設定/abilities/${name}`)).find((file) => file.includes("氷") || file.includes("002")) as string;
    const rewritten = fs.readFileSync(target, "utf8").replace("氷", "別の窓で直した氷");
    // 1件目を置くために動いたら、別の窓が2件目を書き換える
    const write = workspace.fs.writeFile as unknown as (uri: { fsPath: string }, bytes: Uint8Array) => Promise<void>;
    let done = false;
    workspace.fs.writeFile = (async (uri: { fsPath: string }, bytes: Uint8Array) => {
      await write(uri, bytes);
      if (!done) fs.writeFileSync(target, rewritten);
      done = true;
    }) as never;
    await expect(store.saveAll(records.map((one) => ({ ...one, description: "まとめて直した" })))).rejects.toMatchObject({ kind: "modified_externally" });
    expect(fs.readFileSync(target, "utf8")).toBe(rewritten);
  });
});
