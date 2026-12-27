import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import vm from "node:vm";
import { findingPanelStateOf } from "../../../src/core/findingPanelState";
import { outboxContextOf } from "../../../src/core/outboxContext";
import { buildInboxResult, inboxResultName, isPendingInboxPath, parseInboxFile } from "../../../src/core/outboxInbox";
import {
  BODY_CHANGED_REASON,
  importOutboxRecords,
  jsonLinesAddition,
  type OutboxImportIo,
} from "../../../src/core/outboxImport";
import { parseFindingLines, resolveFindings } from "../../../src/models/finding";
import { editLineOf, resolveStoredFindings } from "../../../src/core/findingEdits";
import { locateAppliedFinding } from "../../../src/core/appliedFindings";
import { STORED_TARGET_PLACEHOLDER } from "../../../src/models/targetOffset";
import { outboxPack } from "../../../src/mcp/tools/outbox";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 出先の原稿箱のページ（`media/outbox/outbox.html`）が持つ判定の写しが、
 * 拡張機能の core と**同じ見本で同じ結果になる**ことを見張る（設計書6.115「GitHub 経由」）。
 *
 * ページは GitHub から指摘の置き場と本文を読んで、未処理の指摘を自分で選ぶ
 * （パソコンが切れていても使うため）。写しがずれても原稿は壊れない——取り込みが
 * パソコンでやり直して断る——が、ずれると出先に「無い指摘」が並び、押しても断られる。
 *
 * ページの `<script>` のうち `outbox-logic:start`〜`end` の区間だけを取り出して動かす。
 */

interface PageLogic {
  DEFAULT_RETENTION_DAYS: number;
  parseFindingLines(text: string): unknown[];
  resolveFindings(lines: unknown[]): Array<Record<string, unknown>>;
  aimOf(finding: unknown): { target: string; at: number };
  panelStateOf(view: unknown, text: string | undefined, days: number, now: Date): { state: string; line: number };
  contextOf(text: string, line: number, view: unknown): unknown;
  candidateFiles(jsonl: string, days: number, now: Date): string[];
  pendingFindings(jsonl: string, texts: Record<string, string>, days: number, now: Date): Array<Record<string, unknown>>;
  sortWorksByRecent(works: Array<{ path: string; lastCommitAt: string }>): Array<{ path: string }>;
  inboxFileName(date: Date, device: string): string;
  toLfText(text: string): string;
  buildInbox(records: unknown[], meta: { sentAt: string; device: string; writer: string }): unknown;
  resultFileName(box: string): string;
  parseResultFile(text: string): Record<string, { status: string; reason: string }> | null;
  recordStage(record: unknown, doneNames: string[], results: Record<string, unknown>): { stage: string; reason: string };
}

function loadPageLogic(): PageLogic {
  const html = fs.readFileSync(nodePath.resolve("media/outbox/outbox.html"), "utf8");
  const start = html.indexOf("/* outbox-logic:start */");
  const end = html.indexOf("/* outbox-logic:end */");
  expect(start, "ページに判定の区間の印がある").toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const code = html.slice(start, end);
  // 判定は GitHub の共通の部品（github-common の区間。原稿エディターのページと同じもの）も使う
  const commonStart = html.indexOf("/* github-common:start */");
  const commonEnd = html.indexOf("/* github-common:end */");
  expect(commonStart, "ページに GitHub の共通の区間がある").toBeGreaterThan(-1);
  const common = html.slice(commonStart, commonEnd);
  // 区間は画面（document）に触らないこと。触ると試験の外でしか動かない写しになる
  expect(code).not.toMatch(/document\.|window\./);
  expect(common).not.toMatch(/document\.|window\./);
  return vm.runInNewContext(`${common}\n${code}\nOutboxLogic`, {
    Date, Map, Array, JSON, Math, Object, Number, String, isNaN, Promise, Uint8Array, TextDecoder, atob,
  }) as PageLogic;
}

const page = loadPageLogic();

/** ページの描き方の側にある `diffOf`（判定の区間の外。画面には触らない関数だけを取り出す） */
function pageDiffOf(finding: unknown): Array<{ type: string; text: string }> {
  const html = fs.readFileSync(nodePath.resolve("media/outbox/outbox.html"), "utf8");
  const cut = (head: string): string => {
    const from = html.indexOf(`\n  ${head}`);
    expect(from, head).toBeGreaterThan(-1);
    return html.slice(from, html.indexOf("\n  }\n", from) + 5);
  };
  const markup = /\n  var MARKUP = .*;/u.exec(html)?.[0] ?? "";
  expect(markup).not.toBe("");
  const code = [markup, cut("function str("), cut("function charDiff("), cut("function plainOf("), cut("function diffOf(")].join("\n");
  return vm.runInNewContext(`${code}\ndiffOf(finding)`, { OutboxLogic: page, finding, Array, Math }) as Array<{ type: string; text: string }>;
}
const NOW = new Date("2026-10-04T12:00:00.000Z");
const FILE = "本文/001.txt";

/** 状態ごとの見本（core の決まりを1つずつ踏む） */
const BODY = [
  "一行目の文。",
  "",
  "同じ文。",
  "あいだの文。",
  "同じ文。",
  "彼はゆくりと歩いた。",
  "あとの文。",
  "<0xE3>全角の　空白が　ある文。",
  "はい、はい、はい",
].join("\n");

