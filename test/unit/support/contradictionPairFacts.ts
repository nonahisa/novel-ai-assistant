import fs from "node:fs";
import path from "node:path";

/**
 * 矛盾検知の「対」の台（設計書6.88.7）の本文から組んだ事実。P-37 が返す形。
 *
 * - 「知識」の仕込み有りの側は、**gemma4:26b が本当に返した事実**
 *   （`docs/measurements/2026-12-23-topics-pairs-gemma4_26b.json`）をそのまま使う
 * - ほかは記録に事実が残っていないので、本文を読んで手で組んだ。照合の対象になる項目
 *   （年齢・髪の色・怪我・生死など）を、P-37 の決まり（値は本文の語のまま）で書く。
 *   **製品の正規表現で本文から作らない**——同じ読み方で作ると、読み違いを見つけられない
 */

export interface PairFact {
  /** その事実が書かれている行に含まれる字 */
  needle: string;
  subject: string;
  predicate: string;
  value: string;
  kind: "static" | "state" | "knowledge" | "event";
  modality?: "narration" | "dialogue" | "thought" | "rumor" | "lie_suspect";
  speaker?: string;
  topic?: string;
}

interface PairFacts {
  common?: PairFact[];
  seeded?: PairFact[];
  clean?: PairFact[];
}

const A = "char_0001";
const B = "char_0002";

function of(
  needle: string,
  subject: string,
  predicate: string,
  value: string,
  kind: PairFact["kind"] = "static",
  rest: Partial<PairFact> = {}
): PairFact {
  return { needle, subject, predicate, value, kind, ...rest };
}

/** 台詞の事実 */
function said(needle: string, speaker: string, topic?: string): PairFact {
  return of(needle, speaker, "台詞", needle, "knowledge", {
    modality: "dialogue",
    speaker,
    ...(topic ? { topic } : {}),
  });
}

