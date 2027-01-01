/**
 * 原稿エディターの［保存］（作者の裁定、2026-10-01。設計書6.25.9）。
 *
 * 拡張機能ホストが起動し直すと、画面（WebView）は生きたまま受け手を失い、
 * 打った字が文書へ届かないまま残る（2026-10-01 ノートPCで約100字）。
 * 画面には自分でファイルを書く力が無いので「無理やり書く」はできないが、
 * **保存できたかを確実に知らせる**ことはできる。
 *
 * 画面は［保存］を押されると、いまの本文を `edit`（便の番号つき）で送り、
 * 続けて同じ番号で `saveRequest` を送る。こちらは**その番号までの便を
 * 当て終わってから**保存し、成否と字数を `saveResult` で返す。
 *
 * ## なぜ番号まで待つのか
 *
 * 便は順番待ち（`editQueue.ts`）で1つずつ当てる。保存の頼みは便より後に
 * 届くが、届いた時点で前の便はまだ当てている途中のことがある。そこで先に
 * 保存すると、**最後に打った字が入る前のファイル**を「保存しました」と言う。
 *
 * VS Code に依存させない（ここは順序と判定だけ。保存そのものは呼び出し側が渡す）。
 */

/** 画面へ返す保存の結果 */
export interface SaveResult {
  type: "saveResult";
  /** 画面が頼んだ便の番号（押した回ごとに違う） */
  seq: number;
  ok: boolean;
  /** 保存後の字数（字数の内訳の「このファイル」と同じ数え方）。ok のときだけ */
  chars?: number;
  /** 保存できなかった理由（画面にそのまま出す）。ok:false のときだけ */
  reason?: string;
  /**
   * 頼む前から、拡張機能の側では未保存でなかったとき true（操作ログに残すため。画面は見ない）。
   * 印が本体と食い違って下りていることがある（`runSaveRequest`）ので、あとから見分けられるようにする
   */
  cleanBefore?: true;
  /** ファイルの名前が変わっていた。もう一度押しても保存できないので、画面は新しい名前を開くよう案内する */
  moved?: true;
  /** このあと続けて同期を始める（［保存・同期］。設計書6.124.4） */
  syncing?: true;
}

/**
 * 便を当て終わるまで待つ長さ。ふだんの往復は0.1秒に満たない。
 *
 * 画面は受付（`saveAccepted`）を3秒、そのあと結果を30秒待つ。受付は頼みを
 * 受け取ったその場で返すので、この待ちは結果の30秒の内側に収まればよい。
 */
export const SAVE_APPLY_WAIT_MS = 2000;

/**
 * 走っている本体の保存が書き終わるのを待つ長さ。VS Code は保存前の受け口を1つ
 * 1.75秒で切るので、それより少し長くする（画面が結果を待つ30秒の内側）
 */
export const SAVE_RUNNING_WAIT_MS = 2500;
const SAVE_RUNNING_STEP_MS = 25;

/** 便を待った結果 */
export type AppliedWait = "applied" | "rejected" | "timeout";

/**
 * 「どの便まで当て終わったか」を覚えて、待たせる。
 *
 * 当てている間に届いた便は畳まれる（途中の番号は返事が来ないまま飛ぶ）ので、
 * **待っている番号以上の便が当たれば解く。**
 */
export interface AppliedTracker {
  /** 便を当て終えた（`editApplied` を返すのと同じとき） */
  markApplied(seq: number, ok: boolean): void;
  /** その番号以上の便が当たるまで待つ */
  waitFor(seq: number, timeoutMs: number): Promise<AppliedWait>;
}

