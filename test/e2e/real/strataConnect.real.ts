/**
 * 本物の Strata（手元の推論エンジン）へ統合をつなぐ画面の自動テスト（設計書6.123）。
 * 2026-12-18 作者の頼み「strataと統合を接続する実機確認もやっておいてください」。
 *
 * 6.123 は「口の細部は決め打ちしない」「本物の Strata には繋いでいない」と書いていた。
 * ここで、本物の口に対して次の3つを確かめる：
 *  1. つながる・モデルが選べる：「AI設定」で「Strata（ローカル）」を選ぶと、モデルの一覧に
 *     `qwen4-35b-a3b-compact` が出て、選べて、生成の試しが通り、「AI接続確認」が通る。
 *     一覧の説明と接続確認の知らせに、Strata が教えた文脈長（131072）が出る
 *  2. 考える部分を切って答えが返る：見本の話（誤字を2つ仕込んだもの）で誤字脱字検知を走らせ、
 *     指摘が `.aiwriter/findings.jsonl` に入り（ファイル）、校正・メモパネルに並ぶ（画面）。
 *     Strata へ送った頼みの本文（任意の指定が付いたか・断られて外して出し直したか）は、
 *     Strata の前に立てた中継で控える（中身は書き換えずそのまま渡す）。
 *     作品のログ（`.aiwriter/logs/actions.log`）の「外して再試行」の行も読む
 *  3. 止めたときの案内：宛先を誰も待たない港にして同じ操作をすると、
 *     「Strata が動いていません（宛先）」の知らせが出る。知らせの文を控える
 *
 * 件にしないもの：Ollama と取り合う案内（時間切れ・5xx のときだけ出る）。本物で起こすのが難しい。
 *
 * ## なぜ `test:e2e` の全件に入れないか
 * 本物の Strata（作者の PC で起動中）が要る。名前を `*.real.ts` にして、専用の設定
 * `vitest.real.config.mts`（`npm run test:e2e:real`）からだけ流す。環境変数
 * `NOVELAI_REAL_STRATA` が無いときは飛ばす（落とさない）。AI はローカルの Strata だけ（課金なし）。
 *
 * ## 流し方（Strata を起動しておく。港はアプリを起こし直すと変わるので宛先は環境変数で渡す）
 * ```powershell
 * $env:ELECTRON_RUN_AS_NODE = $null
 * $env:NOVELAI_REAL_STRATA = "http://127.0.0.1:47831/v1"
 * $env:NOVELAI_REAL_OUT = "$HOME\novelai-real-out"
 * npm run test:e2e:real
 * ```
 * 任意：`NOVELAI_REAL_STRATA_MODEL`（既定 `qwen4-35b-a3b-compact`）、
 * `NOVELAI_REAL_STRATA_DEAD`（止めた件の宛先。既定 `http://127.0.0.1:47899/v1`。誰も待っていない港にすること）。
 * `--testNamePattern "Strata"` で、この件だけ流せる。
 *
 * 本文は、このファイルの中で作った見本の話（作者の作品・確認用コピーは読まない）。
 * 結果の控えは `NOVELAI_REAL_OUT` の版と日付のフォルダーへ `strata結果.json`・`strata止めたとき.json` と
 * `strata_actions.log`（作品の動作の記録の写し）で残す。
 */
import { readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect, test } from "vitest";
import { WRITER_WELCOME_KEY } from "../../../src/core/writerProfileStore";
import { fakeOllamaLaunch, passLocalAiGate, startFakeOllama } from "../support/fakeOllama";
import { CHECK_TYPOS_PRESS } from "../support/keys";
import { memoPanelFrame, openEpisode, placeCaretAfter } from "../support/manuscriptFrame";
import { describeNotices, recordedNotices, waitForNotice } from "../support/noticeRecord";
import { runCommand, waitForQuickInput } from "../support/quickInput";
import { readJsonLines } from "../support/sampleFinding";
import { withVsCode, type E2ESession } from "../support/vscodeApp";
import { waitUntil } from "../support/wait";
import {
  activateTab,
  clearNotifications,
  dialogText,
  notificationTexts,
  pressDialogButton,
  pickQuickPickRow,
  quickPickRows,
  quickPickTitle,
  statusBarTexts,
  type QuickPickRow,
} from "../support/workbenchDom";
import { noteListening, outDir } from "./realSupport";

