// 月ごとの記録（docs/記録-YYYY-MM.md）の見出しから、目次 docs/記録の目次.md を作り直す。
//
//   node scripts/recordsToc.mjs          作り直す
//   node scripts/recordsToc.mjs --check  古いままかだけを見る（書かない）
//
// 記録のファイルは読むだけで、一字も触らない。目次は丸ごと機械が作るので、手で直さない。
//
// 複数のセッションが同じ日に記録を足すので、目次は合流でぶつかりにくい形にしてある：
// - 件数・行の番号・作った日時を書かない（足すたびに同じ行が変わり、必ずぶつかる）
// - .gitattributes で merge=union（両方の行を残す）。並びの乱れは、作り直せば直る
// - 見張りのテスト（recordsToc.test.ts）は、いちばん新しい月を見ない（足すたびに CI が落ちないように）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RECORD = /^記録-(\d{4})-(\d{2})\.md$/;
export const TOC_NAME = "記録の目次.md";
export const TITLE_MAX = 70;
const NO_KIND = "種類の印なし";

/**
 * 記録の本文から、目次に載せる見出しを取り出す。
 * 載せるのは章（##）・節（###）と、日付で始まる小見出し（####）。古い記録は1件が #### のこともあるため。
 * コードの囲みの中の # は見出しではない
 */
export function recordEntries(text) {
  const entries = [];
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^(#{2,4}) (.+?)\s*$/.exec(line);
    if (!m || m[2] === "目次") continue;
    if (m[1].length === 4 && !/^\d{4}-\d{2}-\d{2}/.test(m[2])) continue;
    entries.push({ kind: kindOf(m[2]), title: m[2] });
  }
  return entries;
}

/** 【種類】の中身。「実機確認：合格」「測定・訂正」は頭の語へまとめ、版の番号（【0.73.6】）は種類とみなさない */
export function kindOf(title) {
  const m = /^【([^】]+)】/.exec(title);
  if (!m || /^[\d.]+$/.test(m[1])) return NO_KIND;
  return m[1].split(/[：・＋]/)[0];
}

/** 題は頭から切る。切った所までは元の見出しと一字も違わないので、そのまま grep で引ける */
export function shorten(title, max = TITLE_MAX) {
  const chars = [...title];
  return chars.length <= max ? title : `${chars.slice(0, max).join("")}…`;
}

/** 1か月ぶんの目次。種類は初めて出た順（後から足しても、前の種類の並びが動かない） */
export function monthToc(name, text) {
  const [, year, month] = RECORD.exec(name);
  const byKind = new Map();
  for (const e of recordEntries(text)) {
    if (!byKind.has(e.kind)) byKind.set(e.kind, []);
    byKind.get(e.kind).push(e.title);
  }
  const out = [`## ${year}年${Number(month)}月（${name}）`, ""];
  for (const [kind, titles] of byKind) {
    out.push(`### ${kind}`, "", ...titles.map((t) => `- ${shorten(t)}`), "");
  }
  return out.join("\n");
}

const HEAD = `# 記録の目次

> \`node scripts/recordsToc.mjs\` が作る。手で直さない。月ごとに、種類（見出しの【…】）でまとめ、中は記録に書いた順。
> 引き方：行の題（「…」の前まで）を、括弧のファイルの中で探す。**いちばん新しい月は、まだ載っていない記録があることがある**（作り直せば載る）。
`;

/** files は { name, text } の一覧 */
export function buildToc(files) {
  const months = files.filter((f) => RECORD.test(f.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  return `${[HEAD, ...months.map((f) => monthToc(f.name, f.text))].join("\n").trimEnd()}\n`;
}

export function readRecords(docsDir) {
  return fs
    .readdirSync(docsDir)
    .filter((name) => RECORD.test(name))
    .sort()
    .map((name) => ({ name, text: fs.readFileSync(path.join(docsDir, name), "utf-8") }));
}

function main() {
  const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "docs");
  const target = path.join(docs, TOC_NAME);
  const next = buildToc(readRecords(docs));
  const now = fs.existsSync(target) ? fs.readFileSync(target, "utf-8").replace(/\r\n/g, "\n") : "";
  if (process.argv.includes("--check")) {
    console.log(now === next ? "目次は新しいままです" : "目次が古くなっています：node scripts/recordsToc.mjs で作り直してください");
    process.exitCode = now === next ? 0 : 1;
    return;
  }
  if (now !== next) fs.writeFileSync(target, next, "utf-8");
  console.log(`${now === next ? "変わりはありません" : "目次を作り直しました"}（${next.split("\n").filter((l) => l.startsWith("- ")).length}件）`);
}

// テストが読み込んだだけで書き換えないように、直に呼ばれたときだけ動かす
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