export function createAppliedTracker(): AppliedTracker {
  let lastSeq = 0;
  let lastOk = true;
  const waiters: Array<{ seq: number; done: (result: AppliedWait) => void }> = [];

  return {
    markApplied(seq, ok) {
      if (seq > lastSeq) {
        lastSeq = seq;
        lastOk = ok;
      }
      for (let i = waiters.length - 1; i >= 0; i--) {
        const waiter = waiters[i];
        if (seq >= waiter.seq) {
          waiters.splice(i, 1);
          waiter.done(ok ? "applied" : "rejected");
        }
      }
    },
    waitFor(seq, timeoutMs) {
      if (lastSeq >= seq) return Promise.resolve(lastOk ? "applied" : "rejected");
      return new Promise<AppliedWait>((resolve) => {
        let settled = false;
        const waiter = {
          seq,
          done: (result: AppliedWait) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
          },
        };
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          waiter.done("timeout");
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
  };
}

/** 保存の手順で、呼び出し側（VS Code の文書）に頼むこと */
export interface SaveSteps {
  /** 保存してはいけない訳（画面にそのまま出す）。無ければ保存する。便を当て終わってから訊く */
  blocked?: () => Promise<string | undefined>;
  /** 頼まれた番号までの便が当たるのを待つ */
  waitApplied(seq: number): Promise<AppliedWait>;
  /** 文書が未保存か */
  isDirty(): boolean;
  /** 保存する（`TextDocument.save()`） */
  save(): Promise<boolean>;
  /** いまの文書の本文（改行は LF） */
  text(): string;
  /** その本文の字数 */
  chars(text: string): number;
  /**
   * ファイルの中身が、渡した本文と同じか。保存が通らなかったときにだけ訊く（未保存の印も
   * `save()` の返りも「いま未保存か」でしかないので、最後はファイルで決める）。読めなければ false
   */
  savedOnDisk(text: string): Promise<boolean>;
  /** この文書が書き終わった回数（増えたかどうかだけを見る） */
  savedCount(): number;
  /**
   * 差のある便を当てたのに、文書が未保存にならなかったか（そのあと保存も、便の外での変更もない）。
   * 保存が通らず、未保存の印も無いときにだけ訊く。
   *
   * 読み取り専用の原稿（設定 `files.readonlyInclude`）では、便を当てると
   * `applyEdit` は true を返し、文書の本文も変わるのに、**未保存にならず、
   * 保存もされない**（2026-10-15、画面の自動テストで確かめた。閉じると本文は
   * ファイルの中身へ戻る）。未保存でないから保存済み、と読むと、**打った字の
   * 入っていないファイルを「保存しました」と言う。**
   */
  appliedButNeverSaved?(): boolean;
}

/** 便を当てたあと、文書が未保存になるのを待つ長さ（ふつうは当てた時点でなっている） */
export const EDIT_TAKEN_WAIT_MS = 300;

/**
 * 差のある便を当てたあと、文書が未保存になったか（設計書6.25.9）。
 *
 * 読み取り専用の原稿では `applyEdit` が true を返し本文も変わるのに、未保存に
 * ならない——**保存されないので、閉じると字が消える。** 差のある便を当てた
 * あとにだけ訊く（差の無い便では文書は変わらないので、未保存にならなくて正しい。
 * 未変更の文書を取り違えないよう、呼び出し側が差の有無で分ける）。
 *
 * ふつうの原稿は当てた時点で未保存になっているので、待たずに true を返す。
 * なっていないときだけ少し待って見直す——印の届き方が遅れた場合に、入った
 * 字を「入らなかった」と言わないため。
 */
export async function editTakenByDocument(
  isDirty: () => boolean,
  waitMs: number = EDIT_TAKEN_WAIT_MS,
  stepMs = 25
): Promise<boolean> {
  if (isDirty()) return true;
  for (let waited = 0; waited < waitMs; waited += stepMs) {
    await new Promise((resolve) => setTimeout(resolve, stepMs));
    if (isDirty()) return true;
  }
  return false;
}

/**
 * 番号までの便を待ってから保存し、結果を返す。**投げない**（失敗も結果で返す）。
 *
 * - 便が「入れられなかった」・待ちが切れた → 保存しない。保存できても、
 *   打った字が入っていないファイルを「保存しました」と言うことになる
 * - **未保存の印が無くても、保存は必ず頼む**（2026-12-11）。印（拡張機能の側の
 *   `isDirty`）は本体と食い違う：書き込みの途中で字が入ると、本体は未保存のまま
 *   残るのに、書き終わりの知らせが印を無条件で下ろす。印を信じて保存を頼まないと、
 *   **打った字の入っていないファイルを「保存しました」と言う。** 本体は、本当に
 *   未変更の文書なら何も書かずに済ませるので、頼んで損は無い
 * - **断られても、すぐには失敗と言わない。** `save()` の false は「いまも未保存」で、
 *   保存を待つ間に続きを打ったとき・Ctrl+S で始まった本体の保存の準備中に重なった
 *   ときにも返る。頼まれたときの本文がファイルにあれば保存できている。無ければ、
 *   走っている保存の書き終わりを待って**1回だけ**頼み直す（回り続けない。外での変更との
 *   照合は VS Code の保存がそのつど行う）
 * - 読み取り専用の原稿へ当てた字がある（`appliedButNeverSaved`。2026-10-15）なら、
 *   待っても変わらないので、その場で失敗を返す
 */
export async function runSaveRequest(seq: number, steps: SaveSteps): Promise<SaveResult> {
  const fail = (reason: string): SaveResult => ({ type: "saveResult", seq, ok: false, reason });
  const waited = await steps.waitApplied(seq);
  if (waited === "rejected") {
    return fail("打った字を原稿へ入れられませんでした（保存はしていません）");
  }
  if (waited === "timeout") {
    return fail("打った字を原稿へ入れ終わる前に時間切れになりました（保存はしていません）");
  }
  const problem = await steps.blocked?.();
  if (problem !== undefined) return { ...fail(problem), moved: true };
  const dirtyBefore = steps.isDirty();
  // 待っている間に作者が続きを打つことがある。確かめるのは「頼まれたときの本文」
  const wanted = steps.text();
  const savedBefore = steps.savedCount();
  const refused = (): SaveResult => fail("VS Code が保存できなかったと返しました");
  const done = (): SaveResult => ({
    type: "saveResult",
    seq,
    ok: true,
    chars: steps.chars(wanted),
    ...(dirtyBefore ? {} : { cleanBefore: true as const }),
  });
  try {
    if ((await steps.save()) && !steps.isDirty()) return done();
    if (!steps.isDirty() && steps.appliedButNeverSaved?.()) {
      // 当てた字が未保存にもならず、保存も断られた（読み取り専用の原稿）。待っても変わらない
      return fail(
        "打った字が保存されていません（原稿が読み取り専用などで、VS Code が保存しない状態です）。" +
          "［本文をコピー］で控えてください"
      );
    }
    if (await steps.savedOnDisk(wanted)) return done();
    // 本体の保存が走っている途中で断られた見込み。書き終わりを待って、1回だけ頼み直す
    for (let waited = 0; waited < SAVE_RUNNING_WAIT_MS; waited += SAVE_RUNNING_STEP_MS) {
      if (steps.savedCount() !== savedBefore) break;
      await new Promise((resolve) => setTimeout(resolve, SAVE_RUNNING_STEP_MS));
    }
    /*
      書き終わりが来なかった＝走っていたのではなく、書けなかった（権限・外での変更との衝突）。
      頼み直しても同じ失敗で、作者が閉じた本体の知らせをもう一度出すだけになる
    */
    if (steps.savedCount() === savedBefore) return refused();
    if (await steps.savedOnDisk(wanted)) return done();
    if ((await steps.save()) && !steps.isDirty()) return done();
    if (await steps.savedOnDisk(wanted)) return done();
  } catch (error) {
    return fail(
      "保存の途中で失敗しました：" + (error instanceof Error ? error.message : String(error))
    );
  }
  return refused();
}

/** 操作ログの1行 */
export function describeSaveResult(result: SaveResult): string {
  return result.ok
    ? `［保存］で保存しました（便${result.seq}まで入れてから。${result.chars ?? 0}字` +
        `${result.cleanBefore ? "。未保存の印が無いまま頼んだ" : ""}）`
    : `［保存］で保存できませんでした（便${result.seq}）：${result.reason ?? "理由不明"}`;
}
