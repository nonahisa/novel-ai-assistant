import {
  HELPER_GUIDE_CONFIRM_ID,
  helperGuideText,
  helperShowsBubble,
  withHelperMark,
} from "../core/helperGuide";
import type { PostingSiteId } from "../models/posting";
import { confirmRun } from "../views/notify";
import { openSiteLink } from "./openSiteLink";

export const HELPER_NAME = "統合小説執筆環境ヘルパー";

/** 開いた画面が何か。`list` は、そこから話の編集画面へ進む画面（作品の管理画面・作品の一覧） */
export type HelperScreen = "post" | "edit" | "list" | "newWork";

const SCREENS: Record<HelperScreen, { screen: string; contents: string; own: string; move?: string }> = {
  post: { screen: "投稿画面", contents: "題名と本文", own: "投稿のボタン" },
  edit: { screen: "編集画面", contents: "修正した本文", own: "保存のボタン" },
  list: {
    screen: "作品の管理画面",
    contents: "修正した本文",
    own: "保存のボタン",
    move: "この話の編集画面へ進み",
  },
  newWork: { screen: "作品の登録画面", contents: "作品名・あらすじ・タグ", own: "ジャンルと登録のボタン" },
};

/**
 * ヘルパーへ渡す形でコピーしたあと、ブラウザの画面を開く（受付 T0105、D0328）。
 *
 * ブラウザが前に出ると VS Code の案内は見えなくなるので、**開く前に**伝える。
 * カクヨム・アルファポリスは、開いた画面でヘルパーが吹き出しを出すので窓を挟まない。
 *
 * @returns 開いたか（窓で取りやめたら偽。コピーした物はクリップボードに残る）
 */
export async function openForHelper(
  url: string,
  target: { site: PostingSiteId; label: string; screen: HelperScreen }
): Promise<boolean> {
  if (helperShowsBubble(target.site)) {
    // 一覧や管理画面では貼り込めないので、そこで押してもらう吹き出しは出させない
    await openSiteLink(target.screen === "list" ? url : withHelperMark(url));
    return true;
  }
  const { message, detail } = helperGuideText({
    site: target.label,
    helperName: HELPER_NAME,
    ...SCREENS[target.screen],
  });
  if (!(await confirmRun(message, "開く", { detail, remember: { id: HELPER_GUIDE_CONFIRM_ID } }))) return false;
  await openSiteLink(url);
  return true;
}
