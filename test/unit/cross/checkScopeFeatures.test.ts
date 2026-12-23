import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { window, workspace } from "../support/vscodeStub";
import { disposeLog } from "../../../src/core/logger";
import type { WorkEntry } from "../../../src/models/types";
import {
  chooseScope,
  resolveCheckScope,
  scopeFeatureSpec,
  describeChosenScope,
  type ScopeFeature,
} from "../../../src/features/typoCheckScope";
// 差し替える相手（`views/notify`）の項目の型だけ借りる。
// 型は消えるので、`vi.mock` の差し替えとはぶつからない
import type { MemorablePick } from "../../../src/views/notify";

/**
 * `chooseScope` が並べる項目をのぞくための差し替え。
 *
 * `pickWithMemory`（`views/notify.ts`）を直に動かすと選択画面
 * （`createQuickPick`）まで組み立てる必要が出るので、ここでは
 * **渡された項目だけを覗いて `undefined`（取りやめ）を返す**形にする。
 * 選択画面そのものの動きは `notify.test.ts` で見ている。
 */
const notifyMocks = vi.hoisted(() => ({
  // **本物の `pickWithMemory` と同じ引数の形で型を付ける。**
  // 引数なしの関数として書くと mock.calls の中身が空の組になり、
  // 「どんな項目が並んだか」を覗くというこのテストの目的が型で引けない
  pickWithMemory: vi.fn<
    (params: {
      items: readonly MemorablePick<string>[];
      title: string;
      placeHolder?: string;
      remember?: { id: string };
    }) => Promise<string | undefined>
  >(async () => undefined),
  confirmRun: vi.fn(async () => true),
}));
vi.mock("../../../src/views/notify", () => ({
  pickWithMemory: notifyMocks.pickWithMemory,
  confirmRun: notifyMocks.confirmRun,
}));

/** `chooseScope` が走査する話の一覧。中身は `scanWork` の結果を差し替える */
const scannerMocks = vi.hoisted(() => ({ scanWork: vi.fn() }));
vi.mock("../../../src/core/scanner", () => ({
  scanWork: scannerMocks.scanWork,
}));

/**
 * 範囲の選択は、**機能ごとに分かれていなければならない**
 * （作者の指摘、2026-09-20）。
 *
 * 「誤字脱字の前回」と「矛盾検知の前回」は別物である。時刻を1つのファイルへ
 * まとめると、**誤字脱字を走らせた時刻で矛盾検知が絞られ、まだ一度も矛盾を
 * 見ていない話が黙って対象から外れる。** 覚え（「以降はこの選択で進む」）も
 * 同じ理由で分ける——誤字脱字は差分で足りても、矛盾は全体で見たいことがある。
 */

const FEATURES: ScopeFeature[] = [
  "typo",
  "contradiction",
  "proofread",
  "foreshadow",
  "deviation",
];

const work: WorkEntry = {
  id: "w1",
  title: "試しの作品",
  folderPath: "C:/works/試しの作品",
  registeredAt: "2026-09-05T00:00:00.000Z",
};

/** ログへ出た行。飛ばした中身を捨てていないことを、ここで確かめる */
let logged: string[] = [];

const stub = window as unknown as Record<string, unknown>;
const originalCreateOutputChannel = stub.createOutputChannel;

beforeEach(() => {
  logged = [];
  stub.createOutputChannel = () => ({
    appendLine: (line: string) => logged.push(line),
    show: () => undefined,
    dispose: () => undefined,
  });
});

afterEach(() => {
  // ログの出力先は module 側に覚えられているので、捨ててから戻す
  disposeLog();
  stub.createOutputChannel = originalCreateOutputChannel;
});

describe("時刻と覚えは、機能ごとに分ける", () => {
  test("時刻を控えるファイル名が、5つとも違う", () => {
    const names = FEATURES.map((feature) => scopeFeatureSpec(feature).fileName);

    expect(new Set(names).size).toBe(FEATURES.length);
  });

  test("「以降はこの選択で進む」の覚えも、5つとも違う", () => {
    const ids = FEATURES.map((feature) => scopeFeatureSpec(feature).rememberId);

    expect(new Set(ids).size).toBe(FEATURES.length);
  });

  test("誤字脱字のファイル名は変えない（手元の記録を無かったことにしない）", () => {
    expect(scopeFeatureSpec("typo").fileName).toBe("typo_last_check.json");
  });

  test("呼び名も5つとも違う（ログでどの検知か読める）", () => {
    const labels = FEATURES.map((feature) => scopeFeatureSpec(feature).label);

    expect(new Set(labels).size).toBe(FEATURES.length);
  });
});

