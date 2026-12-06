import { describe, expect, test } from "vitest";
import {
  assignScriptRoleColors,
  caretAfterScriptSwitch,
  moveScriptScene,
  readScriptSurface,
  SCRIPT_ALIGN_MAX,
  SCRIPT_BLANK_LINE_PATTERN,
  SCRIPT_ROLE_COLOR_SLOTS,
  scriptBlankKind,
  scriptRoleCandidates,
  scriptRoleCells,
  scriptSwitchLine,
  scriptTabCycle,
  splitScriptScenes,
} from "../../../src/core/scriptSurface";

/**
 * 脚本の面（設計書6.70.3。作者の決定 2026-11-18・2026-12-06）の土台の純粋関数。
 * 画面（views/scriptSurfaceScript.ts）は、ここが返した答えを当てるだけ。
 */

const SAMPLE = [
  "第3話　雨の古書店",
  "",
  "○古書店「ふくろう堂」・店内（夜）",
  "　雨音。棚の間を、千尋が濡れた傘を提げて歩いてくる。",
  "千尋「すみません、まだ開いてますか」",
  "店主（奥から）「開いてるよ」",
  "",
  "○同・店の外（夜）",
  "　軒下で、遠野が雨宿りしている。",
  "遠野「千尋さん、傘、二本」",
  "千尋「一本で足りるよ」",
  "",
  "○商店街・アーケード（夜）",
  "　シャッターの閉まった店が続く。",
  "",
].join("\n");

describe("場面のまとまり（案E）", () => {
  test("柱から次の柱の前までを1つの場面にし、最初の柱より前は頭にする", () => {
    const layout = splitScriptScenes(SAMPLE);
    expect(layout.headEnd).toBe(2);
    expect(layout.scenes.map((scene) => [scene.start, scene.end])).toEqual([
      [2, 7],
      [7, 12],
      // 末尾の改行（split の最後の空要素）は最後の場面に入れない
      [12, 14],
    ]);
    expect(layout.scenes[0].hashira).toBe("古書店「ふくろう堂」・店内（夜）");
    expect(layout.scenes[0].roles).toEqual(["千尋", "店主"]);
    expect(layout.scenes[0].firstTogaki).toBe(
      "雨音。棚の間を、千尋が濡れた傘を提げて歩いてくる。"
    );
    expect(layout.scenes[1].roles).toEqual(["遠野", "千尋"]);
    expect(layout.scenes[2].roles).toEqual([]);
    // 字数は空白・改行を数えない
    expect(layout.scenes[2].chars).toBe(
      Array.from("○商店街・アーケード（夜）シャッターの閉まった店が続く。").length
    );
  });

  test("柱が1つも無ければ場面は無い（全部が頭）", () => {
    const layout = splitScriptScenes("　ト書きだけ。\n千尋「やあ」");
    expect(layout.scenes).toEqual([]);
    expect(layout.headEnd).toBe(2);
  });

  test("候補の柱（◯・場所（夜））は場面の境にしない", () => {
    const layout = splitScriptScenes("○駅前\n◯駅の裏\n公園（夜）\n　風。");
    expect(layout.scenes).toHaveLength(1);
  });

  test("場面を移すと、頭は動かず、行の集まりと長さは変わらない", () => {
    const moved = moveScriptScene(SAMPLE, 2, 0);
    expect(moved).toBeDefined();
    const text = moved!.text;
    expect(text.length).toBe(SAMPLE.length);
    expect(text.split("\n").sort()).toEqual(SAMPLE.split("\n").sort());
    // 頭（最初の柱より前）はそのまま
    expect(text.startsWith("第3話　雨の古書店\n\n○商店街")).toBe(true);
    // 末尾の改行はそのまま最後に残る
    expect(text.endsWith("\n")).toBe(true);
    expect(moved!.movedLines).toBe(2);
    // 移した場面の柱の行（頭の2行のすぐ後ろ）
    expect(moved!.start).toBe(2);
    expect(text.split("\n")[moved!.start]).toBe("○商店街・アーケード（夜）");
    // 後ろへ移したときも、移した柱の行を返す
    const back = moveScriptScene(SAMPLE, 0, 3)!;
    expect(back.text.split("\n")[back.start]).toBe("○古書店「ふくろう堂」・店内（夜）");
  });

  test("逆の移しで元に戻る", () => {
    const once = moveScriptScene(SAMPLE, 0, 3)!;
    expect(once.text).not.toBe(SAMPLE);
    // 元の0番目は最後へ行った。最後（2番目）を先頭へ戻す
    const back = moveScriptScene(once.text, 2, 0)!;
    expect(back.text).toBe(SAMPLE);
  });

  test("末尾に改行の無い原稿でも、最後の場面を前へ移せる", () => {
    const text = "○一\n　あ。\n○二\n　い。";
    const moved = moveScriptScene(text, 1, 0)!;
    expect(moved.text).toBe("○二\n　い。\n○一\n　あ。");
  });

  test("同じ場所への移し・範囲の外は undefined（本文に触れない）", () => {
    expect(moveScriptScene(SAMPLE, 1, 1)).toBeUndefined();
    expect(moveScriptScene(SAMPLE, 1, 2)).toBeUndefined();
    expect(moveScriptScene(SAMPLE, 5, 0)).toBeUndefined();
    expect(moveScriptScene(SAMPLE, 0, 9)).toBeUndefined();
    expect(moveScriptScene(SAMPLE, -1, 0)).toBeUndefined();
  });

  test("CRLF の行も、字を変えずに並べ替える", () => {
    const text = "○一\r\n　あ。\r\n○二\r\n　い。\r\n";
    const moved = moveScriptScene(text, 1, 0)!;
    expect(moved.text).toBe("○二\r\n　い。\r\n○一\r\n　あ。\r\n");
  });
});

