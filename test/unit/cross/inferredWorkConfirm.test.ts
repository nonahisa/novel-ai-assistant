import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  inferredWorkSource,
  markInferredWork,
} from "../../../src/core/workTarget";
import { confirmRun } from "../../../src/views/notify";
import { workspace } from "../support/vscodeStub";
import { answerConfirms } from "../support/confirmPicker";

/**
 * 「以降は訊かない」を覚えていても、**作品を推し量ったときは訊く**
 * （作者の裁定、2026-09-23）。
 *
 * ## 何が起きたか
 *
 * ノートPCで作品一覧の行を誤って選んでいたため、詳細メニューの「場所を抽出」が
 * **作者の本物の作品**で確認画面（15チャンク・約1時間30分）まで進んだ。
 * f7c6a075 で確認画面に作品名を出したが、「以降は訊かない」を選んでいると
 * **確認そのものが出ず、1時間30分の抽出が黙って走る。**
 *
 * ## 裁定
 *
 * - 作品を渡さずに動かして、選んだ作品・相談の作品・開いているファイルの作品で
 *   決めたとき（推し量ったとき）→ 覚えていても確認を出す
 * - 作品を右クリックしたとき・作品を選ぶ画面で選んだとき・作品名の出ているメニューから
 *   押したとき（名指し。設計書6.124.5）→ 訊かない
 */

/** 「以降は訊かない」の覚え書きを差し替える（`notify.test.ts` と同じ形） */
function stubConfirmMemory(initial: Record<string, string>): () => void {
  const original = workspace.getConfiguration;
  workspace.getConfiguration = ((section?: string) => {
    if (section !== "novelai") return original();
    return {
      get: (_key: string) => initial,
      update: async () => undefined,
    };
  }) as typeof workspace.getConfiguration;
  return () => {
    workspace.getConfiguration = original;
  };
}

/**
 * 出た確認を `[文, 窓の形, ...ボタン]` の形で集める。確認は画面上部の
 * 選択窓で出る（A4、2026-09-23）。文は窓の題と内容の行をつないだもの
 */
function captureModal(answer: string | undefined): {
  calls: unknown[][];
  restore: () => void;
} {
  const picker = answerConfirms(answer);
  return {
    get calls() {
      return picker.shown.map((shown) => [shown.text, { picker: true }, ...shown.buttons]);
    },
    restore: () => picker.restore(),
  };
}

const WORK = { id: "w-1", title: "こちら冒険者ギルド生活保護課!!", folderPath: "/w" };

/**
 * 送る先のAI。覚え書きは古い形（AIの入っていない文字列）なので、手元の無料のAIなら
 * これまでどおり素通りする（`rememberedAiConfirm.test.ts`）。ここで見たいのは作品の推し量りだけ
 */
const LOCAL_AI = { providerId: "ollama", model: "gemma4:e4b", paid: false };

describe("推し量った作品の印", () => {
  test("印を付けたのは写しで、元の作品には付かない", () => {
    const marked = markInferredWork(WORK, "selected");
    expect(marked).not.toBe(WORK);
    expect(marked).toEqual(WORK);
    expect(inferredWorkSource(marked)).toBe("selected");
    // 登録簿の作品そのものに印を付けると、あとで右クリックしたときまで
    // 「推し量った」ことになる
    expect(inferredWorkSource(WORK)).toBeUndefined();
  });

  test("作品が無ければ、推し量ってもいない", () => {
    expect(inferredWorkSource(undefined)).toBeUndefined();
  });
});