/**
 * **まとめ実行では聞かない**（設計書6.80）。量と料金の確認を1枚へまとめた
 * のに、そのあと個々の検知が選択画面を出すと、作者はボタン1回で放置できない。
 */
describe("まとめ実行では聞かない", () => {
  for (const feature of FEATURES) {
    test(`${feature}：聞かずに全体を選んだことにする`, async () => {
      expect(await resolveCheckScope(work, feature, { suiteConfirmed: true }))
        .toEqual({ kind: "all" });
    });
  }

  test("飛ばしたことを、どの検知かが分かる形でログへ残す", async () => {
    // **黙って全体にしない。** あとから「なぜ全話ぶん走ったのか」を
    // 追えないと、料金や待ち時間の問い合わせに答えられない
    await resolveCheckScope(work, "contradiction", { suiteConfirmed: true });

    const text = logged.join("\n");
    expect(text).toContain("矛盾検知");
    expect(text).toContain("まとめ実行のため対象は全体");
  });
});

describe("絞ったことを、完了の知らせでも黙らない", () => {
  test("全体のときは何も添えない", () => {
    expect(describeChosenScope("all")).toBe("");
  });

  test("差分のときは、そう書く", () => {
    expect(describeChosenScope("changed")).toContain("前回から書いた分");
  });

  test("試したときは、話数まで書く", () => {
    // 「10話しか見ていない」ことが知らせに出ていないと、
    // 少ない指摘を「作品全体で問題なし」と読んでしまう
    expect(describeChosenScope("first")).toContain("10話");
  });
});

/**
 * 「はじめの10話だけ（試す）」は覚えない印が付く（`noRemember`、設計書6.8.7）。
 *
 * 印そのものの効き目（覚え書きへ書かない・古い記録を素通りさせない）は
 * `pickWithMemory` の試験（`notify.test.ts`）で見ている。ここで見るのは、
 * `chooseScope`（`scopePick`、247〜257行）が**「試す」の項目にだけ**
 * その印を付けていること——付け忘れると、実機確認リストの前提が崩れる。
 */
describe("「はじめの10話だけ（試す）」には noRemember が付く", () => {
  beforeEach(() => {
    notifyMocks.pickWithMemory.mockClear();
    notifyMocks.pickWithMemory.mockResolvedValue(undefined);
  });

  test("試す・全体・前回から書いた分が並ぶとき、試すの項目にだけ付く", async () => {
    // 20話中、末尾5話だけ「前回の検知のあとに書いた」ことにする。
    // これで「差分」「試す」「全体」の3つがそろって並ぶ
    const total = 20;
    const changedFrom = 15; // 0始まりの添字。15〜19番目（5話）が対象
    const episodes = Array.from({ length: total }, (_, i) => ({
      filePath: `C:/works/試しの作品/原稿/${String(i + 1).padStart(3, "0")}.txt`,
    }));
    scannerMocks.scanWork.mockResolvedValue({ episodes });

    const originalFs = workspace.fs;
    workspace.fs = {
      readFile: async () =>
        new TextEncoder().encode(JSON.stringify({ checkedAt: 1000 })),
      stat: async (uri: { fsPath: string }) => {
        const index = episodes.findIndex((e) =>
          uri.fsPath.endsWith(e.filePath.split("/").pop() as string)
        );
        return { mtime: index >= changedFrom ? 2000 : 500 };
      },
    };
    try {
      await chooseScope(work, "typo");
    } finally {
      workspace.fs = originalFs;
    }

    expect(notifyMocks.pickWithMemory).toHaveBeenCalledTimes(1);
    const passedItems = notifyMocks.pickWithMemory.mock.calls[0][0].items;

    // 並びには「取りやめる」（`value` を持たない）も混ざる（設計書6.17.2）。
    // ここで見たいのは選べる3つだけなので、それは除く
    const byValue = new Map(
      passedItems
        .filter((item): item is typeof item & { value: string } => item.value !== undefined)
        .map((item) => [item.value, item])
    );
    expect([...byValue.keys()].sort()).toEqual(["all", "changed", "first"]);

    expect(byValue.get("first")?.noRemember).toBe(true);
    expect(byValue.get("all")?.noRemember).toBeUndefined();
    expect(byValue.get("changed")?.noRemember).toBeUndefined();
  });
});

