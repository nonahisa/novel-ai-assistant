import { describe, expect, test } from "vitest";
import { checkNewWorkName, hasForbiddenFolderChars } from "../../../src/core/newWorkName";
import { checkWorkTitle } from "../../../src/core/setupRequest";

/**
 * 新規作品の名前の決まり（設計書6.97.9）。
 *
 * 名前と種類を1つの窓で訊く（`features/newWorkDialog.ts`）。窓は打つたびにこの関数で
 * 確かめ、断っている間は Enter で決まらない。**フォルダー名になる**ので、使えない字と、
 * 置き場に同じ名前のフォルダーがあるときを、作る前に断る（作ってから失敗すると、
 * 作者は窓をもう一度開いて名前から打ち直すことになる）。
 */

describe("checkNewWorkName", () => {
  test("ふつうの名前は通り、前後の空白は落として返す", () => {
    expect(checkNewWorkName("雨の駅", [])).toEqual({ ok: true, title: "雨の駅" });
    // 全角の空白も前後なら落とす（貼り付けたときに紛れ込む）
    expect(checkNewWorkName("　 雨の駅 　", [])).toEqual({ ok: true, title: "雨の駅" });
  });

  test("中の空白はそのまま残す", () => {
    expect(checkNewWorkName("雨の駅 第二部", [])).toEqual({ ok: true, title: "雨の駅 第二部" });
  });

  test("空・空白だけは断る（空の印つき）", () => {
    for (const value of ["", "   ", "　　"]) {
      const result = checkNewWorkName(value, []);
      expect(result.ok, JSON.stringify(value)).toBe(false);
      if (!result.ok) {
        expect(result.empty).toBe(true);
        expect(result.reason).toBe("作品名を入力してください");
      }
    }
  });

  test("フォルダー名に使えない字を断る", () => {
    for (const ch of ["/", "\\", ":", "*", "?", '"', "<", ">", "|"]) {
      const result = checkNewWorkName(`雨${ch}駅`, []);
      expect(result.ok, ch).toBe(false);
      if (!result.ok) {
        expect(result.empty).toBe(false);
        expect(result.reason).toContain("使えない文字");
      }
    }
  });

  test("置き場に同じ名前のフォルダーがあれば断る（置き場の名前を添える）", () => {
    const result = checkNewWorkName("雨の駅", ["雨の駅", "星の港"], "小説");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.empty).toBe(false);
      expect(result.reason).toBe("「小説」に「雨の駅」がもうあります。別の名前にしてください");
    }
  });

  test("同じ名前は、前後の空白を落としてから比べる", () => {
    expect(checkNewWorkName(" 雨の駅 ", ["雨の駅"]).ok).toBe(false);
  });

  test("英字の大文字と小文字は同じとみなす（Windows では同じフォルダーになる）", () => {
    expect(checkNewWorkName("Rain", ["rain"]).ok).toBe(false);
  });

  test("合成済みと分解した仮名も同じとみなす（Mac のファイル名は分解して返る）", () => {
    // 「ガ」を「カ」＋濁点の2字で書いたフォルダー名
    const decomposed = "ガラス";
    expect(checkNewWorkName("ガラス", [decomposed]).ok).toBe(false);
  });

  test("置き場の名前が無ければ、置き場を名指ししない文で断る", () => {
    const result = checkNewWorkName("雨の駅", ["雨の駅"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("「雨の駅」はもうあります。別の名前にしてください");
  });

  test("一部が重なるだけの名前は通す", () => {
    expect(checkNewWorkName("雨の駅2", ["雨の駅"]).ok).toBe(true);
  });
});

describe("Claude Code からの依頼と同じ決まり", () => {
  test("使えない字の決まりは1つ（依頼の受け口も同じ字を断る）", () => {
    for (const ch of ["/", "\\", ":", "*", "?", '"', "<", ">", "|"]) {
      expect(hasForbiddenFolderChars(`a${ch}b`), ch).toBe(true);
      expect(checkWorkTitle(`a${ch}b`), ch).toBeDefined();
    }
    expect(hasForbiddenFolderChars("雨の駅")).toBe(false);
    expect(checkWorkTitle("雨の駅")).toBeUndefined();
  });
});
