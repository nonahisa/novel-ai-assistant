import { expect, test } from "vitest";
import { folderSeenFrom } from "../../../src/core/placeAlias";
import { learnRealPlaces } from "../../../src/core/realPlace";

/** 登録の道と git の返す道の書き方が違うときの読み替え（設計書5.7.9） */
const noFolder = () => Promise.reject(new Error("ENOENT"));

test("届かない場所は上限で切り上げ、もとの道のまま比べる。答えが来るまで重ねて訊かない", async () => {
  let asked = 0;
  let answer = (_real: string): void => undefined;
  const read = () => {
    asked += 1;
    return new Promise<string>((resolve) => (answer = resolve));
  };
  const started = Date.now();
  await learnRealPlaces(["D:/書庫"], ["Z:/棚/朝"], { read, waitMs: 30 });
  await learnRealPlaces(["D:/書庫"], ["Z:/棚/朝"], { read, waitMs: 30 });
  expect(asked).toBe(1);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(folderSeenFrom("D:/書庫", "Z:/棚/朝")).toBe("Z:/棚/朝");
  // 遅れて届いた答えは、次から効く
  answer("D:/書庫/夕");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(folderSeenFrom("D:/書庫", "Z:/棚/朝").toLowerCase()).toContain("書庫");
});

test("文字で合う道と、置き場が1つも無い回では、ディスクに訊かない", async () => {
  let asked = 0;
  const read = async (folder: string) => {
    asked += 1;
    return folder;
  };
  await learnRealPlaces(["D:/書庫"], ["D:/書庫", "D:/書庫/朝", "d:\\書庫\\夜"], { read });
  await learnRealPlaces([], ["E:/別"], { read });
  expect(asked).toBe(0);
});

test("ドライブごと無い作品は、根まで見て終わる", async () => {
  await learnRealPlaces(["D:/書庫"], ["Q:/無い/棚/朝"], { read: noFolder });
  expect(folderSeenFrom("D:/書庫", "Q:/無い/棚/朝")).toBe("Q:/無い/棚/朝");
});