function line(value: Record<string, unknown>): string {
  return JSON.stringify({
    kind: "finding",
    time: "2026-10-04T00:00:00.000Z",
    file: FILE,
    hintLine: 1,
    target: "",
    suggestion: "",
    before: "",
    after: "",
    message: "",
    category: "typo",
    label: "誤字脱字",
    ...value,
  });
}

/** 同じ語が並ぶ行の指摘（原文が行ぜんたい。target は断りの文で、本当の語は targetAt） */
const aimed = (id: string, original: string, targetAt: unknown) =>
  line({ id, original, target: STORED_TARGET_PLACEHOLDER, targetAt, suggestion: "うん", hintLine: 9, label: "表記ゆれ", category: "notation" });

const SAMPLES = [
  aimed("aimed", "はい、はい、はい", { offset: 6, target: "はい" }),
  // 同じ語が並ぶ行の1つめ（窓のまま、検知したときの行を持つ）
  line({ id: "withLine", original: "はい", target: "はい", suggestion: "うん", hintLine: 2, label: "表記ゆれ", category: "notation", lineAtDetection: "はい、はい、はい" }),
  // AIの指摘で、どの語か決められない（並べるが［直す］は出さない）
  line({ id: "unsure", original: "はい、はい", target: STORED_TARGET_PLACEHOLDER, targetAt: { offset: -1, target: "はい" }, suggestion: "うん", hintLine: 9 }),
  line({ id: "pending", original: "彼はゆくりと歩いた。", target: "ゆくり", suggestion: "ゆっくり", hintLine: 6 }),
  line({ id: "moved", original: "彼はゆくりと歩いた。", target: "ゆくり", suggestion: "ゆっくり", hintLine: 2, label: "推敲", category: "proofread" }),
  // 同じ文が2か所——前後の本文で絞る（後ろの「彼は…」に接するほう）
  line({ id: "dup", original: "同じ文。", hintLine: 3, after: "彼はゆくりと歩いた。" }),
  // 同じ文が2か所——手がかりが無ければ hintLine に近いほう
  line({ id: "dupNear", original: "同じ文。", hintLine: 5 }),
  line({ id: "normalized", original: "全角の空白がある文。", hintLine: 8 }),
  line({ id: "stale", original: "消えた文。", hintLine: 3 }),
  line({ id: "expired", original: "彼はゆくりと歩いた。", time: "2026-09-20T00:00:00.000Z" }),
  line({ id: "badTime", original: "あとの文。", time: "日時でない" }),
  line({ id: "future", original: "あとの文。", time: "2026-12-01T00:00:00.000Z" }),
  line({ id: "accepted", original: "彼はゆくりと歩いた。" }),
  line({ id: "dismissed", original: "あとの文。" }),
  line({ id: "undone", original: "あとの文。" }),
  line({ id: "other", original: "あとの文。", category: "other", label: "" }),
  line({ id: "legacy", original: "あとの文。", category: "deviation", label: "" }),
  line({ id: "unknownLabel", original: "あとの文。", category: "contradiction", label: "未知の分類" }),
  line({ id: "fact", original: "あとの文。", category: "contradiction", label: "矛盾（事実の照合）" }),
  line({ id: "otherFile", original: "あとの文。", file: "本文/002.txt" }),
  JSON.stringify({ kind: "decision", findingId: "accepted", time: "2026-10-04T01:00:00.000Z", status: "accepted" }),
  JSON.stringify({ kind: "decision", findingId: "dismissed", time: "2026-10-04T01:00:00.000Z", status: "dismissed" }),
  // 採ってから戻した（同じ時刻なら、あとの行が勝つ）
  JSON.stringify({ kind: "decision", findingId: "undone", time: "2026-10-04T01:00:00.000Z", status: "accepted" }),
  JSON.stringify({ kind: "decision", findingId: "undone", time: "2026-10-04T01:00:00.000Z", status: "pending" }),
  "壊れた行",
  "<<<<<<< HEAD",
].join("\n");

describe("未処理の判定（core/findingPanelState.ts の写し）", () => {
  it("同じ見本で、指摘ごとの状態と行が core と一致する", () => {
    const coreViews = resolveFindings(parseFindingLines(SAMPLES));
    const pageViews = page.resolveFindings(page.parseFindingLines(SAMPLES));
    expect(pageViews.map((view) => view.id)).toEqual(coreViews.map((view) => view.id));
    for (const days of [3, 0, 30]) {
      for (const view of coreViews) {
        const text = view.file === FILE ? BODY : undefined;
        const expected = findingPanelStateOf(view, text, days, NOW);
        const pageView = pageViews.find((candidate) => candidate.id === view.id);
        expect(page.panelStateOf(pageView, text, days, NOW), `${view.id}（${days}日）`).toEqual(expected);
      }
    }
  });

  it("見本が core の状態をひととおり踏んでいる（見本が痩せて素通りしないように）", () => {
    const states = new Set(
      resolveFindings(parseFindingLines(SAMPLES)).map(
        (view) => findingPanelStateOf(view, view.file === FILE ? BODY : undefined, 3, NOW).state
      )
    );
    expect([...states].sort()).toEqual(
      ["accepted", "dismissed", "expired", "pending", "stale", "unchecked", "unrestorable"].sort()
    );
  });

  it("本文を読む必要があるファイルは、位置の確かめが残っているものだけ", () => {
    expect(page.candidateFiles(SAMPLES, 3, NOW).sort()).toEqual([FILE, "本文/002.txt"].sort());
  });
});

