import { beforeEach, describe, expect, test, vi } from "vitest";
import { window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { answerConfirms, type ConfirmPicker } from "../support/confirmPicker";

let confirmPicker: ConfirmPicker | undefined;
let confirmAnswer: string | undefined = "実行";
import { AIError } from "../../../src/ai/types";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";
import { factContradictionFindingId } from "../../../src/core/findingSource";
import { fingerprintOf } from "../../../src/core/contradictionMatch";
import { withSimilarAllowedNote, type FactContradictionIssue } from "../../../src/core/factContradictionFlow";
import type { AllowedFactContradiction } from "../../../src/models/allowedFactContradiction";
import { parseCharacter } from "../../../src/models/character";

/**
 * 矛盾検知（事実の照合。設計書6.88の第4段）を、入口から1回通す。
 *
 * **単体テストが通っても実データで動かない**のが、この作品で繰り返し
 * 起きた失敗である。ここで確かめるのは「端から端までの配線」——
 * 抽出のプロンプトを呼び、検算を通し、機械照合が候補を出し、
 * その候補だけを判定のAIへ渡し、提案パネルの形になるところまでである。
 * AIは偽物で、返す JSON はテストが決める。
 *
 * **判定は `contradiction` の割当で呼ぶ**（抽出は `factExtract`）。
 * 2つが別々に引かれていることも、ここで見る。
 */

const state = vi.hoisted(() => ({
  /** `ensureConfigured` が引かれた機能キーの並び */
  features: [] as string[],
  /** AIへ送った内容（機能名つき） */
  sent: [] as Array<{ feature: string; userPrompt: string }>,
  /** 事実の抽出の応答（JSON文字列） */
  extractResponse: "",
  /** 判定の応答（JSON文字列） */
  verifyResponse: "",
  logged: [] as string[],
  /** 走査が返す話。合本の試験では1件で全話を指す */
  episodes: [] as Array<{
    filePath: string;
    fileName: string;
    chapterStart: number | null;
    chapterEnd: number | null;
  }>,
  /** 読み込みが返す本文 */
  source: "",
  /**
   * 抽出の応答を、送られた本文から組み立てる指定。
   *
   * **行番号をテスト側で決め打ちしない。** 合本は話ごとに切られ、
   * さらにまとめ直されることがあるので、どの番号が振られるかは
   * 切り方で変わる。決め打ちすると、番号がずれた本物の壊れ方を
   * テストが隠してしまう。送られた本文（行番号つき）から語を探す。
   */
  extractNeedles: null as Array<{ needle: string; value: string }> | null,
  /**
   * 事実の取り出しが処理済み（キャッシュにある）か。判定の答えは覚えていない
   * ——前回、判定の途中で中止したときの形
   */
  extractCached: false,
  /**
   * 判定（`contradiction`）に割り当てたAI。null なら取り出しと同じ
   * （ollama / test-model）。判定だけを別のAIにした形を作るのに使う
   */
  verifier: null as { id: string; model: string } | null,
  /** 確認のときに `registry.resolve` が返す判定のAI。undefined なら `verifier` と同じ */
  resolvedVerifier: undefined as { id: string; model: string } | null | undefined,
  /** 接続確認（`testConnection`）が呼ばれたAIの id の並び */
  reached: [] as string[],
  /** 接続できないことにするAIの id */
  unreachable: [] as string[],
  /**
   * 覚えたものを本当に覚えるキャッシュを使うか。鍵（機能名・版・AI・モデル）
   * ごとに別々に覚えるので、判定のAIを替えたときに当たらないことを確かめられる
   */
  realCache: false,
  memory: new Map<string, unknown>(),
  /** 次の抽出の呼び出しを、この回数だけレート上限（429・待ち10ms）で弾く */
  rateLimitedCalls: 0,
  /** 次の判定の呼び出しを、この回数だけレート上限（429・待ち60秒）で弾く */
  verifyRateLimitedCalls: 0,
  /** 判定の呼び出し回数（弾いた回も数える） */
  verifyCalls: 0,
  /** 判定のAIを呼ぶたびに走らせる（確かめの最中に作者が押した形を写す） */
  onVerify: undefined as (() => void) | undefined,
  /** 待ちに入った長さ（ミリ秒）。実際には待たない */
  sleeps: [] as number[],
  /** 人物の記録。空でも走る（事実は本文から抜ける） */
  characters: [] as unknown[],
  /** 置き場（findings.jsonl）で最後の判断が「退けた」の番号 */
  dismissed: [] as string[],
}));

// 置き場の読み書きは偽物。退けた番号の決め方そのものは `findingStore.test.ts` が見る
vi.mock("../../../src/features/findingStore", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  FindingStore: class {
    async dismissedIds() {
      return new Set(state.dismissed);
    }
  },
}));

// 待ちは実際には待たない（長さだけ控える）。中止の信号はそのまま返す
vi.mock("../../../src/core/memoMarkerStore", () => import("../support/memoMarkerStoreStub"));

vi.mock("../../../src/features/rateLimitRetry", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sleepUnlessAborted: vi.fn(async (ms: number, signal: AbortSignal) => {
    state.sleeps.push(ms);
    return !signal.aborted;
  }),
}));