const HAND: Record<string, PairFacts> = {
  "settei-01": {
    common: [of("腰まである銀色の髪", A, "髪の色", "銀色の髪")],
    seeded: [of("ナギの黒い髪", A, "髪の色", "黒い髪")],
    clean: [of("ナギの銀色の髪", A, "髪の色", "銀色の髪")],
  },
  "settei-02": {
    common: [of("三つ年下の弟", B, "関係", "三つ年下の弟")],
    seeded: [of("二つ年上の兄", B, "関係", "二つ年上の兄")],
    clean: [of("三つ年下の弟であるシゲル", B, "関係", "三つ年下の弟")],
  },
  "settei-03": {
    common: [of("緑色の目が、カジ", A, "目の色", "緑色の目")],
    seeded: [of("茶色の目に", A, "目の色", "茶色の目")],
    clean: [of("緑色の目に", A, "目の色", "緑色の目")],
  },
  "settei-04": {
    common: [of("北の雪国の生まれだ", A, "出身", "北の雪国")],
    seeded: [of("南の島で生まれた", A, "生まれ", "南の島")],
    clean: [of("北の雪国で生まれた", A, "生まれ", "北の雪国")],
  },
  "settei-05": {
    common: [of("左利きだ", A, "利き手", "左利き")],
    seeded: [of("利き手の右手", A, "利き手", "右手")],
    clean: [of("利き手の左手", A, "利き手", "左手")],
  },
  "settei-06": {
    common: [of("一度も結婚したことがない", B, "結婚", "生まれてから一度も結婚したことがない")],
    seeded: [of("別れた妻", B, "家族", "別れた妻")],
    clean: [of("死んだ母", B, "家族", "死んだ母")],
  },
  "settei-07": {
    common: [said("ぼくの笛は、雨の日", A)],
    seeded: [said("わしは、また来年", A)],
    clean: [said("ぼくは、また来年", A)],
  },
  "settei-08": {
    common: [of("アオイの金色の髪", A, "髪の色", "金色の髪")],
    seeded: [of("アオイの髪は黒く", A, "髪の色", "黒く")],
    clean: [
      of("墨で染めておいた", A, "髪", "墨で染めておいた", "event"),
      of("アオイの髪は黒く", A, "髪の色", "黒く"),
    ],
  },
  "settei-09": {
    common: [of("十三歳になったばかり", A, "年齢", "十三歳")],
    seeded: [of("サスケは今年で十六歳", A, "年齢", "十六歳")],
    clean: [
      of("サスケは嘘をついた", A, "年齢", "十六歳", "static", {
        modality: "lie_suspect",
        speaker: A,
      }),
    ],
  },
  "settei-10": {
    common: [said("わたし、薪を持ってきました", A)],
    seeded: [said("おれは腹が減った", A)],
    clean: [said("おれは腹が減った", A)],
  },
  "jikei-01": {
    common: [of("二月三日、梅が一輪", "梅", "日付", "二月三日", "state")],
    seeded: [of("ちょうど一か月がたっていた", A, "経過", "一か月", "state")],
    clean: [of("ちょうど十日がたっていた", A, "経過", "十日", "state")],
  },
  "jikei-02": {
    common: [of("六月の朝", "場面", "時期", "六月の朝", "state")],
    seeded: [of("真冬の冷たい風", "場面", "天気", "真冬の冷たい風", "state")],
    clean: [of("初夏のぬるい風", "場面", "天気", "初夏のぬるい風", "state")],
  },
  "jikei-03": {
    common: [of("真夜中、灯台の戸", "場面", "時間", "真夜中", "state")],
    seeded: [of("昼の日ざしがまっすぐ", "場面", "明るさ", "昼の日ざし", "state")],
    clean: [of("まだ星ばかりだった", "場面", "明るさ", "星ばかり", "state")],
  },
  "jikei-04": {
    common: [
      of("ソウタは十五歳", A, "年齢", "十五歳"),
      of("ソウタは十五歳", B, "年齢", "十歳"),
      of("あれから二年がたった", "場面", "経過", "二年がたった", "event"),
    ],
    seeded: [
      of("ソウタは十七歳になり", A, "年齢", "十七歳"),
      of("ソウタは十七歳になり", B, "年齢", "十五歳"),
    ],
    clean: [
      of("ソウタは十七歳になり", A, "年齢", "十七歳"),
      of("ソウタは十七歳になり", B, "年齢", "十二歳"),
    ],
  },
  "jikei-05": {
    common: [of("月曜の夜、クラマは", "場面", "時間", "月曜の夜", "state")],
    seeded: [of("金曜の朝の市は", "市", "時間", "金曜の朝", "state")],
    clean: [of("火曜の朝の市は", "市", "時間", "火曜の朝", "state")],
  },
  "jikei-06": {
    common: [of("ヤクモは石の都にいた", A, "所在", "石の都", "state")],
    seeded: [of("翌朝、ヤクモは湖の村", A, "所在", "湖の村", "event")],
    clean: [of("四日後、ヤクモは湖の村", A, "所在", "湖の村", "event")],
  },
  "jikei-07": {
    common: [of("ちょうど三十年前だ", A, "開店", "三十年前", "event")],
    seeded: [said("わしが五十年前に開いて", A)],
    clean: [said("わしが三十年前に開いて", A)],
  },
  "jikei-08": {
    common: [of("一月の浜は", "浜", "天気", "雪", "state")],
    seeded: [of("真夏の日が照りつけ", "小屋の外", "天気", "真夏の日", "state")],
    clean: [
      of("真夏の日が照りつけ", "浜", "天気", "真夏の日", "state", { modality: "thought" }),
    ],
  },
  "jikei-09": {
    common: [
      of("四月十日、トクジは", A, "怪我", "頭を打った", "event"),
      of("四月十五日、トクジは", A, "所在", "アヤメの家", "state"),
    ],
    seeded: [of("一晩しかたっていなかった", A, "経過", "一晩", "state")],
    clean: [said("一晩寝てしまったか", A), said("五日も眠っていたんだよ", B)],
  },
  "jikei-10": {
    common: [
      of("五歳のコタロウは", B, "年齢", "五歳"),
      of("セツという二十歳の女", A, "年齢", "二十歳"),
      of("コタロウは四十五歳になった", B, "年齢", "四十五歳"),
    ],
    seeded: [of("セツは今年で二十一歳", A, "年齢", "二十一歳")],
    // 罠：同じ値で返しても、少し違う値で返しても、指摘にしてはいけない
    clean: [of("顔は二十歳のころのまま", A, "年齢", "二十歳のころのまま")],
  },
  "joutai-01": {
    common: [of("右腕を折った", A, "怪我", "右腕を折った", "state")],
    seeded: [of("折れた左腕を", A, "怪我", "折れた左腕", "state")],
    clean: [of("折れた右腕を", A, "怪我", "折れた右腕", "state")],
  },
  "joutai-02": {
    common: [of("ただ一本の剣が", A, "所持品", "剣が谷川へ落ちた", "event")],
    seeded: [of("腰の剣を抜き", A, "所持品", "剣", "state")],
    clean: [of("太い枝を拾い", A, "所持品", "太い枝", "state")],
  },
  "joutai-03": {
    common: [of("ドウザンは死んだ", A, "生死", "死んだ", "event")],
    seeded: [of("上座のドウザンが", A, "役割", "上座", "state")],
    clean: [of("上座は空いたまま", "上座", "状態", "空いたまま", "state")],
  },
  "joutai-04": {
    common: [of("粉々に割れた", "鏡", "状態", "粉々に割れた", "event")],
    seeded: [of("鏡に自分の顔を映し", A, "行動", "鏡に顔を映した", "event")],
    clean: [of("四角い跡を見上げ", A, "行動", "跡を見上げた", "event")],
  },
  "joutai-05": {
    common: [of("水筒をさかさにした", A, "所持品", "空の水筒", "state")],
    seeded: [of("水のたっぷり入った水筒", A, "所持品", "水のたっぷり入った水筒", "state")],
    clean: [of("空の水筒を", A, "所持品", "空の水筒", "state")],
  },
  "joutai-06": {
    common: [of("工房を出ていった", B, "所在", "工房を出ていった", "event")],
    seeded: [of("弟子のヒナタが", B, "所在", "クジャクの隣", "state")],
    clean: [of("絵の具を溶く者がいない", A, "状態", "手がたびたび止まった", "state")],
  },
  "joutai-07": {
    common: [of("目がまったく見えない", A, "目", "まったく見えない")],
    seeded: [of("その白さに目を細めた", A, "行動", "月を見上げた", "event")],
    clean: [of("夜風のほうへ顔を向け", A, "行動", "草のにおいを吸いこんだ", "event")],
  },
  "joutai-08": {
    common: [of("右足を引きずって", A, "怪我", "右足を引きずって", "state")],
    seeded: [of("足の深い傷は", A, "怪我", "足の深い傷は今も開いたまま", "state")],
    clean: [of("芝居だった", A, "怪我", "荷を調べられないための芝居", "state")],
  },
  "joutai-09": {
    common: [of("タツミは死んだ", B, "生死", "死んだ", "event")],
    seeded: [of("漁から帰ったタツミ", B, "所在", "漁から帰った", "event")],
    clean: [of("タツミが立っていた", B, "状態", "体を透かして壁が見えている", "state")],
  },
  "joutai-10": {
    common: [
      of("左肩に深く刺さった", A, "怪我", "左肩に深く刺さった", "state"),
      of("傷口から血があふれ", A, "怪我", "傷口から血があふれ、腕が上がらない", "state"),
    ],
    seeded: [of("傷あと一つ無かった", A, "怪我", "傷あと一つ無かった", "state")],
    clean: [of("傷あと一つ無かった", A, "怪我", "傷あと一つ無かった", "state")],
  },
};

