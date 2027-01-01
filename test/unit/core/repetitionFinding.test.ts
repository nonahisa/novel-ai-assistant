import { describe, expect, test } from "vitest";
import { isFixedInText } from "../../../src/core/findingFixedInText";
import { locateFinding } from "../../../src/core/findingLocation";
import { findingPanelStatesOf, visibleFindings } from "../../../src/core/findingPanelState";
import { LineEditJournal, locateFindingsCarrying } from "../../../src/core/lineEditJournal";
import { FINDING_INTENTIONAL_NOTE, type FindingStatus, type FindingView } from "../../../src/models/finding";

/**
 * 同語反復の指摘は、挙げた語の重なりが無くなったら「直された」とする。引いた文の外にある、もう片方を直す
 * ことがあるため。あわせて、句読点だけが違う同じ指摘に、前に退けた判断を効かせる（設計書6.96.3）
 */
const NOW = new Date("2026-12-31T12:00:00.000Z");
const FILE = "本文/episode_0001.txt";
const body = (first: string, second = "　帆布を縫い合わせた。"): string =>
  ["　港は朝から騒がしい。", "", `${first}${second}`, "", "　船長が笑う。", ""].join("\n");
const BEFORE = body("　余り布を縫い合わせて旗を作ってきたが、もう布が無い。");
const AFTER = body("　余り布をやりくりして旗を作ってきたが、もう布が無い。");

function finding(overrides: Partial<FindingView> = {}): FindingView {
  return {
    id: "f1",
    time: "2026-12-31T09:00:00.000Z",
    file: FILE,
    hintLine: 3,
    original: "帆布を縫い合わせた。",
    target: "",
    suggestion: "",
    before: "　港は朝から騒がしい。",
    after: "　船長が笑う。",
    message: "同語反復：『縫い合わせ』が2回出ています",
    category: "proofread",
    label: "推敲",
    status: "pending" as FindingStatus,
    ...overrides,
  };
}
const status = (text: string, overrides: Partial<FindingView> = {}): string => locateFinding(finding(overrides), text).status;

describe("同語反復：もう片方を直したら、指摘は消える", () => {
  test("重なっている間は並び、引いた文の外の片方を直すと並ばない", () => {
    expect(status(BEFORE)).toBe("found");
    expect(status(AFTER)).toBe("lost");
    const states = findingPanelStatesOf([finding()], new Map([[FILE, AFTER]]), 3, NOW);
    expect(states[0]?.state).toBe("stale");
  });

  test("隣の段落の片方を直しても並ばない。近くに残っていれば並ぶ", () => {
    const near = body("　旗が要る。").replace("　船長が笑う。", "　船長も布を縫い合わせる。");
    expect(status(near, { after: "　船長も布を縫い合わせる。" })).toBe("found");
    expect(status(near.replace("布を縫い合わせる", "布を畳む"), { after: "　船長も布を縫い合わせる。" })).toBe("lost");
  });

  test("活用の違う片方が残っていれば並ぶ", () => {
    const message = "同語反復：「縫い合わせた」が繰り返されています";
    expect(status(BEFORE, { message })).toBe("found");
    expect(status(AFTER, { message })).toBe("lost");
  });

  test("かなだけの語も、語尾の違いで消さない", () => {
    const text = body("　がたがたする戸を押さえ、", "がたがたした窓も閉めた。");
    const row = { original: "がたがたした窓も閉めた。", message: "同語反復：『がたがたした』が2回出ています" };
    expect(status(text, row)).toBe("found");
    expect(status(text.replace("がたがたする戸", "揺れる戸"), row)).toBe("lost");
  });

  test.each([
    ["語が挙がっていない", "同語反復：同じ言葉が近くで続いています"],
    ["挙げた語の片方が引いた文に無い", "同語反復：『縫い合わせた』『つなぎ合わせた』が続いています"],
    ["短くて数えられない語", "同語反復：『した』が2回出ています"],
    ["ほかの種類の指摘", "冗長：『縫い合わせ』が重なっています"],
  ])("%s ときは、今までどおり残す", (_, message) => {
    expect(status(AFTER, { message })).toBe("found");
  });

  test("元へ戻せば、また並ぶ。引いた文が動いていても、動いた先で数える", () => {
    expect(status(`　書き足し。\n\n${BEFORE}`)).toBe("moved");
    expect(status(`　書き足し。\n\n${AFTER}`)).toBe("lost");
  });

  test("開いたままの提案パネルでも「直した」になる", () => {
    const row = { line: 3, original: "帆布を縫い合わせた。", target: "", suggestion: "", message: "同語反復：『縫い合わせ』が2回出ています" };
    expect(isFixedInText(BEFORE, row)).toBe(false);
    expect(isFixedInText(AFTER, row)).toBe(true);
    expect(isFixedInText(AFTER, { ...row, message: `推敲：${row.message}` })).toBe(true);
  });

  test("製品が同じ行の片方を直したあとも、控えから並べ直さない", () => {
    const journal = new LineEditJournal();
    const line = BEFORE.split("\n")[2] ?? "";
    journal.record(FILE, 3, line, { at: line.indexOf("縫い合わせて"), removed: "縫い合わせて", inserted: "やりくりして" }, NOW.getTime());
    const one = finding({ target: "帆布を縫い合わせた。", suggestion: "帆布をつないだ。" });
    expect(locateFindingsCarrying([one], new Map([[FILE, AFTER]]), journal, (file) => file)).toEqual([]);
  });
});

