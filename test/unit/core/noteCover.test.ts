import { describe, expect, test } from "vitest";
import {
  NOTE_COVER_MIN_CONTRAST,
  NOTE_COVER_MOOD_MAX,
  NOTE_COVER_PATTERNS,
  NOTE_COVER_PLACEMENTS,
  NOTE_COVER_PRESETS,
  checkNoteCoverDesign,
  contrastRatio,
  fixTitleContrast,
  noteCoverFileName,
  noteCoverMood,
  noteCoverPath,
  noteCoverTitle,
  pickNoteArticleTitle,
  pngSize,
  sniffNoteCoverMime,
  titleContrast,
} from "../../../src/core/noteCover";
import { absPath } from "../support/osPath";

/**
 * note の扉絵（案1。設計書6.122）の決まり。
 *
 * - AI の答えは信用しない：色の形・鍵・コントラストを確かめ、だめなら既定の配色へ落とす
 * - よい答えは、そのまま通す（何も指摘しない実装が満点にならないように、両側を見る）
 * - 既定の配色はどれも題字が読める
 * - 置き場の名前・題の決まり・頭の印
 */

const GOOD = {
  background: "#102030",
  accent: "#405060",
  text: "#F8F8F8",
  pattern: "waves",
  placement: "bottomLeft",
};

describe("AI の答えを確かめる", () => {
  test("よい答えは、そのまま通す", () => {
    const checked = checkNoteCoverDesign(GOOD);
    expect(checked.source).toBe("ai");
    expect(checked.design).toEqual(GOOD);
    expect(checked.notes).toEqual([]);
  });

  test("小文字の色は大文字に揃えて通す", () => {
    const checked = checkNoteCoverDesign({ ...GOOD, background: "#0a1a2a", text: "#ffffff", accent: "#1a2a3a" });
    expect(checked.source).toBe("ai");
    expect(checked.design).toMatchObject({ background: "#0A1A2A", accent: "#1A2A3A", text: "#FFFFFF" });
    expect(checked.notes).toEqual([]);
  });

  test.each([
    ["色の名前", { ...GOOD, background: "navy" }],
    ["3桁の色", { ...GOOD, text: "#FFF" }],
    ["rgb() の形", { ...GOOD, accent: "rgb(1,2,3)" }],
    ["指示の言葉がそのまま返った", { ...GOOD, background: "#RRGGBB" }],
    ["色が無い", { accent: GOOD.accent, text: GOOD.text, pattern: "plain", placement: "center" }],
    ["数の色", { ...GOOD, text: 0xffffff }],
  ])("色の形が崩れていたら既定の配色へ落とす（%s）", (_label, raw) => {
    const checked = checkNoteCoverDesign(raw, 2);
    expect(checked.source).toBe("fallback");
    expect(checked.design).toEqual(NOTE_COVER_PRESETS[2]);
    expect(checked.notes.length).toBeGreaterThan(0);
  });

  test.each([[null], ["文字列"], [[GOOD]], [undefined], [42]])("オブジェクトでない答えは既定の配色へ（%j）", (raw) => {
    const checked = checkNoteCoverDesign(raw);
    expect(checked.source).toBe("fallback");
    expect(checked.design).toEqual(NOTE_COVER_PRESETS[0]);
  });

  test("一覧に無い図案・置き場の鍵は、その欄だけ既定のものにする（色は AI のまま）", () => {
    const checked = checkNoteCoverDesign({ ...GOOD, pattern: "floral", placement: "middle" }, 1);
    expect(checked.source).toBe("ai");
    expect(checked.design.background).toBe(GOOD.background);
    expect(checked.design.pattern).toBe(NOTE_COVER_PRESETS[1].pattern);
    expect(checked.design.placement).toBe(NOTE_COVER_PRESETS[1].placement);
    expect(checked.notes).toHaveLength(2);
  });

  test("鍵の大小違いも一覧に無いものとして扱う（画面は鍵をそのまま見る）", () => {
    const checked = checkNoteCoverDesign({ ...GOOD, pattern: "Waves" });
    expect(checked.design.pattern).toBe(NOTE_COVER_PRESETS[0].pattern);
  });

  test("題字のコントラストが足りなければ、字の色を白か墨へ直す", () => {
    const checked = checkNoteCoverDesign({ ...GOOD, background: "#202020", accent: "#303030", text: "#2A2A2A" });
    expect(checked.source).toBe("ai");
    expect(checked.design.text).toBe("#FFFFFF");
    expect(titleContrast(checked.design)).toBeGreaterThanOrEqual(NOTE_COVER_MIN_CONTRAST);
    expect(checked.notes.join("")).toContain("コントラスト");
  });

  test("明るい背景で足りなければ墨へ直す", () => {
    const fixed = fixTitleContrast({ ...GOOD, placement: "center", pattern: "plain", background: "#F0F0F0", accent: "#FFFFFF", text: "#E0E0E0" });
    expect(fixed?.fixed).toBe(true);
    expect(fixed?.design.text).toBe("#111111");
  });

  test("グラデーションは差し色の側とも測る（背景だけ見て通さない）", () => {
    const design = {
      background: "#000000",
      accent: "#FFFFFF",
      text: "#FFFFFF",
      pattern: "gradient" as const,
      placement: "center" as const,
    };
    expect(contrastRatio(design.text, design.background)).toBeGreaterThan(20);
    expect(titleContrast(design)).toBeLessThan(1.1);
    // 白から黒へのグラデーションは、白でも墨でも片側が読めない → 既定の配色へ落とす
    expect(fixTitleContrast(design)).toBeUndefined();
    expect(checkNoteCoverDesign(design).source).toBe("fallback");
  });

  test("落とす番号は一覧の大きさで回す", () => {
    expect(checkNoteCoverDesign(null, NOTE_COVER_PRESETS.length + 1).design).toEqual(NOTE_COVER_PRESETS[1]);
    expect(checkNoteCoverDesign(null, -1).design).toEqual(NOTE_COVER_PRESETS[NOTE_COVER_PRESETS.length - 1]);
  });
});

