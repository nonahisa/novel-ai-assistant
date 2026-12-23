import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

/**
 * 断られて画面にしか無い字を、届いた本文で描き直す前に［戻す］の帯へ控える（設計書6.25.9。2026-12-23）。
 *
 * 断られた便も「裁き終えた番号」に入るので、次に届く本文は「打った字より古い本文」の門を通る。
 * 控えずに描き直すと、4秒後の送り直しは打った字の無い本文を送り、差が無いので「入った」と返って、
 * 未送信の控えまで片づいていた（打った字がどこにも残らない）。
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
const code = html.slice(html.indexOf("<script"));
const block = code.slice(code.indexOf("/* refusedEdit:start */"), code.indexOf("/* refusedEdit:end */"));

function harness(shown: string, state: { refused: boolean; waiting: boolean; composing?: boolean }) {
  const offered: string[] = [];
  const api = new Function(
    "env",
    `
    let unconfirmed = env.waiting ? { seq: 3, since: 0 } : null;
    let composing = env.composing;
    function screenText() { return env.shown; }
    function offerConflict(text) { env.offered.push(text); }
    ${block}
    editRefused = env.refused;
    return { keep: keepRefusedText, refused: () => editRefused };
    `
  )({ ...state, composing: state.composing === true, shown, offered }) as {
    keep(text: string): void;
    refused(): boolean;
  };
  return { ...api, offered };
}

const DOC = "男は意外にも～～若かった。";
const TYPED = "男は意外にも〜〜〜若かった。";

describe("断られた字を、描き直しの前に控える", () => {
  it("画面の字と違う本文が届いたら、画面の字を帯へ控える", () => {
    const h = harness(TYPED, { refused: true, waiting: true });
    h.keep(DOC);
    expect(h.offered).toEqual([TYPED]);
    // 同じ字を何度も控えない
    h.keep(DOC);
    expect(h.offered).toEqual([TYPED]);
  });

  it("届いた本文に字が入っていれば控えない（改行の形の違いは見ない）", () => {
    const h = harness("一行目\n二行目", { refused: true, waiting: true });
    h.keep("一行目\r\n二行目");
    expect(h.offered).toEqual([]);
  });

  it("断られていない・全部届いたあと・変換中は控えない", () => {
    for (const state of [
      { refused: false, waiting: true },
      { refused: true, waiting: false },
      { refused: true, waiting: true, composing: true },
    ]) {
      const h = harness(TYPED, state);
      h.keep(DOC);
      expect(h.offered).toEqual([]);
    }
  });
});

describe("受け口での使い方", () => {
  it("控えるのは、古い本文を捨てる門のあと、current と描き直しの前", () => {
    const listener = code.slice(code.indexOf('window.addEventListener("message", function (event) {'));
    const gate = listener.indexOf("updateBehindTyping(message.handledSeq");
    const keep = listener.indexOf("keepRefusedText(message.text);");
    expect(gate).toBeGreaterThan(-1);
    expect(keep).toBeGreaterThan(gate);
    expect(keep).toBeLessThan(listener.indexOf("current = message.text"));
    expect(keep).toBeLessThan(listener.indexOf("composeTakeIncoming(message.text"));
  });

  it("印は断られた返事で立ち（読み取り専用は除く）、全部届いたら下りる", () => {
    const take = code.slice(code.indexOf("function takeEditApplied(message) {"), code.indexOf("function checkUnsent() {"));
    expect(take).toMatch(/if \(readonly\) paintUnsent\(\);[\s\S]*?else editRefused = true;/);
    expect(take).toMatch(/unconfirmed = null;\s*editRefused = false;/);
  });
});
