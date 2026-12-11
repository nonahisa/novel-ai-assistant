import {
  isBodyLineCount,
  type Proposal,
  type ProposalDecision,
  type ProposalLine,
  type ProposalView,
} from "../models/proposal";
import { readStoredTarget, toStoredTarget } from "../models/targetOffset";
import { sha1Text } from "./hash";
import { stringOrEmpty } from "./stringOrEmpty";

/**
 * 編集部からの提案の台帳（`.aiwriter/proposals/proposals.jsonl`。設計書5.6）の**行の形・読み方・足す行の作り方**。
 *
 * **`vscode` に触らない。** 台帳へ書く口（`proposalStore.ts`）は `vscode.workspace.fs` を使うので、
 * モバイル版からは import できず、読み方が写しになっていた（モバイル版の `editorProposals.ts`）。
 * 写しは片方だけ直した日に食い違うので、決まりの部分をここへ置いて両方が通す。
 *
 * 台帳は**1行1件の追記だけ**で、提案そのものを書き換えない（承認も却下も、それを指す行を足す）。
 */

/** 台帳の置き場（`.aiwriter/` の下） */
export const PROPOSAL_DIRECTORY = "proposals";
export const PROPOSAL_FILE = "proposals.jsonl";

/**
 * 台帳へ書く提案の行。既に同じ番号があっても足す（読むときに1つへ畳む）。
 *
 * **書くための形**（`toStoredTarget`）。位置の欄のある提案は `target` に断りの文が入るので、
 * 中身を見るなら `parseProposalLines` で読み直す
 */
export function proposalLinesOf(proposals: readonly Proposal[]): ProposalLine[] {
  return proposals.map((proposal) => ({ kind: "proposal" as const, ...toStoredTarget(proposal) }));
}

/**
 * 台帳に置く提案の番号を決める（設計書6.8.9）。置く直前に、読み直した台帳で引く。
 *
 * 番号（`proposalId`）はファイル・行・直す語・直し方から作るので、「よい。よい。」の1つめと2つめが
 * 同じになり、読む側の畳み込み（先に来たものを残す）で2件目が落ちていた。**番号の作り方は変えない**
 * ——変えると、前に見送られた提案が別の番号でまた届く。別の所への提案が先に番号を使っているときだけ、
 * 後ろに原文と行から作った印を足す。読む側にとって番号はただの文字列なので、古いバージョンの作者へも
 * 2件とも届く。
 *
 * 先に置いた提案と同じもの（原文が同じ）は、その番号のまま返す——もう一度置いても増えず、決めたものも
 * 戻らない。ただし**作者が採ったあとで行が変わっていれば別の提案**とみる（残った1つの原文が、採られた
 * 1つめと同じ字になるため）
 */
export function withFreeId(existing: readonly ProposalView[], proposal: Proposal): Proposal {
  const base = proposal.id;
  const family = existing.filter((view) => view.id === base || view.id.startsWith(`${base}-`));
  if (family.length === 0) return proposal;
  const same = family.find(
    (view) =>
      view.original === proposal.original &&
      view.targetOffset === proposal.targetOffset &&
      (view.status !== "accepted" ||
        view.lineText === undefined ||
        proposal.lineText === undefined ||
        view.lineText === proposal.lineText)
  );
  if (same) return { ...proposal, id: same.id };
  if (!family.some((view) => view.id === base)) return proposal;
  const mark = sha1Text(JSON.stringify([proposal.original, proposal.lineText ?? null])).slice(0, 8);
  return { ...proposal, id: `${base}-${mark}` };
}

/** 承認・却下・読んだの行。**提案そのものは書き換えない** */
export function decisionLinesOf(decisions: readonly ProposalDecision[]): ProposalLine[] {
  return decisions.map((decision) => ({ kind: "decision" as const, ...decision }));
}

/**
 * 1行1件を読む。
 *
 * **読めない行は捨てて、読める行は残す。** 競合で1行が壊れたときに、
 * 無事な提案まで見えなくしない。競合マーカーの行も落とす。
 */
export function parseProposalLines(text: string): ProposalLine[] {
  const lines: ProposalLine[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(<<<<<<<|=======|>>>>>>>)/.test(line)) continue;
    try {
      const parsed = toLine(JSON.parse(line));
      if (parsed) lines.push(parsed);
    } catch {
      // 壊れた行は捨てる
    }
  }
  return lines;
}

function toLine(value: unknown): ProposalLine | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;

  if (record.kind === "proposal") {
    const id = stringOrEmpty(record.id);
    const file = stringOrEmpty(record.file);
    const { target, targetOffset } = readStoredTarget(record);
    // **どこを直すのか分からない提案は、作者が判断できない**
    if (!id || !file || !target) return undefined;
    return {
      kind: "proposal",
      id,
      time: stringOrEmpty(record.time),
      proposer: stringOrEmpty(record.proposer),
      file,
      line: typeof record.line === "number" ? record.line : 0,
      original: stringOrEmpty(record.original),
      target,
      ...(targetOffset === undefined ? {} : { targetOffset }),
      suggestion: stringOrEmpty(record.suggestion),
      reason: stringOrEmpty(record.reason),
      category: stringOrEmpty(record.category),
      // 届いたときの行の文（1.15.8〜）。文字列のときだけ読む——無い・形の違う行は今までどおり
      // 台帳の行番号だけで照らす（行の文で探さない側に倒す）。行末の CR は外す（ほかの書き手・
      // 手で書いた台帳で CRLF の行が入っても、LF で区切った本文の行と一致させるため）
      ...(typeof record.lineText === "string"
        ? { lineText: record.lineText.replace(/\r$/, "") }
        : {}),
      // 届いたときの、提案の行より上のメモでない行の数。0以上の整数のときだけ読む
      ...(isBodyLineCount(record.bodyLine) ? { bodyLine: record.bodyLine } : {}),
      // 同じ数の確かめ専用の控え（同じ文の行が2つ以上でも持つ）。同じく0以上の整数のときだけ読む
      ...(isBodyLineCount(record.bodyLineAt) ? { bodyLineAt: record.bodyLineAt } : {}),
    };
  }

  if (record.kind === "decision") {
    const proposalId = stringOrEmpty(record.proposalId);
    const status = record.status;
    // `read` は意見を読んだ印（作者の決定 2026-11-01）。知らない状態の行は今までどおり捨てる
    if (
      !proposalId ||
      (status !== "accepted" && status !== "rejected" && status !== "read")
    ) {
      return undefined;
    }
    return {
      kind: "decision",
      proposalId,
      time: stringOrEmpty(record.time),
      decidedBy: stringOrEmpty(record.decidedBy),
      ...(stringOrEmpty(record.decidedByLogin)
        ? { decidedByLogin: stringOrEmpty(record.decidedByLogin) }
        : {}),
      status,
      note: stringOrEmpty(record.note),
    };
  }
  return undefined;
}