describe("前後の文（core/outboxContext.ts の写し）", () => {
  const long = "長".repeat(700);
  const cases: Array<[string, string, number, Record<string, unknown>]> = [
    ["範囲の無い指摘", BODY, 6, { hintLine: 6, message: "", compared: undefined }],
    ["語尾単調の範囲（行がずれた）", ["前", "", "a。", "b。", "", "c。", "後ろ", "さらに後ろ", "末尾"].join("\n"), 3, { hintLine: 2, message: "語尾が単調です（2〜5行目）", compared: undefined }],
    ["逸脱の補足の範囲", ["一", "二", "三", "四"].join("\n"), 2, { hintLine: 2, message: "", compared: { note: "2〜3行目" } }],
    ["上限で切る", [long, long, long, long, "x"].join("\n"), 2, { hintLine: 2, message: "（2〜4行目）", compared: undefined }],
    ["前後が上限で切れる", [long, "y", long, long].join("\n"), 2, { hintLine: 2, message: "", compared: undefined }],
  ];
  for (const [name, text, at, view] of cases) {
    it(name, () => {
      expect(page.contextOf(text, at, view)).toEqual(
        outboxContextOf(text, at, view as Parameters<typeof outboxContextOf>[2])
      );
    });
  }
});

describe("並べる指摘（outbox.pack と同じ欄）", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "outbox-page-"));
    fs.mkdirSync(nodePath.join(root, "本文"));
    fs.mkdirSync(nodePath.join(root, ".aiwriter"));
  });
  afterEach(() => removeTempFolder(root));

  it("パソコンから送る道（outbox.pack）と、ページが GitHub から組む道で、同じ指摘が同じ欄で並ぶ", () => {
    const now = new Date();
    const fresh = SAMPLES.replace(/2026-10-04T00:00:00\.000Z/g, now.toISOString());
    fs.writeFileSync(nodePath.join(root, FILE), `${BODY}\n`, "utf8");
    fs.writeFileSync(nodePath.join(root, ".aiwriter", "findings.jsonl"), fresh, "utf8");

    const packed = outboxPack({ folder: root }).findings;
    const texts = { [FILE]: page.toLfText(`﻿${BODY.replace(/\n/g, "\r\n")}\r\n`) };
    const listed = page.pendingFindings(fresh, texts, 3, new Date());
    const pick = (item: Record<string, unknown>) => ({
      id: item.id,
      file: item.file,
      line: item.line,
      label: item.label,
      original: item.original,
      target: item.target,
      suggestion: item.suggestion,
      message: item.message,
      canFix: item.canFix,
      context: item.context,
      targetAt: item.targetAt,
    });
    expect(listed.map(pick)).toEqual(packed.map((item) => pick(item as unknown as Record<string, unknown>)));
    expect(listed.length).toBeGreaterThan(3);
    expect(listed.find((item) => item.id === "aimed")).toMatchObject({ targetAt: { offset: 6, target: "はい" } });
    const unsure = listed.find((item) => item.id === "unsure")!;
    expect(unsure).toMatchObject({ canFix: false });
    // 何を直す提案かは出し、どの語にも印を付けない
    expect(page.aimOf(unsure)).toEqual({ target: "はい", at: -1 });
  });

  it("位置のある指摘の行が書き換わっていたら、どちらの道も送らない・並べない", () => {
    const fresh = aimed("changed", "はい、はい、はい、はい", { offset: 6, target: "はい" }).replace(
      "2026-10-04T00:00:00.000Z",
      new Date().toISOString()
    );
    fs.writeFileSync(nodePath.join(root, FILE), `${BODY}\n`, "utf8");
    fs.writeFileSync(nodePath.join(root, ".aiwriter", "findings.jsonl"), fresh, "utf8");
    expect(outboxPack({ folder: root }).findings).toEqual([]);
    expect(page.pendingFindings(fresh, { [FILE]: BODY }, 3, new Date())).toEqual([]);

    const withLine = line({
      id: "changed2", time: new Date().toISOString(), original: "はい", target: "はい", suggestion: "うん", hintLine: 9,
      label: "表記ゆれ", category: "notation", lineAtDetection: "はい、はい、はい、はい",
    });
    fs.writeFileSync(nodePath.join(root, ".aiwriter", "findings.jsonl"), withLine, "utf8");
    expect(outboxPack({ folder: root }).findings).toEqual([]);
    expect(page.pendingFindings(withLine, { [FILE]: BODY }, 3, new Date())).toEqual([]);
  });
});

