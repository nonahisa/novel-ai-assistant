import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import {
  BODY_SIMILARITY_MIN_CHARS,
  bodySimilarity,
} from "../../../src/core/bodyCompare";
import {
  addBodyMatches,
  backupBodyHead,
  BODY_MATCH_MAX_CANDIDATES,
  BODY_MATCH_MAX_CHARS,
  BODY_MATCH_THRESHOLD,
  bodyHeadForMatch,
  describeCandidate,
  localBodyHead,
  needsBodyMatch,
} from "../../../src/core/backupBodyMatch";
import {
  hasDifferentSiteId,
  matchBackupToWorks,
  type BackupIdentity,
  type BackupMatch,
  type BackupMatchCandidate,
} from "../../../src/core/backupMatch";
import { inspectWorkBackup } from "../../../src/core/workZip";

/**
 * 本文の一致率で、同じ作品の候補を出す（設計書6.100「照合（同じ作品か）」。
 * 作者の指示 2026-09-19、作者の答え 2026-12-06「要る」）。
 *
 * **両側を必ず並べて試す。** 「同じ作品を推敲したもの」が候補に出ることだけを
 * 試すと、何でも候補にする実装が満点になる。「別の作品」が出ないことだけを
 * 試すと、何も出さない実装が満点になる。
 *
 * 台は作り物（`test/fixtures/seeded` の作品。どれも別々の話）。作者の原稿は
 * 読まない。**設計書6.100 に書いた数は、この台で測ったもの**——閾値を動かしたら
 * ここが落ちるので、設計書の数も合わせて直す。
 */

const SEEDED = join(__dirname, "../../fixtures/seeded");

/** 作り物の作品の本文（話ごと） */
function episodes(name: string): string[] {
  const dir = join(SEEDED, name, "本文");
  return readdirSync(dir)
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8"));
}

/** 互いに別の作品（灯台が重なる deviation と location も入れる） */
const DIFFERENT_WORKS = [
  "contradiction",
  "deviation",
  "typo",
  "settings",
  "proofread",
  "proofread-literary",
  "proofread-plain",
  "location",
];

/**
 * 推敲程度に直した写し。言い回しの差し替え・読点の付け外し・行の削除・
 * 一文の書き足しを、どの話にも機械的に散らす。
 */
function revise(texts: readonly string[]): string[] {
  return texts.map((text) => {
    const out: string[] = [];
    text.split("\n").forEach((line, index) => {
      if (index % 12 === 5) return;
      let revised = line;
      if (index % 4 === 1) revised = revised.replace(/た。/g, "たのだった。");
      if (index % 6 === 2) revised = revised.replace(/、/g, "");
      if (index % 7 === 3) revised = revised.replace(/は/, "も");
      out.push(revised);
      if (index % 15 === 7) {
        out.push("　推敲で足した一文がここに入る。少し長めに書き足しておく。");
      }
    });
    return out.join("\n");
  });
}

/** ルビの書き方だけを変えた写し（サイトごとに記法が違う） */
function withRubyNotation(texts: readonly string[]): string[] {
  return texts.map((text) =>
    text
      .split("\n")
      .map((line, index) =>
        index % 5 === 0 ? line.replace(/([一-龠]{2})/u, "｜$1《るび》") : line
      )
      .join("\n")
  );
}

const ratio = (left: readonly string[], right: readonly string[]): number =>
  bodySimilarity(bodyHeadForMatch(left), bodyHeadForMatch(right)) ?? -1;

