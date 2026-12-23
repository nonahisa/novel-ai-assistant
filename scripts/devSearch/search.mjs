// 開発のセッション用の検索（grep と並べて使う）。製品には入れない。
//
// 使い方
//   node scripts/devSearch/search.mjs "問い"                      このリポジトリを探す
//   node scripts/devSearch/search.mjs --repo rittoku-ime-dev "問い"  ほかの製品を1つ探す（名前か絶対の道）
//   node scripts/devSearch/search.mjs --all "問い"                 5つの製品を全部探す（製品の名前が付く）
//   node scripts/devSearch/search.mjs --words "問い"               言葉の一致だけで探す（Ollama もロックも触らない）
//   node scripts/devSearch/search.mjs [--repo …|--all] --rebuild   索引を作り直す（進み具合を出す）
// 上位10件を「道:始まりの行-終わりの行｜見出しの道｜点数」で出す（本文は出さない）。
//
// ふだんは手元の Ollama（bge-m3）で意味から探す。Ollama は共通のロック（%TEMP%\novelai-ollama.lock）を取ってから使い、
// ほかのモデルは外さない（製品のセッションや別の測定の邪魔にならないように）。
// 使えないときは待たずに言葉の一致へ替え、終了コード0で終わる（開発のセッションを止めない）。

import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  MODEL, TOP_K, REFRESH_LIMIT, REBUILD_LOCK_POLL_MS,
  repoRoot, indexDir, lockPath, collectWindows, loadIndex, saveIndex, planRefresh, refreshIndex,
  rankTop, bestPerSection, formatResult, normalize, tryTakeLock, takeLockWaiting, releaseLock, ollamaEmbed, OllamaUnavailable,
} from './lib.mjs';
import { rankByWords } from './words.mjs';
import { parseArgs, selectRepos } from './repos.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const USAGE = '使い方：node scripts/devSearch/search.mjs [--repo <フォルダー>｜--all] [--words] "問い"　または　--rebuild';

let heldLock = null;
function release() {
  if (heldLock) { releaseLock(heldLock); heldLock = null; }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { release(); process.exit(130); });
}

const collect = (repo) => collectWindows(repo.root, MODEL, { src: repo.src });

/** ほかの製品のセッションから呼ばれても通るよう、台本は絶対の道で書く */
function rebuildHint(args) {
  const scope = args.all ? '--all ' : args.repo ? `--repo "${args.repo}" ` : '';
  return `作り直しが要ります：node "${fileURLToPath(import.meta.url)}" ${scope}--rebuild を裏で`;
}

function printTop(top) {
  for (const t of top) console.log(formatResult(t));
}

/** 言葉の一致で探す。製品をまたぐときも、全部を1つの集まりとして点を付ける（点の物差しがそろう） */
function printByWords(repos, query, tagged, windowsOf = collect) {
  const windows = repos.flatMap((r) => windowsOf(r).map((w) => (tagged ? { ...w, repo: r.name } : w)));
  const top = rankByWords(windows, query, TOP_K);
  if (top.length === 0) console.log('当たる所がありません。言葉を替えるか、grep で探してください');
  printTop(top);
}

async function rebuildAll(repos) {
  for (const repo of repos) {
    // 1つ終わるごとにロックを返す。長く持つと、ほかの測りが待たされる
    const lock = await takeLockWaiting(lockPath(), 'devSearch search.mjs --rebuild（開発用の意味の検索）', {
      maxWaitMs: Infinity,
      pollMs: REBUILD_LOCK_POLL_MS,
      onWait: (o) => console.log(`ロック使用中（${o}）。${REBUILD_LOCK_POLL_MS / 1000}秒待つ`),
    });
    if (!lock.ok) return;
    heldLock = lockPath();
    try {
      const dir = indexDir(repo.root);
      const old = loadIndex(dir);
      const current = collect(repo);
      const missing = planRefresh(current, new Set(old ? old.windows.map((w) => w.key) : [])).missing.length;
      const t0 = Date.now();
      console.log(`${repo.name}：窓 ${current.length}・埋め直し ${missing}（--rebuild）`);
      const { index } = await refreshIndex({
        current,
        old,
        embed: (texts) => ollamaEmbed(texts),
        onProgress: (done, total) => {
          if (done === total || done % (16 * 10) === 0) {
            const sec = (Date.now() - t0) / 1000;
            console.log(`${done}/${total} 済み・${sec.toFixed(0)}秒・残りの見込み ${((sec / done) * (total - done) / 60).toFixed(1)}分`);
          }
        },
        // 途中で止まっても、そこまでの分を残す
        onCheckpoint: (partial) => saveIndex(dir, partial),
      });
      saveIndex(dir, index);
      console.log(`索引を作りました：窓 ${index.windows.length}・${((Date.now() - t0) / 1000).toFixed(0)}秒・${dir}`);
    } finally {
      release();
    }
  }
}

