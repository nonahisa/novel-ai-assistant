/**
 * 人物相関図を、本物の VS Code の画面で見る（設計書6.38.2・6.38.3・6.113）。
 *
 * 作者の答え（2026-12-29、D0174）で、全体は所属の枠、人を押すとその人が中心の図へ動く形にした。
 * 単体テスト（`core/relationGraphStar.test.ts`）は**見積もった字幅**で重なりを見ている。
 * ここでは**描かれた字の矩形**（`getBoundingClientRect`）で見る。読みやすいかの良し悪しは見ていない。
 *
 * 人物の記録は製品が読む形（`models/character.ts` の `emptyCharacter` に中身を足したもの）で置く。
 * **AI は呼ばない。**
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { emptyCharacter, type Character } from "../../src/models/character";
import { gapTo, sharedLength } from "../../src/core/relationGraphLanes";
import { resizeWindows, withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";

const OPEN_GRAPH_KEY = "ctrl+alt+shift+f3";
const OPEN_GRAPH_PRESS = "Control+Alt+Shift+F3";

const HUB = "アブス";
const PARTNERS = ["イント", "バッケ", "アン", "マイナ様", "ロウ", "シエナ"];

/** 中心の人物と、相手ごとに両向きの関係を持つ人たち（0.96.4 の実機の形に寄せる） */
function cast(): Character[] {
  const hub: Character = {
    ...emptyCharacter("char_001", HUB),
    appearedChapters: [1, 2, 3],
    relations: PARTNERS.flatMap((name) => [
      { name, relation: "同席" },
      { name, relation: "兼職男子" },
      { name, relation: "同じ寮の住人" },
    ]),
  };
  const partners = PARTNERS.map((name, index): Character => ({
    ...emptyCharacter(`char_${String(index + 2).padStart(3, "0")}`, name),
    appearedChapters: [1],
    relations: [{ name: HUB, relation: "上司にあたる人" }],
  }));
  return [hub, ...partners];
}

/** 作品の設定資料の置き場（登録で作られた `.aiwriter/config.json` の settingsDir） */
async function charactersFolder(session: E2ESession): Promise<string> {
  const config = JSON.parse(
    await readFile(path.join(session.workFolder, ".aiwriter", "config.json"), "utf8")
  ) as { settingsDir?: string };
  return path.join(session.workFolder, config.settingsDir || "設定", "characters");
}

/** 相関図の面（人の札 `.g-card` を持つ） */
async function graphFrame(session: E2ESession): Promise<Frame | undefined> {
  for (const frame of session.page.frames()) {
    const has = await frame.evaluate(() => document.querySelector(".g-card") !== null).catch(() => false);
    if (has) return frame;
  }
  return undefined;
}

