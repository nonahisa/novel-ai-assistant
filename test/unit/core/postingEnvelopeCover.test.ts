import { describe, expect, test } from "vitest";
import {
  buildPostingEnvelope,
  parsePostingEnvelope,
  postingCoverProblem,
  type PostingEnvelopeImage,
} from "../../../src/core/postingEnvelope";
import { bytesToBase64 } from "../../../src/core/noteEnvelope";

/**
 * note の封筒の扉絵（`cover`。ヘルパー 1.3.0 との取り決め 2026-12-12。設計書6.122）。
 *
 * - note の封筒にだけ付く（ほかのサイトの封筒に渡したら組み立てで止める）
 * - 末尾に、あるときだけ付く（扉絵の無い封筒は足す前と1バイトも変わらない）
 * - 1枚 10MB・images との合計 25MB・mime と頭の印の一致を、ヘルパーと同じ式で見る
 */

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
const pngData = bytesToBase64(Uint8Array.from([...PNG_HEAD, 1, 2, 3, 4, 5, 6, 7, 8]));
const jpegData = bytesToBase64(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]));
const MB = 1024 * 1024;

/** ヘルパーが base64 から見積もる大きさがちょうど bytes になる、PNG の頭を持つ base64 */
function pngOfHelperBytes(bytes: number): string {
  // 4字で3バイト。bytes が3の倍数なら詰め物なしでちょうど
  const head = bytesToBase64(Uint8Array.from([...PNG_HEAD, 0, 0])); // 18バイト＝24字
  return head + "A".repeat(((bytes - 18) / 3) * 4);
}

const base = { site: "note" as const, title: "雨の日", body: "本文" };

describe("扉絵を封筒へ載せる", () => {
  test("note の封筒の末尾に、mime と data だけで付く", () => {
    const json = buildPostingEnvelope({ ...base, cover: { mime: "image/png", data: pngData } });
    expect(json.endsWith(`,"cover":{"mime":"image/png","data":"${pngData}"}}`)).toBe(true);
    expect(JSON.parse(json).cover).toEqual({ mime: "image/png", data: pngData });
  });

  test("扉絵が無い・null の note の封筒は、足す前と1バイトも変わらない", () => {
    const before = buildPostingEnvelope(base);
    expect(buildPostingEnvelope({ ...base, cover: null })).toBe(before);
    expect(buildPostingEnvelope({ ...base, cover: undefined })).toBe(before);
    expect(before).toBe('{"novelai-post":1,"site":"note","title":"雨の日","body":"本文"}');
  });

  test.each(["kakuyomu", "alphapolis"] as const)("note 以外（%s）の封筒に渡したら止める", (site) => {
    expect(() => buildPostingEnvelope({ ...base, site, cover: { mime: "image/png", data: pngData } })).toThrow(
      /note の封筒にだけ/
    );
  });

  test("mime と中身の頭の印が食い違うと止める", () => {
    expect(() => buildPostingEnvelope({ ...base, cover: { mime: "image/png", data: jpegData } })).toThrow(/mismatch/);
    expect(postingCoverProblem({ mime: "image/jpeg", data: jpegData }, 0)).toBeUndefined();
  });

  test("頭に data: を付けた base64・空・GIF は断る", () => {
    expect(postingCoverProblem({ mime: "image/png", data: `data:image/png;base64,${pngData}` }, 0)).toBe("bad-data");
    expect(postingCoverProblem({ mime: "image/png", data: "" }, 0)).toBe("bad-data");
    expect(postingCoverProblem({ mime: "image/gif", data: pngData }, 0)).toBe("bad-mime");
    expect(postingCoverProblem("文字列", 0)).toBe("bad-shape");
  });

  test("1枚 10MB はちょうどなら通り、1バイトでも超えれば断る（ヘルパーと同じ式）", () => {
    expect(postingCoverProblem({ mime: "image/png", data: pngOfHelperBytes(10 * MB - 1) }, 0)).toBeUndefined();
    expect(postingCoverProblem({ mime: "image/png", data: pngOfHelperBytes(10 * MB + 2) }, 0)).toBe("too-large");
  });

  test("images との合計 25MB を超えると断る（扉絵も合計に入れる）", () => {
    const cover = { mime: "image/png" as const, data: pngOfHelperBytes(3 * MB) };
    expect(postingCoverProblem(cover, 22 * MB)).toBeUndefined();
    expect(postingCoverProblem(cover, 22 * MB + 1)).toBe("total-too-large");

    // 組み立ても、載せた images の大きさを数える
    const images: PostingEnvelopeImage[] = [
      { ref: "1", mime: "image/png", data: pngOfHelperBytes(9 * MB + 2) },
      { ref: "2", mime: "image/png", data: pngOfHelperBytes(9 * MB + 2) },
    ];
    const html = '<img data-ref="1"><img data-ref="2">';
    expect(() =>
      buildPostingEnvelope({ ...base, html, images, cover: { mime: "image/png", data: pngOfHelperBytes(7 * MB) } })
    ).toThrow(/total-too-large/);
    expect(() =>
      buildPostingEnvelope({ ...base, html, images, cover: { mime: "image/png", data: pngOfHelperBytes(6 * MB) } })
    ).not.toThrow();
  });
});

describe("扉絵を読む（ヘルパーと同じ読み方）", () => {
  test("note の封筒の扉絵を往復で読める", () => {
    const json = buildPostingEnvelope({ ...base, cover: { mime: "image/png", data: pngData } });
    expect(parsePostingEnvelope(json)?.cover).toEqual({ mime: "image/png", data: pngData });
  });

  test("崩れた扉絵は捨て、封筒ごとは捨てない", () => {
    const raw = JSON.parse(buildPostingEnvelope(base)) as Record<string, unknown>;
    const parsed = parsePostingEnvelope(JSON.stringify({ ...raw, cover: { mime: "image/png", data: jpegData } }));
    expect(parsed).not.toBeNull();
    expect(parsed?.cover).toBeUndefined();
    expect(parsed?.body).toBe("本文");
  });

  test("note 以外の封筒の扉絵は読まない", () => {
    const raw = JSON.parse(buildPostingEnvelope({ ...base, site: "kakuyomu" })) as Record<string, unknown>;
    const parsed = parsePostingEnvelope(JSON.stringify({ ...raw, cover: { mime: "image/png", data: pngData } }));
    expect(parsed?.cover).toBeUndefined();
  });
});
