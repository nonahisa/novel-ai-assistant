// 矛盾検知を「仕込み有り／仕込み無し」の対で測る（設計書6.88.7）。
//
//   node scripts/measureContradictionPairs.mjs <contradiction|factContradiction> --model <モデル>
//        [--types 知識,忘却] [--limit N] [--categories light|all] [--num-ctx 16384]
//        [--endpoint URL] [--records <途中の記録の置き場>] [--resume] [--out docs/measurements]
//
//   node scripts/measureContradictionPairs.mjs topics --model <モデル> [--types 知識]
//        「知識」の抽出だけを見る。台詞の事実に topic が付くかを数える（矛盾は見ない）
//
// **1つずつの測定は `measure.mjs` にそのまま任せる**（製品と同じ道・同じ検算・
// 同じ頼み方の決め方）。ここがするのは、対の片側を作品として書き出すこと、
// 順に回すこと、`scoreContradictionPairs` へ渡すことだけ。
//
// **`num_ctx` は全部の対で同じ値にする。** 対ごとに変えると、そのたびに Ollama が
// モデルを読み込み直す。台の話はどれも短いので 16384 で足りる。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { lockOwner, lockPath, releaseLock } from "./devSearch/lib.mjs";
import {
  PAIR_SIDES,
  loadContradictionPairs,
  targetsOfSide,
  writePairWork,
} from "./contradictionPairs.mjs";
import { REPO_ROOT, connect } from "./mcpClient.mjs";
import {
  CONTRADICTION_FEATURES,
  GENERATE_TOOL,
  PROMPT_TOOL,
  VALIDATE_TOOL,
  formatPairLines,
  measurementFileName,
  pickFreeName,
  resultsOfResponse,
  safeForFileName,
  scoreContradictionPairs,
  topicCountsOf,
} from "./measureScoring.mjs";

const DEFAULT_ENDPOINT = "http://localhost:11434";
const TOPICS = "topics";

/** Ctrl+C が押されたか。**その場で落とさず**、対の切れ目で止めてロックを返す */
let interrupted = false;

