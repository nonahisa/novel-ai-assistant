/**
 * 原稿（note）の文中へ画像を入れるとき、**保存を待つ間の割り込み**の総当たり（設計書6.69「画像を入れる口」）。
 *
 * 頼んだ所のまわりで、打つ・変換する・外から書き換わる・題の欄を打つ・校閲に入る・2枚を同時に頼む、を
 * 1つと2つの組み合わせで起こし、次の数がどれも 0 になることを見る：
 * 別の所に入った／文を割った／二重に入った／字が消えた・増えた／焦点かカーソルを奪った／知らせなしで画像だけ残った。
 * 断った（入れずに置き場所を知らせた）数は、決められない割り込みのほかでは 0 にする。
 *
 * **VS Code は起こさない。** 製品の画面を、画面を出さない Edge で開く（`scripts/manuscriptHarness.mjs`）。
 * ファイル名を変えている間（`renameHold`）に保存が済む場合は、拡張機能の側の控え（`NoteImagesLeft`）と合わせて見る。
 * 閉じたときの知らせそのものは、単体テスト `noteImageHost.test.ts` が見る。
 */
import { afterAll, describe, expect, test } from "vitest";
import {
  caretTo,
  closeHarness,
  NoteImagesLeft,
  openNote,
  pasteFile,
  say,
  TINY_PNG as PNG,
  type Harness,
} from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

/**
 * 模した変換を使えるか。Mac の画面を出さない Edge には `Input.imeSetComposition` が無く
 * （「wasn't found」で、製品の動きを見る前に落ちる。2026-12-23）、変換の件だけ飛ばす。
 * 画面のある VS Code で同じ命令を使うほかの試験は、Mac でも通る。**Windows では必ず流す**
 */
const CAN_COMPOSE = process.platform !== "darwin";

const LINES = ["# 雨の日", "上の段落です。", "頼んだ行の字です。", "下の段落です。", "いちばん下の行です。"];
const DOC = LINES.join("\n");
/** 頼む所の印。model の中だけで使い、原稿には入れない */
const PIN = "\uE000";
const PLACES = {
  行の終わり: DOC.replace("頼んだ行の字です。", `頼んだ行の字です。${PIN}`),
  行の途中: DOC.replace("頼んだ行の字です。", `頼んだ行の${PIN}字です。`),
};
type Place = keyof typeof PLACES;

const bare = (text: string) => text.split(PIN).join("");
const shown = (h: Harness) =>
  h.view.evaluate(() => (window as unknown as { composeRound(): string }).composeRound());

/** 外から本文を書き換える（いまの字へ当てる。外の書き換えは、打った字の便が済んでから来る） */
async function outside(h: Harness, change: (text: string) => string): Promise<void> {
  await h.page.waitForTimeout(60);
  const text = change(await h.doc());
  await h.view.evaluate((next) => {
    const w = window as unknown as { HARNESS: { doc: string }; HARNESS_SAY(m: unknown): void };
    w.HARNESS.doc = next;
    w.HARNESS_SAY({ type: "update", text: next, notation: "curly", noteLike: true, noteImages: {}, noteTitle: { from: 0, hint: "" } });
  }, text);
  // 画面に当たるのを待つ（当たる前のカーソルを「奪われる前」と控えると、外の書き換えの動きを画像のせいと数える）
  const end = Date.now() + 5_000;
  while ((await shown(h)) !== text) {
    if (Date.now() > end) throw new Error("外の書き換えが画面に当たりません");
    await h.page.waitForTimeout(10);
  }
  await h.page.waitForTimeout(20);
}

interface Cut {
  name: string;
  /** 画面で起こすこと（model は、起こす前の印の付いた本文） */
  run(h: Harness, model: string): Promise<void>;
  /** 同じことを、印の付いた本文にする（印の字に打った字は、印のすぐ後ろへ入る） */
  model(text: string): string;
  /** 頼んだ所が決められなくなるので、入れずに知らせてよい */
  mayRefuse?: boolean;
  /** 作者が打っている（カーソルが動いてはいけない） */
  typing?: boolean;
}

