import { describe, expect, it } from "vitest";
import { applyFindingToText } from "../../../src/core/findingApply";
import { mergeProposalJsonl } from "../../../src/core/editingRepo";
import { parseProposalLines, proposalLinesOf, withFreeId } from "../../../src/core/proposalLines";
import { uniqueTargetOf } from "../../../src/core/uniqueContext";
import { buildHandProposal, proposalId, resolveProposals, type Proposal, type ProposalLine } from "../../../src/models/proposal";

/**
 * 同じ語が並ぶ行の1つめと2つめへの提案が、2件とも作者へ届くこと（設計書6.8.9）。
 * 番号はファイル・行・直す語・直し方から作るので、位置の欄の付かない1つめと2つめが同じ番号になり、
 * 先に置いた1件だけが届いていた。
 */

const LINE = "よい。よい。";

function proposalAt(column: number, line = LINE, over: Partial<Proposal> = {}): Proposal {
  const { original, target, targetOffset } = uniqueTargetOf(line, column, 2);
  return {
    id: proposalId("本文/001.txt", 1, target, "良い", targetOffset),
    time: "2026-12-11T00:00:00.000Z",
    proposer: "編集部",
    file: "本文/001.txt",
    line: 1,
    original,
    target,
    ...(targetOffset === undefined ? {} : { targetOffset }),
    suggestion: "良い",
    reason: "表記ゆれ",
    category: "表記ゆれ",
    lineText: line,
    ...over,
  };
}

/** 台帳へ順に置く（置く側と同じ。読み直した台帳と照らして番号を決める） */
function ledger(proposals: readonly Proposal[], from: ProposalLine[] = []): ProposalLine[] {
  let text = from.map((line) => `${JSON.stringify(line)}\n`).join("");
  for (const proposal of proposals) {
    const settled = withFreeId(resolveProposals(parseProposalLines(text)), proposal);
    text += proposalLinesOf([settled]).map((line) => `${JSON.stringify(line)}\n`).join("");
  }
  return parseProposalLines(text);
}
const decided = (id: string, status: "accepted" | "rejected"): ProposalLine => ({
  kind: "decision", proposalId: id, time: "2026-12-11T01:00:00.000Z", decidedBy: "作者", status, note: "",
});

describe("同じ語が並ぶ行への提案の番号", () => {
  it.each([[[0, 3]], [[3, 0]]])("%j の順に置いても、2件とも届く", (order) => {
    const views = resolveProposals(ledger(order.map((column) => proposalAt(column))));
    expect(views.map((view) => view.original).sort()).toEqual(["。よい。", "よい"].sort());
    // 先に置いたほうの番号は今までと同じ（古い台帳・古いバージョンと噛み合う）
    expect(views.map((view) => view.id)).toContain(proposalAt(0).id);
  });

  it("3つめ以降も含めて全部届き、それぞれ狙った語だけが替わる", () => {
    const line = "よい、よい、よい、よい";
    const views = resolveProposals(ledger([0, 3, 6, 9].map((column) => proposalAt(column, line))));
    const results = views.map((view) => applyFindingToText(line, view)).map((outcome) => outcome.kind === "applied" && outcome.at);
    expect(results.sort()).toEqual([0, 3, 6, 9].sort());
  });

  it("同じ提案をもう一度置いても増えない。決めたものも戻らない", () => {
    const first = ledger([proposalAt(0), proposalAt(3), proposalAt(0), proposalAt(3)]);
    expect(resolveProposals(first)).toHaveLength(2);
    const second = resolveProposals(first).find((view) => view.original === "。よい。")!;
    const again = resolveProposals(ledger([proposalAt(3)], [...first, decided(second.id, "rejected")]));
    expect(again).toHaveLength(2);
    expect(again.find((view) => view.id === second.id)?.status).toBe("rejected");
  });

  it("1つめを作者が採ったあと、残った1つへの提案も届く（原文の字が1つめと同じでも）", () => {
    const first = ledger([proposalAt(0)]);
    const accepted = [...first, decided(proposalAt(0).id, "accepted")];
    const rest = proposalAt(3, "良い。よい。", { original: "よい" });
    expect(rest.id).toBe(proposalAt(0).id);
    const views = resolveProposals(ledger([rest, rest], accepted));
    expect(views.map((view) => view.status)).toEqual(["pending", "accepted"]);
    // 作者の採った本文がまだ届いていない編集者が同じものを置き直しても、増えない
    expect(resolveProposals(ledger([proposalAt(0)], accepted))).toHaveLength(1);
  });

  it("行の文を持たない古い台帳の提案とは、原文だけで比べる。台帳の行は書き換えない", () => {
    const { lineText: _none, ...old } = proposalAt(0);
    const from = proposalLinesOf([old]);
    expect(resolveProposals(ledger([proposalAt(0)], from))).toHaveLength(1);
    const both = ledger([proposalAt(3)], from);
    expect(both[0]).toEqual(parseProposalLines(JSON.stringify(from[0]))[0]);
    expect(resolveProposals(both)).toHaveLength(2);
    // 編集者と作者の台帳を混ぜても、どちらも残る
    const text = (lines: ProposalLine[]) => lines.map((line) => `${JSON.stringify(line)}\n`).join("");
    expect(resolveProposals(parseProposalLines(mergeProposalJsonl(text(from), text(both)).text))).toHaveLength(2);
  });

  it("手で書いた提案も、同じ語の1つめと2つめが2件とも届く", () => {
    const hand = (original: string): Proposal => {
      const built = buildHandProposal({
        file: "本文/001.txt", line: 1, original, target: "よい", suggestion: "良い", reason: "表記", proposer: "編集部",
        time: "2026-12-11T00:00:00.000Z", category: "編集部の直し", lineText: LINE,
      });
      if (!built.ok) throw new Error(built.reason);
      return built.proposal;
    };
    expect(resolveProposals(ledger([hand("よい"), hand("。よい。"), hand("よい")]))).toHaveLength(2);
  });
});