vi.mock("../../../src/ai/registry", () => ({
  ensureConfigured: vi.fn(async (_registry: unknown, feature: string) => {
    state.features.push(feature);
    const assigned =
      feature === "contradiction" && state.verifier
        ? state.verifier
        : { id: "ollama", model: "test-model" };
    return {
      provider: {
        id: assigned.id,
        displayName: assigned.id,
        isPaid: false,
        async testConnection() {
          state.reached.push(assigned.id);
          return state.unreachable.includes(assigned.id)
            ? { ok: false, message: "つながりません" }
            : { ok: true };
        },
        async generate(request: {
          userPrompt: string;
          meta?: { feature?: string };
        }) {
          const name = request.meta?.feature ?? "";
          if (name === "story_fact_extract" && state.rateLimitedCalls > 0) {
            state.rateLimitedCalls--;
            throw new AIError("上限", "rate_limited", "", 10);
          }
          if (name === "fact_contradiction_verify") {
            state.verifyCalls++;
            state.onVerify?.();
            if (state.verifyRateLimitedCalls > 0) {
              state.verifyRateLimitedCalls--;
              throw new AIError("上限", "rate_limited", "", 60_000);
            }
          }
          state.sent.push({ feature: name, userPrompt: request.userPrompt });
          let text = state.extractResponse;
          if (name === "fact_contradiction_verify") {
            text = state.verifyResponse;
          } else if (state.extractNeedles) {
            // 送られた本文（行番号つき）から、語を含む行を探して事実にする。
            // 含まれていないチャンクでは0行目になり、検算が弾く
            const lines = request.userPrompt.split("\n");
            text = JSON.stringify({
              facts: state.extractNeedles.map((item) => {
                const found = lines.find(
                  (line) => /^\d+: /.test(line) && line.includes(item.needle)
                );
                const number = found ? parseInt(found.split(":")[0], 10) : 0;
                return {
                  line_start: number,
                  line_end: number,
                  subject: "文佳",
                  predicate: "髪の色",
                  value: item.value,
                  kind: "static",
                  story_time: null,
                  modality: "narration",
                  pov: null,
                  speaker: null,
                  topic: null,
                };
              }),
            });
          }
          return { text, truncated: false, elapsedMs: 1 };
        },
      },
      model: assigned.model,
    };
  }),
}));

vi.mock("../../../src/core/scanner", () => ({
  scanWork: vi.fn(async () => ({ episodes: state.episodes })),
}));

/** 3行の本文。1行目に銀髪、3行目に黒髪（＝機械が食い違いを見つける形） */
const SOURCE = ["銀髪が揺れた。", "彼女は歩いた。", "黒髪が揺れた。"].join("\n");

/** ばらのファイル1本。これまでどおりの並び */
const PLAIN_EPISODES = [
  {
    filePath: "C:/works/w/003.txt",
    fileName: "003.txt",
    chapterStart: 3,
    chapterEnd: 3,
  },
];

/**
 * 合本（全話が1ファイル）。走査では**1件の話**になり、
 * `chapterStart` は中の最小（＝1）になる。
 *
 * 区切り行の形は `collectedFile.test.ts` と同じ（なろうのDLファイル）。
 * 1話目に銀髪、3話目に黒髪を置いて、話をまたぐ食い違いを作る。
 */
const COLLECTED = [
  "【タイトル】",
  "見本の作品",
  "",
  "【あらすじ】",
  "　試すための短い話。",
  "",
  "------------------------- エピソード1開始 -------------------------",
  "【エピソードタイトル】",
  "１話　出会い",
  "",
  "【本文】",
  "",
  "　銀髪が揺れた。",
  "",
  "------------------------- エピソード2開始 -------------------------",
  "【エピソードタイトル】",
  "２話　再会",
  "",
  "【本文】",
  "",
  "　彼女は歩いた。",
  "",
  "------------------------- エピソード3開始 -------------------------",
  "【エピソードタイトル】",
  "３話　別離",
  "",
  "【本文】",
  "",
  "　黒髪が揺れた。",
  "",
].join("\r\n");

const COLLECTED_EPISODES = [
  {
    filePath: "C:/works/w/all.txt",
    fileName: "all.txt",
    chapterStart: 1,
    chapterEnd: 3,
  },
];

vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async () => ({
    text: state.source,
    hasConflictMarkers: false,
  })),
  hashText: (text: string) => `hash-${text.length}`,
}));

vi.mock("../../../src/core/workFormatStore", () => ({
  readWorkFormat: vi.fn(async () => ({ kind: "novel" })),
}));

vi.mock("../../../src/core/characterStore", () => ({
  CharacterStore: class {
    async loadAll() {
      return { characters: state.characters, errors: [] };
    }
  },
}));

vi.mock("../../../src/core/chunkCache", () => ({
  ChunkCache: class {
    async load() {}
    get(hash: string, key: { feature: string }) {
      if (state.realCache) {
        return state.memory.get(`${JSON.stringify(key)}|${hash}`);
      }
      // 取り出しだけを覚えている（判定は覚えていない）
      return state.extractCached && key.feature === "story_fact_extract"
        ? JSON.parse(state.extractResponse)
        : undefined;
    }
    async set(hash: string, key: object, value: unknown) {
      if (state.realCache) {
        state.memory.set(`${JSON.stringify(key)}|${hash}`, value);
      }
    }
    async save() {}
  },
}));

// 順番待ちの札は、ここでは本体をそのまま走らせるだけでよい
vi.mock("../../../src/features/aiTurn", () => ({
  withAiTurn: async (_options: unknown, run: () => Promise<void>) => run(),
}));

const { checkFactContradictions } = await import(
  "../../../src/features/checkFactContradictions"
);

const work: WorkEntry = {
  id: "w1",
  title: "試しの作品",
  folderPath: "C:/works/w",
  registeredAt: "2026-09-11T00:00:00.000Z",
};

