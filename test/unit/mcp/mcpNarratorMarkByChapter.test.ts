import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { stageNarratorMovesFs } from "../../../src/mcp/tools/narratorMoveFiles";
import {
  proofreadPrompt,
  proofreadValidate,
  scanNarratorSlips,
  viewpointNarratorFor,
} from "../../../src/mcp/tools/proofread";
import { settingsEnrichPrompt, settingsEnrichValidate } from "../../../src/mcp/tools/settingsEnrich";
import { emptyCharacter, type Character, type NarratorMark } from "../../../src/models/character";

/**
 * 作者の「地の文の語り手」の印を話ごとに使う所の、MCP の側の配線（設計書6.5.9）。
 * 作品フォルダーから人物と本文を読んで、製品と同じ関数へ印が届くまでを見る。
 *
 * 作り物は、主人公 相沢春人と後輩の蓬田がどちらも地の文で「僕」と語る作品
 * （推測は「僕」の持ち主が2人で黙る）。
 */

const FIRST = "001_坂.txt";
const SECOND = "002_窓口.txt";
const FIRST_TEXT = "　僕は坂の途中で自転車を降りた。\n　僕の足首はまだ痛む。\n　鞄の中の手紙を、僕はもう一度数えた。\n";
const SECOND_TEXT =
  "　僕は窓口で先輩の戻りを待っていた。\n　僕は釣り銭を数え、僕の湯呑みを片づけた。\n　蓬田は湯を沸かした。\n" +
  "「配達さん、お茶をどうぞ」\n";

const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

function makeWork(marks: { haruto?: NarratorMark; yomogida?: NarratorMark }): string {
  const folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "narrator-mark-"));
  made.push(folder);
  const body = nodePath.join(folder, "本文");
  const characters = nodePath.join(folder, "設定", "characters");
  fs.mkdirSync(body, { recursive: true });
  fs.mkdirSync(characters, { recursive: true });
  fs.writeFileSync(nodePath.join(body, FIRST), FIRST_TEXT, "utf8");
  fs.writeFileSync(nodePath.join(body, SECOND), SECOND_TEXT, "utf8");
  const haruto: Character = {
    ...emptyCharacter("char_001", "相沢春人"),
    aliases: ["配達さん"],
    firstPerson: { default: "僕", variants: [] },
    role: "窓口係",
    changes: [
      {
        field: "role",
        value: "窓口係",
        chapters: [2],
        timepointId: null,
        note: null,
        evidence: "僕は窓口で先輩の戻りを待っていた",
        source: "extracted",
      },
    ],
    ...(marks.haruto ? { narrates: marks.haruto } : {}),
  };
  const yomogida: Character = {
    ...emptyCharacter("char_002", "蓬田"),
    firstPerson: { default: "僕", variants: [] },
    ...(marks.yomogida ? { narrates: marks.yomogida } : {}),
  };
  for (const person of [haruto, yomogida]) {
    fs.writeFileSync(
      nodePath.join(characters, `${person.id}_${person.name}.json`),
      `${JSON.stringify(person, null, 2)}\n`,
      "utf8"
    );
  }
  return folder;
}

const MARKS = { haruto: { untilChapter: 1 }, yomogida: { fromChapter: 2, untilChapter: 2 } };

