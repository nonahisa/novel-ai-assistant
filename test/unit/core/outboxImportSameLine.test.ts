import { describe, expect, it } from "vitest";
import {
  importOutboxRecords,
  jsonLinesAddition,
  type OutboxImportIo,
  type OutboxRecord,
} from "../../../src/core/outboxImport";
import { STORED_TARGET_PLACEHOLDER } from "../../../src/models/targetOffset";
import { applyFindingToText } from "../../../src/core/findingApply";
import { locateAppliedFinding } from "../../../src/core/appliedFindings";
import { parseFindingLines } from "../../../src/models/finding";
import { resolveStoredFindings } from "../../../src/core/findingEdits";
import { decodeBytes } from "../../../src/core/textDecode";

/**
 * 出先の原稿箱の取り込みで、同じ行の指摘2件に［直す］が届いたとき（設計書6.115・6.96.5）。
 *
 * 1件目を当てると、2件目の原文（その行の一文）が本文から消える。2件目も当たること、
 * 重なる組は当てずに理由を返すこと（原稿を壊さない側）を見る。
 */

const FILE = "本文/001.txt";
const LINE = "姉ががそう言った。";
const BODY = `一行目\n${LINE}\n`;
const NOW = new Date("2026-12-08T12:00:00.000Z");
const enc = (value: string) => new TextEncoder().encode(value);

function memoryIo(files: Record<string, string>): OutboxImportIo & { files: Map<string, Uint8Array> } {
  const store = new Map<string, Uint8Array>(Object.entries(files).map(([key, value]) => [key, enc(value)]));
  return {
    files: store,
    async readText(relative) {
      const bytes = store.get(relative);
      return bytes ? new TextDecoder().decode(bytes) : undefined;
    },
    async listBodyFiles() {
      return [...store.keys()].filter((key) => key.startsWith("本文/"));
    },
    async readBytes(relative) {
      const bytes = store.get(relative);
      if (!bytes) throw Object.assign(new Error("無い"), { code: "FileNotFound" });
      return bytes;
    },
    async writeBody(relative, newText, original) {
      const current = store.get(relative);
      if (!current || decodeBytes(current).hash !== original.hash) {
        return { ok: false, changed: true, reason: "変わった" };
      }
      store.set(relative, enc(newText));
      return { ok: true };
    },
    async appendJsonLines(relative, values) {
      const existing = store.get(relative) ?? new Uint8Array();
      store.set(relative, enc(new TextDecoder().decode(existing) + jsonLinesAddition(existing, values)));
    },
  };
}

function finding(id: string, target: string, suggestion: string) {
  return {
    kind: "finding",
    id,
    time: "2026-12-08T00:00:00.000Z",
    file: FILE,
    hintLine: 2,
    original: LINE,
    target,
    suggestion,
    before: "一行目",
    after: "",
    message: "誤字",
    category: "typo",
    label: "誤字脱字",
  };
}

function work(findings: object[]) {
  return memoryIo({
    [FILE]: BODY,
    ".aiwriter/findings.jsonl": findings.map((item) => `${JSON.stringify(item)}\n`).join(""),
  });
}

const fix = (id: string, findingId: string): OutboxRecord => ({
  id,
  writer: "inbox",
  kind: "verdict",
  findingId,
  verdict: "fix",
});

const body = (io: { files: Map<string, Uint8Array> }) => new TextDecoder().decode(io.files.get(FILE));