describe("一致率の関数（bodyCompare.ts）", () => {
  const story = episodes("contradiction");

  it("同じ本文は 1", () => {
    expect(bodySimilarity(story[0], story[0])).toBe(1);
  });

  it("改行コード・行末の空白・波ダッシュの違いでは下がらない", () => {
    const crlf = story[0].replace(/\n/g, "  \r\n").replace(/〜/g, "～");
    expect(bodySimilarity(story[0], crlf)).toBe(1);
  });

  it("推敲程度の違いは閾値を超える", () => {
    expect(bodySimilarity(story[0], revise([story[0]])[0]) ?? 0).toBeGreaterThan(
      BODY_MATCH_THRESHOLD
    );
  });

  it("別の作品は閾値に届かない", () => {
    expect(bodySimilarity(story[0], episodes("typo")[0]) ?? 1).toBeLessThan(
      BODY_MATCH_THRESHOLD
    );
  });

  it("空の本文は測れない（null）", () => {
    expect(bodySimilarity("", story[0])).toBeNull();
    expect(bodySimilarity(story[0], "　\n\n")).toBeNull();
  });

  it("短すぎる本文は測れない（null）。偶然の一致で候補にしない", () => {
    const short = story[0].slice(0, BODY_SIMILARITY_MIN_CHARS - 10);
    expect(bodySimilarity(short, short)).toBeNull();
  });

  it("長さが違えば、短いほうの長さで頭から比べる（話の数の違いを吸収する）", () => {
    const all = story.join("\n");
    expect(bodySimilarity(story[0], all)).toBe(1);
  });
});

describe("作り物の台で両側を測る（設計書6.100 の数）", () => {
  const texts = Object.fromEntries(DIFFERENT_WORKS.map((name) => [name, episodes(name)]));

  it("別の作品どうしは、どの組も閾値に届かない（最大でも 0.10 未満）", () => {
    let max = 0;
    for (const a of DIFFERENT_WORKS) {
      for (const b of DIFFERENT_WORKS) {
        if (a >= b) continue;
        const value = ratio(texts[a], texts[b]);
        expect(value).toBeGreaterThanOrEqual(0);
        max = Math.max(max, value);
      }
    }
    expect(max).toBeLessThan(0.1);
    expect(max).toBeLessThan(BODY_MATCH_THRESHOLD);
  });

  it("同じ作品を推敲したものは、どの形でも閾値を超える（最小でも 0.40 超）", () => {
    const values: number[] = [];
    for (const name of DIFFERENT_WORKS) {
      const eps = texts[name];
      values.push(ratio(eps, revise(eps))); // 言い回し・行の足し引き
      values.push(ratio(revise(eps).slice(0, 2), eps)); // 話の数が違う
      values.push(ratio(eps.slice(1), eps)); // 片方に最初の話が無い
      values.push(ratio(withRubyNotation(eps), eps)); // ルビの記法が違う
    }
    // 事実だけを差し替えた変種（矛盾検知の台）も同じ作品の推敲とみなせる
    values.push(ratio(texts.contradiction, episodes("contradiction-four")));
    expect(Math.min(...values)).toBeGreaterThan(0.4);
  });

  it("書き出しだけ同じ別の作品は、候補に紛れても一致率で見分けられる程度に低い", () => {
    const deviation = texts.deviation.join("\n");
    const opening = deviation.slice(0, 800) + texts.location.join("\n");
    const value = bodySimilarity(bodyHeadForMatch([deviation]), bodyHeadForMatch([opening])) ?? 0;
    const revised = ratio(texts.deviation, revise(texts.deviation));
    // 閾値は超えうる（候補に出る）が、推敲した同じ作品よりはっきり低い
    expect(value).toBeLessThan(revised - 0.15);
  });
});