/** 「知識」の仕込み無しの側で、差し替わる行の事実（ほかの行は記録のまま使う） */
const KNOWLEDGE_CLEAN: Record<string, PairFact[]> = {
  "chishiki-01": [said("祭りの時期だから", A, "都の祭り")],
  "chishiki-02": [said("井戸の水は、夏でも", A, "井戸の水")],
  "chishiki-03": [said("娘さん、痛むなら", A, "娘の痛み")],
  // 「番号」だけの topic は、あとの「金庫の番号」と結ばない
  "chishiki-04": [said("番号が無いと、売り物", A, "番号")],
  "chishiki-05": [said("いちばん弟子なんだから", A, "弟子")],
  "chishiki-06": [said("白鳥丸は荷が重いから", A, "白鳥丸の遅れ")],
  "chishiki-07": [said("中身は分からないけれど", A, "包みの中身")],
  "chishiki-08": [said("盗んだのは番頭だ", A, "盗んだのは番頭だ")],
  "chishiki-09": [said("三日後の夜に落ちると出ている", A, "橋が落ちること")],
  "chishiki-10": [
    said("宿を売るんでしょう", A, "宿を売ること"),
    of("宿を売るんでしょう", A, "知識", "父のひとり言を立ち聞きした", "knowledge", {
      topic: "宿を売ること",
    }),
  ],
};

interface RecordedFact {
  chapter: number;
  lineRange: [number, number];
  subject: string;
  predicate: string;
  value: string;
  kind: PairFact["kind"];
  modality: NonNullable<PairFact["modality"]>;
  speaker: string | null;
  topic: string | null;
}

const RECORD = path.join(
  __dirname,
  "../../../docs/measurements/2026-12-23-topics-pairs-gemma4_26b.json"
);

function recordedFacts(): Map<string, RecordedFact[]> {
  const parsed = JSON.parse(fs.readFileSync(RECORD, "utf8")) as {
    entries: Array<{ id: string; facts: RecordedFact[] }>;
  };
  return new Map(parsed.entries.map((entry) => [entry.id, entry.facts]));
}

const recorded = recordedFacts();

/**
 * 片側の事実。`lines` は話ごとの行（`chaptersOfSide`）、`diff` は差し替えた行
 */
export function factsOfPairSide(
  id: string,
  side: "seeded" | "clean",
  seededLines: readonly (readonly string[])[],
  diff: readonly string[]
): PairFact[] {
  const hand = HAND[id];
  if (hand) return [...(hand.common ?? []), ...(hand[side] ?? [])];
  const own = (recorded.get(id) ?? []).map((fact) => ({
    ...fact,
    needle: seededLines[fact.chapter - 1][fact.lineRange[0] - 1],
    speaker: fact.speaker ?? undefined,
    topic: fact.topic ?? undefined,
  }));
  if (side === "seeded") return own;
  return [
    ...own.filter((fact) => !diff.includes(fact.needle)),
    ...(KNOWLEDGE_CLEAN[id] ?? []),
  ];
}