function registry(): AIRegistry {
  return {
    resolveModelInfo: vi.fn(async () => ({ contextWindow: 32768 })),
    // 最初の確認で、判定のAIも「以降は訊かない」の照らし合わせに入れるために引く（画面は出さない）。
    // `resolvedVerifier` を置くと、確認のときと判定のときで割当が食い違った回を写せる
    resolve: vi.fn((feature: string) => {
      const verifier =
        state.resolvedVerifier === undefined ? state.verifier : state.resolvedVerifier;
      const assigned =
        feature === "contradiction" && verifier ? verifier : { id: "ollama", model: "test-model" };
      return { provider: { id: assigned.id, isPaid: false }, model: assigned.model };
    }),
  } as unknown as AIRegistry;
}

/** 「1行目は銀髪、3行目は黒髪」を返す抽出の応答 */
const TWO_FACTS = JSON.stringify({
  facts: [
    {
      line_start: 1,
      line_end: 1,
      subject: "文佳",
      predicate: "髪の色",
      value: "銀髪",
      kind: "static",
      story_time: null,
      modality: "narration",
      pov: null,
      speaker: null,
      topic: null,
    },
    {
      line_start: 3,
      line_end: 3,
      subject: "文佳",
      predicate: "髪の色",
      value: "黒髪",
      kind: "static",
      story_time: null,
      modality: "narration",
      pov: null,
      speaker: null,
      topic: null,
    },
  ],
});

/** 偽のディスク。容認リスト（`設定/allowed_fact_contradictions.json`）だけを置く */
const disk = new Map<string, Uint8Array>();
// 道の書き方は機械で違う（Windows の `c:\…` と Mac・Linux）ので、ファイル名だけで引く
const ALLOWED_PATH = "allowed_fact_contradictions.json";
const putAllowed = (body: unknown): void => {
  disk.set(
    ALLOWED_PATH,
    new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body))
  );
};

beforeEach(() => {
  disk.clear();
  const fs = memoryFs(disk);
  workspace.fs = {
    ...fs,
    readFile: (uri: { fsPath: string }) =>
      fs.readFile({
        fsPath: uri.fsPath.endsWith(ALLOWED_PATH) ? ALLOWED_PATH : uri.fsPath,
      } as never),
  } as typeof workspace.fs;
  state.features = [];
  state.sent = [];
  state.logged = [];
  state.episodes = PLAIN_EPISODES;
  state.source = SOURCE;
  state.extractNeedles = null;
  state.extractCached = false;
  state.verifier = null;
  state.resolvedVerifier = undefined;
  state.reached = [];
  state.unreachable = [];
  state.realCache = false;
  state.memory = new Map();
  state.rateLimitedCalls = 0;
  state.verifyRateLimitedCalls = 0;
  state.verifyCalls = 0;
  state.onVerify = undefined;
  state.sleeps = [];
  state.dismissed = [];
  state.characters = [];
  state.extractResponse = TWO_FACTS;
  state.verifyResponse = JSON.stringify({
    verdict: "採用",
    reason: "",
    explanation: "どちらも地の文で、両立しない",
    confidence: "high",
  });
  // 実行の確認は画面上部の選択窓で出る（A4、2026-09-23）。既定は「実行」を選ぶ
  confirmAnswer = "実行";
  confirmPicker?.restore();
  confirmPicker = answerConfirms(() => confirmAnswer);
  Object.assign(window, {
    showInformationMessage: vi.fn(async () => undefined),
    showWarningMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(async () => undefined),
    createOutputChannel: () => ({
      appendLine: (line: string) => state.logged.push(line),
      show() {},
      dispose() {},
    }),
    withProgress: vi.fn(
      async (
        _options: unknown,
        task: (
          progress: { report: () => void },
          token: {
            isCancellationRequested: boolean;
            onCancellationRequested: () => void;
          }
        ) => Promise<unknown>
      ) =>
        task(
          { report: vi.fn() },
          { isCancellationRequested: false, onCancellationRequested: vi.fn() }
        )
    ),
  });
});

