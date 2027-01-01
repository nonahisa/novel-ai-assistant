import type { AssignableFeature } from "./featureAssignment";

/**
 * AI に届くかの覚えと、AI を使う項目を灰色にするかの判定（設計書6.120）。
 *
 * 作者の決め（2026-11-30）：「種類に関わらず、AI設定が完了して疎通していれば黒、
 * 疎通していなければ灰色」。手元・別のパソコン・クラウドの区別なく、**届くか**だけを見る。
 * 灰色は押せる形のまま残し、押すとその場で確かめ直して、だめなら理由と次の操作を出す。
 *
 * **vscode に頼らない。** 判定の表・間あけ・待ち時間の切り上げだけをここに置き、
 * 確かめの口（プロバイダの `testConnection`）・窓に戻った合図・知らせの窓は
 * 呼ぶ側（`features/aiReachabilityWatch.ts`）が持つ。表を試験で行ごとに確かめるため。
 */

/** 灰色の理由。画面の短い言葉は `AI_GRAY_HINTS` */
export type AiGrayReason = "unset" | "unreachable" | "keyRejected";

/** 名前の右に出す短い理由（メニュー・原稿エディターで共用） */
export const AI_GRAY_HINTS: Readonly<Record<AiGrayReason, string>> = {
  unset: "AI未設定",
  unreachable: "AIに届かない",
  keyRejected: "鍵が使えない",
};

/** 灰色の項目のホバーに出す、次に取れる手（理由だけでは動けない） */
export const AI_GRAY_NEXT_STEPS: Readonly<Record<AiGrayReason, string>> = {
  unset: "「AIの設定」で使うAIを選んでください。押すと再確認します。",
  unreachable: "AIを起動するか、接続先を確認してください。押すと再確認します。",
  keyRejected: "「AIの設定」でAPIキーを入力し直してください。押すと再確認します。",
};

/** 1つのプロバイダを確かめた結果 */
export type AiProbeOutcome =
  | { readonly ok: true; /** 選んだモデルが一覧に無いと分かったか */ readonly modelMissing?: readonly string[] }
  | { readonly ok: false; /** 分からない失敗なら undefined（黒のまま） */ readonly reason?: AiGrayReason };

/**
 * 確かめの失敗を灰色の理由へ。**種別（`AIError.kind`）だけを見る**——エラー文から
 * 原因を当てない（実装ルール5）。
 *
 * - 鍵が無い・AI が1つも見えない（`notConfigured`）→ AI未設定
 * - 届かない（not_running・timeout）→ AIに届かない
 * - 鍵が通らない（authentication_failed・permission_denied）→ 鍵が使えない
 * - 一覧の口が見つからない（model_not_found）→ AI未設定（接続先かモデルの選び直しが要る）
 * - それ以外（残高切れ・回数の上限・形の悪い応答・分からないもの）→ undefined。
 *   一覧を読むだけでは決められないので、黒のまま押させて今の道で知らせる
 */
export function grayReasonOfFailure(failure: {
  readonly notConfigured?: boolean;
  readonly kind?: string;
}): AiGrayReason | undefined {
  if (failure.notConfigured) return "unset";
  switch (failure.kind) {
    case "not_running":
    case "timeout":
      return "unreachable";
    case "authentication_failed":
    case "permission_denied":
      return "keyRejected";
    case "model_not_found":
      return "unset";
    default:
      return undefined;
  }
}

/**
 * その機能を灰色にするか。
 *
 * @param resolved その機能で使うプロバイダとモデル（`AIRegistry.resolve(feature)`）。
 *   割り当てが無ければ undefined
 * @param outcome そのプロバイダを確かめた結果。**まだ確かめていなければ undefined で、
 *   黒のまま**（起動直後に全部が灰色になって見えないように。確かめ終わったら描き直す）
 */