describe("比べる長さを決める", () => {
  it("話を頭から上限の字数までつなぐ（全文は比べない）", () => {
    const long = "あ".repeat(BODY_MATCH_MAX_CHARS);
    const head = bodyHeadForMatch([long, "い".repeat(100)]);
    expect([...head.replace(/\s/g, "")].length).toBeLessThanOrEqual(BODY_MATCH_MAX_CHARS);
    expect(head.includes("い")).toBe(false);
  });

  it("手元の原稿は、区切り行・見出し・前書きを外した本文で比べる（バックアップと同じ読み方）", () => {
    const body = episodes("typo")[0];
    const collected = [
      "------------------------- エピソード1開始 -------------------------",
      "【エピソードタイトル】",
      "1話　霧の朝",
      "",
      "【本文】",
      body,
      "",
      "【リアクション】",
      "いいね: 3件",
    ].join("\n");
    const local = localBodyHead([{ text: collected }]);
    expect(local.includes("エピソードタイトル")).toBe(false);
    expect(local.includes("いいね")).toBe(false);
    expect(bodySimilarity(local, body)).toBe(1);
  });

  it("競合マーカーのある原稿と、読めなかった原稿は比べない", () => {
    const local = localBodyHead([
      { text: "<<<<<<< HEAD\n　本文\n=======\n　別\n>>>>>>> x\n" },
      { text: null },
      { text: "　残る本文。" },
    ]);
    expect(local).toBe("　残る本文。");
  });

  it("カクヨムの話ごとのファイルから、本文を取り出せる", () => {
    const body = episodes("settings")[0];
    const inspection = inspectWorkBackup(
      zipSync({
        // 作品情報と見分けられる about.txt（【タイトル】だけだと1話に数えられ、頭がずれる）
        "作品/about.txt": new TextEncoder().encode("【タイトル】\n作品\n\n【紹介文】\n水路の町の話。\n"),
        // 実物と同じく本文の前に【本文（N行）】の見出しを置く（無いと題まで本文に読まれる）
        "作品/episode_0001.txt": new TextEncoder().encode(
          `【タイトル】\n水路の朝\n\n【本文（${body.split("\n").length}行）】\n${body}\n`
        ),
      }),
      "kakuyomu.zip"
    );
    expect(bodySimilarity(backupBodyHead(inspection), body)).toBe(1);
  });

  it("アルファポリスの書き出し（.txt）から、本文を取り出せる", () => {
    const [first, second, third] = episodes("location");
    const text = [
      "第一章『潮見』",
      "１話　潮見の朝",
      "",
      first,
      "",
      "２話　岬の灯台",
      "",
      second,
      "",
      "３話　霧の朝",
      "",
      third,
      "",
    ].join("\r\n");
    const inspection = inspectWorkBackup(new TextEncoder().encode(text), "潮見.txt");
    expect(inspection.site).toBe("alphapolis");
    const local = bodyHeadForMatch([first, second, third]);
    expect(bodySimilarity(backupBodyHead(inspection), local) ?? 0).toBeGreaterThan(0.95);
  });
});

/* ── 候補の並び ─────────────────────────────────────── */

function work(
  id: string,
  title: string,
  siteIds: BackupMatchCandidate["siteIds"] = []
): BackupMatchCandidate {
  return { id, title, folderName: title, siteIds };
}

const KAKUYOMU: BackupIdentity = { site: "kakuyomu", workId: null, title: "霧の朝の手紙" };

