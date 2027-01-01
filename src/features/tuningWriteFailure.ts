import type { TuningWriteOutcome } from "../core/modelTuning";
import { TUNING_STORE_FILE } from "../core/modelTuningStore";

/**
 * 台帳へ書けなかった理由を、作者の言葉にする（作者の報告、2026-09-19）。
 *
 * **札をそのまま出さない。** `unreadable` と `lost` では打つ手がまるで
 * 違う——前者は台帳のファイルを直すまで何度測っても入らないし、後者は
 * 開いている窓を1つにすれば入る。区別を伝えないと、作者は「また12分
 * 測る」以外の手を思いつけない。
 *
 * **読める長さの測定（`features/measureContext.ts`）と、仕事に近い形の
 * 測定（`features/tuningStageRunners.ts`）の両方が使う**ので、ここへ出した
 * （写すと、片方だけ言い回しが古くなる）。
 */
export function describeTuningWriteFailure(outcome: TuningWriteOutcome): string {
  switch (outcome) {
    case "written":
      return "";
    case "unreadable":
      return (
        `AIチューニングの記録（拡張機能の保存場所の ${TUNING_STORE_FILE}）が` +
        "読み込めない形式になっているため、上書きせずに中止しました。" +
        "内容を直すか、メニューの「環境設定 → 初回設定 → AIチューニング削除」で" +
        "作り直してから測り直してください。"
      );
    case "no_store":
      return (
        "AIチューニングの記録の保存先が使えないため、保存できませんでした。" +
        "拡張機能をインストールし直すか、VS Code を開き直してから測り直してください。"
      );
    case "lost":
      return (
        "AIチューニングの記録を保存しましたが、残りませんでした。" +
        "ほかの VS Code のウィンドウが同じ記録を保存している可能性があります。" +
        "ウィンドウを1つにしてから測り直してください。"
      );
  }
}
