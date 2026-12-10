import { describe, expect, test } from "vitest";
import {
  PROPOSAL_DIRECTORY,
  PROPOSAL_FILE,
  decisionLinesOf,
  parseProposalLines,
  proposalLinesOf,
} from "../../../src/core/proposalLines";
import { jsonlText } from "../../../src/core/jsonlAppend";
import { mergeProposalJsonl } from "../../../src/core/editingRepo";

/**
 * 提案の台帳の行（1.14.6 に `proposalStore.ts` から移した純粋な部分）。
 *
 * このファイルは `vscode` を読まずに import できる（モバイル版が取り込める）ことの確かめも兼ねる。
 * 期待する行は文字列でじかに書く（同じ関数で作った値と比べると、形が変わっても気づかない）。
 */

const proposal = {
  id: "p1",
  time: "2026-12-08T01:02:03.000Z",
  proposer: "編集 太郎",
  file: "第1章/episode_0001.md",
  line: 3,
  original: "彼は走った。",
  target: "走った",
  suggestion: "駆けた",
  reason: "動きを強める",
  category: "推敲",
};

describe("提案の台帳の行", () => {
  test("置き場の名前は今までと同じ", () => {
    expect(`${PROPOSAL_DIRECTORY}/${PROPOSAL_FILE}`).toBe("proposals/proposals.jsonl");
  });

  test("提案の行は kind が先頭で、項目の順は提案のまま", () => {
    expect(jsonlText(proposalLinesOf([proposal]))).toBe(
      '{"kind":"proposal","id":"p1","time":"2026-12-08T01:02:03.000Z","proposer":"編集 太郎",' +
        '"file":"第1章/episode_0001.md","line":3,"original":"彼は走った。","target":"走った",' +
        '"suggestion":"駆けた","reason":"動きを強める","category":"推敲"}\n'
    );
  });

  test("採否の行。decidedByLogin は渡したときだけ出る", () => {
    const text = jsonlText(
      decisionLinesOf([
        { proposalId: "p1", time: "t1", decidedBy: "作者", status: "accepted", note: "" },
        {
          proposalId: "p2",
          time: "t2",
          decidedBy: "作者",
          decidedByLogin: "author-login",
          status: "rejected",
          note: "今回は見送り",
        },
      ])
    );
    expect(text).toBe(
      '{"kind":"decision","proposalId":"p1","time":"t1","decidedBy":"作者","status":"accepted","note":""}\n' +
        '{"kind":"decision","proposalId":"p2","time":"t2","decidedBy":"作者","decidedByLogin":"author-login","status":"rejected","note":"今回は見送り"}\n'
    );
  });

  test("届いたときの行の文（lineText）は最後に書かれ、読むとそのまま戻る。番号は変わらない", () => {
    const withLine = { ...proposal, lineText: "　彼は走った。" };
    const text = jsonlText(proposalLinesOf([withLine]));
    expect(text).toBe(
      '{"kind":"proposal","id":"p1","time":"2026-12-08T01:02:03.000Z","proposer":"編集 太郎",' +
        '"file":"第1章/episode_0001.md","line":3,"original":"彼は走った。","target":"走った",' +
        '"suggestion":"駆けた","reason":"動きを強める","category":"推敲","lineText":"　彼は走った。"}\n'
    );
    expect(parseProposalLines(text)).toEqual([{ kind: "proposal", ...withLine }]);
  });

  test("lineText の行末の CR は読むときに外す（ほかの書き手・手で書いた台帳）", () => {
    const [read] = parseProposalLines(
      '{"kind":"proposal","id":"p1","file":"a.md","line":2,"original":"x","target":"x","lineText":"　x。\\r"}\n'
    );
    expect(read).toMatchObject({ lineText: "　x。" });
  });

  test("bodyLine は0以上の整数のときだけ読む", () => {
    const of = (value: string) =>
      parseProposalLines(
        `{"kind":"proposal","id":"p1","file":"a.md","line":2,"original":"x","target":"x","bodyLine":${value}}\n`
      )[0];
    expect(of("0")).toMatchObject({ bodyLine: 0 });
    expect(of("3")).toMatchObject({ bodyLine: 3 });
    for (const bad of ["-1", "1.5", "\"2\"", "null"]) {
      expect(of(bad)).toMatchObject({ id: "p1" });
      expect(of(bad)).not.toHaveProperty("bodyLine");
    }
  });

  test("bodyLine は lineText のあとに書かれ、読むとそのまま戻る", () => {
    const withBody = { ...proposal, lineText: "　彼は走った。", bodyLine: 2 };
    const text = jsonlText(proposalLinesOf([withBody]));
    expect(text.endsWith(',"lineText":"　彼は走った。","bodyLine":2}\n')).toBe(true);
    expect(parseProposalLines(text)).toEqual([{ kind: "proposal", ...withBody }]);
  });

  test("bodyLineAt（確かめ専用の数）は bodyLine が無くても書かれ、読むとそのまま戻る。0以上の整数のときだけ読む", () => {
    const withAt = { ...proposal, lineText: "　彼は走った。", bodyLineAt: 4 };
    const text = jsonlText(proposalLinesOf([withAt]));
    expect(text.endsWith(',"lineText":"　彼は走った。","bodyLineAt":4}\n')).toBe(true);
    expect(parseProposalLines(text)).toEqual([{ kind: "proposal", ...withAt }]);
    // 合わせる処理（mergeProposalJsonl）を通っても行はそのまま残る
    expect(parseProposalLines(mergeProposalJsonl("", text).text)).toEqual([{ kind: "proposal", ...withAt }]);
    for (const bad of ["-1", "1.5", "\"2\"", "null"]) {
      const [read] = parseProposalLines(
        `{"kind":"proposal","id":"p1","file":"a.md","line":2,"original":"x","target":"x","bodyLineAt":${bad}}\n`
      );
      expect(read).toMatchObject({ id: "p1" });
      expect(read).not.toHaveProperty("bodyLineAt");
    }
  });

  test("lineText の無い古い行は欄なしで読み、文字列でない lineText は捨てる（行は残す）", () => {
    const [old] = parseProposalLines(
      '{"kind":"proposal","id":"p1","file":"a.md","line":2,"original":"x","target":"x"}\n'
    );
    expect(old).not.toHaveProperty("lineText");
    const [odd] = parseProposalLines(
      '{"kind":"proposal","id":"p1","file":"a.md","line":2,"original":"x","target":"x","lineText":3}\n'
    );
    expect(odd).toMatchObject({ id: "p1" });
    expect(odd).not.toHaveProperty("lineText");
  });

  test("書いた行を読むと、同じ中身に戻る", () => {
    const lines = [
      ...proposalLinesOf([proposal]),
      ...decisionLinesOf([
        { proposalId: "p1", time: "t", decidedBy: "作者", decidedByLogin: "a", status: "read", note: "" },
      ]),
    ];
    expect(parseProposalLines(jsonlText(lines))).toEqual(lines);
  });

  test("壊れた行・競合の印・直す所の無い提案・知らない状態は捨て、読める行は残す", () => {
    const text = [
      "<<<<<<< HEAD",
      '{"kind":"proposal","id":"p1","file":"a.md","target":"x"}',
      "=======",
      "{壊れた行",
      '{"kind":"proposal","id":"p2","file":"a.md"}',
      '{"kind":"decision","proposalId":"p1","status":"pending"}',
      '{"kind":"decision","proposalId":"p1","status":"accepted","decidedByLogin":""}',
      ">>>>>>> theirs",
      "",
    ].join("\r\n");
    expect(parseProposalLines(text)).toEqual([
      {
        kind: "proposal",
        id: "p1",
        time: "",
        proposer: "",
        file: "a.md",
        line: 0,
        original: "",
        target: "x",
        suggestion: "",
        reason: "",
        category: "",
      },
      { kind: "decision", proposalId: "p1", time: "", decidedBy: "", status: "accepted", note: "" },
    ]);
  });
});