describe("本文の一致率を照合に足す", () => {
  it("IDの無いバックアップで、題は違っても本文が近い作品が候補に入る", () => {
    const match = matchBackupToWorks(KAKUYOMU, [work("a", "灯台守"), work("b", "夏祭り")]);
    expect(match.kind).toBe("none");

    const merged = addBodyMatches(match, [
      { workId: "a", ratio: 0.62 },
      { workId: "b", ratio: 0.04 },
    ]);
    expect(merged).toMatchObject({ kind: "ambiguous", by: "body", workIds: ["a"] });
  });

  it("題も本文も遠い作品は入らない（当たりなしのまま）", () => {
    const match = matchBackupToWorks(KAKUYOMU, [work("a", "灯台守")]);
    const merged = addBodyMatches(match, [{ workId: "a", ratio: 0.08 }]);
    expect(merged.kind).toBe("none");
  });

  it("本文だけで当たっても、1件でも自動では当てない（必ず選ばせる）", () => {
    const merged = addBodyMatches({ kind: "none", differentId: [] }, [
      { workId: "a", ratio: 0.99 },
    ]);
    expect(merged.kind).toBe("ambiguous");
  });

  it("IDで当たったときは本文を見ない", () => {
    const byId: BackupMatch = { kind: "matched", by: "id", workId: "a", differentId: [] };
    expect(needsBodyMatch(byId)).toBe(false);
    expect(addBodyMatches(byId, [{ workId: "b", ratio: 0.9 }])).toBe(byId);
    expect(
      needsBodyMatch({ kind: "ambiguous", by: "id", workIds: ["a", "b"], differentId: [] })
    ).toBe(false);
  });

  it("IDが無いとき・題で当たったときは本文も見る", () => {
    expect(needsBodyMatch({ kind: "none", differentId: [] })).toBe(true);
    expect(
      needsBodyMatch({ kind: "matched", by: "title", workId: "a", differentId: [] })
    ).toBe(true);
  });

  it("IDが違うので外した作品は、本文が近くても候補に戻さない", () => {
    const merged = addBodyMatches(
      { kind: "none", differentId: [{ workId: "a", by: "title" }] },
      [{ workId: "a", ratio: 0.9 }]
    );
    expect(merged.kind).toBe("none");
  });

  it("題が違っても、台帳に別のIDがある作品は本文が近くても候補に入れない（IDの記録が無い作品は入る）", () => {
    const narou: BackupIdentity = { site: "narou", workId: "n1111aa", title: "新しい題" };
    const works = [
      work("other-id", "まったく別の題", [{ site: "narou", workId: "n2222bb" }]),
      work("no-id", "これも別の題"),
    ];
    const match = matchBackupToWorks(narou, works);
    expect(match).toEqual({ kind: "none", differentId: [] });
    const excluded = works
      .filter((candidate) => hasDifferentSiteId(narou, candidate))
      .map((candidate) => candidate.id);
    expect(excluded).toEqual(["other-id"]);

    const merged = addBodyMatches(
      match,
      [
        { workId: "other-id", ratio: 0.9 },
        { workId: "no-id", ratio: 0.8 },
      ],
      excluded
    );
    expect(merged).toMatchObject({ kind: "ambiguous", by: "body", workIds: ["no-id"] });
  });

  it("題で1つに当たり、本文は別の作品も近いなら、両方を候補にして選ばせる", () => {
    const merged = addBodyMatches(
      { kind: "matched", by: "title", workId: "a", differentId: [] },
      [
        { workId: "a", ratio: 0.3 },
        { workId: "b", ratio: 0.7 },
      ]
    );
    expect(merged).toMatchObject({
      kind: "ambiguous",
      by: "title",
      workIds: ["a", "b"],
      addedByBody: ["b"],
    });
  });

  it("題で当たった作品だけが本文でも近いなら、当たりのまま一致率を添える", () => {
    const merged = addBodyMatches(
      { kind: "matched", by: "title", workId: "a", differentId: [] },
      [{ workId: "a", ratio: 0.8 }]
    );
    expect(merged).toMatchObject({ kind: "matched", by: "title", workId: "a" });
    expect(describeCandidate(merged, "a")).toBe("題が一致・本文の一致 80%");
  });

  it("題の一部で当たった候補の後ろへ、本文の近い作品を一致率の高い順に足す", () => {
    const merged = addBodyMatches(
      { kind: "ambiguous", by: "partial", workIds: ["a"], differentId: [] },
      [
        { workId: "c", ratio: 0.3 },
        { workId: "b", ratio: 0.6 },
        { workId: "a", ratio: 0.05 },
      ]
    );
    expect(merged).toMatchObject({ kind: "ambiguous", workIds: ["a", "b", "c"] });
    expect(describeCandidate(merged, "a")).toBe("題の一部が一致・本文の一致 5%");
    expect(describeCandidate(merged, "b")).toBe("本文の一致 60%");
  });

  it("本文で足す候補は上限まで（多すぎると選ぶ意味が無くなる）", () => {
    const ratios = Array.from({ length: BODY_MATCH_MAX_CANDIDATES + 3 }, (_, index) => ({
      workId: `w${index}`,
      ratio: 0.5 + index / 100,
    }));
    const merged = addBodyMatches({ kind: "none", differentId: [] }, ratios);
    expect(merged.kind === "ambiguous" ? merged.workIds.length : 0).toBe(
      BODY_MATCH_MAX_CANDIDATES
    );
    // 高い順に残る
    expect(merged.kind === "ambiguous" ? merged.workIds[0] : "").toBe(
      `w${BODY_MATCH_MAX_CANDIDATES + 2}`
    );
  });
});
