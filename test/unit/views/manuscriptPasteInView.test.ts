/**
 * 組んで書く面に長い平文を貼ると、カーソルが画面の外に残る（2026-12-26 に画面を出さない Edge で再現。
 * 縦書き・横書きとも、30行の貼り付けで起きた）。
 *
 * 貼り付けは execCommand で入れるが、Chromium は貼った字の終わりを見える所まで送らない。
 * 台本から本物の composeInsertPlain を切り出して、入れたあとに終わりの位置へ寄せることを見る。
 */
import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

const html = buildManuscriptEditorHtml("nonce", "csp");
const source = ["composeInsertPlain", "composeShowPasted"]
  .map((name) => new RegExp("^ {2}function " + name + "\\([\\s\\S]*?^ {2}\\}$", "m").exec(html)?.[0] ?? "")
  .join("\n");

function paste(text: string, options: { exec: boolean; locked?: boolean }) {
  const calls: string[] = [];
  new Function(
    "calls",
    "text",
    "exec",
    "locked",
    `
    let length = 3;
    function refuseWhileReviewLocked() { return locked; }
    function composeNormalizeText(value) { return value; }
    const document = {
      execCommand(name, ui, value) { if (exec) { length += value.length; calls.push("入れた"); } return exec; },
      createTextNode: (value) => ({ value }),
    };
    const window = { getSelection: () => ({
      rangeCount: 1,
      getRangeAt: () => ({ deleteContents() {}, insertNode(node) { length += node.value.length; calls.push("入れた"); } }),
      collapseToEnd() {},
    }) };
    function composeSend() { calls.push("送った"); }
    function composeSelectionNow() { return { start: length, end: length }; }
    function composeNudgeIntoView(at) { calls.push("寄せた" + at); return true; }
    ${source}
    composeInsertPlain(text);
    `
  )(calls, text, options.exec, options.locked === true);
  return calls;
}

describe("組んで書く面の貼り付けは、貼った字の終わりを見える所へ送る", () => {
  it("入れたあとで、カーソルの所へ寄せる", () => {
    expect(paste("貼る字", { exec: true })).toEqual(["入れた", "寄せた6"]);
  });

  it("execCommand を使えず自前で差し込んだときも寄せる", () => {
    expect(paste("貼る字", { exec: false })).toEqual(["入れた", "送った", "寄せた6"]);
  });

  it("空の字・校閲中は、入れず動かさない", () => {
    expect(paste("", { exec: true })).toEqual([]);
    expect(paste("貼る字", { exec: true, locked: true })).toEqual([]);
  });
});