export function aiGrayReasonFor(
  resolved: { readonly model: string } | undefined,
  outcome: AiProbeOutcome | undefined
): AiGrayReason | undefined {
  if (!resolved) return "unset";
  if (!outcome) return undefined;
  if (!outcome.ok) return outcome.reason;
  // 選んだモデルが一覧に無いと分かったときだけ。分からなければ黒
  if (outcome.modelMissing?.includes(resolved.model)) return "unset";
  return undefined;
}

/**
 * AI を使う項目（`ActionItem.usesAI`）のコマンドと、使う機能の割り当て。
 *
 * **複数の機能を順に使う項目（まとめ実行）は、全部が灰色のときだけ灰色にする。**
 * 1つでも届けば、その段は走るので押す意味がある。
 * `"default"` は機能の割り当てを持たない操作（AIチューニングは測る機能を後で選ぶ）で、
 * 既定のAIを見る。
 *
 * 表に無い `usesAI` の項目が出ないことは `aiReachability.test.ts` が見張る。
 */
export const AI_COMMAND_FEATURES: Readonly<
  Record<string, readonly (AssignableFeature | "default")[]>
> = {
  "novelai.finishNewWork": [
    "typo",
    "proofread",
    "generate",
    "deviation",
    "contradiction",
    "foreshadow",
    "extract",
  ],
  "novelai.plotInterview": ["chat"],
  "novelai.generatePlot": ["generate"],
  "novelai.openChat": ["chat"],
  "novelai.openChatPanel": ["chat"],
  "novelai.proposeChapters": ["generate"],
  "novelai.dictationClean": ["proofread"],
  "novelai.transcribePhotos": ["transcribe"],
  // 校正のまとめ実行の段（`features/proofreadingSuite.ts` の ASSIGNED_FEATURE と同じ集まり。試験が見張る）
  "novelai.runProofreadingSuite": [
    "typo",
    "proofread",
    "generate",
    "deviation",
    "contradiction",
    "foreshadow",
  ],
  "novelai.checkTypos": ["typo"],
  "novelai.checkProofread": ["proofread"],
  // 異字同訓は推敲の割当を借りる（`features/checkIjiDokun.ts`）
  "novelai.checkIjiDokun": ["proofread"],
  "novelai.checkDeviations": ["deviation"],
  "novelai.checkEpisodePlot": ["deviation"],
  "novelai.checkContradictions": ["contradiction"],
  "novelai.checkFactContradictions": ["factExtract"],
  "novelai.checkForeshadows": ["foreshadow"],
  "novelai.checkForeshadowResolution": ["foreshadow"],
  "novelai.checkOpening": ["generate"],
  "novelai.openTargetReader": ["chat"],
  "novelai.runReaderTargetDiagnosis": ["generate"],
  "novelai.generateCatchphrases": ["generate"],
  "novelai.generateWorkBlurb": ["generate"],
  "novelai.generateAnnouncement": ["generate"],
  "novelai.extractSettings": ["extract"],
  "novelai.extractSettingsEpisode": ["extract"],
  "novelai.extractCharactersOnly": ["extract"],
  "novelai.extractLocationsOnly": ["extract"],
  "novelai.extractAbilitiesOnly": ["extract"],
  "novelai.extractOrganizationsOnly": ["extract"],
  "novelai.extractWorldOnly": ["extract"],
  "novelai.summarizeIntroductions": ["extract"],
  "novelai.fillCharacterDetails": ["extract"],
  "novelai.groupWorldItems": ["extract"],
  "novelai.generateSynopses": ["generate"],
  "novelai.measureContext": ["default"],
};

/**
 * 灰色でも押したら開く項目（画面を開くだけで、AI が無くても使える所がある）。
 * 押したときの関所で止めず、確かめ直しだけ裏で行う（`features/aiReachabilityWatch.ts`）
 */
export const AI_OPENS_PANEL_COMMANDS: ReadonlySet<string> = new Set([
  "novelai.openChat",
  "novelai.openChatPanel",
  "novelai.openTargetReader",
]);

