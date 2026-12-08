// 「AIに相談」へ渡す使い方の材料（よくある質問の写しと、CHANGELOG の「新しくできること」）を作る部品。
//
// 台本（scripts/syncHelpFaq.mjs・scripts/syncChangelogFeatures.mjs）と、写しが元とずれていないかを見る試験
// （test/unit/cross/helpMaterialsData.test.ts）の両方がここを呼ぶ。読み方の決まりを1か所に置くため
// （台本と試験で別々に読むと、片方だけ直した日に「ずれていない」と言い張る試験になる）。
//
// ファイルの読み書きはしない（文字列を受けて文字列を返す）。

/**
 * 内輪の呼び名・Discord のサーバーだけの話を含む項を見分ける語。
 *
 * 写しは製品の中の相談で AI に渡すので、Discord のサーバーの案内（チャンネル・会員・ボット）は
 * 製品の利用者には意味が無い。開発中の呼び名（母艦）は画面に出さない決まり。
 * 2026-12-08 の faq.md（128件）で当たったのは「Discord」「会員」「サーバー」だけ。
 *
 * 「サーバー」は製品の機能（MCP サーバー）の説明にも出るので、語の一覧へ入れずに
 * `SERVER_PATTERN` で「MCP の」でないものだけを拾う。
 */
export const INTERNAL_WORDS = [
  "母艦",
  // 製品の呼び名は「Rittoku IME」だけ（作者の決定 2026-11-19）。前の呼び名を書く項は渡さない
  "六徳",
  "Discord",
  "ディスコード",
  "会員",
  "ボット",
  "BOT",
  "チャンネル",
];

/** 「MCP サーバー」「MCPサーバー」以外の「サーバー」「サーバ」 */
const SERVER_PATTERN = /(?<!MCP\s?)サーバー?/;

/**
 * 項の本文（注釈を落としたもの）に、内輪の語が入っているか。入っていれば当たった語の並び。
 * 英字は大文字小文字を分けない（「discord」「Bot」も拾う）
 */
export function internalWordsIn(text) {
  const lower = text.toLowerCase();
  const hits = INTERNAL_WORDS.filter((word) => lower.includes(word.toLowerCase()));
  if (SERVER_PATTERN.test(text)) hits.push("サーバー");
  return hits;
}

/**
 * Mac のキーを添えていない書き方。Windows のキー（Ctrl・Alt）を書いた項は、Mac のキー
 * （Cmd・Option）も書いていないと、Mac の利用者に違うキーを案内することになる。
 * 製品の画面は keysForHost で OS に合わせるが、写しの文は合わせられないので、添えていない項は渡さない。
 * 当たった理由の並び（無ければ空）
 */
export function macKeyGapsIn(text) {
  const gaps = [];
  if (/Ctrl\s*\+/i.test(text) && !/(Cmd|⌘)/i.test(text)) gaps.push("Ctrl に Cmd が添えていない");
  if (/Alt\s*\+/i.test(text) && !/(Option|⌥)/i.test(text)) gaps.push("Alt に Option が添えていない");
  return gaps;
}

