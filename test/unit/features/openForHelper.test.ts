import { beforeEach, describe, expect, test, vi } from "vitest";
import { helperGuideText, withHelperMark, withoutHelperMark } from "../../../src/core/helperGuide";
import { openForHelper } from "../../../src/features/openForHelper";
import { env, window } from "../support/vscodeStub";

/** ヘルパー用にコピーしたあと、画面を開く前の案内（受付 T0105、D0328） */
const URLS = {
  kakuyomu: "https://kakuyomu.jp/my/works/1/episodes/new",
  narou: "https://syosetu.com/draftepisode/input/ncode/1/",
};

interface Row {
  label: string;
  button?: string;
}

let shown: { rows: Row[]; title: string }[] = [];
const answerWith = (button: string | undefined): void => {
  Object.assign(window, {
    showQuickPick: async (rows: Row[], options?: { title?: string }) => {
      shown.push({ rows, title: options?.title ?? "" });
      return rows.find((row) => button !== undefined && row.button === button);
    },
  });
};

describe("ヘルパーの案内", () => {
  beforeEach(() => {
    shown = [];
    env.opened.length = 0;
    vi.restoreAllMocks();
  });

  test("カクヨム・アルファポリスは窓を出さず、URL に印を付けて開く", async () => {
    answerWith(undefined);
    expect(await openForHelper(URLS.kakuyomu, { site: "kakuyomu", label: "カクヨム", screen: "post" })).toBe(true);
    expect(shown).toHaveLength(0);
    expect(env.opened.map(String)).toEqual([`${URLS.kakuyomu}#novelai-helper`]);
  });

  test("貼り込めない画面（作品の管理画面）には印を付けない", async () => {
    answerWith(undefined);
    await openForHelper(URLS.kakuyomu, { site: "kakuyomu", label: "カクヨム", screen: "list" });
    expect(env.opened.map(String)).toEqual([URLS.kakuyomu]);
  });

  test("なろうは開く前に窓で伝え、［開く］で印の無い URL を開く", async () => {
    answerWith("開く");
    expect(await openForHelper(URLS.narou, { site: "narou", label: "小説家になろう", screen: "post" })).toBe(true);
    expect(shown[0].title).toContain("小説家になろうの投稿画面を開きます");
    const text = shown[0].rows.map((row) => row.label).join("");
    expect(text).toContain("統合小説執筆環境ヘルパー");
    expect(text).toContain("アイコンを押してください");
    expect(shown[0].rows.map((row) => row.button)).toContain("開く（以降は訊かない）");
    expect(env.opened.map(String)).toEqual([URLS.narou]);
  });

  test("取りやめたら開かない", async () => {
    answerWith(undefined);
    expect(await openForHelper(URLS.narou, { site: "narou", label: "小説家になろう", screen: "post" })).toBe(false);
    expect(env.opened).toHaveLength(0);
  });

  test("もう # の付いた URL には足さない", () => {
    expect(withHelperMark("https://example.com/a#b")).toBe("https://example.com/a#b");
  });

  test("登録するときは印だけを落とし、ほかの # は残す", () => {
    expect(withoutHelperMark(withHelperMark(URLS.kakuyomu))).toBe(URLS.kakuyomu);
    expect(withoutHelperMark("https://example.com/a#b")).toBe("https://example.com/a#b");
  });

  test("案内に、コピーした物と、作者が押す物が入る", () => {
    const { detail } = helperGuideText({
      site: "ネオページ", screen: "作品の登録画面", contents: "作品名・あらすじ・タグ", helperName: "ヘルパー", own: "ジャンルと登録のボタン",
    });
    expect(detail).toContain("作品名・あらすじ・タグをコピーしました。");
    expect(detail).toContain("ジャンルと登録のボタンは、ご自身で押してください。");
  });
});