/**
 * AI を使わない段も選べる項目（灰色にせず、押しても関所で止めない）。
 *
 * 校正のまとめ実行（「校正一括実行」）は、表記ゆれのような AI を使わない校正も選べる。
 * 原稿エディターの「校正一括実行（この話）」は、並ぶ校正がどれも AI を使うが、命令が同じなので
 * 一緒に灰色にしない。AI が無いだけで灰色にして止めると、
 * AI の無い作者がそれらを走らせられなくなる（1.5.4 の E2E で、「校正一括実行（この話）」の
 * 選ぶ画面が出なくなった。2026-12-01）。AI の段を選んだときの AI の有無は、
 * まとめ実行の中の今の確かめが知らせる
 */
export const AI_OPTIONAL_COMMANDS: ReadonlySet<string> = new Set([
  "novelai.runProofreadingSuite",
]);

/** コマンドの灰色の理由（表に無いコマンドは undefined） */
export function aiGrayReasonForCommand(
  command: string,
  featureReason: (feature: AssignableFeature | "default") => AiGrayReason | undefined
): AiGrayReason | undefined {
  if (AI_OPTIONAL_COMMANDS.has(command)) return undefined;
  const features = AI_COMMAND_FEATURES[command];
  if (!features || features.length === 0) return undefined;
  const reasons = features.map(featureReason);
  if (reasons.some((reason) => reason === undefined)) return undefined;
  return reasons[0];
}

/*
  **画面が引く口**（`processCommandsUsableHere` と同じ、モジュールに1つの値）。
  メニュー・原稿エディターの描画は同期で、AI の登録簿を
  持たない。起動時に見張り（`features/aiReachabilityWatch.ts`）が判定の関数を置く。
  **置かれる前（試験・起動直後）は何も灰色にしない。**
*/
let featureResolver:
  | ((feature: AssignableFeature | "default") => AiGrayReason | undefined)
  | undefined;

export function setAiGrayResolver(
  resolver:
    | ((feature: AssignableFeature | "default") => AiGrayReason | undefined)
    | undefined
): void {
  featureResolver = resolver;
}

/** その機能の灰色の理由（見張りが動いていなければ undefined） */
export function aiGrayReasonOfFeature(
  feature: AssignableFeature | "default"
): AiGrayReason | undefined {
  return featureResolver?.(feature);
}

/** そのコマンドの灰色の理由（見張りが動いていなければ undefined） */
export function aiGrayReasonOfCommand(command: string): AiGrayReason | undefined {
  const resolver = featureResolver;
  if (!resolver) return undefined;
  return aiGrayReasonForCommand(command, resolver);
}

/**
 * 原稿エディターへ送る、AI の項目の状態。右クリックの品書きで AI を使うのは
 * 「AIに相談（選んだ所）」だけなので、相談（chat）の灰色の理由1つで足りる。
 * 灰色でなければ null。
 */
export function manuscriptAiReachMessage(): { type: "aiReach"; chat: string | null } {
  const reason = aiGrayReasonOfFeature("chat");
  return { type: "aiReach", chat: reason ? AI_GRAY_HINTS[reason] : null };
}

/**
 * 届かない・使えないときの知らせの文（押したとき・実行前の確認で共用）。
 *
 * **機能名と AI の名前は差し込み。サービス名を決め打ちしない**（実装ルール5）。
 */
export function aiUnavailableMessage(
  subject: string,
  aiName: string | undefined,
  reason: AiGrayReason
): string {
  switch (reason) {
    case "unset":
      return `${subject}に使う AI がありません。`;
    case "unreachable":
      return aiName
        ? `${subject}に使う AI（${aiName}）に届きません。`
        : `${subject}に使う AI に届きません。`;
    case "keyRejected":
      return `${subject}に使う AI の鍵が使えません。`;
  }
}

/** 知らせのボタンの名前 */
export const AI_SETTINGS_BUTTON = "AIの設定";
export const AI_RETRY_BUTTON = "再試行";

/**
 * 知らせに並べるボタン。届かないときだけ［再試行］と、手元で起こせるなら起動の
 * ボタン（`startLabel`。Ollama・LM Studio で、この PC を指しているときだけ）。
 * 先頭が主のボタンになるので、いちばん効く手から並べる。
 */