/** HTML の注釈 `<!-- … -->` を落とす（行ごと注釈だけなら、その行も消す） */
export function stripComments(text) {
  return text
    .replace(/^[ \t]*<!--[\s\S]*?-->[ \t]*\r?\n/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

/**
 * よくある質問（ボットの content/faq.md）を項に分ける。
 *
 * - 1件は `## ` の見出しから次の `## ` の手前まで。最初の見出しより前（書き方の決まり）は落とす
 * - 注釈 `<!-- … -->` は落とす（出どころのメモで、答えではない）
 * - 内輪の語（`internalWordsIn`）を含む項は**項ごと**落とす。語だけを消すと文が壊れ、
 *   壊れた答えを AI が言い換えて広める
 * - Mac のキーを添えていない項（`macKeyGapsIn`）も落とす
 *
 * @returns {{ items: { title: string; body: string }[]; dropped: { title: string; reasons: string[] }[] }}
 */
export function parseFaq(markdown) {
  const text = markdown.replace(/\r\n/g, "\n");
  const parts = text.split(/^## /m).slice(1);
  const items = [];
  const dropped = [];
  for (const part of parts) {
    const newline = part.indexOf("\n");
    const title = (newline < 0 ? part : part.slice(0, newline)).trim();
    const body = stripComments(newline < 0 ? "" : part.slice(newline + 1))
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!title) continue;
    const whole = `${title}\n${body}`;
    const reasons = [
      ...internalWordsIn(whole).map((word) => `内輪の語「${word}」`),
      ...macKeyGapsIn(whole),
    ];
    if (reasons.length > 0) {
      dropped.push({ title, reasons });
      continue;
    }
    items.push({ title, body });
  }
  return { items, dropped };
}

/** CHANGELOG の版の見出し（`## 1.14.10 - 2026-12-08`・`## 未定`） */
const VERSION_HEADING = /^## (.+?)\s*$/;

/** 作者の言葉で「新しくできること」と書いた区分だけを採る（直したこと・変わったことは入れない） */
const NEW_FEATURES_LABEL = "- 新しくできること";

/**
 * CHANGELOG.md から、各版の「- 新しくできること」の下の項だけを抜き出す。
 *
 * - 項は2字下げの `  - ` の行。さらに深い字下げ（出典などの添え書き）は採らない——長い URL が
 *   字数を食い、相談の答えの材料にならない
 * - 次の `- ` の区分（直したこと など）か、次の版の見出しで終わる
 * - 内輪の語を含む項は落とす（`internalWordsIn`）
 * - 「新しくできること」の無い版は返さない
 *
 * @returns {{ version: string; items: string[] }[]}
 */
export function parseChangelogFeatures(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let version = "";
  let inFeatures = false;
  let current = null;
  for (const line of lines) {
    const heading = VERSION_HEADING.exec(line);
    if (heading) {
      version = heading[1].replace(/\s+-\s+\d{4}-\d{2}-\d{2}$/, "").trim();
      inFeatures = false;
      current = null;
      continue;
    }
    if (line.startsWith("- ")) {
      inFeatures = line.trim() === NEW_FEATURES_LABEL;
      if (inFeatures) {
        current = { version, items: [] };
        out.push(current);
      }
      continue;
    }
    if (inFeatures && current && /^ {2}- /.test(line)) {
      const item = line.replace(/^ {2}- /, "").trim();
      // よくある質問と同じく、内輪の語・Discord だけの話を含む項と、Mac のキーを添えていない項は渡さない
      if (internalWordsIn(item).length === 0 && macKeyGapsIn(item).length === 0) current.items.push(item);
    }
  }
  return out.filter((entry) => entry.items.length > 0);
}

/** 生成した TS の頭書き。写しを手で直されないように、作り直し方を書く */
function header(source, command) {
  return [
    "// このファイルは台本が作ったもの。手で直さない。",
    `// 元：${source}`,
    `// 作り直し：${command}`,
    "",
  ].join("\n");
}

/**
 * よくある質問の写し（`src/core/data/helpFaq.ts`）の中身。
 * 文字列は JSON.stringify で書く——引用符・円記号・改行を、生の字のまま TS に置かない
 */
export function renderHelpFaqModule(items) {
  const body = items
    .map((item) => `  { title: ${JSON.stringify(item.title)}, body: ${JSON.stringify(item.body)} },`)
    .join("\n");
  return [
    header(
      "Discord のボットのリポジトリ（novel-ai-community-bot）の content/faq.md",
      "node scripts/syncHelpFaq.mjs <ボットのリポジトリの場所>（または環境変数 NOVELAI_BOT_DIR）"
    ),
    'import type { HelpFaqItem } from "../helpMaterials";',
    "",
    "export const HELP_FAQ: readonly HelpFaqItem[] = [",
    body,
    "];",
    "",
  ].join("\n");
}

/** CHANGELOG の「新しくできること」の写し（`src/core/data/changelogFeatures.ts`）の中身 */
export function renderChangelogFeaturesModule(entries) {
  const body = entries
    .map(
      (entry) =>
        `  { version: ${JSON.stringify(entry.version)}, items: [\n${entry.items
          .map((item) => `    ${JSON.stringify(item)},`)
          .join("\n")}\n  ] },`
    )
    .join("\n");
  return [
    header("このリポジトリの CHANGELOG.md の各版の「- 新しくできること」", "node scripts/syncChangelogFeatures.mjs"),
    'import type { ChangelogFeatureEntry } from "../helpMaterials";',
    "",
    "export const CHANGELOG_FEATURES: readonly ChangelogFeatureEntry[] = [",
    body,
    "];",
    "",
  ].join("\n");
}