/** カーソルを頼んだ所へ。頼んだ行がもう無ければ false */
async function toPin(h: Harness, model: string): Promise<boolean> {
  if (!model.includes(PIN)) return false;
  await caretTo(h, model.indexOf(PIN));
  return true;
}
async function toEndOf(h: Harness, line: string): Promise<void> {
  await caretTo(h, (await shown(h)).indexOf(line) + line.length);
}
const outsideCut = (name: string, change: (text: string) => string, mayRefuse = false): Cut => ({
  name,
  run: (h) => outside(h, change),
  model: change,
  mayRefuse,
});

const ALL_CUTS: Cut[] = [
  {
    name: "頼んだ所で打つ",
    typing: true,
    run: async (h, model) => {
      if (!(await toPin(h, model))) return;
      await h.page.keyboard.insertText("追記。");
    },
    model: (text) => text.replace(PIN, `${PIN}追記。`),
  },
  {
    name: "頼んだ所で変換する",
    typing: true,
    run: async (h, model) => {
      if (!(await toPin(h, model))) return;
      await h.cdp.send("Input.imeSetComposition", { text: "へんかん", selectionStart: 4, selectionEnd: 4 });
      await h.page.waitForTimeout(40);
      await h.cdp.send("Input.insertText", { text: "変換" });
      await h.page.waitForTimeout(40);
    },
    model: (text) => text.replace(PIN, `${PIN}変換`),
  },
  {
    name: "上の行で打つ",
    typing: true,
    run: async (h) => {
      await toEndOf(h, "上の段落です。");
      await h.page.keyboard.insertText("上に追記。");
    },
    model: (text) => text.replace("上の段落です。", "上の段落です。上に追記。"),
  },
  {
    name: "下の行の途中で打つ",
    typing: true,
    run: async (h) => {
      await toEndOf(h, "下の段");
      await h.page.keyboard.insertText("中");
    },
    model: (text) => text.replace("下の段", "下の段中"),
  },
  {
    name: "いちばん下で改行して打つ",
    typing: true,
    run: async (h) => {
      await toEndOf(h, "いちばん下の行です。");
      await h.page.keyboard.press("Enter");
      await h.page.keyboard.insertText("新しい行");
    },
    model: (text) => text.replace("いちばん下の行です。", "いちばん下の行です。\n新しい行"),
  },
  outsideCut("外から上に足す", (text) => text.replace("上の段落です。", "外の行。\n上の段落です。")),
  outsideCut("外から下に足す", (text) => text.replace("いちばん下", "外の下の行。\nいちばん下")),
  outsideCut("外から上と下に足す", (text) =>
    text.replace("上の段落です。", "外の行二。\n上の段落です。").replace("いちばん下", "外の下の行二。\nいちばん下")
  ),
  // 行の終わりへの頼みなら、書き換わった行の終わりでよい（途中への頼みは、もう決められない）
  outsideCut("外から頼んだ行を書き換える", (text) => text.replace(/頼んだ行の\uE000?字です。/, "別の文にした。"), true),
  outsideCut("外から頼んだ行を消す", (text) => text.replace(/頼んだ行の\uE000?字です。[^\n]*\n/, ""), true),
  {
    name: "校閲に入る",
    run: async (h) => {
      await h.view.evaluate(() => document.getElementById("surface")?.classList.add("review-locked"));
      await say(h, { type: "reviewLock", locked: true, name: "編集者" });
      await h.page.waitForTimeout(30);
    },
    model: (text) => text,
    mayRefuse: true,
  },
];
const CUTS = ALL_CUTS.filter((cut) => CAN_COMPOSE || cut.name !== "頼んだ所で変換する");

const COUNTS = ["別の所", "文を割った", "二重", "字が消えた・増えた", "奪った焦点", "知らせなしで残った"] as const;
type Count = (typeof COUNTS)[number];

async function openAt(place: Place, options: Record<string, unknown> = {}): Promise<Harness> {
  const h = await openNote(DOC, options);
  await caretTo(h, PLACES[place].indexOf(PIN));
  return h;
}

