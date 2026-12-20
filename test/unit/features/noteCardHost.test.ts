import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { NoteCardHost } from "../../../src/features/noteCardHost";
import { NOTE_CARD_WAIT_MS } from "../../../src/core/noteCardPace";

/**
 * 原稿（note）の画面1枚ぶんのカードの受け持ち（設計書6.69）。設定の既定・間合い・3本まで・送る絵を、
 * 製品と同じ部品（`noteCardFetch.ts` まで）をつないで見る。`fetch` だけが偽物で、外へは出ない。
 */

const originalGetConfiguration = vscode.workspace.getConfiguration;
let visited: string[];
/** 作者が書いた設定。undefined は書いていない（既定が効く） */
let setting: boolean | undefined;

beforeEach(() => {
  visited = [];
  setting = undefined;
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (input: string) => {
    visited.push(input);
    return input.endsWith(".png")
      ? new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } })
      : new Response(
          '<meta property="og:title" content="取れた題"><meta property="og:image" content="https://203.0.113.10/t.png">',
          { status: 200 }
        );
  });
  (vscode.workspace as { getConfiguration: unknown }).getConfiguration = () => ({
    get: <T>(key: string, defaultValue: T): T =>
      (key === "noteEditor.fetchCardInfo" && setting !== undefined ? setting : defaultValue) as T,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  (vscode.workspace as { getConfiguration: unknown }).getConfiguration = originalGetConfiguration;
});

// 番地で書くと名前を引かない（試験で DNS を引かせない）。文書用の番地で、家の中ではない
const A = "https://203.0.113.10/a";
const B = "https://203.0.113.10/b";

function bench(text: string) {
  const state = { text, visible: true, infos: 0 };
  const host = new NoteCardHost({
    text: () => state.text,
    markers: () => undefined,
    visible: () => state.visible,
    log: () => undefined,
    onInfo: () => state.infos++,
  });
  return { host, state };
}

/** 待っている約束を片づける（時計は進めない） */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe("設定", () => {
  it("package.json の既定は入。設定を書いていない人の画面で、題名と絵を取りに行く", async () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, "../../../package.json"), "utf8"));
    expect(manifest.contributes.configuration).toBeDefined();
    const sections = [manifest.contributes.configuration].flat() as Array<{ properties: Record<string, { default: unknown }> }>;
    const found = sections.flatMap((section) => Object.entries(section.properties)).find(([key]) => key === "novelai.noteEditor.fetchCardInfo");
    expect(found?.[1].default).toBe(true);

    const { host, state } = bench(`前\n${A}`);
    host.look();
    await settle();
    expect(visited).toEqual([A, "https://203.0.113.10/t.png"]);
    expect(state.infos).toBe(1);
    expect(host.known(A)?.title).toBe("取れた題");
  });

  it("切にした人の画面では、開いても打っても時間がたっても0回", async () => {
    setting = false;
    const { host, state } = bench(A);
    host.look();
    state.text = `${A}\n${B}`;
    host.look();
    await vi.advanceTimersByTimeAsync(60_000);
    host.look();
    await settle();
    expect(visited).toEqual([]);
  });

  it("開いているあいだに入にして look が来たら、そこから取りに行く", async () => {
    setting = false;
    const { host } = bench(A);
    host.look();
    setting = true;
    host.look();
    await settle();
    expect(visited[0]).toBe(A);
  });
});

describe("回数と間合い", () => {
  it("打っている途中は0回。止まって2秒で、打ち終えた URL だけ1回", async () => {
    const { host, state } = bench("");
    host.look();
    for (let length = "https://2".length; length <= A.length; length++) {
      state.text = A.slice(0, length);
      host.look();
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(visited).toEqual([]);
    await vi.advanceTimersByTimeAsync(NOTE_CARD_WAIT_MS);
    expect(visited.filter((url) => !url.endsWith(".png"))).toEqual([A]);
    for (let i = 0; i < 5; i++) {
      host.look();
      await vi.advanceTimersByTimeAsync(NOTE_CARD_WAIT_MS);
    }
    expect(visited.filter((url) => !url.endsWith(".png"))).toEqual([A]);
  });

  it("見えていない画面では始めない。閉じたあとも始めない", async () => {
    const { host, state } = bench(A);
    state.visible = false;
    host.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(visited).toEqual([]);
    state.visible = true;
    host.dispose();
    host.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(visited).toEqual([]);
  });

  it("カードでない URL（コード・メモ・引用・続きの行）は問い合わせない", async () => {
    const { host } = bench(`\`\`\`\n${A}\n\`\`\`\n// ${A}\n> ${A}\n- 項目\n  ${A}\n前 ${A}`);
    host.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(visited).toEqual([]);
  });
});

describe("書く面へ送るもの", () => {
  it("取れるまでは URL の形の字。取れたら題名と絵。絵を送るのは1回だけで、読み込み直したらもう一度", async () => {
    const { host, state } = bench("https://x.com/someone/status/1");
    expect(host.message(state.text)).toEqual({
      noteCards: { "https://x.com/someone/status/1": { kind: "x", site: "@someone ・ x.com", title: "X の投稿" } },
    });
    state.text = `${A}\n${A}`;
    host.look();
    await vi.advanceTimersByTimeAsync(NOTE_CARD_WAIT_MS);
    const face = { kind: "other", site: "203.0.113.10", title: "取れた題" };
    const full = { noteCards: { [A]: face }, noteCardImages: { [A]: "data:image/png;base64,AQID" } };
    expect(host.message(state.text)).toEqual(full);
    expect(host.message(state.text)).toEqual({ noteCards: { [A]: face } });
    host.forgetSent();
    expect(host.message(state.text)).toEqual(full);
  });
});
