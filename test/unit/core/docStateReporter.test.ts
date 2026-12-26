import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { createDocStateReporter } from "../../../src/core/docStateReporter";

/** 文書に未保存があるかを画面へ知らせる（上の［保存］の字。設計書6.124.4） */

function reporter() {
  const env = { ready: true, unsaved: false, posted: [] as boolean[] };
  const made = createDocStateReporter({
    isReady: () => env.ready,
    isUnsaved: () => env.unsaved,
    post: (unsaved) => env.posted.push(unsaved),
  });
  return { env, ...made };
}

describe("未保存かの知らせ", () => {
  test("替わったときだけ送る（打鍵のたびに同じ値を送らない）", () => {
    const h = reporter();
    h.report();
    h.report();
    h.env.unsaved = true;
    h.report();
    h.report();
    h.env.unsaved = false;
    h.report();
    expect(h.env.posted).toEqual([false, true, false]);
  });

  test("画面が動き出す前には送らず、動き出したら今の値を送る", () => {
    const h = reporter();
    h.env.ready = false;
    h.env.unsaved = true;
    h.report();
    expect(h.env.posted).toEqual([]);
    h.env.ready = true;
    h.report();
    expect(h.env.posted).toEqual([true]);
  });

  test("読み込み直した画面へは、同じ値でも送り直す", () => {
    const h = reporter();
    h.report();
    h.resend();
    expect(h.env.posted).toEqual([false, false]);
  });
});

/*
  つなぎは源の形で見張る（`resolveCustomTextEditor` を代役で組むには依存が多すぎる。
  manuscriptStaleUpdateHost.test.ts と同じやり方）
*/
describe("原稿エディターのつなぎ", () => {
  const source = readFileSync("src/features/manuscriptEditor.ts", "utf8");
  const after = (mark: string, length: number): string => {
    const at = source.indexOf(mark);
    expect(at, `${mark} が見つからない（形が変わったらこのテストを直す）`).toBeGreaterThan(-1);
    return source.slice(at, at + length);
  };

  test("未保存かは hasUnsavedEdits で見る（isDirty は本体と食い違うことがある）", () => {
    expect(after("createDocStateReporter({", 200)).toContain("isUnsaved: () => hasUnsavedEdits(document)");
  });

  test("打った字の返事（editApplied）より先に送る（逆だと、打った直後に一瞬「保存済み」と出る）", () => {
    const body = after("const reportApplied = (ack: EditAck): void => {", 900);
    expect(body.indexOf("docState.report();")).toBeGreaterThan(-1);
    const reply = body.indexOf("panel.webview.postMessage({ ...ack, ");
    expect(reply, "返事を送る所が見つからない（形が変わったらこのテストを直す）").toBeGreaterThan(-1);
    expect(body.indexOf("docState.report();")).toBeLessThan(reply);
  });

  test("文書の変更は、まとめて送る本文を待たずに知らせる", () => {
    const body = after("vscode.workspace.onDidChangeTextDocument((event) => {\n        if (event.document.uri", 4000);
    expect(body.indexOf("docState.report();")).toBeGreaterThan(-1);
    expect(body.indexOf("docState.report();")).toBeLessThan(body.indexOf("scheduleSend();"));
  });

  test("保存のあと、タブの未保存の印が下りたときにも見直す", () => {
    expect(source).toContain("tabGroups.onDidChangeTabs(() => docState.report())");
    expect(after("savedCount += 1;", 60)).toContain("docState.report();");
  });

  test("画面が立ち上がったとき・表示に戻ったときは送り直す", () => {
    expect(after("webviewReady = true;", 60)).toContain("docState.resend();");
    expect(after("if (event.webviewPanel.visible) {\n          void send();", 100)).toContain("docState.resend();");
  });
});