interface Box {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 描かれた要素の矩形（画面の座標） */
async function rectsOf(frame: Frame, selector: string): Promise<Box[]> {
  return frame.evaluate((query) =>
    Array.from(document.querySelectorAll(query)).map((element) => {
      const rect = element.getBoundingClientRect();
      return { text: element.textContent ?? "", left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    })
  , selector);
}

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** 札どうし・札と線の言葉・言葉どうしの重なりを並べる */
async function overlapsOf(frame: Frame): Promise<string[]> {
  const boxes = [...(await rectsOf(frame, ".g-card")), ...(await rectsOf(frame, ".g-line-label"))];
  const problems: string[] = [];
  boxes.forEach((box, index) => {
    for (const other of boxes.slice(index + 1)) {
      if (intersects(box, other)) problems.push(`「${box.text}」と「${other.text}」`);
    }
  });
  return problems;
}

/** 人物の記録を、製品が読む形で設定資料の置き場へ書く */
async function writeCast(session: E2ESession, characters: readonly Character[]): Promise<void> {
  const folder = await charactersFolder(session);
  await mkdir(folder, { recursive: true });
  for (const character of characters) {
    await writeFile(
      path.join(folder, `${character.id}_${character.name}.json`),
      JSON.stringify(character, null, 2),
      "utf8"
    );
  }
}

/** 相関図を開き、人物の点が並ぶまで待つ */
async function openGraph(session: E2ESession): Promise<Frame> {
  await session.page.keyboard.press(OPEN_GRAPH_PRESS);
  let graph: Frame | undefined;
  await waitUntil(async () => (graph = await graphFrame(session)) !== undefined, "人物相関図に人物の点が並ぶ", 30_000);
  if (!graph) throw new Error("人物相関図の面が見つかりません");
  return graph;
}

/**
 * 絞り込みと右の一覧を出す。画面が狭い PC では、図の幅が足りずに両脇を畳んで始まる
 * （ノートPCで毎回。2026-12-31）。開いていれば何もしない
 */
async function openSides(frame: Frame): Promise<void> {
  if (await frame.locator("#side").isVisible()) return;
  await frame.locator("#wide").click();
  await frame.locator("#side").waitFor({ state: "visible", timeout: 5_000 });
}

/** いま中心にいる人の名前（全体の図なら null） */
async function centerName(frame: Frame): Promise<string | null> {
  return frame.evaluate(() => document.querySelector(".g-center .g-card-name")?.textContent ?? null);
}

/** 名前がちょうど一致する人の札を押す（`hasText` は部分一致なので使わない）。動いている間は止まるのを待つ */
async function clickPerson(frame: Frame, name: string): Promise<void> {
  const index = await frame.evaluate((target) => {
    const cards = Array.from(document.querySelectorAll(".g-card"));
    return cards.findIndex((card) => card.querySelector(".g-card-name")?.textContent === target);
  }, name);
  if (index < 0) throw new Error(`「${name}」の札が図にありません`);
  await frame.locator(".g-card").nth(index).click();
}

/**
 * いまの欄の大きさに合わせた並びが届くまで待つ。画面は欄の大きさを少し遅れて拡張機能へ送るので、
 * 脇を開いた直後に札が止まって見えても、そのあと並べ直しが来る（2027-01-02、ノートPCと小さい窓の Mac）。
 * 並びの幅は欄の幅を4画素刻みに切り捨てた値（`paneLength`）なので、4画素未満の差は届いたとみなす
 */
async function waitLaidOut(frame: Frame): Promise<void> {
  await waitUntil(
    async () =>
      (await frame.evaluate(
        "(() => { const now = measureCanvas(); return data !== null && sentSize === Math.round(now.w) + 'x' + Math.round(now.h) && Math.abs(data.scene.width - Math.max(160, now.w)) < 4; })()"
      )) === true,
    "いまの欄の大きさに合わせた並びが届く",
    15_000
  );
}

/** いま出ている線が、ほかの線と重なる所・ほかの札の枠に触れて見える所を並べる（札の座標で測る） */
async function lineProblems(frame: Frame, hub: string): Promise<string[]> {
  const drawn = await frame.evaluate(() => ({
    lines: Array.from(document.querySelectorAll(".g-edge")).map((line) =>
      (line.getAttribute("points") ?? "").split(" ").map((point) => {
        const [x, y] = point.split(",").map(Number);
        return { x, y };
      })
    ),
    cards: Array.from(document.querySelectorAll(".g-card")).map((card) => {
      const at = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(card.getAttribute("transform") ?? "");
      const box = card.querySelector(".g-card-box");
      const [x, y] = [Number(at?.[1]), Number(at?.[2])];
      const [width, height] = [Number(box?.getAttribute("width")), Number(box?.getAttribute("height"))];
      return {
        name: card.querySelector(".g-card-name")?.textContent ?? "",
        left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2,
      };
    }),
  }));
  const own = drawn.cards.find((card) => card.name === hub);
  if (!own) throw new Error(`「${hub}」の札がありません`);
  // 出どころの札のそばでは、線が1点から広がる
  const near = { left: own.left - 16, right: own.right + 16, top: own.top - 16, bottom: own.bottom + 16 };
  const problems: string[] = [];
  drawn.lines.forEach((line, index) => {
    for (const other of drawn.lines.slice(index + 1)) {
      const length = sharedLength(line, other, near);
      if (length > 45) problems.push(`線どうしが ${Math.round(length)} 重なる`);
    }
    const touched = drawn.cards.filter((card) => gapTo(line, card) < 3.5).map((card) => card.name);
    // 両端の2人のほかに触れていれば、あいだの札の枠と見分けにくい
    if (touched.length > 2) problems.push(`線が札に触れる：${touched.join("・")}`);
  });
  return problems;
}

/** 札が動き終わるまで待つ */
async function waitStill(frame: Frame): Promise<void> {
  let last = "";
  await waitUntil(async () => {
    const now = JSON.stringify(await rectsOf(frame, ".g-card"));
    const same = now === last;
    last = now;
    return same;
  }, "札が動き終わる", 15_000);
}

test("全体の図は線を出さず、人にマウスを載せるとその人の線だけが出る。押すとその人が中心の図へ移り、線の上に中心から見た関係が1つずつ出る", async () => {
  await withVsCode(
    "相関図の全体と中心",
    [{ name: "001_はじまり.txt", text: "アブスはイントと同席した。\n" }],
    async (session) => {
      await writeCast(session, cast());
      const frame = await openGraph(session);
      expect(await frame.locator(".g-edge").count(), "全体の図に、はじめから線があります").toBe(0);

      await frame.locator(".g-card", { hasText: PARTNERS[0] }).first().hover();
      await waitUntil(async () => (await frame.locator(".g-edge").count()) === 1, "載せた人の線が1本出る", 10_000);

      await waitLaidOut(frame);
      await waitStill(frame);
      await frame.locator(".g-card", { hasText: HUB }).first().hover();
      await waitUntil(async () => (await frame.locator(".g-edge").count()) === PARTNERS.length, "相手の数だけ線が出る", 10_000);
      expect(await lineProblems(frame, HUB), "1本ずつ色をたどれない線があります").toEqual([]);

      await clickPerson(frame, HUB);
      await waitUntil(async () => (await centerName(frame)) === HUB, `「${HUB}」が中心になる`, 15_000);
      await waitStill(frame);
      const labels = await rectsOf(frame, ".g-line-label");
      expect(labels).toHaveLength(PARTNERS.length);
      for (const label of labels) expect(label.text).toContain("同席");
      expect(await overlapsOf(frame), "札や言葉が重なっています").toEqual([]);

      // 線の言葉を押すと、右に2人の関係が全部出る
      await frame.locator(".g-line-label").first().click();
      await waitUntil(
        async () => ((await frame.locator("#side").innerText()) ?? "").includes("同じ寮の住人"),
        "右に、線に出していない関係も出る",
        10_000
      );
    },
    { keybindings: [{ key: OPEN_GRAPH_KEY, command: "novelai.openRelationGraph" }] }
  );
});

/*
  相手30人（作者の実機確認、2026-10-04、教科書チート_確認用の「イント」）。相手が多いと、線の言葉が
  中心の近くに寄り集まって読めなかった。何も描かなくても「重ならない」は満点になるので、数も見る。
*/
const CROWD_HUB = "イント";
const CROWD_SIZE = 30;

function crowdCast(): Character[] {
  // 相手の名前に中心の名前を含めない（部分一致の取り違えを避ける）
  const names = Array.from({ length: CROWD_SIZE }, (_, index) => `相手${String(index + 1).padStart(2, "0")}`);
  const hub: Character = {
    ...emptyCharacter("char_001", CROWD_HUB),
    appearedChapters: [1, 2, 3],
    // 偶数番だけ中心から関係を持つ（作者の画面の「→継子 ほか4」の長さに寄せる）。
    // 奇数番は相手からの片向きだけ（以前は「→なし／←…」と書いていた線）
    relations: names.flatMap((name, index) =>
      index % 2 === 0
        ? ["同行者", "継子", "弟子", "護衛", "旅の仲間"].map((relation) => ({ name, relation }))
        : []
    ),
  };
  const partners = names.map((name, index): Character => ({
    ...emptyCharacter(`char_${String(index + 2).padStart(3, "0")}`, name),
    appearedChapters: [1],
    // 6の倍数番は中心への関係を持たない（「→同行者 ほか4」だけの線。偶数番なので中心からの関係はある）
    relations: index % 6 === 0 ? [] : [{ name: CROWD_HUB, relation: "主人にあたる人" }],
  }));
  return [hub, ...partners];
}

test("相手30人の人を中心にしても、線の上の言葉が全員ぶん出て、札とも、ほかの言葉とも重ならない", async () => {
  const characters = crowdCast();
  await withVsCode(
    "相関図の線の言葉（相手30人）",
    [{ name: "001_はじまり.txt", text: "イントは皆と旅に出た。\n" }],
    async (session) => {
      await writeCast(session, characters);
      const frame = await openGraph(session);
      await clickPerson(frame, CROWD_HUB);
      await waitUntil(async () => (await centerName(frame)) === CROWD_HUB, `「${CROWD_HUB}」が中心になる`, 15_000);
      await waitStill(frame);
      const labels = await rectsOf(frame, ".g-line-label");
      expect(labels).toHaveLength(CROWD_SIZE);
      for (const label of labels) expect(label.right - label.left, `「${label.text}」が描かれていません`).toBeGreaterThan(0);
      expect(await overlapsOf(frame), "札や言葉が重なっています").toEqual([]);
    },
    { keybindings: [{ key: OPEN_GRAPH_KEY, command: "novelai.openRelationGraph" }] }
  );
});

/*
  マウスを載せると上の案内の字が替わる。字が細い列で折り返していたころは、行数が変わるたびに図が
  上下にずれ、押した所が隣の人に外れた（2026-12-30、相手30人の試験が落ちて見つかった）。
*/
test("全体の図で、人にマウスを載せて案内と凡例が替わっても、図も札も動かない", async () => {
  await withVsCode(
    "相関図の案内で図がずれない",
    [{ name: "001_はじまり.txt", text: "イントは皆と旅に出た。\n" }],
    async (session) => {
      await writeCast(session, crowdCast());
      const frame = await openGraph(session);
      await openSides(frame);
      await waitLaidOut(frame);
      await waitStill(frame);
      const placed = async () => JSON.stringify([await rectsOf(frame, "#canvas"), await rectsOf(frame, ".g-card")].map((boxes) =>
        boxes.map(({ left, right, top, bottom }) => [left, right, top, bottom].map(Math.round))
      ));
      const guide = async () => (await frame.locator("#status").innerText()).trim();
      const before = await placed();
      const first = await guide();
      expect(first, "はじめの案内がありません").toContain("人を押すと");
      // 小さい窓では、縦に長い図の下の人は欄の外にある（ホイールで送って見る）。見えている人のうち、いちばん下の人に載せる
      const [canvas] = await rectsOf(frame, "#canvas");
      const shown = (await rectsOf(frame, ".g-card"))
        .filter((card) => card.top >= canvas.top && card.bottom <= canvas.bottom)
        .sort((one, other) => one.bottom - other.bottom)
        .flatMap((card) => /相手\d\d/.exec(card.text) ?? []);
      expect(shown.length, "欄の中に見えている人がいません").toBeGreaterThan(0);
      for (const name of [CROWD_HUB, shown[shown.length - 1]]) {
        await frame.locator(".g-card", { hasText: name }).first().hover();
        await waitUntil(async () => (await guide()).startsWith(name), `案内が「${name}」に替わる`, 10_000);
        await waitStill(frame);
        expect(await placed(), `「${name}」に載せると、図がずれます`).toBe(before);
      }
      await frame.locator("#search").hover();
      await waitUntil(async () => (await guide()) === first, "マウスを外すと、はじめの案内に戻る", 10_000);
      expect(await placed(), "マウスを外すと、図がずれます").toBe(before);
    },
    { keybindings: [{ key: OPEN_GRAPH_KEY, command: "novelai.openRelationGraph" }] }
  );
});

/*
  マウスの戻る・進むボタン（作者の実機確認、2026-10-04「マウスの戻るボタンで反応が欲しいです」。
  設計書6.38.4）。Playwright の mouse は左・右・中しか押せないので、Chromium の入力の口
  （CDP の Input.dispatchMouseEvent、button "back"／"forward"）から、図の上で横のボタンを押す。
  届くのは本物の押下と同じ経路（ワークベンチ → WebView の iframe）で、
  拡張機能の外のマウスのソフトや OS の割り当ては通らない。
*/
type MouseSide = "back" | "forward";

/**
 * 横のボタンを押す（`release` で離す）。押すと離すを分けてあるのは、
 * **押した時点で動く**ことを見るため——VS Code 本体も横のボタンは押した時点
 * （mousedown）で動かし、離したとき（mouseup）は既定を止めるだけにしている。
 * 離したときにも動くと、1回の押下で2つぶん動く。
 */
async function sendMouseSide(
  session: E2ESession,
  frame: Frame,
  side: MouseSide,
  phase: "mousePressed" | "mouseReleased",
  /** どこの上で押すか。既定は図（`#graph`）。右の一覧なら `#side` */
  where: "#graph" | "#side" = "#graph"
): Promise<void> {
  const box = await frame.locator(where).boundingBox();
  if (!box) throw new Error(`押す場所（${where}）が測れません`);
  // 図の真ん中は中心の人の点なので、点も線も無い左上の隅を押す。
  // 右の一覧は、行の字の上（左上の隅から少し内側）を押す——一覧の行そのものの上で
  // 横のボタンを押す形にするため（一覧の行は押すと中心が変わるので、横のボタンが
  // 行の押下として扱われていないかも併せて見える）
  const x = Math.round(box.x + (where === "#side" ? Math.min(40, box.width / 2) : 20));
  const y = Math.round(box.y + (where === "#side" ? Math.min(60, box.height / 2) : 20));
  const cdp = await session.page.context().newCDPSession(session.page);
  try {
    if (phase === "mousePressed") {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
    }
    const buttons = phase === "mousePressed" ? (side === "back" ? 8 : 16) : 0;
    await cdp.send("Input.dispatchMouseEvent", { type: phase, x, y, button: side, buttons, clickCount: 1 });
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

test("相関図の上でマウスの戻るボタンを押すと［戻る］と同じく前の中心へ戻り、進むボタンで戻ったぶんを進み、図は白くならない", async () => {
  await withVsCode(
    "相関図のマウスの戻る",
    [{ name: "001_はじまり.txt", text: "アブスはイントと同席した。\n" }],
    async (session) => {
      await writeCast(session, cast());
      const frame = await openGraph(session);

      // 全体図 → アブス → イント（履歴が2段になる）
      await clickPerson(frame, HUB);
      await waitUntil(async () => (await centerName(frame)) === HUB, `「${HUB}」が中心になる`, 15_000);
      await clickPerson(frame, PARTNERS[0]);
      await waitUntil(async () => (await centerName(frame)) === PARTNERS[0], `「${PARTNERS[0]}」が中心になる`, 15_000);
      await waitUntil(async () => !(await frame.locator("#back").isDisabled()), "［戻る］が押せるようになる", 5_000);

      // 押しただけで戻る（離す前）
      await sendMouseSide(session, frame, "back", "mousePressed");
      await waitUntil(
        async () => (await centerName(frame)) === HUB,
        `マウスの戻るボタンを押した時点で「${HUB}」の図へ戻る`,
        10_000
      );
      // 離しても、もう1つ戻らない（全体図へ行かない）。図が白くなっていない
      await sendMouseSide(session, frame, "back", "mouseReleased");
      await holdsFor(
        async () => (await centerName(frame)) === HUB,
        "離したときにも動かず、1回の押下で1つだけ戻る",
        1_500
      );
      expect(await frame.locator(".g-card").count(), "図の札が消えています").toBeGreaterThan(0);

      await sendMouseSide(session, frame, "forward", "mousePressed");
      await waitUntil(
        async () => (await centerName(frame)) === PARTNERS[0],
        `マウスの進むボタンを押した時点で「${PARTNERS[0]}」の図へ進む`,
        10_000
      );
      await sendMouseSide(session, frame, "forward", "mouseReleased");
      await holdsFor(
        async () => (await centerName(frame)) === PARTNERS[0],
        "離したときにも動かず、1回の押下で1つだけ進む",
        1_500
      );
      expect(await frame.locator(".g-card").count(), "図の札が消えています").toBeGreaterThan(0);
    },
    { keybindings: [{ key: OPEN_GRAPH_KEY, command: "novelai.openRelationGraph" }] }
  );
});

/*
  右の一覧の上でも同じ（実機確認リスト 249 行。2026-10-04 の作者の確認は図の上だけだった。
  2026-10-15 の仕分け〔docs/measurements/2026-10-15-field-triage-hands.md〕で移した）。
  受け口は相関図のパネルの document 全体（捕獲の段）なので、一覧の上でも同じに届くはず——
  それを、一覧の上で押して確かめる。届くのは CDP の押下（ワークベンチ → WebView の iframe）で、
  作者のマウスのソフトや OS の割り当ては通らない（そこは図の上の件と同じ）。
*/
test("相関図の右の一覧の上でマウスの戻るボタンを押しても、図の上と同じく前の中心へ戻り、進むボタンで進み、一覧の行を押したことにはならない", async () => {
  await withVsCode(
    "相関図の一覧の上でマウスの戻る",
    [{ name: "001_はじまり.txt", text: "アブスはイントと同席した。\n" }],
    async (session) => {
      await writeCast(session, cast());
      const frame = await openGraph(session);
      await openSides(frame);

      // 全体図 → アブス → イント（履歴が2段になる）
      await clickPerson(frame, HUB);
      await waitUntil(async () => (await centerName(frame)) === HUB, `「${HUB}」が中心になる`, 15_000);
      await clickPerson(frame, PARTNERS[0]);
      await waitUntil(async () => (await centerName(frame)) === PARTNERS[0], `「${PARTNERS[0]}」が中心になる`, 15_000);
      await waitUntil(async () => !(await frame.locator("#back").isDisabled()), "［戻る］が押せるようになる", 5_000);
      // 右の一覧に中身が出ている（空の欄の上で押したのでは、一覧の上で押したことにならない）
      await waitUntil(
        async () => (await frame.evaluate(() => (document.querySelector("#side") as HTMLElement | null)?.innerText ?? "")).trim().length > 0,
        "右の一覧に中身が出る",
        10_000
      );
      const sideBox = await frame.locator("#side").boundingBox();
      expect(sideBox !== null && sideBox.width > 40 && sideBox.height > 60, `右の一覧の大きさ：${JSON.stringify(sideBox)}`).toBe(true);

      await sendMouseSide(session, frame, "back", "mousePressed", "#side");
      await waitUntil(
        async () => (await centerName(frame)) === HUB,
        `右の一覧の上でマウスの戻るボタンを押した時点で「${HUB}」の図へ戻る`,
        10_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（いまの中心：${await centerName(frame)}）`);
      });
      await sendMouseSide(session, frame, "back", "mouseReleased", "#side");
      await holdsFor(
        async () => (await centerName(frame)) === HUB,
        "離したときにも動かず、1回の押下で1つだけ戻る（一覧の行の人物へも移らない）",
        1_500
      );
      expect(await frame.locator(".g-card").count(), "図の札が消えています").toBeGreaterThan(0);

      await sendMouseSide(session, frame, "forward", "mousePressed", "#side");
      await waitUntil(
        async () => (await centerName(frame)) === PARTNERS[0],
        `右の一覧の上でマウスの進むボタンを押した時点で「${PARTNERS[0]}」の図へ進む`,
        10_000
      );
      await sendMouseSide(session, frame, "forward", "mouseReleased", "#side");
      await holdsFor(
        async () => (await centerName(frame)) === PARTNERS[0],
        "離したときにも動かず、1回の押下で1つだけ進む",
        1_500
      );
      expect(await frame.locator(".g-card").count(), "図の札が消えています").toBeGreaterThan(0);
    },
    { keybindings: [{ key: OPEN_GRAPH_KEY, command: "novelai.openRelationGraph" }] }
  );
});

test("パネルの幅を狭くすると図の代わりに相手を回す一覧が出て、広げると図に戻る", async () => {
  await withVsCode(
    "相関図の狭い幅",
    [{ name: "001_はじまり.txt", text: "アブスはイントと同席した。\n" }],
    async (session) => {
      await writeCast(session, cast());
      const frame = await openGraph(session);
      const canvas = frame.locator("#canvas");
      const wheel = frame.locator("#wheel");
      expect(await canvas.isVisible()).toBe(true);
      expect(await wheel.isVisible()).toBe(false);
      await openSides(frame);

      await resizeWindows(session.app, { width: 520, height: 800 });
      await waitUntil(async () => (await wheel.isVisible()) && !(await canvas.isVisible()), "狭くすると一覧に替わる", 15_000);
      // 開いていた絞り込みは自動で閉じる（D0402）。開けたままだと、一覧が1人目の途中で切れた
      expect(await frame.locator("#filters").isVisible(), "狭くしても絞り込みが開いたままです").toBe(false);
      const listed = (await wheel.innerText()) ?? "";
      expect([HUB, ...PARTNERS].some((name) => listed.includes(name)), `一覧に人の名前がありません：${listed}`).toBe(true);

      await resizeWindows(session.app, { width: 1400, height: 900 });
      await waitUntil(async () => (await canvas.isVisible()) && !(await wheel.isVisible()), "広げると図に戻る", 15_000);
      expect(await frame.locator(".g-card").count()).toBeGreaterThanOrEqual(PARTNERS.length);
    },
    { keybindings: [{ key: OPEN_GRAPH_KEY, command: "novelai.openRelationGraph" }] }
  );
});