export function aiUnavailableButtons(
  reason: AiGrayReason,
  startLabel: string | undefined
): string[] {
  if (reason !== "unreachable") return [AI_SETTINGS_BUTTON];
  return [
    ...(startLabel ? [startLabel] : []),
    AI_RETRY_BUTTON,
    AI_SETTINGS_BUTTON,
  ];
}

/** 確かめの間あけ（同じプロバイダは最短5分。設定を変えたときと押したときは待たない） */
export const AI_PROBE_MIN_GAP_MS = 5 * 60 * 1000;
/** 1回の確かめの上限 */
export const AI_PROBE_TIMEOUT_MS = 8000;

interface ProbeRecord {
  outcome: AiProbeOutcome;
  checkedAt: number;
}

/**
 * プロバイダごとの確かめの覚え。
 *
 * - **間あけ**：同じプロバイダは最短5分あける。窓に戻るたびにクラウドへ一覧を
 *   取りに行くと、手元の AI でも作者の PC を毎回起こすことになる
 * - **重ねない**：同じプロバイダの確かめが走っているあいだは、それを待つ
 * - **8秒で切る**：クラウドの一覧は 15秒×ページで待つので、ここで切り上げて「届かない」
 * - **変わったときだけ知らせる**：描き直しは結果が変わったときだけ
 */
export class AiReachabilityStore {
  private readonly records = new Map<string, ProbeRecord>();
  private readonly inFlight = new Map<string, Promise<AiProbeOutcome>>();
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly minGapMs: number;
  private readonly timeoutMs: number;

  constructor(options: {
    now?: () => number;
    minGapMs?: number;
    timeoutMs?: number;
  } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.minGapMs = options.minGapMs ?? AI_PROBE_MIN_GAP_MS;
    this.timeoutMs = options.timeoutMs ?? AI_PROBE_TIMEOUT_MS;
  }

  /** 前に確かめた結果。まだなら undefined（＝黒） */
  outcomeOf(providerId: string): AiProbeOutcome | undefined {
    return this.records.get(providerId)?.outcome;
  }

  /** 結果が変わったときに呼ばれる。外すときは返した関数を呼ぶ */
  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * 確かめる。
   *
   * @param force 間あけを無視する（設定を変えたとき・灰色の項目を押したとき）
   * @returns 確かめた（か覚えていた）結果。間あけで飛ばしたときは覚えている結果
   */
  async check(
    providerId: string,
    probe: () => Promise<AiProbeOutcome>,
    force = false
  ): Promise<AiProbeOutcome | undefined> {
    const running = this.inFlight.get(providerId);
    if (running) return running;
    const last = this.records.get(providerId);
    if (!force && last && this.now() - last.checkedAt < this.minGapMs) {
      return last.outcome;
    }
    const task = this.runProbe(probe).then((outcome) => {
      this.inFlight.delete(providerId);
      const before = this.records.get(providerId)?.outcome;
      this.records.set(providerId, { outcome, checkedAt: this.now() });
      if (!sameOutcome(before, outcome)) {
        for (const listener of [...this.listeners]) listener();
      }
      return outcome;
    });
    this.inFlight.set(providerId, task);
    return task;
  }

  /** 覚えを捨てる（設定を変えたあと、古い灰色を残さない） */
  forget(providerId: string): void {
    if (!this.records.delete(providerId)) return;
    for (const listener of [...this.listeners]) listener();
  }

  private async runProbe(
    probe: () => Promise<AiProbeOutcome>
  ): Promise<AiProbeOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<AiProbeOutcome>((resolve) => {
      timer = setTimeout(
        () => resolve({ ok: false, reason: "unreachable" }),
        this.timeoutMs
      );
    });
    try {
      return await Promise.race([
        probe().catch(
          // 確かめの口そのものが落ちたら、分からない失敗として黒のまま
          (): AiProbeOutcome => ({ ok: false })
        ),
        timedOut,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

function sameOutcome(
  a: AiProbeOutcome | undefined,
  b: AiProbeOutcome | undefined
): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