describe("取り込みの［直す］が、同じ行に2件", () => {
  it("組5：1件目を当てたあとも、2件目が当たる", async () => {
    const io = work([finding("f_gaga", "がが", "が"), finding("f_ane", "姉", "兄")]);

    const result = await importOutboxRecords(io, {
      isOwner: () => true,
      records: [fix("v1", "f_gaga"), fix("v2", "f_ane")],
      now: NOW,
    });

    expect(result.results.map((item) => item.status)).toEqual(["imported", "imported"]);
    expect(body(io)).toBe("一行目\n兄がそう言った。\n");
  });

  it("同じ語が1行に3つ並ぶ行で、3つめだけ・上から3つとも、狙った所が替わる", async () => {
    const line = "よい、よい、よい";
    const notation = { category: "notation", label: "表記ゆれ" };
    const three = [
      { ...finding("f_1", "よい", "良い"), ...notation, original: "よい" },
      { ...finding("f_2", "よい", "良い"), ...notation, original: "、よい、" },
      { ...finding("f_3", "よい", "良い"), ...notation, original: line, target: STORED_TARGET_PLACEHOLDER, targetAt: { offset: 6, target: "よい" } },
    ];
    const run = async (ids: string[]) => {
      const io = memoryIo({
        [FILE]: `一行目\n${line}\n`,
        ".aiwriter/findings.jsonl": three.map((item) => `${JSON.stringify(item)}\n`).join(""),
      });
      const result = await importOutboxRecords(io, {
        isOwner: () => true,
        records: ids.map((id, index) => fix(`v${index}`, id)),
        now: NOW,
      });
      expect(result.results.map((item) => item.status)).toEqual(ids.map(() => "imported"));
      return body(io);
    };
    expect(await run(["f_3"])).toBe("一行目\nよい、よい、良い\n");
    expect(await run(["f_1", "f_2", "f_3"])).toBe("一行目\n良い、良い、良い\n");
  });

  it("1.17.1 までの、どの語を指すか言い切れない記録は当てず、検知し直すよう理由を返す", async () => {
    const io = memoryIo({
      [FILE]: "一行目\nよい、よい、よい\n",
      ".aiwriter/findings.jsonl": `${JSON.stringify({
        ...finding("f_old", "よい", "良い"), original: "、よい、よい", category: "notation", label: "表記ゆれ",
      })}\n`,
    });
    const result = await importOutboxRecords(io, { isOwner: () => true, records: [fix("v1", "f_old")], now: NOW });
    expect(result.results[0].status).toBe("refused");
    expect(result.results[0].reason).toContain("もう一度検知してください");
    expect(body(io)).toBe("一行目\nよい、よい、よい\n");
  });

  it("重なる組（姉→兄 のあとの 姉が→兄は）は当てず、理由を返す", async () => {
    const io = work([finding("f_ane", "姉", "兄"), finding("f_over", "姉が", "兄は")]);

    const result = await importOutboxRecords(io, {
      isOwner: () => true,
      records: [fix("v1", "f_ane"), fix("v2", "f_over")],
      now: NOW,
    });

    expect(result.results[0].status).toBe("imported");
    expect(result.results[1].status).toBe("refused");
    expect(result.results[1].reason).toContain("重なる");
    expect(body(io)).toBe("一行目\n兄ががそう言った。\n");
  });

  it("重なる指摘への「採らない」は、並んでいるものとして入れる（校正・メモパネルにも並んでいるので）", async () => {
    const io = work([finding("f_ane", "姉", "兄"), finding("f_over", "姉が", "兄は")]);

    const result = await importOutboxRecords(io, {
      isOwner: () => true,
      records: [fix("v1", "f_ane"), { ...fix("v2", "f_over"), verdict: "reject" }],
      now: NOW,
    });

    expect(result.results.map((item) => item.status)).toEqual(["imported", "imported"]);
    expect(body(io)).toBe("一行目\n兄ががそう言った。\n");
  });

  it.each([
    ["検知したときの前後の行が合う", "一行目"],
    ["検知したときの前後の行は、別の行に合う", "兄ががそう言った。"],
  ])("同じ文が別の行にできても、控えに書いた前後の行で決めて、写した行へ当てる（%s）", async (_name, before) => {
    // 3行目は、1件目を当てたあとの2行目と同じ文
    const third = "兄ががそう言った。";
    const io = memoryIo({
      [FILE]: `一行目\n${LINE}\n${third}\n`,
      ".aiwriter/findings.jsonl": [
        { ...finding("f_ane", "姉", "兄"), before: "", after: "" },
        { ...finding("f_gaga", "がが", "が"), before, after: before === "一行目" ? third : "" },
      ]
        .map((item) => `${JSON.stringify(item)}\n`)
        .join(""),
    });

    const result = await importOutboxRecords(io, {
      isOwner: () => true,
      records: [fix("v1", "f_ane"), fix("v2", "f_gaga")],
      now: NOW,
    });

    expect(result.results.map((item) => item.status)).toEqual(["imported", "imported"]);
    expect(body(io)).toBe(`一行目\n兄がそう言った。\n${third}\n`);
  });

  it("同じ行の前に同じ字ができたら（原文はまだ在る）、2件目は当てずに理由を返す", async () => {
    const sentence = "兄が来て、姉が笑った。";
    const io = memoryIo({
      [FILE]: `一行目\n${sentence}\n`,
      ".aiwriter/findings.jsonl": [
        { ...finding("f_ani", "兄", "姉"), original: sentence },
        { ...finding("f_ane", "姉", "姉さん"), original: "姉" },
      ]
        .map((item) => `${JSON.stringify(item)}\n`)
        .join(""),
    });

    const result = await importOutboxRecords(io, {
      isOwner: () => true,
      records: [fix("v1", "f_ani"), fix("v2", "f_ane")],
      now: NOW,
    });

    expect(result.results[1].status).toBe("refused");
    expect(result.results[1].reason).toContain("重なる");
    expect(body(io)).toBe("一行目\n姉が来て、姉が笑った。\n");
  });

  it("取り込みのあとに開き直したパソコンでも、同じ行の残りが当たり、［戻す］は取り込んだ所だけを戻す", async () => {
    const line = "よい。よい。";
    const notation = { category: "notation", label: "表記ゆれ", lineAtDetection: line };
    const io = memoryIo({
      [FILE]: `一行目\n${line}\n`,
      ".aiwriter/findings.jsonl": [
        { ...finding("f_1", "よい", "良い"), ...notation, original: "よい" },
        { ...finding("f_2", "よい", "良い"), ...notation, original: "。よい。" },
      ].map((item) => `${JSON.stringify(item)}\n`).join(""),
    });
    await importOutboxRecords(io, { isOwner: () => true, records: [fix("v1", "f_1")], now: NOW });
    const read = () =>
      new Map(resolveStoredFindings(parseFindingLines(new TextDecoder().decode(io.files.get(".aiwriter/findings.jsonl")))).map((view) => [view.id, view]));
    const second = read().get("f_2")!;
    expect(applyFindingToText(body(io), { ...second, line: 2 })).toMatchObject({ kind: "applied", text: "一行目\n良い。良い。\n" });
    // 作者が手で直していれば、今までどおり断る
    expect(applyFindingToText("一行目\n素敵。よい。\n", { ...second, line: 2 }).kind).toBe("originalMissing");

    await importOutboxRecords(io, { isOwner: () => true, records: [fix("v2", "f_2")], now: NOW });
    expect(body(io)).toBe("一行目\n良い。良い。\n");
    expect(locateAppliedFinding(read().get("f_1")!, body(io))).toBe(2);
    expect(locateAppliedFinding(read().get("f_1")!, "一行目\n素敵。良い。\n")).toBeUndefined();
    expect(locateAppliedFinding(read().get("f_2")!, "一行目\n素敵。良い。\n")).toBe(2);
  });

  it("当てたものには、控えを残した印（edited）が付く。済みにしたものには付かない", async () => {
    const io = work([finding("f_gaga", "がが", "が"), finding("f_ane", "姉", "兄")]);
    await importOutboxRecords(io, { isOwner: () => true, records: [fix("v1", "f_gaga"), { ...fix("v2", "f_ane"), verdict: "done" }], now: NOW });
    const lines = parseFindingLines(new TextDecoder().decode(io.files.get(".aiwriter/findings.jsonl")));
    expect(lines.flatMap((line) => (line.kind === "decision" ? [[line.findingId, line.edited]] : []))).toEqual([["f_gaga", true], ["f_ane", undefined]]);
  });

  it("写したあとに作者が指す所を直した行は、「本文が変更されている」と断る", async () => {
    const io = work([finding("f_gaga", "がが", "が"), finding("f_ane", "姉", "兄")]);
    await importOutboxRecords(io, { isOwner: () => true, records: [fix("v1", "f_ane")], now: NOW });
    io.files.set(FILE, enc("一行目\n兄ががそう言った。兄ががそう言った。\n"));
    const result = await importOutboxRecords(io, { isOwner: () => true, records: [fix("v2", "f_gaga")], now: NOW });
    expect(result.results[0]).toMatchObject({ status: "refused", reason: expect.stringContaining("本文が変更されている") });
  });
});
