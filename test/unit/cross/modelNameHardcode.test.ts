import * as fs from "fs";
import * as path from "path";
import { describe, expect, test } from "vitest";
import "../support/sweepTimeout";

/**
 * モデル名をコードへ散らかさない（CLAUDE.md 規則6）。
 *
 * **新しいモデルが次々出る。** 名前をあちこちに書くと、薦めるモデルを
 * 変えるときに片方だけ直る。実際に `core/requirements.ts` の
 * `RECOMMENDED_CHAT_MODEL` と `features/setupOllama.ts` の
 * `RECOMMENDED_MODEL` が**同じ値・同じコメントの写し**だった
 * （統合セットアップは新しいモデルを勧めるのに、Ollamaのセットアップは
 * 古いモデルを取りに行く、という食い違いになる。0.28.6で1つへ寄せた）。
 *
 * ここでは**実コードの文字列リテラルだけ**を見る。コメントの中の
 * 実測記録（「gemma4:e4b と gemma4:12b で5回測った」など）は残してよい
 * ——あれは判断の根拠であって、動きを決めていない。
 */

const SRC = path.join(__dirname, "..", "..", "..", "src");

/**
 * よく出るモデルの系統。名前そのものではなく**系統**で見る。
 *
 * **単語の頭でだけ当てる**（`\b`）。付けないと `Ollama` の中の `llama` を
 * 拾ってしまい、プロバイダ名や設定キーが山ほど引っかかる。
 */
const MODEL_FAMILY =
  /\b(gemma|qwen|llama|mistral|phi-\d|gpt-[45]|claude-[34]|gemini-[12])/i;

/**
 * 名前を持ってよい場所。**増やすときは理由を書く。**
 *
 * - `core/requirements.ts`：薦めるモデルの唯一の定義
 * - `ai/*Provider.ts`：既定モデルの候補や、プロバイダ固有の言い回し
 */
const ALLOWED = [
  "core/requirements.ts",
  // 「gemma4:e4b と gemma4:12b で5回測った」という**過去の事実**を、
  // 逸脱検知が効かない断り書きの根拠として示している（設計書6.10.2）。
  // 動きを決めていない——設定でも既定値でもないので、新しいモデルが
  // 出ても直す必要がない
  "features/checkDeviations.ts",
  // 「gemma4:26b と gemma4:e4b を並べて15件を作者が選んだ」という**過去の比べの記録**を、
  // 作者に訊かれたときだけ答える材料として持つ（作者の裁定 2026-10-09）。動きを
  // 決めていない——設定でも既定値でも画面の案内でもない
  "core/chatModelNotes.ts",
  // よくある質問の写し（ボットの content/faq.md を台本が写したもの。設計書6.27.9）。
  // 「gemma4 を使うと遅い」のような**利用者の問いと、その答えの文**で、動きを決めていない。
  // 手で直さないファイルなので、名前を requirements.ts から引く形にもできない
  "core/data/helpFaq.ts",
  /*
    **規則6の、ただ1つの例外**（作者の裁定、2026-09-13。CLAUDE.md に明記）。

    測った値の初期値を同梱する表で、鍵がモデル名そのものになる。
    規則の狙いは「**APIが教えてくれることを名前から当てにいくな**」で
    あって、ここが持つのは**APIがどこにも教えてくれない値**である
    （字/トークンの換算・実際に読めた長さ）。測るまで当て推量（0.7）で
    動くので、同梱しないと全員が同じ値を測り直すことになる。

    **薦めるモデルではない。** 名前が古くなっても、その行が引かれなく
    なるだけで、動きは当て推量へ落ちるだけ（悪くならない）。
  */
  "core/bundledTuning.ts",
  /*
    **同じ例外の、当たりの記録版**（作者の裁定 A3④、2026-09-23）。

    答え付きの台で測った「この機能で何件当てたか」で、鍵がモデル名になる。
    **勧める順には使わない**——順位は API のパラメータ数だけで決め、ここは
    確認画面へ「同梱の測定（日付）では 4/4」と添えるだけ（`core/largerModelAdvice.ts`）。
    名前が古くなっても、その行が引かれなくなって数字が添わないだけで済む。
    プロンプトの版が変わった行は使わない（古くなったら黙って使わない）。
  */
  "core/bundledFeatureAccuracy.ts",
  /*
    **同じ例外の、候補から外す記録版**（作者の裁定、2026-09-26 深夜）。

    誤字脱字検知の比べで当たり0件だったモデルを、選ぶ画面の一覧から外す表。
    鍵がモデル名になる。同梱の表と同じ約束で持つ——実際に測ったものだけ、
    何で測ったかと測った日を添える。**使えなくはしない**（名前を打てば
    選べ、割り当て済みならそのまま動く）ので、名前が古くなっても、
    その行が引かれなくなって一覧に戻るだけで済む。
  */
  "ai/hiddenModels.ts",
];

/** 行コメント・ブロックコメントを落として、実コードだけにする */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/** その行にある文字列リテラルを取り出す */
function stringLiterals(code: string): string[] {
  return [...code.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'/g)].map(
    (match) => match[1] ?? match[2] ?? ""
  );
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

function offenders(): string[] {
  return walk(SRC)
    .map((file) => ({ file, name: path.relative(SRC, file).replace(/\\/g, "/") }))
    .filter(({ name }) => !ALLOWED.includes(name))
    .flatMap(({ file, name }) => {
      const code = stripComments(fs.readFileSync(file, "utf8"));
      return stringLiterals(code)
        .filter((literal) => MODEL_FAMILY.test(literal))
        .map((literal) => `${name}: ${JSON.stringify(literal)}`);
    });
}

describe("モデル名をコードへ散らかさない", () => {
  test("許可した場所のほかに、モデル名の文字列が無い", () => {
    // 落ちたら：その名前を `core/requirements.ts` から import する。
    // プロバイダ固有の事情で必要なら、理由を書いて ALLOWED に足す
    expect(offenders()).toEqual([]);
  });

  test("薦めるモデルの定義は1か所だけ", () => {
    // `RECOMMENDED_MODEL = "…"` のような**値の直書き**を数える。
    // 別名を付けて配るのは構わない（`= RECOMMENDED_CHAT_MODEL`）
    const defining = walk(SRC).filter((file) =>
      /RECOMMENDED\w*MODEL\s*(:[^=]*)?=\s*["']/.test(stripComments(fs.readFileSync(file, "utf8")))
    );
    expect(defining.map((file) => path.relative(SRC, file).replace(/\\/g, "/"))).toEqual([
      "core/requirements.ts",
    ]);
  });
});