function parseArgs(argv) {
  const mode = argv[0];
  if (mode !== TOPICS && !CONTRADICTION_FEATURES.includes(mode)) {
    throw new Error(
      `最初に ${[...CONTRADICTION_FEATURES, TOPICS].join("・")} のどれかを指定してください。`
    );
  }
  const options = {
    mode,
    model: null,
    types: mode === TOPICS ? ["知識"] : null,
    limit: null,
    // 省いたら製品がモデルの大きさから決める観点のまま（`measure.mjs`）
    categories: null,
    numCtx: 16384,
    endpoint: DEFAULT_ENDPOINT,
    records: null,
    resume: false,
    out: path.join(REPO_ROOT, "docs", "measurements"),
  };
  for (let at = 1; at < argv.length; at += 1) {
    const flag = argv[at];
    if (flag === "--resume") {
      options.resume = true;
      continue;
    }
    const value = argv[(at += 1)];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${flag} には値が要ります。`);
    }
    if (flag === "--model") options.model = value;
    else if (flag === "--types") options.types = value.split(",");
    else if (flag === "--limit") options.limit = positiveInteger(flag, value);
    else if (flag === "--categories") options.categories = value;
    else if (flag === "--num-ctx") options.numCtx = positiveInteger(flag, value);
    else if (flag === "--endpoint") options.endpoint = value;
    else if (flag === "--records") options.records = path.resolve(value);
    else if (flag === "--out") options.out = path.resolve(value);
    else throw new Error(`知らない指定です: ${flag}`);
  }
  if (!options.model) throw new Error("--model を指定してください。");
  options.records ??= path.join(
    os.tmpdir(),
    `novelai-pairs-${mode}-${safeForFileName(options.model)}`
  );
  return options;
}

function positiveInteger(flag, value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`${flag} は1以上の整数です。`);
  }
  return number;
}

/** 測る対を選ぶ。`--limit` は**型ごと**の件数（ふるいにかけるときのため） */
function selectPairs(options) {
  const all = loadContradictionPairs();
  const known = new Set(all.map((pair) => pair.type));
  for (const type of options.types ?? []) {
    if (!known.has(type)) {
      throw new Error(`知らない型です: ${type}（${[...known].join("・")}）`);
    }
  }
  const taken = new Map();
  return all.filter((pair) => {
    if (options.types && !options.types.includes(pair.type)) return false;
    const count = taken.get(pair.type) ?? 0;
    if (options.limit !== null && count >= options.limit) return false;
    taken.set(pair.type, count + 1);
    return true;
  });
}

/* ── 手元のAIの共通のロック（スキル ai-bench） ─────────────── */

/**
 * ロックを取る。**使用中なら待たずに止め、古くても勝手に外さない**——Strata のように、
 * 何時間も持ち続けてよい持ち主がいる。順番を決めるのは人の側。
 */
function takeLock(options) {
  const dir = lockPath();
  try {
    fs.mkdirSync(dir);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(
      `手元のAIは使用中です（${lockOwner(dir)}）。空いてから、もう一度走らせてください: ${dir}`
    );
  }
  fs.writeFileSync(
    path.join(dir, "owner.txt"),
    `矛盾検知の対の測定\nmodel ${options.model}\n${new Date().toISOString()}\n`,
    "utf8"
  );
  return dir;
}

/** まだ使っていることを示す（90分より古いロックは、放置とみなして外される） */
function touchLock(dir) {
  const now = new Date();
  fs.utimesSync(dir, now, now);
}

/** モデルを下ろしてからロックを返す。下ろせなくても、測った結果は捨てない */
async function unloadModel(options) {
  try {
    await fetch(new URL("/api/generate", options.endpoint), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: options.model, keep_alive: 0 }),
    });
  } catch (error) {
    console.warn(`※ モデルを下ろせませんでした: ${error.message}`);
  }
}

/* ── 対の片側を1つ測る ───────────────────────────────── */

/** その置き場にある、いちばん新しい記録。無ければ null */
function readRecord(dir) {
  if (!fs.existsSync(dir)) return null;
  const names = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ name, at: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((left, right) => right.at - left.at);
  if (names.length === 0) return null;
  return JSON.parse(fs.readFileSync(path.join(dir, names[0].name), "utf8"));
}

/**
 * `measure.mjs` の記録を、採点が読む `{ results, failures }` にほぐす。
 *
 * **材料が無くて飛ばされた話・読めなかった話も失敗に数える。** 送っていないものを
 * 「指摘0件」と数えると、誤検知0の良い成績に見える。
 */
function sideOfRecord(record) {
  const run = record?.runs?.[0];
  if (!run) return { results: [], failures: [{ reason: "記録がありません" }] };
  const results = [];
  const failures = [...(run.detail?.failures ?? [])];
  for (const { target, response, error } of run.raw ?? []) {
    if (error) continue; // `failures` に同じものが入っている
    results.push(...resultsOfResponse(response, target));
    for (const item of response?.skipped ?? []) failures.push(item);
    for (const item of response?.unreadableFiles ?? []) failures.push(item);
  }
  return {
    results,
    failures,
    elapsedMs: run.elapsedMs,
    // どの工程で消えたか（取り出した事実→候補→確かめ）。事実の照合だけが持つ
    stages: (run.raw ?? []).map((item) => item.response?.stages).find(Boolean) ?? null,
    promptVersion: record.promptVersion,
    verifyPromptVersion: record.verifyPromptVersion ?? null,
    options: record.options,
    bundle: record.bundle,
  };
}

function measureSide(pair, side, options, works) {
  const recordDir = path.join(options.records, pair.id, side);
  if (options.resume) {
    const existing = readRecord(recordDir);
    const before = existing && sideOfRecord(existing);
    // 失敗した分は測り直す（途中で止めた回・時間切れ）
    if (before && before.failures.length === 0) return before;
  }
  // 前の回の記録が残っていると、今回が落ちたときに古い答えを採点してしまう
  fs.rmSync(recordDir, { recursive: true, force: true });
  // フォルダー名に、仕込みの有無が読める字を入れない
  const work = path.join(works, `${pair.id}-${PAIR_SIDES.indexOf(side) + 1}`, "作品");
  writePairWork(pair, side, work);

  const args = [
    path.join(REPO_ROOT, "scripts", "measure.mjs"),
    options.mode,
    "--work", work,
    "--model", options.model,
    "--num-ctx", String(options.numCtx),
    "--endpoint", options.endpoint,
    "--out", recordDir,
  ];
  if (options.categories && options.mode === "contradiction") {
    args.push("--option", `categories=${options.categories}`);
  }
  const done = spawnSync(process.execPath, args, { encoding: "utf8" });
  if (done.status !== 0) {
    const reason = (done.stderr || done.stdout || "").trim().split("\n").at(-1);
    return { results: [], failures: [{ reason: reason || "measure.mjs が失敗しました" }] };
  }
  return sideOfRecord(readRecord(recordDir));
}

async function measurePairs(pairs, options, works, lock) {
  const entries = [];
  for (const [at, pair] of pairs.entries()) {
    if (interrupted) break;
    touchLock(lock);
    const entry = {
      id: pair.id,
      type: pair.type,
      trap: pair.trap ?? null,
      targets: Object.fromEntries(
        PAIR_SIDES.map((side) => [side, targetsOfSide(pair, side)])
      ),
    };
    for (const side of PAIR_SIDES) entry[side] = measureSide(pair, side, options, works);
    entries.push(entry);
    const seconds = PAIR_SIDES.reduce((sum, side) => sum + (entry[side].elapsedMs ?? 0), 0) / 1000;
    const failed = PAIR_SIDES.flatMap((side) => entry[side].failures ?? []);
    console.log(
      `  ${at + 1}/${pairs.length} ${pair.id}（${pair.type}）${seconds.toFixed(0)}秒` +
        (failed.length > 0 ? ` 失敗 ${failed.length}件：${failed[0].reason ?? ""}` : "")
    );
    // 初めの3対が1つも測れなければ、支度の誤り。最後まで空回りさせない
    if (entries.length === 3 && entries.every((one) => PAIR_SIDES.every((side) => (one[side].failures ?? []).length > 0 && (one[side].elapsedMs ?? 0) === 0))) {
      throw new Error(`初めの3対が1つも測れませんでした：${failed[0]?.reason ?? "理由は不明"}`);
    }
  }

  // 観点を打たなかった回は、製品がモデルの大きさから決めた値で採点の表を選ぶ
  const usedCategories =
    options.categories ??
    entries.find((entry) => entry.seeded.options)?.seeded.options.categories ??
    "light";
  const scored = scoreContradictionPairs(entries, {
    feature: options.mode,
    categories: usedCategories,
  });
  return { categories: usedCategories, scored, lines: formatPairLines(scored), entries };
}

/* ── 「知識」の抽出だけを見る ─────────────────────────── */

/**
 * 話ごとに P-37 を投げ、検算を通った事実の topic の付き方を数える。
 *
 * **既知の topic の一覧は渡らない**（`novel.prompt` は1話ずつ組むので、前の話で
 * 出た topic を知らない）。だから「topic が付くか」は測れるが、「話をまたいで
 * 同じ語になるか」は製品より悪く出る。そちらは `factContradiction` の候補の数で見る。
 */
async function measureTopics(pairs, options, works, lock) {
  const client = await connect({ clientName: "measure" });
  const entries = [];
  try {
    for (const pair of pairs) {
      if (interrupted) break;
      touchLock(lock);
      const work = path.join(works, pair.id, "作品");
      writePairWork(pair, "seeded", work);
      writePermission(work);
      const facts = [];
      const failures = [];
      const asked = await client.call(PROMPT_TOOL, {
        folder: work,
        feature: "factContradiction",
        numCtx: options.numCtx,
      });
      for (const chunk of asked.chunks) {
        try {
          const reply = await client.call(GENERATE_TOOL, {
            endpoint: options.endpoint,
            model: options.model,
            numCtx: options.numCtx,
            temperature: asked.temperature,
            schema: asked.schema,
            systemPrompt: asked.systemPrompt,
            userPrompt: chunk.userPrompt,
          });
          const checked = await client.call(VALIDATE_TOOL, {
            folder: work,
            feature: "factContradiction",
            chunkId: chunk.chunkId,
            response: reply.text,
          });
          facts.push(...checked.accepted);
        } catch (error) {
          failures.push({ chunkId: chunk.chunkId, reason: error.message });
        }
      }
      entries.push({ id: pair.id, counts: topicCountsOf(facts), failures, facts });
      console.log(`  ${pair.id}：事実 ${facts.length}件・失敗 ${failures.length}件`);
    }
  } finally {
    client.close();
  }
  const total = topicCountsOf(entries.flatMap((entry) => entry.facts));
  return {
    total,
    lines: [
      `台詞の事実：${total.dialogue}件、うち topic あり ${total.dialogueWithTopic}件` +
        `（その中で kind が knowledge のもの ${total.dialogueKnowledgeWithTopic}件）`,
      `知識（knowledge）の事実：${total.knowledge}件、うち topic あり ${total.knowledgeWithTopic}件`,
      `失敗した話：${entries.reduce((sum, entry) => sum + entry.failures.length, 0)}件`,
    ],
    entries,
  };
}

/** 測定用の写しにだけ置く許可の印（`measure.mjs` の `writePermission` と同じ形） */
function writePermission(work) {
  const dir = path.join(work, ".aiwriter");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "external-access.json"),
    `${JSON.stringify(
      {
        clients: [
          {
            name: "measure",
            tools: ["factContradiction"],
            sampling: false,
            decidedAt: new Date().toISOString(),
            decidedOn: os.hostname(),
            note: "scripts/measureContradictionPairs.mjs が置いた（測定用の写し）",
          },
        ],
      },
      null,
      2
    )}\n`,
    "utf8"
  );
}

/* ── 本体 ─────────────────────────────────────────────── */

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const pairs = selectPairs(options);
  console.log(
    `${options.mode}：${pairs.length}対を ${options.model} で測ります（num_ctx ${options.numCtx}）。`
  );
  if (pairs.length === 0) throw new Error("測る対が0件です。");

  const lock = takeLock(options);
  // Ctrl+C でも下の finally を通す（ロックとモデルを残さない）
  process.on("SIGINT", () => {
    interrupted = true;
  });
  const works = fs.mkdtempSync(path.join(os.tmpdir(), "novelai-pairs-"));
  const startedAt = Date.now();
  try {
    const measured =
      options.mode === TOPICS
        ? await measureTopics(pairs, options, works, lock)
        : await measurePairs(pairs, options, works, lock);
    const { mode, model, numCtx, endpoint, limit, types } = options;
    const record = {
      measuredAt: new Date().toISOString(),
      feature: mode === TOPICS ? "factContradiction" : mode,
      board: mode === TOPICS ? "contradiction-pairs（topic だけ）" : "contradiction-pairs",
      model,
      numCtx,
      endpoint,
      limit,
      types,
      interrupted,
      elapsedMs: Date.now() - startedAt,
      ...measured,
    };
    fs.mkdirSync(options.out, { recursive: true });
    const date = new Date();
    const today = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((value) => String(value).padStart(2, "0"))
      .join("-");
    const name = pickFreeName(
      measurementFileName(today, `${mode}-pairs`, model),
      (candidate) => fs.existsSync(path.join(options.out, candidate))
    );
    fs.writeFileSync(
      path.join(options.out, name),
      `${JSON.stringify(record, null, 2)}\n`,
      "utf8"
    );
    console.log("");
    for (const line of measured.lines) console.log(line);
    console.log(`\n記録: ${path.join(options.out, name)}`);
  } finally {
    await unloadModel(options);
    releaseLock(lock);
    fs.rmSync(works, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