describe("句読点だけが違う同じ指摘には、前に退けた判断が効く", () => {
  const dismissed = finding({ id: "old", original: "帆布を縫い合わせた", status: "dismissed", time: "2026-12-06T09:00:00.000Z" });
  const ids = (rows: FindingView[]): string[] => visibleFindings(rows, 3, NOW).map((one) => one.id);

  test("並ばず、外からは「却下」と読める", () => {
    expect(ids([dismissed, finding()])).toEqual([]);
    const states = findingPanelStatesOf([dismissed, finding()], new Map([[FILE, BEFORE]]), 3, NOW);
    expect(states.map((one) => one.state)).toEqual(["dismissed", "dismissed"]);
  });

  test("退けた側に句読点があり、新しい側に無くても同じ", () => {
    expect(ids([{ ...dismissed, original: "帆布を縫い合わせた。" }, finding({ original: "帆布を縫い合わせた" })])).toEqual([]);
  });

  test.each([["contradiction", "矛盾"], ["deviation", "プロット逸脱"]] as const)("見送った%s（%s）も、写した引用の句読点だけが違えば並ばない（受付 T0103）", (category, label) => {
    const kind = { category, label, message: "見本" };
    expect(ids([{ ...dismissed, ...kind }, finding(kind)])).toEqual([]);
    // ［これは意図的］は食い違いごとの登録で抑える。同じ文の別の食い違いまで隠さない
    const intentional = { findingId: "old", status: "dismissed" as const, time: "2026-12-06T10:00:00.000Z", note: FINDING_INTENTIONAL_NOTE };
    expect(ids([{ ...dismissed, ...kind, decision: intentional }, finding(kind)])).toEqual(["f1"]);
    // 矛盾と逸脱は別の指摘
    expect(ids([{ ...dismissed, ...kind }, finding({ ...kind, label: "矛盾（事実の照合）" })])).toEqual(["f1"]);
  });

  test.each<[string, Partial<FindingView>, Partial<FindingView>]>([
    ["別の話", {}, { file: "本文/episode_0002.txt" }],
    ["修正案が違う", {}, { suggestion: "帆布をつないだ。" }],
    ["引いた範囲が違う", {}, { original: "余り布を縫い合わせた。" }],
    ["句読点そのものを直す案", { category: "typo", label: "誤字脱字", suggestion: "帆布を縫い合わせた、" }, { category: "typo", label: "誤字脱字", suggestion: "帆布を縫い合わせた" }],
    ["同じ行の別の所の同じ語", { targetOffset: 0 }, { targetOffset: 8 }],
    ["退けたのではなく採った", { status: "accepted" }, {}],
    ["作者がこちらを未処理へ戻した", {}, { decision: { findingId: "f1", status: "pending", time: "2026-12-31T10:00:00.000Z", note: "" } }],
  ])("%s なら並ぶ", (_, old, fresh) => {
    expect(ids([{ ...dismissed, ...old }, finding(fresh)])).toContain("f1");
  });
});