describe("confirmRun：推し量った作品は、覚えていても訊く", () => {
  test("名指しの作品なら、これまでどおり窓を出さない", async () => {
    const restoreMemory = stubConfirmMemory({ "ai.run.extractCharacters": "実行" });
    const modal = captureModal("実行");
    try {
      const result = await confirmRun("15 チャンクを処理します。", "実行", {
        remember: { id: "ai.run.extractCharacters", ai: LOCAL_AI },
        work: WORK,
      });
      expect(result).toBe(true);
      expect(modal.calls).toEqual([]);
    } finally {
      modal.restore();
      restoreMemory();
    }
  });

  test("メニューの外から選んだ作品で動いたときは、窓を出す（理由と作品名を添える）", async () => {
    const restoreMemory = stubConfirmMemory({ "ai.run.extractCharacters": "実行" });
    const modal = captureModal("実行");
    try {
      const result = await confirmRun("15 チャンクを処理します。", "実行", {
        remember: { id: "ai.run.extractCharacters", ai: LOCAL_AI },
        work: markInferredWork(WORK, "selected"),
      });
      expect(result).toBe(true);
      expect(modal.calls).toHaveLength(1);
      const [message, options, ...buttons] = modal.calls[0];
      // 画面上部の選択窓で訊く（A4）
      expect(options).toMatchObject({ picker: true });
      const text = String(message);
      expect(text.startsWith(`作品：${WORK.title}`)).toBe(true);
      expect(text).toContain("いま選んでいる作品");
      // 長い一言は窓の幅で折り返されるので、改行を除いて探す
      expect(text.replace(/\n/g, "")).toContain("推し量ったので、確かめています");
      expect(text).toContain("15 チャンクを処理します。");
      // もう覚えてあるので「以降は訊かない」は並べない（押しても何も変わらない）
      expect(buttons).toEqual(["実行"]);
    } finally {
      modal.restore();
      restoreMemory();
    }
  });

  test("キャンセルすれば走らない", async () => {
    const restoreMemory = stubConfirmMemory({ "ai.run.extractCharacters": "実行" });
    const modal = captureModal(undefined);
    try {
      const result = await confirmRun("15 チャンクを処理します。", "実行", {
        remember: { id: "ai.run.extractCharacters", ai: LOCAL_AI },
        work: markInferredWork(WORK, "chat"),
      });
      expect(result).toBe(false);
      expect(String(modal.calls[0]?.[0])).toContain("相談パネル");
    } finally {
      modal.restore();
      restoreMemory();
    }
  });

  test("開いているファイルから決めた作品でも訊く", async () => {
    const restoreMemory = stubConfirmMemory({ "ai.run.checkTypos": "実行" });
    const modal = captureModal("実行");
    try {
      await confirmRun(`${WORK.title} の誤字脱字を検知します。`, "実行", {
        remember: { id: "ai.run.checkTypos", ai: LOCAL_AI },
        work: markInferredWork(WORK, "file"),
      });
      expect(modal.calls).toHaveLength(1);
      expect(String(modal.calls[0]?.[0])).toContain("開いているファイル");
    } finally {
      modal.restore();
      restoreMemory();
    }
  });

  test("覚えていなければ、推し量っていても確認はいつもの形（理由の一言は出さない）", async () => {
    const restoreMemory = stubConfirmMemory({});
    const modal = captureModal(undefined);
    try {
      await confirmRun("15 チャンクを処理します。", "実行", {
        remember: { id: "ai.run.extractCharacters", ai: LOCAL_AI },
        work: markInferredWork(WORK, "selected"),
      });
      const [message, , ...buttons] = modal.calls[0];
      expect(message).toBe(`作品：${WORK.title}\n15 チャンクを処理します。`);
      expect(buttons).toEqual(["実行", "実行（以降は訊かない）"]);
    } finally {
      modal.restore();
      restoreMemory();
    }
  });

  test("文に作品名が既に入っていれば、作品の行を重ねない（覚えていないとき）", async () => {
    const restoreMemory = stubConfirmMemory({});
    const modal = captureModal(undefined);
    try {
      await confirmRun(`${WORK.title} の推敲を行います。`, "実行", {
        remember: { id: "ai.run.checkProofread" },
        work: WORK,
      });
      expect(modal.calls[0]?.[0]).toBe(`${WORK.title} の推敲を行います。`);
    } finally {
      modal.restore();
      restoreMemory();
    }
  });
});

/*
  配線はソースの形で押さえる。`resolveWork` は画面の部品を大量に偽らないと
  動かせない（`workTargetOrder.test.ts` と同じ理由）。
*/
describe("作品を推し量る所は、どれも印を付けて返す", () => {
  const source = readFileSync(
    resolve(__dirname, "../../../src/extension.ts"),
    "utf8"
  );

  test("resolveWork：決め方の表が「推し量った」と言ったときに印を付ける", () => {
    // 0.81.4 で、入口（resolveWork）はログの書き先を向けるだけの包みになり、
    // 作品を決める中身は resolveWorkUnrouted へ移った
    const start = source.indexOf("async function resolveWorkUnrouted(");
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf("\n}\n", start));
    // どのときに付けるか（1作品だけ・メニューからは付けない）は `workTargetOrder.test.ts`
    expect(body).toMatch(
      /decision\.inferred\s*\?\s*markInferredWork\(\s*found,\s*decision\.inferred\s*\)/
    );
  });

  test("開いているファイルから作品を決める所は、印を付ける", () => {
    // 開いているファイルから決めるのは、単話プロットの検査だけ（ほかは選んだ作品）
    const matches = [
      ...source.matchAll(
        /openedPath \? findWorkForPath\(registry, openedPath\) : undefined/g
      ),
    ];
    expect(matches).toHaveLength(0);
    const marked = [...source.matchAll(/inferredWorkOfPath\(registry, openedPath\)/g)];
    expect(marked).toHaveLength(1);
  });

  test("相談パネルからの実行は、相談の対象として印を付ける", () => {
    const run = source.slice(source.indexOf("const command = CHAT_RUN_COMMANDS[kind];"));
    expect(run.slice(0, 600)).toMatch(/markInferredWork\(work, "chat"\)/);
  });
});