describe("端から端まで", () => {
  test("抽出→機械照合→判定を通って、提案パネルの形になる", async () => {
    const result = await checkFactContradictions(work, registry());

    expect(result).toBeDefined();
    expect(result?.acceptedFacts).toBe(2);
    expect(result?.candidateCount).toBe(1);
    expect(result?.issues).toHaveLength(1);

    const issue = result!.issues[0];
    // 場所は**後ろ側の事実**のもの（3行目の黒髪）
    expect(issue.filePath).toBe("C:/works/w/003.txt");
    expect(issue.line).toBe(3);
    // 引用は本文の行そのもの
    expect(issue.excerpt).toBe("黒髪が揺れた。");
    expect(issue.category).toBe("設定");
    expect(issue.settingSays).toContain("銀髪");
    expect(issue.textSays).toContain("黒髪");
    // 判定で分かったことは、作者の判断材料として残す
    expect(issue.note).toContain("両立しない");
  });

  test("抽出がレート上限（429・待ち時間つき）で弾かれても、待ってやり直して最後まで通す", async () => {
    // さくらは毎分の上限が低く、1本ずつでも当たる（2026-10-10）。
    // 致命として残りを止めると、事実が1件も取れず「見つからなかった」に見える
    state.rateLimitedCalls = 1;

    const result = await checkFactContradictions(work, registry());

    expect(result?.acceptedFacts).toBe(2);
    expect(result?.issues).toHaveLength(1);
  });

  test("判定がレート上限（429・待ち時間つき）で弾かれても、待ってから送り直し、2回目の答えで判定される", async () => {
    // 2026-10-26、さくらの Kimi。判定が素の呼び出しだったので、429 が
    // 「判定できませんでした」のまま画面に残った（誤検出7件のうち6件）
    state.verifyRateLimitedCalls = 1;

    const result = await checkFactContradictions(work, registry());

    expect(state.verifyCalls).toBe(2);
    expect(state.sleeps).toEqual([61_000]);
    expect(result?.issues).toHaveLength(1);
    expect(result?.issues[0].note).toContain("両立しない");
    expect(result?.verifyNote ?? "").not.toContain("判定できません");
  });

  test("抽出と判定で、別々の割当を引く", async () => {
    await checkFactContradictions(work, registry());

    // 抽出＝ローカルで足りる／判定＝高精度、と分けられるようにする（6.88.9）
    expect(state.features).toEqual(["factExtract", "contradiction"]);
  });

  test("判定へ渡すのは、候補の2か所と前後の行だけ", async () => {
    await checkFactContradictions(work, registry());

    const verify = state.sent.find(
      (entry) => entry.feature === "fact_contradiction_verify"
    );

    expect(verify).toBeDefined();
    // 前後の行が行番号つきで入る（本文全体を渡すわけではない）
    expect(verify?.userPrompt).toContain("1: 銀髪が揺れた。");
    expect(verify?.userPrompt).toContain("3: 黒髪が揺れた。");
    expect(verify?.userPrompt).toContain("引用: 黒髪が揺れた。");
  });

  test("候補が0件ならAIを呼ばない", async () => {
    // 事実が1件だけなら、機械照合は何も見つけない
    state.extractResponse = JSON.stringify({
      facts: [
        {
          line_start: 1,
          line_end: 1,
          subject: "文佳",
          predicate: "髪の色",
          value: "銀髪",
          kind: "static",
          story_time: null,
          modality: "narration",
          pov: null,
          speaker: null,
          topic: null,
        },
      ],
    });

    const result = await checkFactContradictions(work, registry());

    expect(result?.candidateCount).toBe(0);
    expect(result?.issues).toEqual([]);
    // 判定のAIは引かれてすらいない（呼ぶだけ無駄で、有料なら料金にもなる）
    expect(state.features).toEqual(["factExtract"]);
    expect(
      state.sent.filter(
        (entry) => entry.feature === "fact_contradiction_verify"
      )
    ).toEqual([]);
  });

  test("判定で却下されたら、提案パネルには出さない", async () => {
    state.verifyResponse = JSON.stringify({
      verdict: "却下",
      reason: "作中の変化",
      explanation: "髪を切った描写がある",
      confidence: "high",
    });

    const result = await checkFactContradictions(work, registry());

    expect(result?.candidateCount).toBe(1);
    expect(result?.issues).toEqual([]);
    // **黙って消さない**（設計書6.10.5）。取り下げた理由を持ち帰る
    expect(result?.verifyNote).toContain("作中の変化");
  });

  test("検算で弾いた事実は、理由ごと数える", async () => {
    state.extractResponse = JSON.stringify({
      facts: [
        // 本文に無い行
        {
          line_start: 99,
          line_end: 99,
          subject: "文佳",
          predicate: "髪の色",
          value: "銀髪",
          kind: "static",
          story_time: null,
          modality: "narration",
          pov: null,
          speaker: null,
          topic: null,
        },
        // 中身の無い値
        {
          line_start: 1,
          line_end: 1,
          subject: "文佳",
          predicate: "髪の色",
          value: "不明",
          kind: "static",
          story_time: null,
          modality: "narration",
          pov: null,
          speaker: null,
          topic: null,
        },
      ],
    });

    const result = await checkFactContradictions(work, registry());

    expect(result?.acceptedFacts).toBe(0);
    expect(result?.rejectedFacts).toBe(2);
    expect(result?.rejectionNote).toContain("行が範囲外");
    expect(result?.rejectionNote).toContain("中身の無い値");
  });

  test("完了の1行を、必ずログへ残す", async () => {
    await checkFactContradictions(work, registry());

    expect(state.logged.join("\n")).toContain("矛盾検知（事実の照合）を終了");
  });
});

/**
 * 合本（全話が1ファイル）。
 *
 * **話数はファイル単位では引けない。** 走査は合本を1件の話として返すので、
 * ファイルの場所から引くと全部が先頭の話（第1話）になる。指摘の場所が
 * 全件「第1話」になって、作者は直しに行く先を間違える（作者の報告、
 * 2026-09-12）。話数はチャンクの内訳（`ChunkSegment.chapterStart`）から引く。
 */
describe("合本（全話が1ファイル）", () => {
  beforeEach(() => {
    state.episodes = COLLECTED_EPISODES;
    state.source = COLLECTED;
    state.extractNeedles = [
      { needle: "銀髪が揺れた", value: "銀髪" },
      { needle: "黒髪が揺れた", value: "黒髪" },
    ];
  });

  test("第3話の本文から取った事実は、第3話になる", async () => {
    const result = await checkFactContradictions(work, registry());

    expect(result?.acceptedFacts).toBe(2);
    expect(result?.issues).toHaveLength(1);

    const issue = result!.issues[0];
    // 前側は1話目の銀髪、後側は3話目の黒髪
    expect(issue.settingSays).toContain("第1話");
    expect(issue.settingSays).toContain("銀髪");
    expect(issue.textSays).toContain("第3話");
    expect(issue.textSays).toContain("黒髪");
  });

  test("飛び先は、合本の中の正しい行を指す", async () => {
    const result = await checkFactContradictions(work, registry());

    const issue = result!.issues[0];
    expect(issue.filePath).toBe("C:/works/w/all.txt");
    // 引用は本文の行そのもの（字下げは落とす。行番号を戻し損ねると別の行が出る）
    expect(issue.excerpt).toBe("黒髪が揺れた。");
    const lines = COLLECTED.replace(/\r\n?/g, "\n").split("\n");
    expect(lines[issue.line - 1]).toBe("　黒髪が揺れた。");
  });
});

