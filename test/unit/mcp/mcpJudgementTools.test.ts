import { describe, expect, test, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { openingPrompt, openingValidate } from "../../../src/mcp/tools/opening";
import {
  nameCollisions,
  namePrompt,
  nameValidate,
} from "../../../src/mcp/tools/name";
import {
  plotReversePrompt,
  plotReverseValidate,
} from "../../../src/mcp/tools/plot";
import { chapterPrompt, chapterValidate } from "../../../src/mcp/tools/chapter";
import {
  blurbPrompt,
  blurbValidate,
  catchphrasePrompt,
  catchphraseValidate,
} from "../../../src/mcp/tools/blurb";
import {
  AUTHOR_BLOCK_BEGIN,
  AUTHOR_BLOCK_END,
  TARGET_SHEET_MARKER,
} from "../../../src/core/targetSheetDoc";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 外から呼べるようにした5つの「判断」（0.66.0。設計書6.87.13）。
 *
 * **作者の指示（2026-09-16）**：「ありそう部分を実装してください」。
 *
 * ## ここで見張りたいこと
 *
 * 1. **材料が足りないまま通さない。** プロット逆算はあらすじが無いと
 *    「冒頭だけを見て中盤以降を作る」ことになる——それは読み取りではなく
 *    創作で、**もっともらしい嘘が返る**
 * 2. **判断をAIに任せない**（CLAUDE.md 規則3）。字数・名前の衝突・
 *    実在する話数は、どれもコードが決められる
 * 3. **黙って減らさない。** 落としたものは理由とともに返す
 */

const WORK = nodePath.join(__dirname, "..", "..", "fixtures", "mcp-work");

const temporary: string[] = [];

afterEach(() => {
  for (const folder of temporary.splice(0)) {
    removeTempFolder(folder);
  }
});

/** 作り物の作品を写して、一部を差し替えられるようにする */
function copiedWork(): string {
  const folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-judge-"));
  fs.cpSync(WORK, folder, { recursive: true });
  temporary.push(folder);
  return folder;
}

describe("冒頭診断（P-24）", () => {
  test("第1話の冒頭だけを渡す", () => {
    const prompt = openingPrompt({ folder: WORK });
    expect(prompt.excerptChars).toBeGreaterThan(0);
    expect(prompt.userPrompt).toContain("冒頭");
    // **診断の前提を返り値に残す**（どのファイルの何字を見たか）
    expect(prompt.readFrom).toBeTruthy();
  });

  test("プロットがあれば、ジャンルとログラインも渡る", () => {
    const prompt = openingPrompt({ folder: WORK });
    expect(prompt.hasPlot).toBe(true);
  });

  test("**プロットが無くても止めない**（材料が1つ減るだけ）", () => {
    const folder = copiedWork();
    fs.rmSync(nodePath.join(folder, "設定", "plot.md"));
    const prompt = openingPrompt({ folder });
    expect(prompt.hasPlot).toBe(false);
    expect(prompt.userPrompt).toContain("冒頭");
  });

  test("**作品情報（about.txt）を第1話と間違えない**", () => {
    /*
      **2026-09-16、作者の実データで見つけた**（単体テストでは出なかった）。
      カクヨムからダウンロードした作品には `about.txt`（タイトル・作者名・
      ジャンルが並ぶ作品情報）が入っており、**名前順では先頭に来る**——
      冒頭診断が、第1話ではなく作品説明を診断していた。

      製品の走査（`core/scanner.ts` の `compareEpisodes`）と同じ考えで、
      **話数の読めないファイルは後ろへ置く。**
    */
    const folder = copiedWork();
    fs.writeFileSync(
      nodePath.join(folder, "本文", "about.txt"),
      "【タイトル】\n灯台の合本\n\n【作者名】\n試験\n\n【ジャンル】\n現代ドラマ\n",
      "utf8"
    );
    const prompt = openingPrompt({ folder });
    expect(prompt.readFrom).not.toContain("about");
    expect(prompt.userPrompt).not.toContain("【作者名】");
  });

  test("読み取れない応答は断る（空として流さない）", () => {
    expect(() => openingValidate({ folder: WORK, response: "わかりません" })).toThrow(
      /読み取れません/
    );
  });

  test("ほめる欄の引用は、製品と同じく冒頭の本文と照合する（プロンプト設計書1.9）", () => {
    // 送った冒頭から、実在する一続きを引用として使う
    const prompt = openingPrompt({ folder: WORK });
    const body = prompt.userPrompt.split(/【冒頭本文】[^\n]*\n/)[1] ?? "";
    const firstLine = body.split("\n").find((line) => line.trim().length >= 12) ?? "";
    const real = firstLine.trim().slice(0, 12);
    expect(real.length).toBe(12);

    const result = openingValidate({
      folder: WORK,
      response: JSON.stringify({
        elements: [{ element: "いつ", conveyed: true, note: "根拠" }],
        hook: { present: true, note: "謎" },
        strengths: [
          { quote: real, why: "書き出しで場面が立つ" },
          { quote: "この本文には無い作り物の一文です", why: "作文" },
        ],
        advice: "",
      }),
    });
    expect(result.strengths.map((item) => item.quote)).toEqual([real]);
    expect(result.strengthsDropped).toBe(1);
    // 直す所が無い答えも、読めた答えである
    expect(result.advice).toBe("");
    expect(result.adviceAnswered).toBe(true);
  });

  /**
   * 読者に向けて直す方向（P-24 1.2）。**製品と同じ読者・同じ検算**を通す
   * （紹介文と同じ優先順位：狙い → 読者像）。
   */
  function realFragment(folder: string): string {
    const prompt = openingPrompt({ folder });
    const body = prompt.userPrompt.split(/【冒頭本文】[^\n]*\n/)[1] ?? "";
    const line = body.split("\n").find((text) => text.trim().length >= 12) ?? "";
    return line.trim().slice(0, 12);
  }

  function responseWith(directions: unknown): string {
    return JSON.stringify({
      elements: [{ element: "いつ", conveyed: true, note: "根拠" }],
      hook: { present: true, note: "謎" },
      strengths: [],
      advice: "",
      directions,
    });
  }

  test("読者像があれば読者を添え、版に読者の印を混ぜ、方向を頼む", () => {
    const prompt = openingPrompt({ folder: WORK });
    expect(prompt.reader).toMatch(/^読者像（/);
    expect(prompt.promptVersion).toMatch(/^1\.3\|reader:/);
    expect(prompt.promptVersion).not.toContain("reader:none");
    expect(prompt.userPrompt).toContain("【この作品の読者】");
    expect(prompt.schema.required).toContain("directions");
  });

  test("ターゲットシートの狙いを、読者像より先に使う", () => {
    const folder = copiedWork();
    fs.writeFileSync(
      nodePath.join(folder, "設定", "ターゲットシート.md"),
      [
        "# ターゲットシート",
        "",
        `<!-- ${TARGET_SHEET_MARKER} -->`,
        AUTHOR_BLOCK_BEGIN,
        "狙い：すきま層",
        "理由：通勤中に読める話にしたい",
        AUTHOR_BLOCK_END,
        "",
      ].join("\n"),
      "utf8"
    );
    const prompt = openingPrompt({ folder });
    expect(prompt.reader).toBe("狙いの読者（すきま層）");
    expect(prompt.promptVersion).toContain("aim:light");
  });

  test("**0件の方向は、読めた答えとして通る**", () => {
    const result = openingValidate({ folder: WORK, response: responseWith([]) });
    expect(result.directionsRequested).toBe(true);
    expect(result.directionsAnswered).toBe(true);
    expect(result.directions).toEqual([]);
  });

  test("方向は製品と同じ検算を通る（本文に無い引用・例文を落とす）", () => {
    const real = realFragment(WORK);
    expect(real.length).toBe(12);
    const result = openingValidate({
      folder: WORK,
      response: responseWith([
        { direction: "謎を先に見せる", quote: real, why: "この読者は早い謎で掴まれる" },
        { direction: "別の方向", quote: "この本文には無い作り物の一文です", why: "理由" },
        { direction: "書き出しを変える", quote: real, why: "たとえば「世界が終わった朝だった。」と始める" },
      ]),
    });
    expect(result.directions.map((item) => item.direction)).toEqual(["謎を先に見せる"]);
    expect(result.directionsDropped.notFound).toBe(1);
    expect(result.directionsDropped.exampleLike).toBe(1);
  });

  test("読者が無い作品では方向を頼まず、返っても捨てる（製品と同じ）", () => {
    const folder = copiedWork();
    fs.rmSync(nodePath.join(folder, "設定", "読者像.json"));
    const prompt = openingPrompt({ folder });
    expect(prompt.reader).toBeNull();
    expect(prompt.promptVersion).toContain("reader:none");
    expect(prompt.userPrompt).not.toContain("【この作品の読者】");

    const real = realFragment(folder);
    const result = openingValidate({
      folder,
      response: responseWith([{ direction: "謎を先に見せる", quote: real, why: "理由" }]),
    });
    expect(result.directionsRequested).toBe(false);
    expect(result.directions).toEqual([]);
  });
});

describe("名前の候補（P-29）", () => {
  test("**本文を送らない**", () => {
    const prompt = namePrompt({ folder: WORK, characterName: "少年" });
    const body = fs.readFileSync(
      nodePath.join(WORK, "本文", "004_よあけ.txt"),
      "utf8"
    );
    // 本文の書き出しが混ざっていないこと（送るのは名前と世界観だけ）
    const head = body.trim().slice(0, 12);
    expect(prompt.userPrompt).not.toContain(head);
  });

  test("世界観の節は渡る（名前の系統は世界の作りから決まる）", () => {
    const prompt = namePrompt({ folder: WORK, characterName: "少年" });
    expect(prompt.hasSetting).toBe(true);
    expect(prompt.userPrompt).toContain("港町");
  });

  test("居ない人物は断り、**居る人を挙げて返す**", () => {
    expect(() =>
      namePrompt({ folder: WORK, characterName: "いない人" })
    ).toThrow(/少年/);
  });

  test("**ほかの人と衝突する候補はコードが落とす**（AIの申告を信じない）", () => {
    /*
      **製品と同じ絞り方にしてある**（`screenNameCandidates` に
      付け替える本人を除いた一覧を渡す）。本人を混ぜると、自分自身と
      衝突して候補が全部落ちる。
    */
    const folder = copiedWork();
    fs.writeFileSync(
      nodePath.join(folder, "設定", "characters", "char_0002.json"),
      JSON.stringify({
        schemaVersion: "0.1",
        id: "char_0002",
        name: "海斗",
        reading: "かいと",
        aliases: [],
        summary: "同じ船に乗る漁師。",
        appearedChapters: [2],
        autoGenerated: false,
        authorNotes: "",
        updatedAt: "2026-09-16T00:00:00.000Z",
      }),
      "utf8"
    );

    const result = nameValidate({
      folder,
      characterName: "少年",
      response: JSON.stringify({
        candidates: [
          { name: "海斗", reading: "かいと", reason: "既に居る人と同じ" },
          { name: "燈真", reading: "とうま", reason: "別の響き" },
        ],
      }),
    });
    const kept = result.accepted.map((candidate) => candidate.name);
    expect(kept).not.toContain("海斗");
    expect(kept).toContain("燈真");
    // **黙って減らさない**（落とした理由が残る）
    expect(result.rejected.length).toBeGreaterThan(0);
  });

  test("読み取れない応答は断る", () => {
    expect(() =>
      nameValidate({ folder: WORK, characterName: "少年", response: "{}" })
    ).toThrow(/読み取れません/);
  });

  test("衝突の点検は、AIを使わずに答える", () => {
    const result = nameCollisions({ folder: WORK });
    expect(Array.isArray(result.collisions)).toBe(true);
    expect(result.note).toContain("AIを使わず");
  });
});

describe("プロット逆算（P-02）", () => {
  test("あらすじがあれば組める", () => {
    const prompt = plotReversePrompt({ folder: WORK });
    expect(prompt.synopsisCount).toBeGreaterThan(0);
    expect(prompt.userPrompt).toContain("防波堤");
  });

  test("**あらすじが無ければ断る**（冒頭だけで中盤を作らせない）", () => {
    /*
      ここが、この道具のいちばん大事なところである。冒頭だけを見て
      中盤以降を推測させると、**本文に無い筋書きが返る**——
      それは読み取りではなく創作で、しかも読んだ側には区別が付かない。
    */
    const folder = copiedWork();
    fs.rmSync(nodePath.join(folder, "設定", "chapter_synopses.json"));
    expect(() => plotReversePrompt({ folder })).toThrow(/あらすじ/);
  });

  test("目安の字数を超えても**捨てない**（超えたことだけ伝える）", () => {
    const long = "あ".repeat(500);
    const result = plotReverseValidate({
      response: JSON.stringify({ logline: long }),
    });
    expect(result.sections.logline).toBe(long);
    expect(result.overLimit.length).toBeGreaterThan(0);
    expect(result.note).toContain("書き換えていません");
  });

  test("読み取れない応答は断る", () => {
    expect(() => plotReverseValidate({ response: "できません" })).toThrow(
      /読み取れません/
    );
  });
});

describe("章立て（P-31）", () => {
  test("合本も話ごとに並べて渡す（材料が痩せない）", () => {
    const prompt = chapterPrompt({ folder: WORK });
    // fixture の合本には複数話が入っている
    expect(prompt.episodeCount).toBeGreaterThan(1);
    expect(prompt.synopsisCount).toBeGreaterThan(0);
  });

  test("**実在しない話数の区切りは落とす**", () => {
    const result = chapterValidate({
      folder: WORK,
      response: JSON.stringify({
        chapters: [
          { name: "第一章　灯", startEpisode: 1 },
          { name: "第二章　幻", startEpisode: 9999 },
        ],
      }),
    });
    if (result.mode !== "chapters") throw new Error("形が違う");
    const starts = result.chapters.map((chapter) => chapter.startEpisode);
    expect(starts).not.toContain(9999);
    // **黙って減らさない**
    expect(result.rejected.length).toBeGreaterThan(0);
  });

  test("**既存の区切りを動かす提案は残して印を付ける**（作者の裁定 2026-10-01）", () => {
    const folder = copiedWork();
    fs.writeFileSync(
      nodePath.join(folder, "設定", "章立て.json"),
      JSON.stringify({
        schemaVersion: "1",
        chapters: [
          { name: "灯の章", startEpisodePath: "本文/collected.txt" },
          { name: "夜明けの章", startEpisodePath: "本文/004_よあけ.txt" },
        ],
      }),
      "utf8"
    );
    const result = chapterValidate({
      folder,
      response: JSON.stringify({
        chapters: [
          { name: "灯の章", startEpisode: 1 },
          { name: "便りの章", startEpisode: 3 },
        ],
      }),
    });
    if (result.mode !== "chapters") throw new Error("形が違う");
    // **落とさない**
    expect(result.chapters.map((chapter) => chapter.startEpisode)).toEqual([
      1, 3,
    ]);
    expect(result.chapters[0].boundary).toEqual({
      kind: "same",
      existingName: "灯の章",
    });
    expect(result.chapters[1].boundary).toEqual({
      kind: "moved",
      fromEpisode: 4,
      fromName: "夜明けの章",
    });
    expect(result.chapters[1].boundaryNote).toBe(
      "既存の区切りを動かします（いま第4話から）"
    );
  });

  test("名前だけのときは、区切りを動かさない", () => {
    const result = chapterValidate({
      folder: WORK,
      nameOnly: 2,
      response: JSON.stringify({
        chapters: [
          { name: "灯の章", startEpisode: 1 },
          { name: "波の章", startEpisode: 1 },
          { name: "余った案", startEpisode: 1 },
        ],
      }),
    });
    if (result.mode !== "nameOnly") throw new Error("形が違う");
    expect(result.names.length).toBeLessThanOrEqual(2);
    expect(result.note).toContain("区切りは動かしていません");
  });
});

describe("作品紹介文（P-06）とキャッチコピー（P-08）", () => {
  test("材料が揃えば組める", () => {
    const prompt = blurbPrompt({ folder: WORK });
    expect(prompt.synopsisCount).toBeGreaterThan(0);
    expect(prompt.targetChars.min).toBeGreaterThan(0);
  });

  test("**短すぎるほうも測る**（1行で終わった紹介文を満点にしない）", () => {
    const result = blurbValidate({
      response: JSON.stringify({ blurb: "海辺の物語。" }),
    });
    expect(result.tooShort).toBe(true);
    expect(result.tooLong).toBe(false);
    // **捨てない**（投稿サイトによって上限が違う）
    expect(result.blurb).toBe("海辺の物語。");
  });

  test("長すぎるときも捨てず、外れたことを伝える", () => {
    const result = blurbValidate({
      response: JSON.stringify({ blurb: "あ".repeat(800) }),
    });
    expect(result.tooLong).toBe(true);
    expect(result.note).toContain("外れています");
  });

  test("**キャッチコピーは字数を超えたら落とす**（貼れない案を選ばせない）", () => {
    const result = catchphraseValidate({
      response: JSON.stringify({
        catchphrases: [
          { text: "父を待つ冬。", kind: "感情", intent: "" },
          { text: "あ".repeat(60), kind: "世界観", intent: "" },
        ],
      }),
    });
    expect(result.candidates).toHaveLength(1);
    expect(result.dropped).toHaveLength(1);
    expect(result.dropped[0].reason).toContain("上限");
  });

  /**
   * **狙いの読者を、製品と同じ優先順位で添える**（作者の問い、2026-09-23）。
   * ここだけ添えないと、測った紹介文が製品と違う材料で作られたことになる
   * （CLAUDE.md の失敗5）。
   */
  test("ターゲットシートに狙いがあれば、狙いの層を添えて版にも混ぜる", () => {
    const folder = copiedWork();
    fs.writeFileSync(
      nodePath.join(folder, "設定", "ターゲットシート.md"),
      [
        "# ターゲットシート",
        "",
        `<!-- ${TARGET_SHEET_MARKER} -->`,
        AUTHOR_BLOCK_BEGIN,
        "狙い：すきま層",
        "理由：通勤中に読める話にしたい",
        AUTHOR_BLOCK_END,
        "",
      ].join("\n"),
      "utf8"
    );

    const prompt = blurbPrompt({ folder });
    expect(prompt.userPrompt).toContain("すきま層");
    expect(prompt.userPrompt).toContain("通勤中に読める話にしたい");
    expect(prompt.promptVersion).toContain("aim:light");
    expect(prompt.readerNote).toContain("狙いの読者（すきま層）");

    const catchphrase = catchphrasePrompt({ folder });
    expect(catchphrase.userPrompt).toContain("すきま層");
    expect(catchphrase.promptVersion).toBe(prompt.promptVersion);
  });

  test("狙いが無ければ読者像（読者像.json）を添える", () => {
    const prompt = blurbPrompt({ folder: WORK });
    expect(prompt.userPrompt).toContain("【この作品の読者】");
    expect(prompt.promptVersion).not.toContain("reader:none");
  });

  test("どちらも無ければ添えない（版は reader:none）", () => {
    const folder = copiedWork();
    fs.rmSync(nodePath.join(folder, "設定", "読者像.json"));

    const prompt = blurbPrompt({ folder });
    expect(prompt.userPrompt).not.toContain("【この作品の読者】");
    expect(prompt.promptVersion).toContain("reader:none");
    expect(prompt.readerNote).toContain("「ターゲット読者」");
  });

  test("紹介文に層の呼び名が出たら、捨てずに注意する", () => {
    const result = blurbValidate({
      response: JSON.stringify({ blurb: "考察層に贈る物語。" }),
    });
    expect(result.blurb).toBe("考察層に贈る物語。");
    expect(result.readerLabels).toEqual(["考察層"]);
    expect(result.note).toContain("考察層");
  });

  test("読み取れない応答は断る", () => {
    expect(() => blurbValidate({ response: "書けません" })).toThrow(
      /読み取れません/
    );
    expect(() => catchphraseValidate({ response: "{}" })).toThrow(
      /読み取れません/
    );
  });
});
