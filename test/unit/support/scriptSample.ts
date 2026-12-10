/**
 * 台本の読み分けの見本（38行と正解の札）。試作 `読み分けの台本.mjs` から写したもの。
 *
 * 読み分け（`core/scriptReading.test.ts`）と書式への変換（`core/scriptConvert.test.ts`）が
 * 同じ見本で測る。写しを置くと、片方だけ直したときに2つの測りが比べられなくなる。
 */

const ZS = "　";
export type ScriptGold = "hashira" | "togaki" | "serifu" | "cue" | "memo" | "blank" | null;
export type ScriptStatus = "sure" | "fix" | "ask";

export const SCRIPT_SAMPLE: readonly [string, ScriptGold, ScriptStatus][] = [
  ["○古書店「ふくろう堂」・店内（夜）", "hashira", "sure"],
  [ZS + "雨音。棚の間を、千尋が濡れた傘を提げて歩いてくる。", "togaki", "sure"],
  ["千尋「すみません、まだ開いてますか」", "serifu", "sure"],
  ["店主（奥から）「開いてるよ。閉める気がしないだけで」", "serifu", "sure"],
  [ZS + "千尋、レジの前で立ち止まる。", "togaki", "sure"],
  ["千尋：この本、探してたんです", "serifu", "fix"],
  ["店主: どれどれ", "serifu", "fix"],
  ["  店主、眼鏡を額へ押し上げる。", "togaki", "fix"],
  ["「それ、売り物じゃないんだ」", null, "ask"],
  ["千尋「え」", "serifu", "sure"],
  ["SE" + ZS + "遠くで雷", "cue", "fix"],
  ["千尋（Ｍ）「やっぱり、ここにあった」", "serifu", "sure"],
  ["// 店主の名前、まだ決めてない", "memo", "sure"],
  ["", "blank", "sure"],
  ["×" + ZS + ZS + "×" + ZS + ZS + "×", "cue", "fix"],
  ["◯同・店の外（夜）", "hashira", "fix"],
  [ZS + "軒下で、遠野が雨宿りしている。", "togaki", "sure"],
  ["遠野の声「千尋さん、傘、二本ある？」", "serifu", "sure"],
  ["千尋が振り向くと、遠野は「やっぱりな」と笑った。", null, "ask"],
  ["遠野「雨、強くなるってさ」", "serifu", "sure"],
  ["商店街・アーケード（夜）", "hashira", "fix"],
  [ZS + "シャッターの閉まった店が続く。", "togaki", "sure"],
  ["二人、並んで歩く。", "togaki", "fix"],
  ["千尋「ねえ」", "serifu", "sure"],
  ["遠野「ん」", "serifu", "sure"],
  ["千尋「さっきの本の持ち主、知ってる？」", "serifu", "sure"],
  ["遠野、答えない。", "togaki", "fix"],
  ["Ｎ「その本の最後の頁には、誰かの名前が書いてあった」", "serifu", "sure"],
  ["注意：この場面はあとで差し替える", null, "ask"],
  ["回想・十年前の店内（昼）", "hashira", "fix"],
  [ZS + "幼い千尋が、店主の膝で絵本を読んでいる。", "togaki", "sure"],
  ["店主「その本はね、まだ途中なんだ」", "serifu", "sure"],
  ["とても長い名前の登場人物さん「こんにちは」", null, "ask"],
  ["Ｍ" + ZS + "雨の音が遠ざかる", "cue", "fix"],
  ["{千尋|ちひろ}「行こう」", "serifu", "sure"],
  ["○同・店の外（夜）", "hashira", "sure"],
  [ZS + "雨が上がっている。", "togaki", "sure"],
  ["それで店主は「またおいで」", null, "ask"],
];