/**
 * 作品に対してAIを走らせる確認は、**作品そのもの**（`work`）を渡す。
 * 題名の文字列だけでは、推し量ったかどうかが確認まで届かない。
 */
const FEATURES = join(__dirname, "..", "..", "..", "src", "features");
const WORK_CONFIRMS: ReadonlyArray<readonly [string, string]> = [
  ["extractCharacters.ts", "ai.run.extractCharacters"],
  ["extractCharacters.ts", "ai.run.extractCharactersCareful"],
  ["checkTypos.ts", "ai.run.checkTypos"],
  ["checkContradictions.ts", "ai.run.checkContradictions"],
  ["checkFactContradictions.ts", "ai.run.checkFactContradictions"],
  ["checkProofread.ts", "ai.run.checkProofread"],
  ["checkForeshadows.ts", "ai.run.checkForeshadows"],
  ["checkForeshadows.ts", "ai.run.checkForeshadowResolutions"],
  ["checkDeviations.ts", "ai.run.checkDeviations"],
  ["checkEpisodePlot.ts", "ai.run.checkEpisodePlotDesign"],
  ["checkEpisodePlot.ts", "ai.run.checkEpisodePlotContrast"],
  ["checkOpening.ts", "ai.paid.checkOpening"],
  ["generateSynopses.ts", "ai.run.generateSynopses"],
  ["generatePlot.ts", "ai.run.generatePlot"],
  ["generateBlurb.ts", "ai.run.generateBlurb"],
  ["generateBlurb.ts", "ai.run.generateCatchphrase"],
  ["generateAnnouncement.ts", "ai.run.generateAnnouncement"],
  ["proposeChapters.ts", "ai.run.proposeChapters"],
  ["proposeChapters.ts", "ai.run.proposeChapterName"],
  ["nameCheck.ts", "ai.paid.nameCheck"],
  ["plotNameSuggest.ts", "ai.paid.plotNameSuggest"],
  ["plotAdvice.ts", "ai.paid.plotAdvice"],
  ["notationAdvice.ts", "ai.paid.notationAdvice"],
  ["readerTargetDiagnosis.ts", "ai.paid.readerTarget"],
  ["titleFit.ts", "ai.paid.titleFit"],
  ["readerAdvice.ts", "ai.run.readerAdvice"],
];

/** 呼び出しの括弧の中身（文字列の中の括弧は数えない。`confirmShowsWorkTitle.test.ts` と同じ） */
function callArguments(source: string, openParen: number): string {
  let depth = 0;
  let quote: string | undefined;
  for (let index = openParen; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (char === "\\") {
        index++;
        continue;
      }
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") depth++;
    if (char === ")") {
      depth--;
      if (depth === 0) return source.slice(openParen + 1, index);
    }
  }
  return source.slice(openParen + 1);
}

describe("作品に対する確認は、作品そのものを渡す", () => {
  test.each(WORK_CONFIRMS)("%s（%s）", (file, id) => {
    const text = readFileSync(join(FEATURES, file), "utf8");
    // 大きいモデルの案内を並べる確認（A3④）は confirmRunOrChoose を通る。
    const calls = [
      ...text.matchAll(/\b(confirmRun|confirmRunOrChoose|confirmPaidUsage)\(/g),
    ]
      .map((match) =>
        callArguments(text, (match.index ?? 0) + match[0].length - 1)
      )
      // id のあとには送る先のAI（`ai:`）が続くことも、送り方で id を選び分ける（`id: … ? "A" : "B"`）
      // こともある。書き方は決め打ちせず、確認の引数の中に id がそのまま在るかで拾う
      .filter((args) => args.includes(`"${id}"`));
    expect(calls.length, `${file} に ${id} の確認が無い`).toBeGreaterThanOrEqual(1);
    // 同じ id の確認が2か所にあることがある（事実の照合は、取り出しから始まる
    // 回と、判定だけが残っている回の2つ。2026-09-23）。**どれも**作品を渡す
    for (const call of calls) {
      // `work` か `work: request.work` のように、作品そのものを渡している
      expect(call).toMatch(/(^|[\s{,])work(: [\w.?]+)?\s*[,}]/);
      // 題名だけの渡し方（`workTitle:`）は残っていない
      expect(call).not.toMatch(/workTitle:/);
    }
  });
});