/**
 * **前回の検知のあとに書いた話が1つも無ければ、その旨を言う**
 * （実機確認リスト F-3 の代わり）。
 *
 * 黙って全体を見ると、作者は「差分だけのはずが全部出た」と思う。
 * 逆に黙って止めると、押したのに何も起きなかったように見える。
 * 言ったうえで「作品全体を見る」を選べるのが約束である。
 *
 * 話がある場合（上の noRemember の試験）とない場合の両方を見る——片方だけだと
 * 「いつも訊く」「いつも黙る」実装でも通ってしまう。
 */
describe("前回の検知のあとに書いた話が無いとき", () => {
  const episodes = Array.from({ length: 3 }, (_, i) => ({
    filePath: `C:/works/試しの作品/原稿/${String(i + 1).padStart(3, "0")}.txt`,
  }));

  beforeEach(() => {
    notifyMocks.pickWithMemory.mockClear();
    notifyMocks.confirmRun.mockClear();
    scannerMocks.scanWork.mockResolvedValue({ episodes });
  });

  /** 前回の検知は 1000、どの話も 500（＝それより前）に書いた状態で選ばせる */
  async function chooseWithNothingNew(answer: boolean) {
    notifyMocks.confirmRun.mockResolvedValue(answer);
    const originalFs = workspace.fs;
    workspace.fs = {
      readFile: async () =>
        new TextEncoder().encode(JSON.stringify({ checkedAt: 1000 })),
      stat: async () => ({ mtime: 500 }),
    };
    try {
      return await chooseScope(work, "typo");
    } finally {
      workspace.fs = originalFs;
    }
  }

  test("「前回の検知のあとに書いた話はありません」と、どの検知かを添えて訊く", async () => {
    await chooseWithNothingNew(true);

    expect(notifyMocks.confirmRun).toHaveBeenCalledTimes(1);
    const [message, runLabel] = notifyMocks.confirmRun.mock.calls[0] as unknown as [
      string,
      string,
    ];
    expect(message).toContain("前回の検知のあとに書いた話はありません。");
    expect(message).toContain("誤字脱字検知");
    expect(runLabel).toBe("作品全体を見る");
    // 選ぶ画面（前回から／試す／全体）は出さない。選べるものが無いので
    expect(notifyMocks.pickWithMemory).not.toHaveBeenCalled();
  });

  test("「作品全体を見る」を選べば全体、断れば取りやめ", async () => {
    expect(await chooseWithNothingNew(true)).toEqual({ kind: "all" });
    expect(await chooseWithNothingNew(false)).toBeUndefined();
  });
});

/**
 * 原稿エディターのキー（Ctrl+Alt+P など。設計書6.25.10）から呼んだときは、
 * **「この話だけ」を先頭に置く**（作者の要望、2026-10-02「ポップアップが出る
 * ショートカットキー → Enter で操作が終了するのが理想」）。VS Code の選択窓は
 * 先頭が選ばれた状態で開くので、Enter だけで開いている話が対象になる。
 */