/**
 * **確認を通らずに送る道を塞ぐ**（2026-09-23）。
 *
 * 確認を出すかどうかを「取り出しが処理済みでない区切りの数」で決めていたので、
 * 取り出しが全部処理済みで判定だけが残っている状態（前回、判定の途中で
 * 中止した・判定の応答が切り詰められた・人物の設定資料を直して新しい候補が
 * 出た）では、確認を出さないまま判定のAIを呼んでいた。判定は別の割当
 * （`contradiction`）で動くので、有料のクラウドでもありうる。
 */
describe("取り出しが処理済みで、判定だけが残っているとき", () => {
  beforeEach(() => {
    state.extractCached = true;
  });

  function verifySends() {
    return state.sent.filter((entry) => entry.feature === "fact_contradiction_verify");
  }

  test("判定を送る前に確認を出す。取りやめたら送らない", async () => {
    confirmAnswer = undefined;

    const result = await checkFactContradictions(work, registry());

    expect(confirmPicker?.shown.length).toBeGreaterThan(0);
    expect(state.sent).toEqual([]);
    expect(result?.cancelled).toBe(true);
  });

  test("確認で「実行」を押せば、判定だけを送る", async () => {
    const result = await checkFactContradictions(work, registry());

    const shown = confirmPicker?.shown ?? [];
    expect(shown).toHaveLength(1);
    expect(shown[0].flat).toContain("確かめます");
    expect(verifySends()).toHaveLength(1);
    // 取り出しは処理済みなので送らない
    expect(
      state.sent.filter((entry) => entry.feature === "story_fact_extract")
    ).toEqual([]);
    expect(result?.issues).toHaveLength(1);
  });

  test("まとめ実行が先に確認していれば、ここでは訊かない", async () => {
    await checkFactContradictions(work, registry(), { suiteConfirmed: true });

    expect(confirmPicker?.shown).toEqual([]);
    expect(verifySends()).toHaveLength(1);
  });
});

/**
 * **判定の覚えと接続の確認は、判定のAIのものでなければならない**（2026-09-23）。
 *
 * 判定の覚え（キャッシュ）の鍵に、取り出しのAI（`factExtract`）の id と
 * モデル名を入れていたので、判定のAI（`contradiction`）を替えても前のAIの
 * 判定がそのまま使われていた（実装ルール4：鍵は内容＋AI＋モデル＋版）。
 * また、取り出しから始まる回は取り出しのAIにしか接続を確かめず、
 * 別のAIの判定へ確かめないまま送っていた。
 */
describe("判定のAIが取り出しと別のとき", () => {
  function verifySends() {
    return state.sent.filter((entry) => entry.feature === "fact_contradiction_verify");
  }

  test("判定のAIを替えると、覚えていた判定を使わずにやり直す", async () => {
    state.realCache = true;
    state.verifier = { id: "gemini", model: "judge-a" };
    await checkFactContradictions(work, registry());
    expect(verifySends()).toHaveLength(1);

    // 同じAIなら覚えた判定を使う（送らない）
    state.sent = [];
    await checkFactContradictions(work, registry());
    expect(verifySends()).toEqual([]);

    // モデルだけを替えても、やり直す
    state.sent = [];
    state.verifier = { id: "gemini", model: "judge-b" };
    await checkFactContradictions(work, registry());
    expect(verifySends()).toHaveLength(1);

    // AIを替えても、やり直す（同名のモデルでも別のAIの答えは使わない）
    state.sent = [];
    state.verifier = { id: "sakura", model: "judge-b" };
    await checkFactContradictions(work, registry());
    expect(verifySends()).toHaveLength(1);
  });

  test("取り出しから始まる回でも、判定を送る前に判定のAIへ接続を確かめる", async () => {
    state.verifier = { id: "gemini", model: "judge" };

    await checkFactContradictions(work, registry());

    expect(state.reached).toEqual(["ollama", "gemini"]);
    expect(verifySends()).toHaveLength(1);
  });

  test("判定のAIに接続できなければ、判定を送らない", async () => {
    state.verifier = { id: "gemini", model: "judge" };
    state.unreachable = ["gemini"];

    const result = await checkFactContradictions(work, registry());

    expect(state.reached).toContain("gemini");
    expect(verifySends()).toEqual([]);
    expect(result?.cancelled).toBe(true);
  });

  test("取り出しと判定が同じAIなら、接続の確認は1回で足りる", async () => {
    await checkFactContradictions(work, registry());

    expect(state.reached).toEqual(["ollama"]);
    expect(verifySends()).toHaveLength(1);
  });

  test("まとめ実行で取り出しが処理済みでも、判定のAIへ接続を確かめる", async () => {
    state.extractCached = true;
    state.verifier = { id: "gemini", model: "judge" };

    await checkFactContradictions(work, registry(), { suiteConfirmed: true });

    expect(state.reached).toEqual(["gemini"]);
    expect(verifySends()).toHaveLength(1);
  });

  /*
    最初の確認は判定まで含めて訊く。そのとき引いた判定のAIと、判定の前に引き直したAIが
    違えば、判定を送る前にもう一度訊く（セキュリティ点検「中」、2026-11-21。設計書6.89.7）
  */
  test("確認のときの判定のAIと、判定で引いたAIが同じなら、確認は1回", async () => {
    state.verifier = { id: "gemini", model: "judge" };

    await checkFactContradictions(work, registry());

    expect(confirmPicker?.shown).toHaveLength(1);
    expect(verifySends()).toHaveLength(1);
  });

  test("判定で引いたAIが、確認で同意を取ったAIに無ければ、判定の前にもう一度訊く", async () => {
    state.verifier = { id: "gemini", model: "judge" };
    // 確認のときは判定の割当が取り出しと同じだった（そのあとで替わった）
    state.resolvedVerifier = null;

    await checkFactContradictions(work, registry());

    expect(confirmPicker?.shown).toHaveLength(2);
    expect(confirmPicker?.shown[1].text).toContain("gemini / judge");
    expect(verifySends()).toHaveLength(1);
  });

  test("判定の前の確認を取りやめれば、判定は送らない", async () => {
    state.verifier = { id: "gemini", model: "judge" };
    state.resolvedVerifier = null;
    let asked = 0;
    confirmPicker?.restore();
    confirmPicker = answerConfirms(() => (++asked === 1 ? "実行" : undefined));

    const result = await checkFactContradictions(work, registry());

    expect(asked).toBe(2);
    expect(verifySends()).toEqual([]);
    expect(result?.cancelled).toBe(true);
  });

  test("判定を全部覚えていれば、判定のAIへ接続を確かめない", async () => {
    state.realCache = true;
    state.verifier = { id: "gemini", model: "judge" };
    await checkFactContradictions(work, registry());

    state.reached = [];
    await checkFactContradictions(work, registry());

    expect(state.reached).toEqual([]);
  });
});

