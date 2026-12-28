import type { Frame } from "playwright-core";
import { KEEP_CHORD_FOCUS_SOURCE } from "../../../src/views/chordFocusScript";

/** 製品では Mac のときだけ入る「⌘B のあとの焦点の戻し」を、ほかの OS の試験でも働かせる（Mac では製品のまま） */
export async function watchChordFocus(frame: Frame): Promise<void> {
  if (process.platform === "darwin") return;
  await frame.evaluate(`(function () { ${KEEP_CHORD_FOCUS_SOURCE}\nkeepChordFocus(window, function () {}); })()`);
}