describe("原稿エディターから呼んだときの範囲", () => {
  const episodes = Array.from({ length: 3 }, (_, i) => ({
    filePath: `C:/works/試しの作品/原稿/${String(i + 1).padStart(3, "0")}.txt`,
  }));
  const current = episodes[1].filePath;

  beforeEach(() => {
    notifyMocks.pickWithMemory.mockClear();
    notifyMocks.confirmRun.mockClear();
    scannerMocks.scanWork.mockResolvedValue({ episodes });
  });

  async function choose(
    currentFile: string,
    lastCheckedAt?: number
  ): Promise<unknown> {
    const originalFs = workspace.fs;
    workspace.fs = {
      readFile: async () => {
        if (lastCheckedAt === undefined) throw Object.assign(new Error("無い"), { code: "FileNotFound" });
        return new TextEncoder().encode(
          JSON.stringify({ checkedAt: lastCheckedAt })
        );
      },
      stat: async () => ({ mtime: 500 }),
    };
    try {
      return await chooseScope(work, "proofread", { currentFile });
    } finally {
      workspace.fs = originalFs;
    }
  }

  function passedValues(): Array<string | undefined> {
    return notifyMocks.pickWithMemory.mock.calls[0][0].items.map(
      (item) => item.value
    );
  }

  test("一度も検知していなくても訊き、先頭は「この話だけ」", async () => {
    // 前は「全体」しか無いので訊かずに全体へ進んでいた。キーから呼んだのに
    // 黙って全話ぶん走ると、量も料金も作者の思ったものと違う
    await choose(current);
    expect(notifyMocks.pickWithMemory).toHaveBeenCalledTimes(1);
    expect(passedValues()[0]).toBe("current");
    expect(passedValues()).toContain("all");
  });

  test("覚えた選び方では素通りしない（キーから押したら、まず開いている話）", async () => {
    await choose(current);
    expect(notifyMocks.pickWithMemory.mock.calls[0][0].remember).toBeUndefined();
    const first = notifyMocks.pickWithMemory.mock.calls[0][0].items[0];
    expect(first.noRemember).toBe(true);
  });

  test("「この話だけ」を選ぶと、その話だけを返す", async () => {
    notifyMocks.pickWithMemory.mockResolvedValueOnce("current");
    expect(await choose(current)).toEqual({
      kind: "current",
      filePaths: [current],
    });
  });

  test("前回のあとに書いた話が無くても「前回…ありません」を挟まない", async () => {
    await choose(current, 1000);
    expect(notifyMocks.confirmRun).not.toHaveBeenCalled();
    expect(passedValues()[0]).toBe("current");
  });

  test("作品の話でない場所を渡されたら、今までどおり（この話を足さない）", async () => {
    await choose("C:/works/別の作品/001.txt");
    expect(notifyMocks.pickWithMemory).not.toHaveBeenCalled();
  });

  test("完了の知らせに「この話」と添える", () => {
    expect(describeChosenScope("current")).toContain("この話");
  });
});

/**
 * **未保存の話は「前回から書いた分」に入れる**（作者の判断 2026-11-02 で順番が変わった）。
 *
 * 未保存は実行の確認の窓で保存するようになり、範囲を選ぶ時点ではまだ保存されて
 * いない。ファイルの更新時刻は古いので、時刻だけで数えると、いま打っている話が
 * 「前回から書いた分だけ」から黙って落ちる（前は保存が先だったので入っていた）。
 */
describe("未保存の話は、前回から書いた分に入る", () => {
  const episodes = Array.from({ length: 3 }, (_, i) => ({
    filePath: `C:/works/試しの作品/原稿/${String(i + 1).padStart(3, "0")}.txt`,
  }));

  beforeEach(() => {
    notifyMocks.pickWithMemory.mockReset();
    notifyMocks.pickWithMemory.mockResolvedValue("changed");
    notifyMocks.confirmRun.mockClear();
    scannerMocks.scanWork.mockResolvedValue({ episodes });
  });

  afterEach(() => {
    workspace.textDocuments = [];
  });

  test("更新時刻が前回より前でも、未保存なら書いた分として選べる", async () => {
    // 前回の検知は 1000。1話目だけ 2000 に書いて保存済み、2話目は打ちかけ（未保存）
    workspace.textDocuments = [
      { uri: { fsPath: episodes[1].filePath }, isDirty: true },
    ] as unknown as typeof workspace.textDocuments;
    const originalFs = workspace.fs;
    workspace.fs = {
      readFile: async () =>
        new TextEncoder().encode(JSON.stringify({ checkedAt: 1000 })),
      stat: async (uri: { fsPath: string }) => ({
        mtime: uri.fsPath.endsWith("001.txt") ? 2000 : 500,
      }),
    };
    let chosen;
    try {
      chosen = await chooseScope(work, "typo");
    } finally {
      workspace.fs = originalFs;
    }

    expect(chosen).toEqual({
      kind: "changed",
      filePaths: [episodes[0].filePath, episodes[1].filePath],
    });
  });
});