/**
 * 作者が退けた指摘を、次の実行で提案パネルへ並べ直さない（設計書6.88.8）。
 *
 * 校正・メモパネルは置き場（findings.jsonl）の判断を見て隠すが、提案パネルへ渡る道は
 * 判断を見ていなかった。VS Code を開き直す・行がずれると画面の行の番号が変わり、
 * 同じ指摘が未処理として並び直した（2つのパネルで「見送り済み」と「未処理」に食い違う）。
 * **判定のAIへ送る前に落とす**——退けたものを確かめ直すのは、呼ぶだけ無駄で有料なら料金になる。
 */
describe("作者が退けた指摘", () => {
  /** 3行目の黒髪の行。提案パネルが［無視］で書く番号と同じ式で作る */
  const dismissedId = factContradictionFindingId(work.folderPath, {
    filePath: "C:/works/w/003.txt",
    line: 3,
    excerpt: "黒髪が揺れた。",
  })!;

  test("再現：置き場で退けた番号の候補は、判定へ送らず提案パネルへも渡さない", async () => {
    state.dismissed = [dismissedId];

    const result = await checkFactContradictions(work, registry(), { skipDismissed: true });

    expect(result?.issues).toEqual([]);
    expect(state.verifyCalls).toBe(0);
    // 候補が残らなければ、判定のAIは引かない
    expect(state.features).toEqual(["factExtract"]);
    // **黙って減らさない**。完了の知らせに出す件数を持ち帰る
    expect(result?.dismissedSkipped).toBe(1);
  });

  test("行がずれても（番号に行は入らない）同じ指摘として抑える", async () => {
    state.dismissed = [dismissedId];
    // 1行目の前に1行足し、黒髪の行を4行目へずらす
    state.source = ["前置きの行。", SOURCE].join("\n");
    state.extractNeedles = [
      { needle: "銀髪", value: "銀髪" },
      { needle: "黒髪", value: "黒髪" },
    ];

    const result = await checkFactContradictions(work, registry(), { skipDismissed: true });

    expect(result?.issues).toEqual([]);
    expect(state.verifyCalls).toBe(0);
    expect(result?.dismissedSkipped).toBe(1);
  });

  test("別の番号を退けていても、この指摘は出る", async () => {
    state.dismissed = ["f-ほかの指摘"];

    const result = await checkFactContradictions(work, registry(), { skipDismissed: true });

    expect(result?.issues).toHaveLength(1);
    expect(result?.dismissedSkipped).toBe(0);
  });

  test("提案パネルを通さない実行（外から頼む実行）では落とさない", async () => {
    state.dismissed = [dismissedId];

    const result = await checkFactContradictions(work, registry());

    expect(result?.issues).toHaveLength(1);
    expect(result?.dismissedSkipped).toBe(0);
  });
});

/**
 * 作者が［これは意図的］とした食い違い（容認リスト。設計書6.88.8）。
 *
 * 鍵は指紋（型・主語・項目・両側の値）なので、行にも引用にも依らない。番号
 * （`skipDismissed`）で抑える道に残っていた2つ——行を直すと外れる・同じ行の別の
 * 食い違いまで隠れる——が、この道では起きないことを見る。
 */