describe("役名の色（案F）", () => {
  test("同じ名前はいつも同じ番号、番号は枠の数を超えない", () => {
    const first = assignScriptRoleColors(["千尋", "遠野", "店主"]);
    const again = assignScriptRoleColors(["千尋", "遠野", "店主"]);
    expect([...first]).toEqual([...again]);
    for (const slot of first.values()) {
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(slot).toBeLessThan(SCRIPT_ROLE_COLOR_SLOTS);
    }
  });

  test("枠の数までは、違う名前に違う色を当てる", () => {
    const names = Array.from({ length: SCRIPT_ROLE_COLOR_SLOTS }, (_, i) => `人${i}`);
    const colors = assignScriptRoleColors(names);
    expect(new Set(colors.values()).size).toBe(SCRIPT_ROLE_COLOR_SLOTS);
  });

  test("前に別の名前が足されても、ぶつからない名前の色は変わらない", () => {
    const before = assignScriptRoleColors(["千尋", "遠野"]);
    const after = assignScriptRoleColors(["新しい人", "千尋", "遠野"]);
    // 名前から決めた枠が空いていれば、その枠のまま
    const moved = ["千尋", "遠野"].filter((name) => before.get(name) !== after.get(name));
    expect(moved.length).toBeLessThanOrEqual(1);
  });
});

describe("役名の候補（案A）", () => {
  test("本文の確かな台詞の役名（多い順）＋設定資料の人物。重なりは1つ", () => {
    const { names } = scriptRoleCandidates(SAMPLE, ["千尋", "遠野", "N"], 13);
    expect(names).toEqual(["千尋", "店主", "遠野", "N"]);
  });

  test("掛け合いなら、直前の話し手でないほうを先に選ぶ", () => {
    // 13行目の前：遠野→千尋の順で話している。次は遠野の番
    const { names, preferred } = scriptRoleCandidates(SAMPLE, [], 12);
    expect(names[preferred]).toBe("遠野");
  });

  test("役名に使えない名前（空白・「」を含む、13字以上）は候補にしない", () => {
    const { names } = scriptRoleCandidates("", ["山田 太郎", "とても長い名前の人物でございます", "花子"], 0);
    expect(names).toEqual(["花子"]);
  });
});

