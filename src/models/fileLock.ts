/**
 * 校閲中のファイルのロック（設計書5.6）。
 *
 * **ファイル単位でかける**（2026-08-19、作者の判断）。
 * 作品全体を止めると、編集部が第3話を見ている間、作者は第20話も書けない。
 * **止めるのは、いま見ているファイルだけでよい。**
 *
 * **ロックは「取る／外す」の記録の積み重ねで表す。** 1つのJSONを
 * 書き換える作りにすると、編集部と作者が同時に触ったときに競合する。
 * 追記だけなら競合しにくく、競合しても両方の行を残せば正しくなる。
 *
 * **これは紳士協定である。** 別のエディタで開いて書くことは止められない。
 * 止められるのは拡張機能の操作だけで、それで足りる（相手は見えている）。
 *
 * **作者はいつでも外せる。** 編集部が外し忘れたまま連絡が付かないと、
 * 作者が自分の原稿を触れなくなる。**それだけは起きてはならない。**
 */

export type LockHolderKind = "editor" | "author";

export interface LockEvent {
  kind: "acquire" | "release";
  /** 作品フォルダーからの相対パス */
  file: string;
  /** 誰が（gitの user.name） */
  holder: string;
  holderKind: LockHolderKind;
  time: string;
  /** 何をしているか。作者が見て分かるように */
  note: string;
}

export interface FileLock {
  file: string;
  holder: string;
  holderKind: LockHolderKind;
  since: string;
  note: string;
}

/**
 * 記録から、いまロックされているファイルを割り出す。
 *
 * **ファイルごとに、いちばん新しい記録が勝つ。** 取ってから外した
 * のなら外れているし、外してから取り直したのならかかっている。
 */
export function resolveLocks(events: LockEvent[]): Map<string, FileLock> {
  const latest = new Map<string, LockEvent>();
  for (const event of events) {
    const key = normalizeFile(event.file);
    const current = latest.get(key);
    if (!current || isNewer(event.time, current.time)) latest.set(key, event);
  }

  const locks = new Map<string, FileLock>();
  for (const [key, event] of latest) {
    if (event.kind !== "acquire") continue;
    locks.set(key, {
      file: event.file,
      holder: event.holder,
      holderKind: event.holderKind,
      since: event.time,
      note: event.note,
    });
  }
  return locks;
}

/** そのファイルは、いま誰かに押さえられているか */
export function lockOf(
  locks: Map<string, FileLock>,
  file: string
): FileLock | undefined {
  return locks.get(normalizeFile(file));
}

/**
 * 作者へ出す説明。
 *
 * **誰が・いつから・何をしているかを全部言う。** 「ロックされています」
 * だけでは、待てばよいのか連絡すべきなのか判断できない。
 *
 * **「誰が」は呼び手が決めて渡す**（`reviewLockWho`＝「編集者 kmizu」か「編集者」。2026-11-09）。
 * 鍵の holder は編集者のパソコンの git の名前で、画面には出さない決まり（5.7.5.9）。
 * 引数を省けないようにして、うっかり holder を出す道を作らない。
 */
export function describeLock(lock: FileLock, who: string): string {
  const since = formatSince(lock.since);
  const what = lock.note ? `（${lock.note}）` : "";
  return `${who} が校閲中です${what}。${since}`;
}

function formatSince(time: string): string {
  const parsed = Date.parse(time);
  if (Number.isNaN(parsed)) return "開始した時刻は分かりません。";
  const elapsed = Date.now() - parsed;
  const hours = Math.floor(elapsed / 3_600_000);
  if (hours < 1) return "始まったばかりです。";
  if (hours < 24) return `${hours}時間ほど前からです。`;
  const days = Math.floor(hours / 24);
  return `${days}日ほど前からです。外し忘れかもしれません。`;
}

/** 台帳の置き場（`.aiwriter/` の下。同期される） */
export const LOCK_DIRECTORY = "locks";
export const LOCK_FILE = "locks.jsonl";

/*
  台帳へ足す「取る・外す」の行の作り方（1.14.6）。書く口（`core/fileLockStore.ts`）は
  `vscode.workspace.fs` を使うので、モバイル版が同じ形の行を書けるよう、決まりだけをここへ置く。
  時刻は呼ぶ側が渡す（今の時刻の取り方は書く口に残す）。行の項目の順は台帳に出る順なので変えない
*/

/** 「取る」の行。どのファイルも同じ時刻 */
export function acquireLockEvents(
  files: readonly string[],
  holder: string,
  holderKind: LockHolderKind,
  note: string,
  now: Date
): LockEvent[] {
  return files.map((file) => ({
    kind: "acquire" as const,
    file,
    holder,
    holderKind,
    time: now.toISOString(),
    note,
  }));
}

/**
 * 「外す」の行。
 *
 * **解除の時刻は `max(今, その鍵の since + 1ms)`。** いちばん新しい記録が勝つ作りなので、
 * 端末の時計が遅れていると、解除の行のほうが古いと読まれ、解除したのに鍵が残る
 * （作者が書けないままになる）。鍵より必ず新しい時刻を付ける。
 *
 * @param held いまかかっている鍵（`resolveLocks` の結果）
 * @param nowMs 今の時刻（ミリ秒）
 */
export function releaseLockEvents(
  files: readonly string[],
  holder: string,
  holderKind: LockHolderKind,
  note: string,
  held: ReadonlyMap<string, FileLock>,
  nowMs: number
): LockEvent[] {
  return files.map((file) => {
    const since = Date.parse(held.get(normalizeFile(file))?.since ?? "");
    const time = Number.isNaN(since) ? nowMs : Math.max(nowMs, since + 1);
    return {
      kind: "release" as const,
      file,
      holder,
      holderKind,
      time: new Date(time).toISOString(),
      note,
    };
  });
}

/** パスの表記ゆれを吸収する（Windowsの区切りと大文字小文字） */
export function normalizeFile(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function isNewer(candidate: string, current: string): boolean {
  const left = Date.parse(candidate);
  const right = Date.parse(current);
  if (Number.isNaN(left)) return false;
  if (Number.isNaN(right)) return true;
  return left >= right;
}

/**
 * `.aiwriter/locks/locks.jsonl` の行を読む。
 * 読めない行は捨てて、読める行は残す（競合で壊れた1行で全部を失わない）。
 *
 * `core/fileLockStore.ts` から移した（2026-10-03）——MCP の取り込み（6.115）が
 * 校閲中かを同じ読み方で確かめるため、`vscode` に触らない側へ置く。
 */
export function parseLockEvents(text: string): LockEvent[] {
  const events: LockEvent[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(<<<<<<<|=======|>>>>>>>)/.test(line)) continue;
    try {
      const event = toEvent(JSON.parse(line));
      if (event) events.push(event);
    } catch {
      // 壊れた行は捨てる
    }
  }
  return events;
}

function toEvent(value: unknown): LockEvent | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  const file = typeof record.file === "string" ? record.file : "";
  // **どのファイルの話か分からない記録は、使いようがない**
  if ((kind !== "acquire" && kind !== "release") || !file) return undefined;
  const holderKind = record.holderKind === "editor" ? "editor" : "author";
  return {
    kind,
    file,
    holder: typeof record.holder === "string" ? record.holder : "",
    holderKind,
    time: typeof record.time === "string" ? record.time : "",
    note: typeof record.note === "string" ? record.note : "",
  };
}