describe("推敲（MCP）", () => {
  it("作品の語り手が決まらなくても、印のある話はその話の語り手でよじれを見る", () => {
    const marked = scanNarratorSlips(makeWork(MARKS));
    expect(marked.narrator).toBeNull();
    expect(marked.slips).toMatchObject([
      { filePath: `本文/${SECOND}`, line: 3, original: "蓬田は", suggestion: "僕は" },
    ]);
    expect(marked.skipped).toEqual([]);

    // 印が第2話にだけあれば、第1話は語り手が決まらない話として数える
    const partly = scanNarratorSlips(makeWork({ yomogida: { fromChapter: 2 } }));
    expect(partly.slips).toHaveLength(1);
    expect(partly.skipped).toEqual([
      { filePath: `本文/${FIRST}`, reason: "no_narrator", episodes: 1 },
    ]);
  });

  it("印が無ければ、今までどおり語り手が決まらないので何も探さない", () => {
    const folder = makeWork({});
    expect(scanNarratorSlips(folder)).toMatchObject({ narrator: null, slips: [], skipped: [] });
    expect(scanNarratorSlips(folder).note).toContain("語り手が1人に決まらない");
    expect(viewpointNarratorFor(folder)).toBeNull();
  });

  it("検算の視点の札も、その話の印の語り手で見る。送る文は印で変わらない", () => {
    const quiet = "　朝の坂を上る。\n　店長は内心、この無口な配達員を気に入っていた。\n";
    const ask = (folder: string) => {
      fs.writeFileSync(nodePath.join(folder, "本文", SECOND), quiet, "utf8");
      const prompts = proofreadPrompt({ folder, filePath: `本文/${SECOND}`, numCtx: 8192 });
      const response = JSON.stringify({
        issues: [
          {
            line: 2,
            original: "店長は内心、この無口な配達員を気に入っていた。",
            suggestion: "",
            reason: "視点",
            explanation: "語りの中に、店長の「内心」が言い切られています",
            confidence: "medium",
          },
        ],
      });
      return {
        prompts,
        checked: proofreadValidate({ folder, chunkId: prompts.chunks[0].chunkId, response }),
      };
    };
    const plain = ask(makeWork({}));
    const marked = ask(makeWork(MARKS));
    expect(plain.checked.rejected.map((entry) => entry.reason)).toEqual(["not_first_person_scene"]);
    expect(marked.checked.accepted).toHaveLength(1);
    expect(marked.prompts).toEqual(plain.prompts);
  });
});

describe("再読込と移す案（MCP）", () => {
  it("印の語り手が別の人の話の抜粋に断りを置く。印が無ければ置かない", () => {
    const marked = settingsEnrichPrompt({ folder: makeWork(MARKS), name: "相沢春人" }).userPrompt;
    expect(marked).toContain(
      "［注意：この抜粋には、地の文の語り手が相沢春人でない場面があります。" +
        "地の文が一人称「僕」で語られている場面の語り手は、相沢春人ではありません。"
    );
    expect(marked).toContain("その場面の語り手は蓬田です。］");
    const plain = settingsEnrichPrompt({ folder: makeWork({}), name: "相沢春人" }).userPrompt;
    expect(plain).not.toContain("［注意：");
    // 断りの1行のほかは同じ（1行目は作品名＝一時フォルダーの名前なので外す）
    const rest = (prompt: string) => prompt.slice(prompt.indexOf("\n"));
    expect(rest(marked).replace(/［注意：この抜粋には、.*?］\n/gu, "")).toBe(rest(plain));
  });

  it("主人公の別名が出る話は、印があっても移す案にしない（別の語り手が見た主人公の値かもしれない）", () => {
    const folder = makeWork(MARKS);
    expect(stageNarratorMovesFs(folder, { dryRun: true }).staged).toEqual([]);
  });

  it("主人公の名前の出ない話なら、印の語り手を移し先にした案を、再読込と保存の終わりの両方で出す", () => {
    const folder = makeWork(MARKS);
    fs.writeFileSync(
      nodePath.join(folder, "本文", SECOND),
      SECOND_TEXT.replace("配達さん、", ""),
      "utf8"
    );
    const staged = stageNarratorMovesFs(folder, { dryRun: true });
    expect(staged.staged.map((entry) => entry.label)).toEqual(["移す案：役割「窓口係」（第2話）"]);
    const result = settingsEnrichValidate({ folder, name: "相沢春人", response: "{}" });
    expect("narratorMoves" in result && result.narratorMoves).toMatchObject([
      { value: "窓口係", destination: { kind: "named", name: "蓬田" } },
    ]);
  });

  it("印が無ければ、移す案は今までどおり出ない", () => {
    const folder = makeWork({});
    fs.writeFileSync(
      nodePath.join(folder, "本文", SECOND),
      SECOND_TEXT.replace("配達さん、", ""),
      "utf8"
    );
    expect(stageNarratorMovesFs(folder, { dryRun: true })).toEqual({ staged: [], failed: [] });
  });
});