/** 画像を貼って、保存の頼みが出るまで待つ。返すのは頼みの番号 */
async function paste(h: Harness): Promise<number> {
  const before = await h.view.evaluate(() => (window as unknown as { HARNESS: { sent: unknown[] } }).HARNESS.sent.length);
  await pasteFile(h, PNG);
  const found = await h.view.waitForFunction((from) => {
    const sent = (window as unknown as { HARNESS: { sent: { type: string; seq: number }[] } }).HARNESS.sent;
    return sent.slice(from).find((m) => m.type === "noteImageSave")?.seq;
  }, before);
  return (await found.jsonValue()) as number;
}
const saved = (h: Harness, seq: number, n = seq) =>
  say(h, {
    type: "noteImageSaved",
    seq,
    message: "",
    images: [{ src: `画像/雨の日-${n}.png`, alt: "絵", uri: `data:image/png;base64,${PNG}`, relative: `本文/画像/雨の日-${n}.png` }],
  });

const IMAGE_LINE = /^!\[絵\]\(画像\/雨の日-\d+\.png\)$/;
/** カーソルの手前の字と、焦点のある所 */
const holding = (h: Harness) =>
  h.view.evaluate(() => {
    const active = document.activeElement;
    const selection = window.getSelection();
    const node = selection?.focusNode;
    const before = node && node.nodeType === 3 ? (node.nodeValue ?? "").slice(0, selection?.focusOffset) : "";
    return { id: active?.id ?? "", value: (active as HTMLInputElement | null)?.value ?? "", before };
  });

/** 終わった本文を、印の付いた望みの本文と比べる */
function judge(got: string, model: string, noted: string, images: number, seqs: number[]): { found: Count[]; refused: number } {
  const found: Count[] = [];
  const rows = got.split("\n");
  const flat = (text: string) => text.split("\n").join("");
  const at: number[] = [];
  let before = "";
  for (const row of rows) {
    if (IMAGE_LINE.test(row)) at.push(before.length);
    else before += row;
  }
  if (before !== flat(bare(model))) found.push("字が消えた・増えた");
  const missing = seqs.filter((seq) => !got.includes(`雨の日-${seq}.png`));
  if (at.length + missing.length > images) found.push("二重");
  for (const seq of missing) if (!noted.includes(`雨の日-${seq}.png`)) found.push("知らせなしで残った");
  if (model.includes(PIN)) {
    // 頼んだ所そのものか、頼んだ所に続けて打った字（追記・変換）のすぐ後ろ
    const pin = flat(model.slice(0, model.indexOf(PIN))).length;
    const typed = /^(?:追記。|変換)*/.exec(model.slice(model.indexOf(PIN) + 1))?.[0].length ?? 0;
    // 行の切れ目になってよい所（字の数で）
    const ends = new Set<number>([pin, pin + typed]);
    let sum = 0;
    for (const row of bare(model).split("\n")) ends.add((sum += row.length));
    for (const spot of at) {
      if (spot < pin || spot > pin + typed) found.push("別の所");
      if (!ends.has(spot)) found.push("文を割った");
    }
  } else if (at.length > 0) {
    found.push("別の所");
  }
  return { found, refused: missing.length };
}

const tally = new Map<string, number>();
const bump = (name: string) => tally.set(name, (tally.get(name) ?? 0) + 1);
const failures: string[] = [];
let cases = 0;
/** 断ってよい割り込み（頼んだ行が書き換わる・消える・校閲に入る）を含む通りの数 */
let mayRefuse = 0;

