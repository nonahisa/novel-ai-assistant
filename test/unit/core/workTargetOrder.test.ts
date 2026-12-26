import { describe, expect, test } from "vitest";
import {
  decideWorkTarget,
  detailMenuPassesWork,
  type WorkTargetDecision,
  type WorkTargetQuery,
} from "../../../src/core/workTarget";

/**
 * 作品を渡されずに動いた操作の、対象の作品の決め方（設計書6.124.5）。
 *
 * 前は「作品一覧の選択 → 相談の作品 → 訊く」と、画面ごとに持っていた作品を順に
 * 当たっていた（6.68.2）。いまの作品を「選んだ作品」1つにしたので、
 * **どこから動かしたか**だけで、訊くか・推し量った印を付けるかが決まる。
 */
const IDS = ["w-1", "w-2", "w-3"];
const ask: WorkTargetDecision = { kind: "ask" };

describe("作品の決め方", () => {
  const cases: [string, WorkTargetQuery, WorkTargetDecision][] = [
    [
      "メニューから：選んだ作品で動き、推し量った印は付けない",
      { registeredIds: IDS, fromMenu: true, selectedWorkId: "w-2" },
      { kind: "use", workId: "w-2", source: "selected" },
    ],
    [
      "メニューから：原稿に手を加える操作も、選んだ作品で動く",
      { registeredIds: IDS, fromMenu: true, selectedWorkId: "w-2", preferLast: false },
      { kind: "use", workId: "w-2", source: "selected" },
    ],
    ["メニューから：選んだ作品が無いときだけ訊く", { registeredIds: IDS, fromMenu: true }, ask],
    [
      "メニューの外から：選んだ作品に、推し量った印を付ける",
      { registeredIds: IDS, selectedWorkId: "w-2" },
      { kind: "use", workId: "w-2", source: "selected", inferred: "selected" },
    ],
    [
      "メニューの外から：相談が光らせた項目は、その作品が先",
      { registeredIds: IDS, selectedWorkId: "w-3", spotlightWorkId: "w-2" },
      { kind: "use", workId: "w-2", source: "chat", inferred: "chat" },
    ],
    [
      "メニューの外から：光らせた作品が登録から外れていれば、選んだ作品",
      { registeredIds: IDS, selectedWorkId: "w-3", spotlightWorkId: "w-9" },
      { kind: "use", workId: "w-3", source: "selected", inferred: "selected" },
    ],
    [
      "メニューの外から：原稿に手を加える操作は、選んだ作品があっても訊く",
      { registeredIds: IDS, selectedWorkId: "w-2", spotlightWorkId: "w-2", preferLast: false },
      ask,
    ],
    ["メニューの外から：選んだ作品が無ければ訊く", { registeredIds: IDS }, ask],
    ["登録簿に無い作品は使わない", { registeredIds: IDS, selectedWorkId: "w-9" }, ask],
    ["作品が1つも無ければ決めない", { registeredIds: [], selectedWorkId: "w-1" }, ask],
    [
      "1作品しか無ければ、それ。取り違える相手がいないので印も付けない",
      { registeredIds: ["w-1"], selectedWorkId: "w-9", preferLast: false },
      { kind: "use", workId: "w-1", source: "single" },
    ],
  ];
  test.each(cases)("%s", (_name, query, expected) => {
    expect(decideWorkTarget(query)).toEqual(expected);
  });
});

describe("詳細メニューから押した操作へ、選んだ作品を渡すか", () => {
  test("ふつうの操作には渡す", () => {
    expect(detailMenuPassesWork("novelai.checkTypos")).toBe(true);
  });

  test("「すべての作品」も選べる操作には渡さない（自前の窓で選ぶ）", () => {
    expect(detailMenuPassesWork("novelai.pruneFindings")).toBe(false);
  });
});