/** 門：Strata の宛先（`…/v1`）。無ければ飛ばす（realSupport の GATE_* と同じ作り） */
const STRATA = process.env.NOVELAI_REAL_STRATA?.trim().replace(/\/+$/, "");
const GATE_STRATA = STRATA !== undefined && STRATA !== "";
const MODEL = process.env.NOVELAI_REAL_STRATA_MODEL?.trim() || "qwen4-35b-a3b-compact";
/** 止めた件の宛先。誰も待たない港（Strata の港と重ならないこと） */
const DEAD_STRATA = process.env.NOVELAI_REAL_STRATA_DEAD?.trim() || "http://127.0.0.1:47899/v1";
/** 手元の Ollama を「決まっている」と数えさせず、作者の Ollama にも触れない（discard の港） */
const DEAD_OLLAMA = "http://127.0.0.1:9";

const EPISODE = "001_はじまり.txt";
/** 誤字を2つ仕込んだ見本（作り物）。「静かたった」「電者」 */
const TEXT = "　朝の駅は静かたった。\n　改札を抜けて、白い息を吐いた。\n　彼女は電者に乗り込んだ。\n";
const TYPO_A = "静かたった";
const TYPO_B = "電者";

const PROVIDER_TITLE = "使用するAIを選んでください（1つで構いません）";
const PROVIDER_ROW = "Strata（ローカル）";
const MODEL_TITLE = "使用するモデルを選んでください";
const TYPO_START = "誤字脱字検知を開始:";
const TYPO_END = "誤字脱字検知を終了:";
const NOT_RUNNING = "Strata が動いていません";
/** 送る前の確かめ（aiReachability）で出る知らせ。誰もいない宛先では、送る前にこちらが出る（2026-12-18 本物で確かめた） */
const UNREACHABLE = "に使う AI（Strata（ローカル））に届きません";
const START_HERE = "START-HERE.bat";
/** 1.24.0 から：本物の Strata のアプリが起きていると、死んだ港を向いていても起動の記録から今の港を見つけて宛先を直す */
const REPAIRED = "ポート番号が変わっていたため";

/* ── Strata の前の中継（頼みの本文と答えの形を控える。中身は書き換えない） ── */

interface ProxyEntry {
  method: string;
  path: string;
  start: number;
  ms?: number;
  status?: number;
  /** 頼みの本文のうち、任意の指定が付いているか（本文は長いので形だけ控える） */
  request?: {
    model?: unknown;
    keys: string[];
    chat_template_kwargs?: unknown;
    reasoning_effort?: unknown;
    temperature?: unknown;
    responseFormatType?: unknown;
    max_tokens?: unknown;
    messages: number;
  };
  /** 答えの形：考える部分（reasoning_content）が返ったか、答えの字数 */
  response?: { contentLength?: number; reasoningLength?: number; head?: string; finishReason?: unknown; error?: string };
  /** `/v1/models` の答えのうち、文脈長に関わる所 */
  models?: { id?: unknown; context_length?: unknown; n_ctx?: unknown; n_ctx_train?: unknown }[];
}