async function runCase(place: Place, cuts: Cut[]): Promise<void> {
  const h = await openAt(place);
  cases += 1;
  if (cuts.some((cut) => cut.mayRefuse)) mayRefuse += 1;
  try {
    const seq = await paste(h);
    let model = PLACES[place];
    for (const cut of cuts) {
      await cut.run(h, model);
      model = cut.model(model);
    }
    // 起きた順に効くよう、打った字が画面に入ってから返事をする
    await h.page.waitForTimeout(30);
    const before = await holding(h);
    await saved(h, seq);
    await h.page.waitForTimeout(250);
    const got = await h.doc();
    const { found, refused } = judge(got, model, await h.note(), 1, [seq]);
    const after = await holding(h);
    // 行の途中へ頼んだときは、画像で行が分かれるので、カーソルの手前の字は短くなってよい
    const cutShort = place === "行の途中" && after.before !== "" && before.before.endsWith(after.before);
    const kept = after.before === before.before || (before.before !== "" && after.before.endsWith(before.before)) || cutShort;
    if (after.id !== before.id || (cuts.some((cut) => cut.typing) && !kept)) found.push("奪った焦点");
    for (const one of found) bump(one);
    if (refused > 0) {
      bump("断った");
      if (!cuts.some((cut) => cut.mayRefuse)) {
        bump("決められるのに断った");
        found.push("別の所");
      }
    }
    if (h.errors.length > 0) failures.push(`${place}：${h.errors.join("／")}`);
    if (found.length > 0) {
      failures.push(`${place}・${cuts.map((cut) => cut.name).join(" → ") || "何もしない"}：${found.join("・")}：${JSON.stringify({ got, before, after })}`);
    }
  } finally {
    await h.page.close();
  }
}

describe("保存を待つ間の割り込み（総当たり）", () => {
  test(
    "1つと2つの組み合わせのどれでも、別の所に入らない・文を割らない・字を消さない・焦点を奪わない・黙って残さない",
    async () => {
      for (const place of Object.keys(PLACES) as Place[]) {
        await runCase(place, []);
        for (const first of CUTS) {
          await runCase(place, [first]);
          for (const second of CUTS) if (second !== first && first.name !== "校閲に入る") await runCase(place, [first, second]);
        }
      }
      console.log(
        `画像の保存を待つ間の割り込み ${cases}通り：` +
          [...COUNTS, "断った", "決められるのに断った"].map((name) => `${name} ${tally.get(name) ?? 0}`).join("・") +
          `（断ってよいのは ${mayRefuse}通り）`
      );
      expect(failures).toEqual([]);
    },
    600_000
  );
});

describe("焦点を奪わない", () => {
  test("題の欄を打っている間に保存が済むと、行は頼んだ所に入り、題の欄の字も焦点もそのまま", async () => {
    const text = LINES.slice(1).join("\n");
    const h = await openNote(text);
    try {
      await caretTo(h, text.indexOf("頼んだ行の字です。") + 9);
      const seq = await paste(h);
      await h.view.locator("#noteTitleInput").focus();
      await h.page.keyboard.insertText("新しい");
      await saved(h, seq);
      await h.page.waitForTimeout(300);
      await h.page.keyboard.insertText("題");
      expect(await holding(h)).toMatchObject({ id: "noteTitleInput", value: "新しい題" });
      expect(await h.doc()).toBe(text.replace("字です。\n", `字です。\n![絵](画像/雨の日-${seq}.png)\n`));
    } finally {
      await h.page.close();
    }
  });

  test("下の行で改行だけしたあと、外の書き換えでカーソルが頼んだ所と重なっても、画像の下へ送らない", async () => {
    const h = await openAt("行の終わり");
    try {
      const seq = await paste(h);
      await toEndOf(h, "下の段落です。");
      await h.page.keyboard.press("Enter");
      await h.page.waitForTimeout(60);
      // カーソルは外の書き換えのあとも同じ位置（字の数）に残る。頼んだ所がちょうどそこへ来る長さを上に足す
      const distance = "\n下の段落です。\n".length;
      await outside(h, (text) => text.replace("上の段落です。", `${"外".repeat(distance - 1)}\n上の段落です。`));
      expect((await holding(h)).before, "見本の組み方").toBe("頼んだ行の字です。");
      await saved(h, seq);
      await h.page.waitForTimeout(300);
      await h.page.keyboard.insertText("続き");
      expect(await h.doc()).toContain(`頼んだ行の字です。続き\n![絵](画像/雨の日-${seq}.png)\n下の段落です。`);
    } finally {
      await h.page.close();
    }
  });

  test("画面に焦点が無いとき（ほかの欄で打っている間）は、焦点を動かさずに行を足す", async () => {
    const h = await openAt("行の終わり", { inFrame: true });
    try {
      const seq = await paste(h);
      await h.page.locator("#outside").focus();
      await h.page.keyboard.insertText("よそ");
      await saved(h, seq);
      await h.page.waitForTimeout(300);
      await h.page.keyboard.insertText("の字");
      expect(await h.page.locator("#outside").inputValue()).toBe("よその字");
      expect(await h.doc()).toBe(DOC.replace("字です。\n", `字です。\n![絵](画像/雨の日-${seq}.png)\n`));
    } finally {
      await h.page.close();
    }
  });
});