describe("作者が意図的とした食い違い", () => {
  const hairFingerprint = fingerprintOf({
    type: "設定",
    subject: "文佳",
    predicate: "髪の色",
    values: ["銀髪", "黒髪"],
  });
  const entry = (key: string) => ({
    key,
    scope: "value",
    type: "設定",
    subject: "文佳",
    predicate: "髪の色",
    before: "銀髪",
    after: "黒髪",
    beforeChapter: 3,
    afterChapter: 3,
    decidedAt: "2026-12-10T00:00:00.000Z",
  });

  test("登録が無ければ出る。出た1件は、登録に要る中身を持っている", async () => {
    const result = await checkFactContradictions(work, registry());

    expect(result?.allowedSkipped).toBe(0);
    expect(result?.issues[0].fact).toEqual({
      key: hairFingerprint,
      scope: "value",
      type: "設定",
      subject: "文佳",
      predicate: "髪の色",
      before: "銀髪",
      after: "黒髪",
      beforeChapter: 3,
      afterChapter: 3,
    });
  });

  test("登録した指紋の候補は、判定のAIへ送らずに落とし、件数を持ち帰る（外から頼む実行でも同じ）", async () => {
    putAllowed({ schemaVersion: 1, entries: [entry(hairFingerprint)] });

    const result = await checkFactContradictions(work, registry());

    expect(result?.issues).toEqual([]);
    expect(result?.allowedSkipped).toBe(1);
    expect(result?.candidateCount).toBe(0);
    expect(state.verifyCalls).toBe(0);
    expect(state.features).toEqual(["factExtract"]);
  });

  test("その行の文を直しても、抽出が同じ値を返す限り抑えたまま（番号だと外れる）", async () => {
    putAllowed({ schemaVersion: 1, entries: [entry(hairFingerprint)] });
    const edited = "風が吹き、黒髪がふわりと揺れた。";
    state.source = ["銀髪が揺れた。", "彼女は歩いた。", edited].join(String.fromCharCode(10));
    // 番号の道なら、直した行の番号は前と違う
    const place = { filePath: "C:/works/w/003.txt", line: 3 };
    expect(factContradictionFindingId(work.folderPath, { ...place, excerpt: edited })).not.toBe(
      factContradictionFindingId(work.folderPath, { ...place, excerpt: "黒髪が揺れた。" })
    );

    const result = await checkFactContradictions(work, registry());

    expect(result?.issues).toEqual([]);
    expect(result?.allowedSkipped).toBe(1);
  });

  test("抽出の値が変われば、別の食い違いとしてまた出る", async () => {
    putAllowed({ schemaVersion: 1, entries: [entry(hairFingerprint)] });
    state.extractResponse = TWO_FACTS.replace("黒髪", "艶のある黒い髪");

    const result = await checkFactContradictions(work, registry());

    expect(result?.allowedSkipped).toBe(0);
    expect(result?.issues).toHaveLength(1);
  });

  describe("外れた登録に似ていれば、そう添える（作者の決定 2026-12-26、台帳 D0077）", () => {
    const SIMILAR = "前に意図的とした物に似ています";
    const reworded = (): void => {
      state.extractResponse = TWO_FACTS.replace("黒髪", "艶のある黒い髪");
    };

    test("同じ人物・項目・話の組で出直したら、前の値を並べて添える。指摘は隠さず、登録済みにも数えない", async () => {
      putAllowed({ schemaVersion: 1, entries: [entry(hairFingerprint)] });
      reworded();

      const result = await checkFactContradictions(work, registry());

      expect(result?.issues).toHaveLength(1);
      expect(result?.allowedSkipped).toBe(0);
      const note = result?.issues[0].note ?? "";
      expect(note.startsWith(SIMILAR)).toBe(true);
      expect(note).toContain("第3話：銀髪 ／ 第3話：黒髪");
      // 似ているだけの別の食い違いを、済んだ物に見せない
      expect(note).toContain("別の食い違いのこともあります");
    });

    test.each([
      ["人物が違う", { subject: "春人" }],
      ["項目が違う", { predicate: "目の色" }],
      ["話の組が違う", { beforeChapter: 2 }],
      ["話がどちらも分からない", { beforeChapter: null, afterChapter: null }],
    ])("%s登録には、似ていると言わない", async (_label, over) => {
      putAllowed({ schemaVersion: 1, entries: [{ ...entry(hairFingerprint), ...over }] });
      reworded();
      const result = await checkFactContradictions(work, registry());
      expect(result?.issues).toHaveLength(1);
      expect(result?.issues[0].note).not.toContain(SIMILAR);
    });

    // [登録の前, 登録の後, 今回の前, 今回の後, 添えるか]
    test.each([
      ["額を三針縫った", "無傷", "左の足首", "右足のギプス", false],
      ["病院", "自宅", "駅", "学校", false],
      ["三歳", "五歳児", "三針縫った", "傷は無い", false],
      ["銀髪", "黒髪", "銀色の髪", "黒い髪", true],
      ["黒髪", "銀髪", "銀色のまま", "艶やか", true],
      // ひらがな・数字・記号・のばす棒だけの共有は数えない
      ["ある", "ない", "あるだろう", "なかった", false],
      ["16", "17・", "１６", "18・", false],
      ["コーヒー", "・", "タクシー", "・", false],
    ])("値が「%s／%s」の登録と「%s／%s」の指摘", (regBefore, regAfter, before, after, similar) => {
      const { decidedAt: _decidedAt, ...fact } = entry("今回の鍵");
      const issue = { fact: { ...fact, before, after }, note: "" } as unknown as FactContradictionIssue;
      const registered = { ...entry("前の鍵"), before: regBefore, after: regAfter } as AllowedFactContradiction;
      expect(withSimilarAllowedNote(issue, [registered], new Set()).note.startsWith(SIMILAR)).toBe(similar);
    });

    test("登録がまだ効いているなら、同じ組の別の食い違いには添えない", async () => {
      putAllowed({ schemaVersion: 1, entries: [entry(hairFingerprint)] });
      const facts = JSON.parse(TWO_FACTS).facts as Array<Record<string, unknown>>;
      state.extractResponse = JSON.stringify({ facts: [...facts, { ...facts[1], value: "赤髪" }] });

      const result = await checkFactContradictions(work, registry());

      expect(result?.allowedSkipped).toBe(1);
      expect(result?.issues.length).toBeGreaterThan(0);
      for (const issue of result?.issues ?? []) expect(issue.note).not.toContain(SIMILAR);
    });
  });

  test("同じ行の別の食い違いは隠さない", async () => {
    putAllowed({ schemaVersion: 1, entries: [entry(hairFingerprint)] });
    // 同じ1行目・3行目から、年齢の食い違いも出る
    const facts = JSON.parse(TWO_FACTS).facts as Array<Record<string, unknown>>;
    state.extractResponse = JSON.stringify({
      facts: [
        ...facts,
        { ...facts[0], predicate: "年齢", value: "十六歳" },
        { ...facts[1], predicate: "年齢", value: "二十歳" },
      ],
    });

    const result = await checkFactContradictions(work, registry(), { skipDismissed: true });

    expect(result?.allowedSkipped).toBe(1);
    expect(result?.issues.map((issue) => issue.fact.predicate)).toEqual(["年齢"]);
  });

  test("確かめの最中に登録した食い違いは、その回の結果に入れない", async () => {
    state.onVerify = () => putAllowed({ schemaVersion: 1, entries: [entry(hairFingerprint)] });

    const result = await checkFactContradictions(work, registry());

    expect(state.verifyCalls).toBe(1);
    expect(result?.issues).toEqual([]);
    // 「残り」と「登録済み」の両方で数えない
    expect(result?.allowedSkipped).toBe(1);
    expect(result?.candidateCount).toBe(0);
  });

  test("確かめの最中に一覧が壊れても、始めに読めた一覧のまま結果を返す", async () => {
    state.onVerify = () => putAllowed("{ 壊れた");

    const result = await checkFactContradictions(work, registry());

    expect(result?.issues).toHaveLength(1);
    expect(result?.allowedSkipped).toBe(0);
  });

  test("一覧のファイルが壊れていたら、AIへ1回も送らずに止める（ファイルは書き換えない）", async () => {
    putAllowed("{ 壊れた");
    const before = disk.get(ALLOWED_PATH);

    const result = await checkFactContradictions(work, registry());

    expect(result).toBeUndefined();
    expect(state.sent).toEqual([]);
    expect(window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("allowed_fact_contradictions.json")
    );
    expect(disk.get(ALLOWED_PATH)).toBe(before);
  });
});