describe("既定の配色", () => {
  test("どれも題字が読める（コントラストの下限を満たす）", () => {
    for (const [index, preset] of NOTE_COVER_PRESETS.entries()) {
      expect(titleContrast(preset), `既定の配色 ${index + 1}`).toBeGreaterThanOrEqual(NOTE_COVER_MIN_CONTRAST);
    }
  });

  test("どれも製品の一覧にある鍵だけを使う。検算に通すと、そのまま AI の答えとして通る", () => {
    for (const preset of NOTE_COVER_PRESETS) {
      expect(NOTE_COVER_PATTERNS).toContain(preset.pattern);
      expect(NOTE_COVER_PLACEMENTS).toContain(preset.placement);
      const checked = checkNoteCoverDesign(preset);
      expect(checked.source).toBe("ai");
      expect(checked.design).toEqual(preset);
    }
  });

  test("図案はどれも1度は使う", () => {
    const used = new Set(NOTE_COVER_PRESETS.map((preset) => preset.pattern));
    expect([...used].sort()).toEqual([...NOTE_COVER_PATTERNS].sort());
  });
});

describe("雰囲気の語と題", () => {
  test("雰囲気の語は改行・制御文字を空白にして、上限で切る", () => {
    const mood = noteCoverMood("夜\n静か\t" + String.fromCharCode(7) + "冬");
    expect(mood).toBe("夜 静か 冬");
    expect(Array.from(noteCoverMood("あ".repeat(100)))).toHaveLength(NOTE_COVER_MOOD_MAX);
    expect(noteCoverMood(undefined)).toBe("");
    expect(noteCoverMood(5)).toBe("");
  });

  test("題は本文の `# 題` → サブタイトル → ファイル名の順", () => {
    expect(noteCoverTitle({ text: "# 雨の日の取材メモ\n\n本文", fileName: "001_別の名前.md" })).toBe(
      "雨の日の取材メモ"
    );
    expect(noteCoverTitle({ text: "本文だけ", fileName: absPath("作品", "本文", "001_駅前の商店街.md") })).toBe(
      "駅前の商店街"
    );
    expect(noteCoverTitle({ text: "本文だけ", fileName: "メモ.md" })).toBe("メモ");
  });

  test("先頭が `## ` の見出しは題にしない（投稿キットの封筒と同じ決まり）", () => {
    expect(noteCoverTitle({ text: "## 小見出し\n本文", fileName: "001_サブタイトル.md" })).toBe("サブタイトル");
  });

  test("封筒の題と同じ選び方（空白だけの題は飛ばす）", () => {
    expect(pickNoteArticleTitle("  題  ", "サブ", "見出し")).toBe("題");
    expect(pickNoteArticleTitle(" ", "サブ", "見出し")).toBe("サブ");
    expect(pickNoteArticleTitle(undefined, null, "見出し")).toBe("見出し");
  });
});

describe("置き場", () => {
  test("記事のファイル名の拡張子を除いた名前 + .png", () => {
    expect(noteCoverFileName("001_雨の日.md")).toBe("001_雨の日.png");
    expect(noteCoverFileName(absPath("作品", "本文", "記事.txt"))).toBe("記事.png");
    expect(noteCoverFileName("拡張子なし")).toBe("拡張子なし.png");
  });

  test("設定フォルダーの note扉絵 の下", () => {
    expect(noteCoverPath(absPath("作品", "設定"), absPath("作品", "本文", "001_雨の日.md"))).toBe(
      absPath("作品", "設定", "note扉絵", "001_雨の日.png")
    );
  });
});

describe("頭の印と PNG の大きさ", () => {
  const png = (width: number, height: number) => {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return bytes;
  };

  test("PNG・JPEG・WebP を見分け、GIF とほかは見分けない", () => {
    expect(sniffNoteCoverMime(png(1, 1))).toBe("image/png");
    expect(sniffNoteCoverMime(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(
      sniffNoteCoverMime(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]))
    ).toBe("image/webp");
    expect(sniffNoteCoverMime(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBeUndefined();
    expect(sniffNoteCoverMime(new Uint8Array(0))).toBeUndefined();
  });

  test("PNG の縦横を IHDR から読む", () => {
    expect(pngSize(png(1280, 670))).toEqual({ width: 1280, height: 670 });
    expect(pngSize(Uint8Array.from([0xff, 0xd8, 0xff]))).toBeUndefined();
    expect(pngSize(png(1, 1).subarray(0, 20))).toBeUndefined();
  });
});
