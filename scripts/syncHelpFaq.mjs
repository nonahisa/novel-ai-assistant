// よくある質問の写しを作り直す台本。
//
//   node scripts/syncHelpFaq.mjs <ボットのリポジトリの場所>
//   （または環境変数 NOVELAI_BOT_DIR にボットのリポジトリの場所を入れて node scripts/syncHelpFaq.mjs）
//
// よくある質問の本家は Discord のボットのリポジトリ（novel-ai-community-bot）の content/faq.md。
// 製品の「AIに相談」は、その写し（src/core/data/helpFaq.ts）を束に埋め込んで使う（設計書6.27.9）。
// ボットの側で項を足したら、これを走らせ直し、npm run check を通してから入れる。
//
// - ボットのリポジトリは読むだけで書かない
// - 場所はソースに書かない（機械ごとに違う）。引数か環境変数で渡す
// - 注釈と、内輪の呼び名・Discord のサーバーだけの話を含む項、Mac のキー（Cmd・Option）を添えずに
//   Ctrl・Alt を書いた項は落とす（落とした項の見出しと理由を出す）
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFaq, renderHelpFaqModule } from "./helpMaterialsLib.mjs";

const botDir = process.argv[2] ?? process.env.NOVELAI_BOT_DIR;
if (!botDir) {
  console.error(
    "ボットのリポジトリの場所がありません。node scripts/syncHelpFaq.mjs <場所> か、環境変数 NOVELAI_BOT_DIR で渡してください。"
  );
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const faq = readFileSync(join(botDir, "content", "faq.md"), "utf8");
const { items, dropped } = parseFaq(faq);
if (items.length === 0) {
  console.error("よくある質問の項が1件も読めませんでした。faq.md の形が変わったかもしれません。写しは書き換えていません。");
  process.exit(1);
}
const out = join(root, "src", "core", "data", "helpFaq.ts");
writeFileSync(out, renderHelpFaqModule(items));
console.log(`よくある質問の写しを書きました：src/core/data/helpFaq.ts（${items.length}件）。`);
if (dropped.length > 0) {
  // Mac のキーで落とした項は、本家（ボットの faq.md）で Cmd・Option を書き足せば戻る
  console.log(`落とした項 ${dropped.length}件：`);
  for (const d of dropped) console.log(`  - ${d.title}（${d.reasons.join("・")}）`);
}
console.log("npm run check を通してから入れてください（埋まらない道の札があると試験が止めます）。");