describe("コードで決まっていることを、確かめの答えに当てる", () => {
  const fact = (line: number, over: object) => ({
    line_start: line,
    line_end: line,
    subject: "モモカ",
    predicate: "年齢",
    value: "十歳",
    kind: "static",
    story_time: null,
    modality: "narration",
    pov: null,
    speaker: null,
    topic: null,
    ...over,
  });

  test("年齢の差が経った年数と合わなければ、覚えた答えの「時間の経過」でも取り下げない", async () => {
    state.source = [
      "モモカは十歳だった。",
      "＊",
      "あれから二年がたった。",
      "モモカは十五歳になった。",
    ].join("\n");
    state.characters = [
      parseCharacter({
        schemaVersion: "0.1",
        id: "char_0001",
        name: "モモカ",
        aliases: [],
        summary: "妹。",
        appearedChapters: [3],
        autoGenerated: false,
        authorNotes: "",
        updatedAt: "2026-12-23T00:00:00.000Z",
      }),
    ];
    state.extractResponse = JSON.stringify({ facts: [fact(1, {}), fact(4, { value: "十五歳" })] });
    state.verifyResponse = JSON.stringify({
      verdict: "却下",
      reason: "作中の変化",
      explanation: "二年が経過しており、年齢の変化は自然であるため。",
      confidence: "high",
    });
    state.realCache = true;

    const first = await checkFactContradictions(work, registry());
    expect(first?.issues).toHaveLength(1);
    expect(first?.issues[0].note).toContain("経った年数より多い");
    // 確かめへ送る文には、引き算の結果を足していない（文も版も変えていない）
    const sent = state.sent.find((item) => item.feature === "fact_contradiction_verify");
    expect(sent?.userPrompt).not.toContain("経った年数より多い");

    // 2回目は控えの答え（取り下げ）が返る。それでも残る
    const calls = state.verifyCalls;
    const second = await checkFactContradictions(work, registry());
    expect(state.verifyCalls).toBe(calls);
    expect(second?.issues).toHaveLength(1);
  });

  test("topic を寄せた候補は、判定が読めなければ出さず、件数を知らせる", async () => {
    const said = { predicate: "発言", kind: "knowledge" };
    state.extractResponse = JSON.stringify({
      facts: [
        fact(1, { ...said, value: "王が亡くなった", modality: "dialogue", speaker: "モモカ", topic: "王が亡くなった" }),
        fact(3, { ...said, value: "王の死", topic: "王の死" }),
      ],
    });
    state.verifyResponse = "読めない答え";

    const result = await checkFactContradictions(work, registry());

    expect(result?.candidateCount).toBe(1);
    expect(result?.issues).toEqual([]);
    expect(result?.verifyNote).toBe("1件は検証できず、出していません");
    // 知識の候補には、口にした所（1行目）の前後を渡す（knowledge 1.0。MCP の口と同じ）
    const sent = state.sent.find((item) => item.feature === "fact_contradiction_verify");
    expect(sent?.userPrompt).toContain("【口にした箇所の前後】\n1: 銀髪が揺れた。");
  });
});