describe("直す語に付ける印", () => {
  const original = "え、はい、はい、｜灯《あかり》、はい";
  const stored = (offset: unknown) => ({ original, target: STORED_TARGET_PLACEHOLDER, targetAt: { offset, target: "はい" }, suggestion: "うん" });

  it("位置のある指摘は、その位置の語。位置が合わなければ印を付けない。無い指摘は今までどおり最初の語", () => {
    expect(page.aimOf(stored(5))).toEqual({ target: "はい", at: 5 });
    expect(page.aimOf(stored(6)).at).toBe(-1);
    expect(page.aimOf(stored("5")).at).toBe(-1);
    expect(page.aimOf({ original, target: "はい" })).toEqual({ target: "はい", at: 2 });
    // 古いページ（target を原文から探す）は、どの語にも印を付けない
    expect(original.indexOf(STORED_TARGET_PLACEHOLDER)).toBe(-1);
  });

  it("消し線と直したあとの文も、その語に付く（ルビの記法を外した字数で数える）", () => {
    const at = original.lastIndexOf("はい");
    const ops = pageDiffOf({ ...stored(at) });
    const text = (types: string[]) => ops.filter((op) => types.includes(op.type)).map((op) => op.text).join("");
    expect(text(["same", "del"])).toBe("え、はい、はい、灯、はい");
    expect(text(["same", "add"])).toBe("え、はい、はい、灯、うん");
    expect(ops[0]).toEqual({ type: "same", text: "え、はい、はい、灯、" });
  });
});

describe("取り込みの結果のファイル（断られた記録を決め直す）", () => {
  const BOX = "20261004T050102Z-tablet.json";
  const records = [
    { id: "a", writer: "u_1" },
    { id: "b", writer: "u_1" },
    { id: "c", writer: "u_1" },
  ];
  const file = buildInboxResult(
    BOX,
    records,
    [
      { id: "a", writer: "u_1", status: "imported", reason: "入れた" },
      { id: "b", writer: "u_1", status: "refused", reason: BODY_CHANGED_REASON },
      { id: "c", writer: "u_1", status: "already", reason: "入れ済み" },
      // 別の箱の記録（この箱の結果には入らない）
      { id: "z", writer: "u_1", status: "refused", reason: "別の箱" },
    ],
    new Date("2026-10-04T06:00:00.000Z")
  );

  it("拡張機能が置く結果のファイルの名前と形を、ページが読める", () => {
    expect(page.resultFileName(BOX)).toBe(`${BOX}.result.json`);
    expect(inboxResultName(BOX)).toBe(page.resultFileName(BOX));
    expect(file.results.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(page.parseResultFile(JSON.stringify(file))).toEqual({
      a: { status: "imported", reason: "入れた" },
      b: { status: "refused", reason: BODY_CHANGED_REASON },
      c: { status: "already", reason: "入れ済み" },
    });
    expect(page.parseResultFile("{壊れ")).toBeNull();
    expect(page.parseResultFile(JSON.stringify({ ...file, format: "別" }))).toBeNull();
  });

  it("記録の行き先：送っていない・取り込み待ち・取り込み済み・入らなかった（理由つき）", () => {
    const results = { [BOX]: page.parseResultFile(JSON.stringify(file)) };
    const done = [BOX, page.resultFileName(BOX)];
    const stage = (record: Record<string, unknown>, doneNames = done) =>
      page.recordStage(record, doneNames, results);
    expect(stage({ id: "a", sent: false })).toEqual({ stage: "unsent", reason: "" });
    expect(stage({ id: "a", sent: true, sentFile: BOX }, [])).toEqual({ stage: "sent", reason: "" });
    expect(stage({ id: "a", sent: true, sentFile: BOX })).toEqual({ stage: "imported", reason: "" });
    expect(stage({ id: "c", sent: true, sentFile: BOX })).toEqual({ stage: "imported", reason: "" });
    expect(stage({ id: "b", sent: true, sentFile: BOX })).toEqual({ stage: "refused", reason: BODY_CHANGED_REASON });
    // 保管庫の道（Claude Code の取り込み）で入れた印
    expect(stage({ id: "b", imported: true })).toEqual({ stage: "imported", reason: "" });
  });

  it("結果のファイルが無い古い箱は、今までどおり取り込み済み", () => {
    expect(page.recordStage({ id: "b", sent: true, sentFile: "old.json" }, ["old.json"], {})).toEqual({
      stage: "imported",
      reason: "",
    });
  });
});

describe("作品の並べ方と受け取り箱", () => {
  it("最後のコミットの新しい順。時刻の分からない作品は後ろ", () => {
    const sorted = page.sortWorksByRecent([
      { path: "古い", lastCommitAt: "2026-09-01T00:00:00Z" },
      { path: "不明", lastCommitAt: "" },
      { path: "新しい", lastCommitAt: "2026-10-04T04:13:44Z" },
      { path: "", lastCommitAt: "2026-10-01T00:00:00Z" },
    ]);
    expect(sorted.map((work) => work.path)).toEqual(["新しい", "", "古い", "不明"]);
  });

  it("受け取り箱の名前に「:」を入れない（Windows で取り出せない）。拡張機能が箱と見分けられる", () => {
    const name = page.inboxFileName(new Date("2026-10-04T05:01:02.345Z"), "tablet");
    expect(name).toBe("20261004T050102Z-tablet.json");
    expect(isPendingInboxPath(`たゆたう鉛/.aiwriter/inbox/${name}`)).toBe(true);
    expect(page.inboxFileName(new Date(0), "日本語")).toMatch(/-device\.json$/);
  });

  it("ページが組む箱を、拡張機能の parseInboxFile がそのまま読める（画面だけの欄は送らない）", () => {
    const box = page.buildInbox(
      [
        { id: "a", kind: "memo", text: "メモ", episode: FILE, baseBlobSha: "abc", work: "o/r:", sent: false, line: 3 },
        { id: "b", kind: "verdict", verdict: "reject", findingId: "f1" },
        { id: "c", kind: "edit", findingId: "f1", original: "前", text: "後" },
      ],
      { sentAt: "2026-10-04T05:00:00.000Z", device: "タブレット", writer: "u_1" }
    );
    const parsed = parseInboxFile(JSON.stringify(box));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.skipped).toBe(0);
    expect(parsed.records).toEqual([
      { id: "a", writer: "u_1", kind: "memo", text: "メモ", episode: FILE, baseBlobSha: "abc", line: 3 },
      { id: "b", writer: "u_1", kind: "verdict", verdict: "reject", findingId: "f1" },
      { id: "c", writer: "u_1", kind: "edit", findingId: "f1", original: "前", text: "後" },
    ]);
  });
});