async function startStrataProxy(target: string): Promise<{ url: string; log: ProxyEntry[]; close: () => Promise<void> }> {
  const base = new URL(target);
  const log: ProxyEntry[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      // 製品は `<中継>/v1/…` を呼ぶ。本物の宛先の道の頭（`/v1`）へ付け替える
      const incoming = new URL(req.url ?? "/", "http://127.0.0.1");
      const relative = incoming.pathname.replace(/^\/v1(?=\/|$)/, "");
      const upstreamPath = `${base.pathname.replace(/\/+$/, "")}${relative}${incoming.search}`;
      const entry: ProxyEntry = { method: req.method ?? "GET", path: incoming.pathname, start: Date.now() };
      if (req.method === "POST" && body.length > 0) {
        try {
          const parsed = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
          const responseFormat = parsed.response_format as { type?: unknown } | undefined;
          entry.request = {
            model: parsed.model,
            keys: Object.keys(parsed),
            chat_template_kwargs: parsed.chat_template_kwargs,
            reasoning_effort: parsed.reasoning_effort,
            temperature: parsed.temperature,
            responseFormatType: responseFormat?.type,
            max_tokens: parsed.max_tokens,
            messages: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
          };
        } catch {
          // 読めない本文は形を控えない
        }
      }
      log.push(entry);
      const upstream = http.request(
        { host: base.hostname, port: base.port, path: upstreamPath, method: req.method, headers: { ...req.headers, host: base.host } },
        (up) => {
          const parts: Buffer[] = [];
          up.on("data", (chunk: Buffer) => parts.push(chunk));
          up.on("end", () => {
            const out = Buffer.concat(parts);
            entry.ms = Date.now() - entry.start;
            entry.status = up.statusCode;
            try {
              const json = JSON.parse(out.toString("utf8")) as Record<string, unknown>;
              if (entry.path.endsWith("/models")) {
                const data = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown>>) : [];
                entry.models = data.map((item) => {
                  const meta = (item.meta ?? {}) as Record<string, unknown>;
                  return { id: item.id, context_length: item.context_length, n_ctx: meta.n_ctx, n_ctx_train: meta.n_ctx_train };
                });
              } else if (entry.path.endsWith("/chat/completions")) {
                const choice = (Array.isArray(json.choices) ? json.choices[0] : undefined) as
                  | { message?: Record<string, unknown>; finish_reason?: unknown }
                  | undefined;
                const content = typeof choice?.message?.content === "string" ? choice.message.content : "";
                const reasoning = typeof choice?.message?.reasoning_content === "string" ? choice.message.reasoning_content : "";
                entry.response = {
                  contentLength: content.length,
                  reasoningLength: reasoning.length,
                  head: content.slice(0, 200),
                  finishReason: choice?.finish_reason,
                  ...(typeof json.error === "object" && json.error !== null ? { error: JSON.stringify(json.error).slice(0, 300) } : {}),
                };
              }
            } catch {
              entry.response = { error: out.toString("utf8").slice(0, 300) };
            }
            res.writeHead(up.statusCode ?? 502, up.headers);
            res.end(out);
          });
        }
      );
      upstream.on("error", (error) => {
        entry.ms = Date.now() - entry.start;
        entry.status = -1;
        res.writeHead(502);
        res.end(String(error));
      });
      upstream.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    log,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/* ── 画面と記録の読み取り ── */

async function actionLogLines(session: E2ESession): Promise<string[]> {
  const text = await readFile(path.join(session.workFolder, ".aiwriter", "logs", "actions.log"), "utf8").catch(() => "");
  return text.replace(/\r\n/g, "\n").split("\n");
}

/** 落ちたときに添える様子：選ぶ画面・知らせ・ステータスバー・操作ログの終わり・窓 */
async function describeState(session: E2ESession): Promise<string> {
  const { page } = session;
  const rows = await quickPickRows(page).catch(() => [] as QuickPickRow[]);
  const log = (await actionLogLines(session)).slice(-15).join("\n");
  return (
    `いまの画面：「${(await quickPickTitle(page)) ?? "なし"}」 行：${JSON.stringify(rows.map((row) => `${row.label}｜${row.description}`).slice(0, 8))}` +
    `\n出ている知らせ：${JSON.stringify(await notificationTexts(page))}` +
    `\nステータスバー：${JSON.stringify(await statusBarTexts(page))}` +
    `\n真ん中の窓：${JSON.stringify((await dialogText(page)) ?? null)}` +
    `\n操作ログの終わり：\n${log}`
  );
}

/** 待ちで落ちたら、その時の様子を添えて投げ直す。手元のAIの関所（GPU の確認）が出ていれば通す */
async function waitWithState(session: E2ESession, condition: () => Promise<boolean>, what: string, timeoutMs: number): Promise<void> {
  await waitUntil(
    async () => {
      await passLocalAiGate(session.page);
      return condition();
    },
    what,
    timeoutMs
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}\n${await describeState(session)}`);
  });
}

/** 誤字脱字検知を原稿の中から押し、量の確認があれば［実行］を押す。押したあと、ログに「開始」が出るまで待つ */
async function startTypoCheck(session: E2ESession): Promise<void> {
  const { page } = session;
  await clearNotifications(page);
  await activateTab(page, EPISODE).catch(() => undefined);
  const frame = await openEpisode(page, EPISODE, "改札を抜けて");
  await placeCaretAfter(frame, "静かたった。");
  await page.keyboard.press(CHECK_TYPOS_PRESS);
  await waitWithState(
    session,
    async () => {
      const title = (await quickPickTitle(page)) ?? "";
      const rows = await quickPickRows(page);
      const text = [title, ...rows.map((row) => row.label)].join("\n");
      return text.includes("チャンク中") && text.includes("件を処理します");
    },
    "誤字脱字の量の確認（チャンク中・件を処理します）が出る",
    60_000
  );
  const rows = await quickPickRows(page);
  expect(rows[0]?.label ?? "", "確認の先頭は［実行］（Enter でそのまま走る）").toContain("実行");
  await page.keyboard.press("Enter");
}

/** 手元のAIを選ぶ前提の起動（作風診断の声かけを済みにする。AI の選択と接続先は呼ぶ側が渡す） */
const welcomeDone = { [WRITER_WELCOME_KEY]: "done" };

/* ── 件 1 と 2 ── */

test.skipIf(!GATE_STRATA)(
  "Strata：AI設定でモデルが選べ・接続確認が通り、思考を切った誤字脱字検知の答えが返って、提案が並ぶ（本物の Strata）",
  async () => {
    const proxy = await startStrataProxy(STRATA!);
    const result: Record<string, unknown> = { endpoint: STRATA, model: MODEL, via: proxy.url };
    let actionLog: string[] = [];
    const startedAt = Date.now();
    try {
      await withVsCode(
        "本物のStrataにつなぐ",
        [{ name: EPISODE, text: TEXT }],
        async (session) => {
          const { page } = session;

          /* ── 1. AI設定で「Strata（ローカル）」を選ぶ → モデルの一覧に出る ── */
          await clearNotifications(page);
          await runCommand(page, "AI設定");
          await waitForQuickInput(page, PROVIDER_TITLE, 20_000);
          await waitWithState(
            session,
            async () => (await quickPickRows(page)).some((row) => row.label.includes(PROVIDER_ROW)),
            `AIの選ぶ画面に「${PROVIDER_ROW}」が並ぶ`,
            10_000
          );
          result.providerRows = (await quickPickRows(page)).map((row) => `${row.label}｜${row.description}`);
          await pickQuickPickRow(page, PROVIDER_ROW);

          let modelRows: QuickPickRow[] = [];
          await waitWithState(
            session,
            async () => {
              if (((await quickPickTitle(page)) ?? "") !== MODEL_TITLE) return false;
              modelRows = (await quickPickRows(page)).filter((row) => !row.label.includes("取りやめる") && !row.label.includes("一覧に無い"));
              return modelRows.length > 0;
            },
            `接続の確かめが通って「${MODEL_TITLE}」の画面にモデルが並ぶ`,
            90_000
          );
          result.modelRows = modelRows.map((row) => `${row.label}｜${row.description}`);
          const modelRow = modelRows.find((row) => row.label === MODEL);
          await pickQuickPickRow(page, MODEL);

          // 生成の試しが通り、設定が保存される（大きなモデルなので長く待つ）
          const doneText = `${PROVIDER_ROW} / ${MODEL} を設定しました。`;
          const setupAt = Date.now();
          await waitWithState(
            session,
            async () =>
              (await notificationTexts(page)).some((text) => text.includes(doneText)) ||
              (await statusBarTexts(page)).some((text) => text.includes(doneText)),
            `「${doneText}」が出る`,
            300_000
          );
          result.setupSeconds = Math.round((Date.now() - setupAt) / 1000);

          /* ── 1の続き. AI接続確認 ── */
          await clearNotifications(page);
          const connectStarted = Date.now();
          await runCommand(page, "AI接続確認");
          const pollGate = setInterval(() => void passLocalAiGate(page).catch(() => undefined), 500);
          let toast = "";
          try {
            toast = await waitForNotice(session, (message) => message.includes("Strata") && message.includes("接続しました"), "「Strata…接続しました」の知らせが出る", {
              since: connectStarted,
              timeoutMs: 300_000,
            });
          } catch (error) {
            throw new Error(`${String(error)}\n${await describeState(session)}`);
          } finally {
            clearInterval(pollGate);
          }
          result.connectToast = toast;
          result.contextRead = {
            inModelRow: modelRow?.description ?? null,
            inToast: toast,
            // 一覧の説明は「文脈 128k」、接続確認の知らせは「文脈 131072」の形（LM Studio の欄の見本と同じ）
            found: toast.includes("131072") || /131072|128k/.test(modelRow?.description ?? ""),
          };

          /* ── 2. 原稿で誤字脱字検知 → 量の確認を［実行］ → 答えが返って指摘が並ぶ ── */
          const detectStarted = Date.now();
          await startTypoCheck(session);
          const pollGate2 = setInterval(() => void passLocalAiGate(page).catch(() => undefined), 500);
          try {
            await waitWithState(
              session,
              async () => {
                const lines = await actionLogLines(session);
                return lines.some((line) => line.includes(TYPO_START)) && lines.some((line) => line.includes(TYPO_END));
              },
              "操作ログに「誤字脱字検知を開始」と「誤字脱字検知を終了」が書かれる",
              15 * 60_000
            );
          } finally {
            clearInterval(pollGate2);
          }
          result.detectSeconds = Math.round((Date.now() - detectStarted) / 1000);

          // ファイル → 画面の順
          const findingsFile = path.join(session.workFolder, ".aiwriter", "findings.jsonl");
          const findings = (await readJsonLines(findingsFile)).filter((row) => row.kind === "finding");
          result.findings = findings.map((row) => ({
            original: row.original,
            suggestion: row.suggestion,
            category: row.category,
            message: row.message,
          }));
          result.foundBothTypos =
            findings.some((row) => String(row.original).includes(TYPO_A) || String(row.target ?? "").includes(TYPO_A)) &&
            findings.some((row) => String(row.original).includes(TYPO_B) || String(row.target ?? "").includes(TYPO_B));

          let panelText = "";
          await waitUntil(
            async () => {
              const panel = await memoPanelFrame(page);
              panelText = panel ? await panel.evaluate(() => document.body?.innerText ?? "").catch(() => "") : "";
              return findings.length === 0 || panelText.includes(String((findings[0] as { original?: unknown }).original ?? ""));
            },
            "校正・メモパネルに最初の指摘の原文が並ぶ",
            20_000
          ).catch(() => undefined);
          result.memoPanelHead = panelText.replace(/\s+/g, " ").slice(0, 400);

          actionLog = await actionLogLines(session);
          result.notices = (await recordedNotices(session)).filter((entry) => Date.parse(entry.at) >= startedAt - 1_000).map((entry) => entry.message.replace(/\s+/g, " ").slice(0, 300));
        },
        {
          settings: {
            "novelai.strata.endpoint": proxy.url,
            // 大きなモデル。既定の300秒より長く待つ
            "novelai.strata.timeoutSeconds": 900,
            "novelai.ollama.endpoint": DEAD_OLLAMA,
          },
          globalState: { ...welcomeDone },
        }
      );
    } finally {
      const dir = await outDir();
      const chats = proxy.log.filter((entry) => entry.path.endsWith("/chat/completions"));
      result.proxyRequests = proxy.log.map((entry) => ({ method: entry.method, path: entry.path, status: entry.status, ms: entry.ms }));
      result.chatRequests = chats;
      result.modelsAnswer = proxy.log.find((entry) => entry.path.endsWith("/models"))?.models ?? null;
      // 作品のログのうち、Strata・誤字脱字・外して再試行に関わる行だけを読みやすく抜き出す
      result.logExcerpt = actionLog.filter((line) => /Strata|外して再試行|誤字脱字検知|文脈|AI接続/.test(line));
      result.retryLines = actionLog.filter((line) => line.includes("外して再試行"));
      await writeFile(path.join(dir, "strata結果.json"), JSON.stringify(result, null, 2), "utf8");
      await writeFile(path.join(dir, "strata_actions.log"), actionLog.join("\n"), "utf8");
      await noteListening("strata結果.json", "本物の Strata に繋ぐ", "モデルの一覧・接続確認の知らせ・指摘・Strata へ送った頼みの形・「外して再試行」の行を読む");
      await proxy.close();
    }

    // 記録を残したあとで確かめる（落ちても記録は残る）
    const modelsSeen = (result.modelRows as string[] | undefined) ?? [];
    expect(modelsSeen.some((row) => row.startsWith(MODEL)), `モデルの一覧に ${MODEL} が出ていない：${JSON.stringify(modelsSeen)}`).toBe(true);
    expect((result.contextRead as { found?: boolean } | undefined)?.found, `Strata が教えた文脈長（131072）が一覧にも接続確認にも出ていない：${JSON.stringify(result.contextRead)}`).toBe(true);
    const chats = proxy.log.filter((entry) => entry.path.endsWith("/chat/completions"));
    const answered = chats.filter((entry) => entry.status === 200);
    expect(answered.length, `検知の頼みで 200 が返っていない：${JSON.stringify(chats.map((entry) => ({ status: entry.status, response: entry.response })))}`).toBeGreaterThan(0);
    const findings = (result.findings as unknown[] | undefined) ?? [];
    expect(findings.length, `指摘が1件も入っていない（誤字を2つ仕込んだ話）：${JSON.stringify(result.logExcerpt)}`).toBeGreaterThan(0);
  },
  30 * 60_000
);

/* ── 件 3：止めたときの案内 ── */

test.skipIf(!GATE_STRATA)(
  "Strata：宛先に誰もいないと、誤字脱字検知で「届きません」か「Strata が動いていません」の知らせが出る",
  async () => {
    const result: Record<string, unknown> = { endpoint: DEAD_STRATA };
    const startedAt = Date.now();
    let actionLog: string[] = [];
    try {
      await withVsCode(
        "止まったStrataに向ける",
        [{ name: EPISODE, text: TEXT }],
        async (session) => {
          // 作風診断の声かけと AI の選択（globalState。モデル一覧を引く通信が要らない形）
          const pressedAt = Date.now();
          await clearNotifications(session.page);
          await activateTab(session.page, EPISODE).catch(() => undefined);
          const frame = await openEpisode(session.page, EPISODE, "改札を抜けて");
          await placeCaretAfter(frame, "静かたった。");
          await session.page.keyboard.press(CHECK_TYPOS_PRESS);
          // 量の確認が出れば［実行］。確認より先に断りが出る作りなら、そのまま知らせを待つ
          await waitUntil(
            async () => {
              await passLocalAiGate(session.page);
              const title = (await quickPickTitle(session.page)) ?? "";
              const rows = await quickPickRows(session.page);
              const confirm = [title, ...rows.map((row) => row.label)].join("\n").includes("件を処理します");
              if (confirm) {
                result.confirmShown = true;
                await session.page.keyboard.press("Enter");
                return true;
              }
              return (await recordedNotices(session)).some((entry) => Date.parse(entry.at) >= pressedAt - 1_000 && entry.message.includes("Strata"));
            },
            "量の確認が出る（または Strata の知らせが先に出る）",
            60_000
          ).catch(async (error: unknown) => {
            throw new Error(`${String(error)}\n${await describeState(session)}`);
          });
          let notice = "";
          try {
            notice = await waitForNotice(session, (message) => message.includes(NOT_RUNNING) || message.includes(UNREACHABLE) || message.includes(REPAIRED), `「${NOT_RUNNING}」か「…${UNREACHABLE}」か「${REPAIRED}」の知らせが出る`, {
              since: pressedAt,
              timeoutMs: 120_000,
            });
          } catch (error) {
            result.allNotices = await describeNotices(session, pressedAt);
            throw new Error(`${String(error)}\n${await describeState(session)}`);
          }
          result.noticeText = notice;
          result.mentionsStartHere = notice.includes(START_HERE);
          result.allNotices = await describeNotices(session, pressedAt);
          actionLog = await actionLogLines(session);
        },
        {
          settings: {
            "novelai.strata.endpoint": DEAD_STRATA,
            "novelai.ollama.endpoint": DEAD_OLLAMA,
          },
          globalState: { ...welcomeDone, "novelai.ai.provider": "strata", "novelai.ai.model": MODEL },
        }
      );
    } finally {
      const dir = await outDir();
      result.elapsedSeconds = Math.round((Date.now() - startedAt) / 1000);
      result.logExcerpt = actionLog.filter((line) => /Strata|誤字脱字検知|失敗|動いていません/.test(line));
      // 作者はアプリ版の Strata を使っていて START-HERE.bat は無い。知らせの案内との食い違いを控える
      result.memo = "1.24.0 から、アプリが起きていれば宛先を直す（知らせ「ポート番号が変わっていたため…」）。止まっていればアプリを起動する案内（START-HERE.bat は案内しない）";
      result.repaired = String(result.noticeText ?? "").includes(REPAIRED);
      await writeFile(path.join(dir, "strata止めたとき.json"), JSON.stringify(result, null, 2), "utf8");
      await noteListening("strata止めたとき.json", "本物の Strata に繋ぐ", "止めたときの知らせの文（START-HERE.bat の案内がアプリ版と食い違わないか）");
    }
    // 送る前の確かめの知らせ（「届きません」）は宛先を添えない作り。宛先は「動いていません」のほうだけで見る
    if (String(result.noticeText ?? "").includes(NOT_RUNNING)) {
      expect(String(result.noticeText ?? ""), "知らせに宛先が添えられていない").toContain("127.0.0.1:47899");
    }
  },
  10 * 60_000
);

/* ── 件 4：Strata を載せたまま Ollama を使う（1.23.1、設計書6.76.2 の11番。2026-12-18 作者の指示「ollamaとstrataが同時に使われないよう札の管理を拡大させてください」） ── */

test.skipIf(!GATE_STRATA)(
  "Strata：Strata がモデルを載せたまま Ollama で誤字脱字検知を始めると、関所が「Strata がモデル…を載せています」と訊き、［やめる］で止まる",
  async () => {
    const result: Record<string, unknown> = { strata: STRATA };
    // Ollama は偽物（本物の Ollama へは送らない）。関所が見るのは本物の Strata の /v1/models
    const fake = await startFakeOllama(() => JSON.stringify({ findings: [] }));
    const startedAt = Date.now();
    try {
      await withVsCode(
        "Strataを載せたままOllama",
        [{ name: EPISODE, text: TEXT }],
        async (session) => {
          const pressedAt = Date.now();
          await clearNotifications(session.page);
          await activateTab(session.page, EPISODE).catch(() => undefined);
          const frame = await openEpisode(session.page, EPISODE, "改札を抜けて");
          await placeCaretAfter(frame, "静かたった。");
          await session.page.keyboard.press(CHECK_TYPOS_PRESS);
          let gateText = "";
          await waitUntil(
            async () => {
              const text = await dialogText(session.page);
              if (text !== undefined && text.includes("手元のAIへ送信する前に確認してください")) {
                gateText = text;
                return true;
              }
              const title = (await quickPickTitle(session.page)) ?? "";
              const rows = await quickPickRows(session.page);
              if ([title, ...rows.map((row) => row.label)].join("\n").includes("件を処理します")) {
                result.confirmShown = true;
                await session.page.keyboard.press("Enter");
              }
              return false;
            },
            "関所の窓（手元のAIへ送信する前に確認してください）が出る",
            120_000
          ).catch(async (error: unknown) => {
            result.allNotices = await describeNotices(session, pressedAt);
            throw new Error(`${String(error)}\n${await describeState(session)}`);
          });
          result.gateText = gateText;
          await pressDialogButton(session.page, "やめる");
          await session.page.waitForTimeout(3_000);
          result.allNotices = await describeNotices(session, pressedAt);
          // 偽の Ollama の requests は /api/chat の頼みだけを数える
          result.fakeChatRequests = fake.requests.length;
          result.actionLog = (await actionLogLines(session)).filter((line) => /相手|もう一方|Strata|誤字脱字検知/.test(line));
        },
        fakeOllamaLaunch(fake, {
          settings: { "novelai.strata.endpoint": STRATA ?? "" },
          globalState: { ...welcomeDone },
        })
      );
    } finally {
      await fake.close();
      const dir = await outDir();
      result.elapsedSeconds = Math.round((Date.now() - startedAt) / 1000);
      await writeFile(path.join(dir, "strataとOllamaの取り合い.json"), JSON.stringify(result, null, 2), "utf8");
    }
    expect(String(result.gateText ?? ""), "関所の窓に Strata が載せている旨が無い").toContain("Strata がモデル");
    expect(String(result.gateText ?? ""), "関所の窓に読み込み解除の案内が無い").toContain("読み込み解除");
    // ［やめる］のあと、偽の Ollama へ生成は頼まれていない
    expect(result.fakeChatRequests, "［やめる］のあとに Ollama へ送った").toBe(0);
  },
  10 * 60_000
);
