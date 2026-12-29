import type { Character } from "../models/character";
import { distinctPairRefusal } from "./characterSeparate";
import {
  applyCharacterDistinct,
  applyCharacterUnify,
  type PendingCharacterWriter,
  type UnifyApplied,
} from "./characterPairDecision";
import { undoPairDecision, type PairUndoOutcome, type PairUndoTicket, type UndoCharacterStore } from "./characterPairUndo";
import type { PendingUpdate } from "./pendingReview";

/**
 * 「この5人は同じ人ですか」のまとまりを、1回で片づける（D0166。設計書6.5.4）。
 *
 * **書く順番と戻し方は、2人の組と同じ部品を1人ずつ重ねる**（写しを作らない）。1人書くたびに
 * 置き場を読み直すので、次の1人はまとめたあとの記録に足される。途中で止まったら、そこまでを残して
 * 止まる——まとめ終わった人は成り立っているし、［戻す］で書いた分を逆の順に戻せる。
 *
 * `vscode` に触らない。
 */

type GroupStore = Parameters<typeof applyCharacterUnify>[0] &
  Parameters<typeof applyCharacterDistinct>[0] & {
    loadAll(): Promise<{ characters: Character[]; errors: Array<{ file: string; message: string }> }>;
  };

export interface GroupChoice {
  /** 残す名前の人 */
  keepId: string;
  /** 同じ人としてまとめる人 */
  absorbIds: readonly string[];
  /** 印を外した人。残した人とは別人だと覚える */
  otherIds: readonly string[];
}

export interface GroupApplied {
  /** まとめた人の名前（書いた順） */
  merged: string[];
  /** 別人と覚えた人の名前 */
  distinct: string[];
  /** 別人と覚えられなかった人と、その理由 */
  refusals: string[];
  unified?: UnifyApplied["unified"];
  pendings: Array<{ applied: UnifyApplied; keepName: string; absorbName: string }>;
  strippedAliases: Array<{ name: string; aliases: string[] }>;
  discardedPending: number;
  /** 書いた順の札。1手でも札を作れなければ空（途中だけ戻すと、残りとつじつまが合わない） */
  tickets: PairUndoTicket[];
  /** 途中で止まったとき。`absorbName` があれば、その人をまとめる所で止まった */
  failure?: { error: unknown; keepName: string; absorbName?: string };
}

export async function applyCharacterGroup(
  store: GroupStore,
  choice: GroupChoice,
  options: {
    pending: PendingCharacterWriter;
    /** その人の反映待ちを片づけ、片づけた物を返す（別人にしたとき。2人の組と同じ） */
    discardPending: (id: string) => Promise<PendingUpdate[]>;
  }
): Promise<GroupApplied> {
  const result: GroupApplied = {
    merged: [],
    distinct: [],
    refusals: [],
    pendings: [],
    strippedAliases: [],
    discardedPending: 0,
    tickets: [],
  };
  let undoable = true;
  const keepTicket = (ticket: PairUndoTicket | undefined) => {
    if (ticket) result.tickets.push(ticket);
    else undoable = false;
  };
  const load = async (id: string) => {
    const { characters, errors } = await store.loadAll();
    if (errors.length > 0) {
      throw new Error(`読み込めない人物のファイルがあります（${errors.map((error) => error.file).join("、")}）。`);
    }
    const find = (wanted: string) => {
      const found = characters.find((character) => character.id === wanted);
      if (!found) throw new Error("人物の記録が見つかりません。ほかの所で変わったようです。");
      return found;
    };
    return { characters, keep: find(choice.keepId), other: find(id) };
  };

  let names: GroupApplied["failure"] = { error: undefined, keepName: "" };
  try {
    for (const id of choice.absorbIds) {
      names = { ...names, absorbName: undefined };
      const { characters, keep, other } = await load(id);
      names = { error: undefined, keepName: keep.name, absorbName: other.name };
      const applied = await applyCharacterUnify(store, keep, other, characters, {
        pending: options.pending,
      });
      keepTicket(applied.undo);
      result.merged.push(other.name);
      result.unified = applied.unified;
      result.pendings.push({ applied, keepName: keep.name, absorbName: other.name });
    }
    // 別人の記録は、まとめ終わってから。途中で止まったときに、別名だけ外れた形を残さない
    for (const id of choice.otherIds) {
      names = { ...names, absorbName: undefined };
      const { keep, other } = await load(id);
      names = { error: undefined, keepName: keep.name };
      const refusal = distinctPairRefusal(keep, other);
      if (refusal) {
        result.refusals.push(refusal);
        continue;
      }
      const applied = await applyCharacterDistinct(store, keep, other);
      const discarded = [
        ...(await options.discardPending(keep.id)),
        ...(await options.discardPending(other.id)),
      ];
      keepTicket(applied.undo ? { ...applied.undo, pendingBefore: discarded } : undefined);
      result.distinct.push(other.name);
      result.strippedAliases.push(...applied.strippedAliases);
      result.discardedPending += discarded.length;
    }
  } catch (error) {
    result.failure = { ...names, error };
  }
  if (!undoable) result.tickets = [];
  return result;
}