/**
 * 下の2本（何百通りもファイルを書き読みして、ページと送る道を比べる）の時間の上限。
 * 単独で約9〜10秒（2026-12-13、デスクトップ）かかり、全件を並べて流す配布の門では
 * 既定の20秒を越えて落ちた（1.19.2 の package:vsix で2回）。比べる回数を減らすと
 * 見本が痩せる（下の「比べた回数」「並んだ件数」の下限）ので、中身はそのままに上限だけ延ばす
 */
const HEAVY_COMPARE_TIMEOUT_MS = 120_000;

describe("製品が当てた行の、残りの指摘（書き換えの控え。設計書6.8.9）", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "outbox-page-"));
    fs.mkdirSync(nodePath.join(root, "本文"));
    fs.mkdirSync(nodePath.join(root, ".aiwriter"));
  });
  afterEach(() => removeTempFolder(root));

  const STORE = ".aiwriter/findings.jsonl";
  let records = 0;
  const at = (relative: string): string => nodePath.join(root, relative);
  const readText = (relative: string): string => fs.readFileSync(at(relative), "utf8");
  /** 取り込みの［直す］（拡張機能・MCP と同じ関数）で1件当てる */
  async function fix(id: string): Promise<string> {
    const io: OutboxImportIo = {
      readText: async (relative) => (fs.existsSync(at(relative)) ? readText(relative) : undefined),
      listBodyFiles: async () => [FILE],
      readBytes: async (relative) => fs.readFileSync(at(relative)),
      writeBody: async (relative, text) => {
        fs.writeFileSync(at(relative), text, "utf8");
        return { ok: true };
      },
      appendJsonLines: async (relative, values) => {
        if (values.length === 0) return;
        fs.mkdirSync(nodePath.dirname(at(relative)), { recursive: true });
        const existing = fs.existsSync(at(relative)) ? fs.readFileSync(at(relative)) : new Uint8Array();
        fs.appendFileSync(at(relative), jsonLinesAddition(existing, values), "utf8");
      },
    };
    const record = { id: `r${(records += 1)}`, writer: "w", kind: "verdict" as const, findingId: id, verdict: "fix" as const };
    const { results } = await importOutboxRecords(io, { isOwner: () => true, records: [record] });
    return results[0].status;
  }
  /** 並んだ1件の「何行目の・何字目の語か」。塗る所を決められないものは -1 */
  const placeOf = (item: Record<string, unknown>) => {
    const lineText = readText(FILE).split("\n")[(item.line as number) - 1];
    const aim = page.aimOf(item);
    return { id: item.id, line: item.line, canFix: item.canFix, at: aim.at < 0 ? -1 : lineText.indexOf(item.original as string) + aim.at };
  };
  const both = () => ({
    page: page.pendingFindings(readText(STORE), { [FILE]: readText(FILE) }, 3, new Date()).map(placeOf),
    pack: outboxPack({ folder: root }).findings.map((item) => placeOf(item as unknown as Record<string, unknown>)),
  });

  /** 語が並ぶ行を作り、検知と同じ形（1つめは窓と行、2つめからは行ぜんたいと位置）の指摘を置く */
  function seedLine(words: number, between: string, from: string, to: string): string[] {
    const lineText = `彼は${Array(words).fill(from).join(between)}夜だ。`;
    fs.writeFileSync(at(FILE), `前の行。\n${lineText}\n後の行。\n`, "utf8");
    const time = new Date(Date.now() - 1000).toISOString();
    const common = { time, suggestion: to, hintLine: 2, before: "前の行。", after: "後の行。", label: "表記ゆれ", category: "notation" };
    const ids = Array.from({ length: words }, (_, index) => `w${index}`);
    const rows = ids.map((id, index) => {
      const offset = 2 + index * (from.length + between.length);
      return index === 0
        ? line({ ...common, id, original: from, target: from, ...(words > 1 ? { lineAtDetection: lineText } : {}) })
        : line({ ...common, id, original: lineText, target: STORED_TARGET_PLACEHOLDER, targetAt: { offset, target: from } });
    });
    fs.writeFileSync(at(STORE), `${rows.join("\n")}\n`, "utf8");
    return ids;
  }

  it("1つ当てても、残りはページに並ぶ。パソコンから送る道と、行も直す語の位置も揃う", async () => {
    const problems: string[] = [];
    let compared = 0;
    for (const [from, to] of [["よい", "良い"], ["アリア", "アリアスタ"], ["アリアスタ", "ミナ"], ["…", "……"]]) {
      for (const between of ["、", "。", "と言い、"]) {
        for (const order of [[0], [1], [2], [0, 1], [2, 0], [1, 2]]) {
          seedLine(3, between, from, to);
          const now = [from, from, from];
          for (const [step, index] of order.entries()) {
            const name = `${from}→${to}「${between}」${order} ${step + 1}手め`;
            if ((await fix(`w${index}`)) !== "imported") problems.push(`${name}：当たらない`);
            now[index] = to;
            // 作者が上に行を足しても、行は文で見分ける
            if (step === 0 && index === 1) fs.writeFileSync(at(FILE), `足した行。\n${readText(FILE)}`, "utf8");
            const lineNumber = readText(FILE).split("\n").findIndex((text) => text.startsWith("彼は")) + 1;
            const expected = now.flatMap((word, place) =>
              word === from
                ? [{ id: `w${place}`, line: lineNumber, canFix: true, at: 2 + now.slice(0, place).join("").length + place * between.length }]
                : []
            );
            const seen = both();
            compared += 1;
            const sorted = (list: ReturnType<typeof placeOf>[]) => [...list].sort((a, b) => String(a.id).localeCompare(String(b.id)));
            if (JSON.stringify(sorted(seen.page)) !== JSON.stringify(expected)) problems.push(`${name}：ページ ${JSON.stringify(seen.page)} 期待 ${JSON.stringify(expected)}`);
            if (JSON.stringify(sorted(seen.pack)) !== JSON.stringify(expected)) problems.push(`${name}：送る道 ${JSON.stringify(seen.pack)}`);
          }
        }
      }
    }
    expect(problems.length, `${compared}回比べて：${problems.slice(0, 4).join(" ／ ")}`).toBe(0);
    expect(compared).toBeGreaterThan(100);
  }, HEAVY_COMPARE_TIMEOUT_MS);

  it("当てる・戻す・提案・行の足し・手直し・同じ文の行を混ぜても、パソコンから送る道と同じものが並ぶ", async () => {
    let seed = 7;
    const random = (): number => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
    const problems: string[] = [];
    let compared = 0;
    let listed = 0;
    let undecided = 0;
    for (let round = 0; round < 250; round++) {
      const trace: string[] = [];
      seed = round * 7919 + 13;
      random();
      const ids = seedLine(pick([1, 2, 3, 4]), pick(["、", "。", "と言い、"]), ...pick([["よい", "良い"], ["アリア", "アリアスタ"], ["姉が", "兄は"]] as Array<[string, string]>));
      const body = readText(FILE).split("\n");
      // 窓の形（行ぜんたいを持たない）の指摘と、重なる指摘を足す。ときどき、同じ文の行をもう1つ置く
      const common = { time: new Date(Date.now() - 1000).toISOString(), hintLine: 2, before: body[0], after: body[2] };
      fs.appendFileSync(
        at(STORE),
        [
          line({ ...common, id: "tail", original: body[1], target: "夜だ", suggestion: "夜です" }),
          line({ ...common, id: "wide", original: body[1], target: "彼は", suggestion: "彼が" }),
        ].join("\n") + "\n",
        "utf8"
      );
      if (random() < 0.3) fs.writeFileSync(at(FILE), [...body.slice(0, 3), body[1], pick(["前の行。", "別の行。"]), ""].join("\n"), "utf8");
      const all = [...ids, "tail", "wide"];
      for (let step = 0; step < 6; step++) {
        const views = new Map(resolveStoredFindings(parseFindingLines(readText(STORE))).map((view) => [view.id, view]));
        const lines = readText(FILE).split("\n");
        const what = random();
        const id = pick(all);
        if (what < 0.5) {
          trace.push(`${id}を当てる ${await fix(id)}`);
        } else if (what < 0.7) {
          const view = views.get(id)!;
          const row = view.status === "accepted" && view.applied ? locateAppliedFinding(view, readText(FILE)) : undefined;
          if (row === undefined || lines[row - 1] !== view.applied!.line) continue;
          write(row, { at: view.applied!.at, removed: view.suggestion, inserted: view.target }, { id, act: "undone" });
          trace.push(`${id}を戻す`);
        } else if (what < 0.8) {
          const row = lines.findIndex((text) => text.includes("は")) + 1;
          if (row === 0) continue;
          const place = lines[row - 1].indexOf("は");
          write(row, { at: place, removed: "は", inserted: pick(["も", "はは"]) });
          trace.push("提案を採る");
        } else if (what < 0.92) {
          fs.writeFileSync(at(FILE), [...lines.slice(0, 1), pick(["足した行。", "", lines[1]]), ...lines.slice(1)].join("\n"), "utf8");
          trace.push("行を足す");
        } else {
          lines[1] += "え。";
          fs.writeFileSync(at(FILE), lines.join("\n"), "utf8");
          trace.push("手で直す");
        }
        const seen = both();
        compared += 1;
        listed += seen.page.length;
        undecided += seen.page.filter((item) => item.at === -1).length;
        const key = (list: ReturnType<typeof placeOf>[]) => JSON.stringify(list.map((item) => JSON.stringify(item)).sort());
        if (key(seen.page) !== key(seen.pack)) problems.push(`${round}：${trace.join("・")}「${readText(FILE)}」ページ ${key(seen.page)} 送る道 ${key(seen.pack)}`);
      }
    }
    expect(problems.length, `${compared}回比べて：\n${problems.slice(0, 3).join("\n")}`).toBe(0);
    // 見本が痩せて素通りしないように
    expect(listed).toBeGreaterThan(1000);
    expect(undecided).toBeGreaterThan(50);
  }, HEAVY_COMPARE_TIMEOUT_MS);

  it("壊れた控え（位置に語が無い・位置が数でない・空の行）でも落ちず、パソコンから送る道と同じものが並ぶ", () => {
    const time = new Date().toISOString();
    const base = { time: new Date(Date.now() - 1000).toISOString(), hintLine: 2, before: "前の行。", after: "後の行。", target: "よい", suggestion: "良い" };
    for (const targets of [{ a: 0 }, { a: "x" }, { a: -1 }, { a: 99 }, { a: 2 }]) {
      for (const [body, after] of [["彼はよい朝だ。", "彼はよい夜だ。"], ["彼はよい朝だ。", "彼は夜だ。"]]) {
        fs.writeFileSync(at(FILE), `前の行。\n${after}\n\n後の行。\n`, "utf8");
        const common = { kind: "edit", time, file: FILE, line: 2, after, targets };
        const edit = after === "彼は夜だ。" ? { ...common, at: 2, removed: "よい朝", inserted: "夜" } : { ...common, at: 4, removed: "朝", inserted: "夜" };
        const rows = [line({ ...base, id: "a", original: "よい朝だ。" }), line({ ...base, id: "b", original: "よい", lineAtDetection: "" }), line({ ...base, id: "c", original: "よい", lineAtDetection: body }), JSON.stringify(edit)];
        fs.writeFileSync(at(STORE), `${rows.join("\n")}\n`, "utf8");
        const seen = both();
        expect(seen.page, JSON.stringify([targets, after])).toEqual(seen.pack);
      }
    }
  });

  it("控えの決まりを1つずつ：ページと、パソコンから送る道が、同じ語を指す", () => {
    const L0 = "よい、よい、よい";
    const stamp = (second: number): string => new Date(Date.now() - 100_000 + second * 1000).toISOString();
    const found = (id: string, over: object = {}): string =>
      line({ id, time: stamp(0), hintLine: 2, original: L0, target: "よい", suggestion: "良い", before: "前の行。", after: "後の行。", label: "表記ゆれ", category: "notation", ...over });
    const whole = (id: string, index: number, over: object = {}): string =>
      found(id, { target: STORED_TARGET_PLACEHOLDER, targetAt: { offset: index * 3, target: "よい" }, ...over });
    const edit = (second: number, after: string, place: number, over: object = {}): string =>
      JSON.stringify({ kind: "edit", time: stamp(second), file: FILE, line: 2, at: place, removed: "よい", inserted: "良い", after, ...over });
    const undone = (id: string, second: number): string => JSON.stringify({ kind: "decision", findingId: id, time: stamp(second), status: "pending", note: "適用を戻した" });
    const by = (id: string, act = "applied"): object => ({ by: { id, act } });
    const page1 = (middle: string): string => `前の行。\n${middle}\n後の行。`;
    const A1 = "良い、よい、よい";
    const twinText = `前の行。\n${A1}\n後の行。\n${L0}\n末。`;
    const cases: Array<[string, string, string[], Array<[string, number, number]>]> = [
      ["同じ文の行の書き換えは、書いてなければ乗らない。離れた所の同じ文の行へも移らない", twinText, [whole("b", 2), edit(10, A1, 0, { twin: true })], []],
      ["書いてあれば乗る", twinText, [whole("b", 2), edit(10, A1, 0, { twin: true, targets: { b: 6 } })], [["b", 2, 6]]],
      ["置き場の順でなく、時刻の順にたどる", page1("良い、良い、よい"), [whole("b", 2), edit(20, "良い、良い、よい", 3), edit(10, A1, 0)], [["b", 2, 6]]],
      ["検知より前の書き換えは重ねない", page1(A1), [edit(10, A1, 0), found("b", { time: stamp(20), original: A1, target: STORED_TARGET_PLACEHOLDER, targetAt: { offset: 6, target: "よい" } })], [["b", 2, 6]]],
      ["検知より前の書き換えを重ねると、前の行を指してしまう形", page1(L0), [edit(10, A1, 0), whole("b", 2, { time: stamp(20) })], [["b", 2, 6]]],
      ["書いた側の見ていた位置と食い違う", page1(A1), [whole("b", 2), edit(10, A1, 0, { targets: { b: 3 } })], [["b", 2, -1]]],
      ["位置が -1", page1(A1), [whole("b", 2), edit(10, A1, 0, { targets: { b: -1 } })], [["b", 2, -1]]],
      ["古いバージョンで戻した", page1(L0), [whole("a", 0), edit(10, A1, 0, by("a")), undone("a", 20)], [["a", 2, 0]]],
      ["隣に当ててから、古いバージョンで戻した", page1("良い、よい、よい"), [whole("a", 1), edit(10, "よい、良い、よい", 3, by("a")), edit(20, "良い、良い、よい", 0), undone("a", 30)], [["a", 2, 3]]],
      ["当てた語に重なる書き換えには乗らない", page1("よい、よい、よい"), [whole("a", 0), edit(10, A1, 0, by("a")), edit(20, "悪い、よい、よい", 0, { removed: "良い", inserted: "悪い" }), undone("a", 30)], [["a", 2, 0]]],
      ["番号は合うのに字が違う", page1("夜、よい、よい"), [whole("b", 2), edit(10, "夜、よい、よい", 0, { ...by("b"), inserted: "夜" })], [["b", 2, -1]]],
      ["重なったが、元の形に戻った", page1(L0), [whole("a", 0), edit(10, A1, 0), edit(20, L0, 0, { removed: "良い", inserted: "よい" })], [["a", 2, 0]]],
      ["重なったまま", page1(A1), [whole("a", 0), edit(10, A1, 0)], [["a", 2, -1]]],
      ["前後の行を控えに書いてある（番号を共有する別の行の記録が後）", `前の行。\n${A1}\n後の行。\n${A1}\n末。`, [whole("b", 2), whole("b", 2, { hintLine: 4, before: "後の行。", after: "末。" }), edit(10, A1, 0, { targets: { b: 6 }, beside: { before: "前の行。", after: "後の行。" } })], [["b", 2, 6]]],
      ["別の行の記録しか無ければ、その前後の行では決めない", `前の行。\n${L0}\n後の行。\n${L0}\n末。`, [whole("b", 2, { hintLine: 8, before: "外。", after: "外。" }), whole("b", 2, { hintLine: 4, before: "後の行。", after: "末。" }), edit(10, "よい、よい、良い", 6, by("b")), edit(20, L0, 6, { ...by("b", "undone"), removed: "良い", inserted: "よい" })], [["b", 2, -1]]],
      ["行を持たない指摘：前に同じ字ができた", page1("よい朝と、よい朝。"), [found("c", { original: "よい朝。" }), edit(10, "よい朝。と、よい朝。", 0, { removed: "夜", inserted: "よい朝。", targets: { c: 3 } })], []],
      ["行を持たない指摘：前に同じ字ができた（本文も同じ）", page1("よい朝。と、よい朝。"), [found("c", { original: "よい朝。" }), edit(10, "よい朝。と、よい朝。", 0, { removed: "夜", inserted: "よい朝。", targets: { c: 3 } })], [["c", 2, -1]]],
      ["行を持たない指摘：窓の端をまたぐ", page1("前はよい夜。よい"), [found("c", { original: "よい朝。" }), edit(10, "前はよい夜。よい", 4, { removed: "朝。と", inserted: "夜。", targets: { c: 2 } })], [["c", 2, -1]]],
    ];
    for (const [name, body, rows, expected] of cases) {
      fs.writeFileSync(at(FILE), body, "utf8");
      fs.writeFileSync(at(STORE), `${rows.join("\n")}\n`, "utf8");
      const seen = both();
      const places = (list: ReturnType<typeof placeOf>[]) => list.map((item) => [item.id, item.line, item.at]);
      expect([name, places(seen.page)]).toEqual([name, expected]);
      expect([name, seen.pack]).toEqual([name, seen.page]);
    }
    // 読めなかった行の欄（空文字）は、空の行と同じと見ない
    fs.writeFileSync(at(FILE), "前の行。\n\n後の行。", "utf8");
    fs.writeFileSync(at(STORE), `${found("d", { original: "よい", lineAtDetection: 3 })}\n`, "utf8");
    expect(both()).toEqual({ page: [], pack: [] });
  });

  /** 製品が1行を書き換えたのと同じ跡を残す（本文と、書き換えの控え） */
  function write(row: number, edit: { at: number; removed: string; inserted: string }, by?: { id: string; act: "applied" | "undone" }): void {
    const textBefore = readText(FILE);
    const time = new Date().toISOString();
    const note = editLineOf(parseFindingLines(readText(STORE)), { file: FILE, isSameFile: (file) => file === FILE, textBefore, line: row, edit, time, ...(by ? { by } : {}) });
    const rows = textBefore.split("\n");
    rows[row - 1] = rows[row - 1].slice(0, edit.at) + edit.inserted + rows[row - 1].slice(edit.at + edit.removed.length);
    fs.writeFileSync(at(FILE), rows.join("\n"), "utf8");
    const added = [
      ...(note ? [{ kind: "edit", ...note }] : []),
      ...(by ? [{ kind: "decision", findingId: by.id, time, status: "pending", note: "適用を戻した" }] : []),
    ];
    if (added.length > 0) fs.appendFileSync(at(STORE), added.map((item) => JSON.stringify(item) + "\n").join(""), "utf8");
  }
});
