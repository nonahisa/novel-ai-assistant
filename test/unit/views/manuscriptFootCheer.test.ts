import { describe, expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

/**
 * 原稿エディターの字数と「目標に届きました」（設計書6.3.8・6.124.4）。
 *
 * **書いている最中の画面には何も飛ばさない**のが作者の裁定である。
 * 上の1行では今日の数を緑にして「✓」を付けるだけにし、文は字数の内訳のいちばん上に出す。
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
const script = (() => {
  const found = html.match(/<script nonce="NONCE123">([\s\S]*?)<\/script>/);
  if (!found) throw new Error("スクリプトが見つかりません");
  return found[1];
})();

interface Counts {
  file: number | null;
  today: number | null;
  cheer: string;
}

/** 本物の paintCounts を動かして、上の1行の字と「届いた」の印を返す */
function top(input: Counts): { text: string; reached: boolean; panel: string } {
  const block = script.slice(script.indexOf("/* counts:start */"), script.indexOf("/* counts:end */"));
  return new Function(
    "input",
    `
    const elements = {};
    function byId(id) {
      return (elements[id] ??= {
        textContent: "",
        names: new Set(),
        classList: {
          add: (name) => elements[id].names.add(name),
          remove: (name) => elements[id].names.delete(name),
        },
        replaceChildren: (...nodes) => { elements[id].textContent = nodes.map((node) => node.textContent).join(""); },
      });
    }
    const document = {
      getElementById: byId,
      createElement: () => ({ textContent: "" }),
      createTextNode: (textContent) => ({ textContent }),
    };
    const size = 16;
    const countsLabel = byId("counts"), cheerLabel = byId("cheer");
    ${block}
    // 2回描いても、前の日の印が残らないこと（届いた日 → 日が替わった）
    footFile = 1; footToday = 1; cheerLabel.textContent = "前の日の一言";
    paintCounts();
    footFile = input.file; footToday = input.today; cheerLabel.textContent = input.cheer;
    paintCounts();
    return {
      text: byId("countsMain").textContent + byId("countsToday").textContent,
      reached: byId("countsToday").names.has("reached"),
      panel: countsLabel.textContent,
    };
    `
  )(input) as { text: string; reached: boolean; panel: string };
}

describe("上の1行の字数", () => {
  test("この話の字数と、今日書いた量を出す", () => {
    expect(top({ file: 1234, today: 120, cheer: "" })).toMatchObject({ text: "1,234字・今日 +120", reached: false });
    expect(top({ file: 1234, today: 0, cheer: "" }).text).toBe("1,234字・今日 0");
    expect(top({ file: 1234, today: -1200, cheer: "" }).text).toBe("1,234字・今日 -1,200");
  });

  test("記録を止めている作者には「今日」を出さない（0 とも書かない）", () => {
    const shown = top({ file: 1234, today: null, cheer: "" });
    expect(shown.text).toBe("1,234字");
    expect(shown.panel).not.toContain("今日");
  });

  test("字数がまだ届いていなければ、数を書かない", () => {
    expect(top({ file: null, today: null, cheer: "" }).text).toBe("字数");
  });

  test("目標に届いた日は、今日の量に印を付けるだけ（文は出さない）", () => {
    const shown = top({ file: 1234, today: 120, cheer: "今日の目標に届きました" });
    expect(shown.text).toBe("1,234字・今日 +120 ✓");
    expect(shown.reached).toBe(true);
    expect(html).toMatch(/#countsToday\.reached \{ color: var\(--vscode-testing-iconPassed/);
  });
});

describe("目標に届いた日の一言", () => {
  test("字数の内訳のいちばん上に置く", () => {
    const panel = html.slice(html.indexOf('<div id="countsPanel"'), html.indexOf('<div id="surface">'));
    expect(panel.indexOf('id="cheer"')).toBeGreaterThan(0);
    expect(panel.indexOf('id="cheer"')).toBeLessThan(panel.indexOf('id="counts"'));
  });

  test("字数と一緒に届いた一言を出し、無ければ消す", () => {
    expect(script).toContain('document.getElementById("cheer")');
    expect(script).toContain('typeof message.cheer === "string" ? message.cheer : ""');
    expect(html).toContain("#cheer:empty { display: none; }");
  });

  test("原稿エディターでは風船も花火も描かない", () => {
    // （Canvas は字幅を測るのに前から使っているので、ここでは見ない）
    expect(script).not.toContain("celebrate");
    expect(script).not.toContain("requestAnimationFrame(frame)");
  });
});