describe("変換の途中に保存が済む", () => {
  test.skipIf(!CAN_COMPOSE)("変換が終わるまで待ち、確定した字を割らずに入れる", async () => {
    const h = await openAt("行の終わり");
    try {
      const seq = await paste(h);
      await h.cdp.send("Input.imeSetComposition", { text: "へんかん", selectionStart: 4, selectionEnd: 4 });
      await saved(h, seq);
      await h.page.waitForTimeout(400);
      expect(await shown(h), "変換の途中では、行を足さない").not.toContain("![絵]");
      await h.cdp.send("Input.insertText", { text: "変換" });
      await h.page.waitForTimeout(400);
      expect(await h.doc()).toBe(DOC.replace("字です。\n", `字です。変換\n![絵](画像/雨の日-${seq}.png)\n`));
      await h.page.keyboard.insertText("後");
      expect(await h.doc()).toContain("字です。変換後\n![絵]");
    } finally {
      await h.page.close();
    }
  });
});

describe("ファイル名を変えている間に保存が済む", () => {
  const placed = (h: Harness) =>
    h.view.evaluate(() =>
      (window as unknown as { HARNESS: { sent: { type: string; seq: number }[] } }).HARNESS.sent
        .filter((m) => m.type === "noteImagePlaced")
        .map((m) => m.seq)
    );
  const hold = async (h: Harness, on: boolean) => {
    await say(h, { type: "renameHold", id: 1, on });
    await h.page.waitForTimeout(40);
  };
  const wanted = (seqs: number[]) =>
    DOC.replace("字です。\n", `字です。\n${seqs.map((seq) => `![絵](画像/雨の日-${seq}.png)\n`).join("")}`);

  // 失敗したときも、拡張機能が画面へ送るのは「止めを戻す」で同じ。止めの間に校閲の鍵が届いた場合も見る
  test.each([
    ["変える", "1枚", 1, false],
    ["変える", "2枚", 2, false],
    ["変えない・失敗する", "1枚", 1, false],
    ["変えない・失敗する", "2枚", 2, false],
    ["変えない・失敗する", "止めの間に校閲に入った1枚", 1, true],
  ])("%s（%s）：黙って残る画像が無い", async (end, _what, count, review) => {
    const h = await openAt("行の終わり");
    try {
      const told: string[] = [];
      const left = new NoteImagesLeft((relatives: string[]) => void told.push(...relatives));
      const seqs: number[] = [];
      for (let i = 0; i < count; i++) seqs.push(await paste(h));
      await hold(h, true);
      for (const seq of seqs) {
        left.saved(seq, [`本文/画像/雨の日-${seq}.png`]);
        await saved(h, seq);
      }
      await h.page.waitForTimeout(400);
      expect(await shown(h), "止めの間は本文を変えない").toBe(DOC);
      expect(await placed(h), "止めの間は、済んだと言わない").toEqual([]);
      expect(await h.note()).not.toContain("校閲");
      if (review) await say(h, { type: "reviewLock", locked: true, text: "校閲中" });
      if (end === "変える") {
        // 古い名前の画面は閉じる。拡張機能が、入らなかった画像の置き場所を全部知らせる
        left.close();
        expect(told).toEqual(seqs.map((seq) => `本文/画像/雨の日-${seq}.png`));
        return;
      }
      await hold(h, false);
      await h.page.waitForTimeout(400);
      for (const seq of await placed(h)) left.placed(seq);
      left.close();
      expect(told, "画面が片づけたあとに、もう一度知らせない").toEqual([]);
      if (review) {
        expect(await h.doc()).toBe(DOC);
        expect(await h.note()).toContain(`本文/画像/雨の日-${seqs[0]}.png`);
      } else {
        expect(await h.doc()).toBe(wanted(seqs));
      }
    } finally {
      await h.page.close();
    }
  });

  test("止めの間に画像を頼むと、名前を変えている途中だと言う（校閲のせいにしない）", async () => {
    const h = await openAt("行の終わり");
    try {
      await hold(h, true);
      await pasteFile(h, PNG);
      await h.page.waitForTimeout(100);
      expect(await h.note()).toContain("ファイル名を変えている途中");
    } finally {
      await h.page.close();
    }
  });
});