describe("行の種類の切り替え（案A）", () => {
  test("空の行の頭の Tab は ト書き→柱→台詞→音・転換→ト書き と巡り、印だけが残る", () => {
    expect(scriptTabCycle("")).toEqual({ to: "togaki", line: "　" });
    expect(scriptTabCycle("　")).toEqual({ to: "hashira", line: "○" });
    // 台詞は役名が要る（画面が候補を出してから、役名を添えて頼み直す）
    expect(scriptTabCycle("○")).toEqual({ to: "serifu" });
    expect(scriptTabCycle("○", "遠野")).toEqual({ to: "serifu", line: "遠野「」" });
    expect(scriptTabCycle("遠野「」")).toEqual({ to: "cue", line: "　ＳＥ　" });
    expect(scriptTabCycle("　ＳＥ　")).toEqual({ to: "togaki", line: "　" });
  });

  test("中身のある行では Tab を奪わない", () => {
    expect(scriptTabCycle("　雨音。")).toBeUndefined();
    expect(scriptTabCycle("遠野「やあ」")).toBeUndefined();
    expect(scriptTabCycle("○駅前")).toBeUndefined();
  });

  test("印だけの行の見分け", () => {
    expect(scriptBlankKind("")).toBe("empty");
    expect(scriptBlankKind("〇")).toBe("hashira");
    expect(scriptBlankKind("遠野「")).toBe("serifu");
    expect(scriptBlankKind("　Ｍ　")).toBe("cue");
    expect(scriptBlankKind("　雨")).toBeUndefined();
  });

  test("画面へ埋める形（文字列の正規表現）と、見分けの関数が食い違わない", () => {
    const pattern = new RegExp(SCRIPT_BLANK_LINE_PATTERN);
    for (const line of [
      "", "　", "○", "〇", "遠野「", "遠野「」", "　ＳＥ　", "　ＳＥ", "　Ｍ　", "　BGM ",
      "　雨", "○駅前", "遠野「やあ」", "ＳＥ　", "　ＳＥ　雷", "　×　×　×", "a b「」",
    ]) {
      expect(pattern.test(line), line).toBe(scriptBlankKind(line) !== undefined);
    }
  });

  test("中身のある行は頭の字だけを替え、本文の字は変えない", () => {
    expect(scriptSwitchLine("　雨音。", "hashira")).toBe("○雨音。");
    expect(scriptSwitchLine("○雨音。", "togaki")).toBe("　雨音。");
    expect(scriptSwitchLine("　遠くで雷", "cue")).toBe("　ＳＥ　遠くで雷");
    expect(scriptSwitchLine("　ＳＥ　遠くで雷", "togaki")).toBe("　遠くで雷");
    expect(scriptSwitchLine("　やあ", "serifu", "遠野")).toBe("遠野「やあ」");
    expect(scriptSwitchLine("千尋「やあ」", "serifu", "遠野")).toBe("遠野「やあ」");
    // 役名が無ければ替えない
    expect(scriptSwitchLine("　やあ", "serifu")).toBeUndefined();
  });

  test("印だけの行は、切り替えても「」や ＳＥ を残さない", () => {
    expect(scriptSwitchLine("遠野「」", "togaki")).toBe("　");
    expect(scriptSwitchLine("　ＳＥ　", "hashira")).toBe("○");
    expect(scriptSwitchLine("", "cue")).toBe("　ＳＥ　");
  });

  test("切り替えのあとのカーソルは、本文の同じ字の前に置く", () => {
    // 「雨」の前（2字目）→ ○ に替えても「雨」の前
    expect(caretAfterScriptSwitch("　雨音。", "○雨音。", 1)).toBe(1);
    // 台詞で包んだ行の末尾 → 」の前
    expect(caretAfterScriptSwitch("　やあ", "遠野「やあ」", 3)).toBe(5);
    // 空の台詞 → 「」の間
    expect(caretAfterScriptSwitch("○", "遠野「」", 1)).toBe(3);
    // 役名を替えた → 台詞の同じ字の前
    expect(caretAfterScriptSwitch("千尋「やあ」", "遠野さん「やあ」", 4)).toBe(6);
  });
});

describe("画面へ渡す読み（案A・F・E）", () => {
  test("迷い・音・転換・台詞の欄の字数・色・揃えの列を、行の字から引ける形で返す", () => {
    const text = [
      "○古書店（夜）",
      "千尋「すみません」",
      "千尋：この本、探してたんです",
      "「それ、売り物じゃないんだ」",
      "ＳＥ　遠くで雷",
      "{遠野|とおの}（Ｍ）「やっぱり」",
    ].join("\n");
    const surface = readScriptSurface(text, ["千尋", "遠野"]);
    const info = new Map(surface.lines);
    expect(info.get("○古書店（夜）")).toEqual({ k: "hashira" });
    expect(info.get("千尋「すみません」")).toMatchObject({ k: "serifu", n: 2, d: "「" });
    // 名前：本文 の形も、本文はそのままで台詞として組む（作者の答え 2026-11-18）
    expect(info.get("千尋：この本、探してたんです")).toMatchObject({ k: "serifu", n: 2, d: "：" });
    expect(info.get("「それ、売り物じゃないんだ」")).toMatchObject({ k: "unsure" });
    expect(info.get("ＳＥ　遠くで雷")).toEqual({ k: "togaki", c: 1 });
    // ルビの読みは数えない。括弧の指示は欄に入れる
    expect(info.get("{遠野|とおの}（Ｍ）「やっぱり」")).toMatchObject({ k: "serifu", n: 5 });
    // 同じ話し手には同じ色
    expect(info.get("千尋「すみません」")!.col).toBe(
      info.get("千尋：この本、探してたんです")!.col
    );
    expect(surface.unsure).toBe(1);
    expect(surface.align).toBe(5);
    expect(surface.scenes).toHaveLength(1);
  });

  test("揃えの列は上限で止める（長い役名の行は自分のぶら下げのまま）", () => {
    const surface = readScriptSurface("とても長い役名の人「やあ」\n千尋「うん」", []);
    expect(surface.align).toBe(SCRIPT_ALIGN_MAX);
  });

  test("台詞が無ければ揃えない", () => {
    expect(readScriptSurface("○駅前\n　風。", []).align).toBe(0);
  });

  test("役名の字数はルビの親文字だけを数える", () => {
    expect(scriptRoleCells("｜千尋《ちひろ》")).toBe(2);
    expect(scriptRoleCells("千尋《ちひろ》")).toBe(2);
    expect(scriptRoleCells("{千尋|ちひろ}")).toBe(2);
    expect(scriptRoleCells("店主（奥から）")).toBe(7);
  });
});
