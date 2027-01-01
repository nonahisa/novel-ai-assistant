import { beforeEach, describe, expect, test } from "vitest";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { runGit } from "../../../src/core/git";
import { publishLedger } from "../../../src/features/finishReview";
import { LEDGER, twoMachinesTemplate, useRealFilesAndScreen, type TwoMachines } from "../support/twoMachines";

const screen = useRealFilesAndScreen();

/** 校閲終了・返却の、提案と編集の記録（`.aiwriter`）だけの記録も、同じ確かめを通す。編集者の写しは、いつも作品が置き場 */
describe("提案と編集の記録だけを送るとき、読めない記録（本物の git）", () => {
  const template = twoMachinesTemplate("作品が置き場");
  const OTHER = ".aiwriter/history/other.jsonl";
  let two: TwoMachines;
  beforeEach(() => {
    screen.reset();
    // 下ごしらえ（setup.ts）が作り物に固定する読み口を、本物のディスクへ戻す
    setFileReaderForTests(undefined);
    two = template.copy();
    two.sendFromThere({ [OTHER]: '{"at":"1"}\n' });
    two.here.git("pull", "-q", "--ff-only");
    two.here.write(LEDGER, '{"at":"0"}\n{"at":"2"}\n');
  });
  const head = (): string => two.here.git("rev-parse", "HEAD").trim();

  test("在るのに読めない記録があれば、消したと記録せずに止める", async () => {
    two.here.remove(OTHER);
    const before = head();
    const detail = await publishLedger(two.work, "校閲の範囲を知らせる", runGit, { stateOf: async () => "unreadable" });
    expect(detail).toContain("other.jsonl");
    expect(detail).toContain("読み込めない");
    expect(head()).toBe(before);
    expect(two.remoteText(OTHER)).toBe('{"at":"1"}\n');
  });

  test("本当に消した記録は、今までどおり送れる", async () => {
    two.here.remove(OTHER);
    expect(await publishLedger(two.work, "校閲の範囲を知らせる", runGit)).toBeUndefined();
    expect(() => two.remoteText(OTHER)).toThrow();
    expect(two.remoteText(LEDGER)).toContain('{"at":"2"}');
  });
});
