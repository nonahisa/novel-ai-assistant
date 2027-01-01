import { describe, expect, test } from "vitest";
import {
  describeChoicePlaceholder,
  describeConflict,
  isConflictSideFile,
  keepConflictSide,
  parseConflicts,
  resolveConflicts,
  sideFileName,
} from "../../../src/core/conflictFile";

const CONFLICTED = [
  "　朝の光が差し込んだ。",
  "<<<<<<< HEAD",
  "　灯は歩き出した。",
  "=======",
  "　灯はゆっくりと歩き出した。",
  ">>>>>>> origin/main",
  "　外は静かだった。",
].join("\n");

describe("競合マーカーの解析", () => {
  test("両方の版とラベルを取り出す", () => {
    const parsed = parseConflicts(CONFLICTED);

    expect(parsed.malformed).toBe(false);
    expect(parsed.hunks).toHaveLength(1);
    expect(parsed.hunks[0]).toMatchObject({
      startLine: 1,
      oursLabel: "HEAD",
      theirsLabel: "origin/main",
      ours: ["　灯は歩き出した。"],
      theirs: ["　灯はゆっくりと歩き出した。"],
    });
  });

  test("複数箇所を拾う", () => {
    const text = [
      "<<<<<<< HEAD",
      "A",
      "=======",
      "B",
      ">>>>>>> origin/main",
      "間の地の文",
      "<<<<<<< HEAD",
      "C",
      "=======",
      "D",
      ">>>>>>> origin/main",
    ].join("\n");

    expect(parseConflicts(text).hunks).toHaveLength(2);
  });

  test("diff3形式の共通の祖先も読む", () => {
    const text = [
      "<<<<<<< HEAD",
      "新しいこちら",
      "||||||| base",
      "もとの文",
      "=======",
      "新しいあちら",
      ">>>>>>> origin/main",
    ].join("\n");

    const hunk = parseConflicts(text).hunks[0];

    expect(hunk.base).toEqual(["もとの文"]);
    expect(hunk.ours).toEqual(["新しいこちら"]);
    expect(hunk.theirs).toEqual(["新しいあちら"]);
  });

  test("閉じていないマーカーは、想像で補わず不正として報告する", () => {
    // 手で編集途中の可能性が高い。読み解こうとすると誤った版を採用させる
    const text = ["<<<<<<< HEAD", "書きかけ", "=======", "途中"].join("\n");
    const parsed = parseConflicts(text);

    expect(parsed.hunks).toHaveLength(0);
    expect(parsed.malformed).toBe(true);
  });

  test("競合の無い本文は0件", () => {
    const parsed = parseConflicts("　ただの本文。\n　二行目。");

    expect(parsed.hunks).toHaveLength(0);
    expect(parsed.malformed).toBe(false);
  });

  test("7個ちょうどでない記号を取り違えない", () => {
    // 小説本文に「=====」のような区切り線が出ることがある
    const text = ["=====", "======", "========", "　本文"].join("\n");

    expect(parseConflicts(text).hunks).toHaveLength(0);
  });
});

describe("選んだ側で本文を組み立てる", () => {
  test("この環境の版だけを残す", () => {
    expect(resolveConflicts(CONFLICTED, "ours")).toBe(
      ["　朝の光が差し込んだ。", "　灯は歩き出した。", "　外は静かだった。"].join(
        "\n"
      )
    );
  });

  test("別環境の版だけを残す", () => {
    expect(resolveConflicts(CONFLICTED, "theirs")).toBe(
      [
        "　朝の光が差し込んだ。",
        "　灯はゆっくりと歩き出した。",
        "　外は静かだった。",
      ].join("\n")
    );
  });

  test("マーカーが1つも残らない", () => {
    const resolved = resolveConflicts(CONFLICTED, "ours");

    expect(resolved).not.toContain("<<<<<<<");
    expect(resolved).not.toContain("=======");
    expect(resolved).not.toContain(">>>>>>>");
  });

  test("複数箇所すべてに同じ選択を適用する", () => {
    // 1ファイルの中で版が混ざると前後のつながりが壊れる
    const text = [
      "<<<<<<< HEAD",
      "A",
      "=======",
      "B",
      ">>>>>>> origin/main",
      "間",
      "<<<<<<< HEAD",
      "C",
      "=======",
      "D",
      ">>>>>>> origin/main",
    ].join("\n");

    expect(resolveConflicts(text, "theirs")).toBe(["B", "間", "D"].join("\n"));
  });

  test("片側が空の削除競合でも壊れない", () => {
    const text = [
      "前",
      "<<<<<<< HEAD",
      "=======",
      "追加された行",
      ">>>>>>> origin/main",
      "後",
    ].join("\n");

    expect(resolveConflicts(text, "ours")).toBe(["前", "後"].join("\n"));
    expect(resolveConflicts(text, "theirs")).toBe(
      ["前", "追加された行", "後"].join("\n")
    );
  });

  test("競合が無ければそのまま返す", () => {
    expect(resolveConflicts("　本文だけ。", "ours")).toBe("　本文だけ。");
  });
});

/**
 * 「両方とも残す」の別ファイルの名前（作者の裁定、2026-10-11「日時の名前」）。
 *
 * それまでは git の印を32字で切って名前に入れていたので、
 * `episode_9999_同期の確認.conflict-origin-main-本文-episode_9999_同期の.md`
 * のように途中で切れていた。
 */