describe("打っている行を画面の上で動かさない", () => {
  const rows = Array.from({ length: 80 }, (_, i) => `${i + 1}行目の文です。`);
  const text = rows.join("\n");
  /** 縦に長い絵（読み込まれると、枠の高さが変わる） */
  const tall = (h: Harness) =>
    h.view.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 100;
      canvas.height = 90;
      return canvas.toDataURL("image/png");
    });
  /** 行の上端の、画面の上での高さ */
  const topOf = (h: Harness, line: string) =>
    h.view.evaluate((needle) => {
      const row = [...document.querySelectorAll("#compose p.line")].find((p) => (p.textContent ?? "").startsWith(needle));
      return row ? Math.round(row.getBoundingClientRect().top) : Number.NaN;
    }, line);

  test.each([
    ["上へ離れた行", 9, 60],
    ["すぐ上の行", 57, 60],
  ])("%s へ画像が入っても、打っている行の高さが変わらない（読み込んで枠の形が変わったあとも）", async (_name, at, typing) => {
    const h = await openNote(text);
    try {
      await caretTo(h, text.indexOf(rows[at]) + rows[at].length);
      const seq = await paste(h);
      await toEndOf(h, rows[typing]);
      await h.page.keyboard.insertText("続き");
      await h.view.evaluate((needle) => {
        [...document.querySelectorAll("#compose p.line")]
          .find((p) => (p.textContent ?? "").startsWith(needle))
          ?.scrollIntoView({ block: "center" });
      }, rows[typing]);
      await h.page.waitForTimeout(100);
      const before = await topOf(h, rows[typing]);
      await say(h, {
        type: "noteImageSaved",
        seq,
        message: "",
        images: [{ src: "画像/x-1.png", alt: "絵", uri: await tall(h), relative: "本文/画像/x-1.png" }],
      });
      await h.page.waitForTimeout(400);
      expect(await h.doc()).toContain(`${rows[at]}\n![絵](画像/x-1.png)`);
      expect(Math.abs((await topOf(h, rows[typing])) - before), "打っている行の動き（px）").toBeLessThanOrEqual(2);
    } finally {
      await h.page.close();
    }
  });
});

describe("2枚を同時に頼む", () => {
  test.each([
    ["頼んだ順に済む", [0, 1]],
    ["あとの頼みが先に済む", [1, 0]],
  ])("%s：どちらも入り、頼んだ順に並ぶ", async (_name, order) => {
    const h = await openAt("行の終わり");
    try {
      const seqs = [await paste(h), await paste(h)];
      for (const i of order) {
        await saved(h, seqs[i]);
        await h.page.waitForTimeout(200);
      }
      const images = seqs.map((seq) => `![絵](画像/雨の日-${seq}.png)\n`).join("");
      expect(await h.doc()).toBe(DOC.replace("字です。\n", `字です。\n${images}`));
    } finally {
      await h.page.close();
    }
  });
});