/**
 * 書いた札を、新しい順に戻す。途中で断られたら、戻した分はそのままにして止める。
 * `remaining` は、直せばもう一度押せるとき（`blocked`）に残っている札
 */
export async function undoCharacterGroup(
  store: UndoCharacterStore,
  pending: PendingCharacterWriter,
  tickets: readonly PairUndoTicket[]
): Promise<{ outcome: PairUndoOutcome; remaining: PairUndoTicket[] }> {
  const remaining = [...tickets];
  let undone = 0;
  while (remaining.length > 0) {
    const outcome = await undoPairDecision(store, pending, remaining[remaining.length - 1]);
    if (outcome.kind !== "done") {
      return { outcome: withProgress(outcome, undone, tickets.length), remaining };
    }
    const done = remaining.pop();
    undone++;
    if (done?.kind === "distinct") {
      for (const { before } of done.pair) rebase(remaining, before.id, store.snapshotOf(before.id)?.hash);
    }
    if (tickets.length === 1) return { outcome, remaining };
  }
  return {
    outcome: {
      kind: "done",
      band: `まとめる前に戻しました。${tickets.length}人分の操作を、全部取り消しています。`,
    },
    remaining,
  };
}

/**
 * 別人の取り消しは、記録を書き直す（控えのファイルを戻すのではない）ので、中身は前の手の直後と同じでも、
 * 書いた時刻の分だけハッシュが変わる。その人に触った1つ前の札の「直後のハッシュ」を、いまの物へ替える。
 * 書き換えられていないことは、取り消す前に確かめてある
 */
function rebase(tickets: PairUndoTicket[], id: string, hash: string | undefined): void {
  if (hash === undefined) return;
  for (let index = tickets.length - 1; index >= 0; index--) {
    const ticket = tickets[index];
    if (ticket.kind === "unify" && ticket.keep.id === id) {
      tickets[index] = { ...ticket, unifiedHash: hash };
      return;
    }
    if (ticket.kind === "distinct" && ticket.pair.some((entry) => entry.before.id === id)) {
      const [first, second] = ticket.pair.map((entry) =>
        entry.before.id === id ? { ...entry, afterHash: hash } : entry
      );
      tickets[index] = { ...ticket, pair: [first, second] };
      return;
    }
  }
}

/** 途中まで戻していたら、断りの文の頭にそれを書く（「何も書き換えていません」と読ませない） */
function withProgress(outcome: PairUndoOutcome, undone: number, total: number): PairUndoOutcome {
  if (undone === 0) return outcome;
  const head = `${total}人分のうち ${undone}人分は元に戻しました。残りは戻せていません。`;
  if (outcome.kind === "done" || outcome.kind === "refused") {
    return { ...outcome, band: head + outcome.band.replace("何も書き換えていません。", "") };
  }
  return { ...outcome, message: head + outcome.message };
}