describe("両方とも残すときのファイル名", () => {
  // 月は0始まり。2026-10-11 0:45
  const when = new Date(2026, 9, 11, 0, 45);

  test("元の名前.conflict-年-月-日-時分.拡張子 になる", () => {
    expect(sideFileName("episode_9999_同期の確認.md", when)).toBe(
      "episode_9999_同期の確認.conflict-2026-10-11-0045.md"
    );
  });

  test("拡張子は元のまま（.txt なら .txt）", () => {
    expect(sideFileName("007_湖畔の誓い.txt", when)).toBe(
      "007_湖畔の誓い.conflict-2026-10-11-0045.txt"
    );
  });

  test("原稿の走査から外す目印が付く", () => {
    expect(isConflictSideFile(sideFileName("008.txt", when))).toBe(true);
  });

  test("同じ名前があれば -2, -3 を付ける（前の写しを潰さない）", () => {
    const first = sideFileName("008.txt", when);
    expect(sideFileName("008.txt", when, new Set([first]))).toBe(
      "008.conflict-2026-10-11-0045-2.txt"
    );
    expect(
      sideFileName(
        "008.txt",
        when,
        new Set([first, "008.conflict-2026-10-11-0045-2.txt"])
      )
    ).toBe("008.conflict-2026-10-11-0045-3.txt");
  });
});

describe("どちらの文を残すかの案内", () => {
  test("左右がどちらの文かと、違う箇所の数を言う", () => {
    const text = describeChoicePlaceholder(parseConflicts(CONFLICTED));
    expect(text).toContain("左がこのパソコン、右がもう1台の文です");
    expect(text).toContain("1か所");
  });

  test("印を読めないときは数を出さない", () => {
    expect(describeChoicePlaceholder(parseConflicts("本文だけ。"))).toBe(
      "左がこのパソコン、右がもう1台の文です"
    );
  });
});

describe("競合の説明", () => {
  test("箇所数を伝える", () => {
    expect(describeConflict(parseConflicts(CONFLICTED))).toContain("1か所");
  });

  test("閉じていない場合は手で確認するよう促す", () => {
    const parsed = parseConflicts("<<<<<<< HEAD\n途中");

    expect(describeConflict(parsed)).toContain("手動で確認");
  });
});

/**
 * 片側だけを残すバイト列（`keepConflictSide`）。原稿に置く中身なので、**残す行は1バイトも変えない**
 */
describe("印の入ったファイルから、片側の文だけを残す（バイトのまま）", () => {
  const latin = (text: string): Uint8Array => Uint8Array.from(text, (one) => one.charCodeAt(0));
  const keep = (text: string, side: "ours" | "theirs", withoutNewline = false): string | undefined => {
    const kept = keepConflictSide(latin(text), side, withoutNewline);
    return kept && String.fromCharCode(...kept);
  };
  const body = "a\r\n<<<<<<< HEAD\r\no1\r\no2\r\n=======\r\nt1\r\n>>>>>>> origin/main\r\nz";

  test("改行（CRLF）と、末尾の改行の無い形を保つ", () => {
    expect(keep(body, "ours")).toBe("a\r\no1\r\no2\r\nz");
    expect(keep(body, "theirs")).toBe("a\r\nt1\r\nz");
  });

  test("2台で文字コードが違っても、選んだ側のバイトをそのまま残す（Shift_JIS と UTF-8）", () => {
    const sjis = [0x82, 0xa0, 0x83, 0x5c, 0x0a];
    const utf8 = [...new TextEncoder().encode("あソ\n")];
    const mixed = Uint8Array.from([...latin("<<<<<<< HEAD\n"), ...sjis, ...latin("=======\n"), ...utf8, ...latin(">>>>>>> x\n")]);
    expect([...(keepConflictSide(mixed, "ours") ?? [])]).toEqual(sjis);
    expect([...(keepConflictSide(mixed, "theirs") ?? [])]).toEqual(utf8);
  });

  test("末尾の文がぶつかったとき、git が印のために足した改行を戻す", () => {
    const text = "a\n<<<<<<< HEAD\no\n=======\nt\n>>>>>>> x\n";
    expect(keep(text, "ours", true)).toBe("a\no");
    expect(keep(text, "ours")).toBe("a\no\n");
    // ぶつかった所のあとに文があるなら、足されていない
    expect(keep(`${text}z\n`, "ours", true)).toBe("a\no\nz\n");
  });

  test("共通の祖先の入る形（diff3）でも、祖先の行を残さない", () => {
    expect(keep("<<<<<<< a\no\n||||||| b\nbase\n=======\nt\n>>>>>>> c\n", "ours")).toBe("o\n");
    expect(keep("<<<<<<< a\no\n||||||| b\nbase\n=======\nt\n>>>>>>> c\n", "theirs")).toBe("t\n");
  });

  test("本文の飾りの線（8つ・「=======」だけ・後ろに字の続く線）を印と取り違えない", () => {
    const decorated = "=======\n<<<<<<<<\n<<<<<<< a\no\n=======あ\n=======\nt\n>>>>>>> c\n=======\n";
    expect(keep(decorated.replace("あ", "x"), "ours")).toBe("=======\n<<<<<<<<\no\n=======x\n=======\n");
  });

  test("閉じていない印・印の無い本文は、想像で補わず undefined", () => {
    expect(keep("<<<<<<< a\no\n=======\nt\n", "ours")).toBeUndefined();
    expect(keep("<<<<<<< a\n<<<<<<< b\no\n=======\nt\n>>>>>>> c\n", "ours")).toBeUndefined();
    expect(keep("ただの本文\n".replace(/[^\n]/g, "x"), "ours")).toBeUndefined();
  });

  test("文として組む `resolveConflicts` と、同じ文になる", () => {
    const text = "a\n<<<<<<< a\no\n=======\nt\n>>>>>>> c\nb\n<<<<<<< a\n=======\nt2\n>>>>>>> c\nz\n";
    for (const side of ["ours", "theirs"] as const) expect(keep(text, side)).toBe(resolveConflicts(text, side));
  });
});