async function searchByMeaning(repos, args) {
  const states = repos.map((repo) => ({ repo, dir: indexDir(repo.root) })).map((s) => ({ ...s, old: loadIndex(s.dir) }));
  const indexed = states.filter((s) => s.old);
  const noIndex = states.filter((s) => !s.old).map((s) => s.repo);
  if (indexed.length === 0) {
    console.log('言葉の一致で探しました（意味の検索は〈索引がまだ無い〉で使えません）');
    printByWords(repos, args.query, args.all);
    console.log(rebuildHint(args));
    return;
  }

  // 文書を読むのはロックを取る前に済ませる（ロックを持つ時間を短くする。取れなくても言葉の一致で使う）
  const windowsOf = new Map(repos.map((r) => [r, collect(r)]));
  const readWindows = (r) => windowsOf.get(r);

  // 待たずに1回だけ取りにいく。長い測りのあいだは待っても空かないので、言葉の一致で先へ進む
  const lock = tryTakeLock(lockPath(), 'devSearch search.mjs（開発用の意味の検索）');
  if (!lock.ok) {
    console.log(`言葉の一致で探しました（意味の検索は〈ロック使用中：${lock.owner}〉で使えません）`);
    printByWords(repos, args.query, args.all, readWindows);
    return;
  }
  heldLock = lockPath();

  let stale = 0;
  let top;
  try {
    for (const s of indexed) {
      const current = readWindows(s.repo);
      const plan = planRefresh(current, new Set(s.old.windows.map((w) => w.key)), REFRESH_LIMIT);
      s.index = s.old;
      // 変わった窓が多いときは、問いの前に作り直さず、古い索引のまま答える（最後に案内を出す）
      if (plan.tooMany) { stale += plan.missing.length; continue; }
      if (plan.missing.length === 0) continue;
      console.log(`${args.all ? `${s.repo.name}：` : ''}窓 ${current.length}・埋め直し ${plan.missing.length}`);
      const r = await refreshIndex({ current, old: s.old, embed: (texts) => ollamaEmbed(texts), onCheckpoint: (partial) => saveIndex(s.dir, partial) });
      s.index = r.index;
      saveIndex(s.dir, s.index);
    }
    const qv = normalize((await ollamaEmbed([args.query]))[0]);
    top = bestPerSection(indexed.flatMap(({ repo, index }) => rankTop(index.windows, index.vectors, index.dim, qv, TOP_K)
      .map((w) => (args.all ? { ...w, repo: repo.name } : w))), TOP_K);
  } catch (e) {
    if (!(e instanceof OllamaUnavailable)) throw e;
    release();
    console.log(`言葉の一致で探しました（意味の検索は〈${e.message}〉で使えません）`);
    printByWords(repos, args.query, args.all, readWindows);
    return;
  } finally {
    release();
  }

  printTop(top);
  if (stale > 0) console.log(`（変わった窓が ${stale} 件あり、古い索引のまま答えました。行の番号がずれていることがあります）`);
  if (noIndex.length > 0) {
    // 意味の近さの点と言葉の一致の点は物差しが違うので、1つの並びに混ぜず分けて出す
    console.log(`言葉の一致で探しました（意味の検索は〈索引がまだ無い：${noIndex.map((r) => r.name).join('・')}〉で使えません）`);
    printByWords(noIndex, args.query, true, readWindows);
  }
  if (stale > 0 || noIndex.length > 0) console.log(rebuildHint(args));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error || (!args.rebuild && !args.query)) {
    if (args.error) console.log(args.error);
    console.log(USAGE);
    return;
  }
  const { repos, missing } = selectRepos(args, repoRoot(HERE));
  for (const m of missing) console.log(`探す文書（docs か CLAUDE.md）がありません：${m}`);
  if (repos.length === 0) return;

  if (args.rebuild) await rebuildAll(repos);
  if (!args.query) return;
  if (args.words) {
    console.log('言葉の一致で探しました（--words）');
    printByWords(repos, args.query, args.all);
    return;
  }
  await searchByMeaning(repos, args);
}

main().catch((e) => {
  release();
  if (e instanceof OllamaUnavailable) {
    // ここへ来るのは --rebuild のとき（問いのときは言葉の一致へ替えている）
    console.log(`${e.message}。索引を作り直せませんでした（モデル ${MODEL}）`);
    return; // 終了コードは0のまま
  }
  console.error(`検索に失敗しました：${e && e.message ? e.message : e}。grep で探してください`);
  process.exitCode = 0;
});
