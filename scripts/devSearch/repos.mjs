// どの製品のリポジトリを探すか。ほかの製品のリポジトリは読むだけで、何も書かない（索引はリポジトリの外）。

import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { mainRoot, repoName } from './lib.mjs';

export const OWN = 'novel-ai-assistant';
/** --all で探す製品（本体と同じ親フォルダーにある） */
export const PRODUCTS = [OWN, 'rittoku-ime-dev', 'novel-ai-android', 'novel-post-helper', 'novel-ai-community-bot'];

/** 引数を読む。読めないときは { error } を返す */
export function parseArgs(argv) {
  const out = { query: '', rebuild: false, words: false, all: false, repo: null, error: null };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rebuild') out.rebuild = true;
    else if (a === '--words') out.words = true;
    else if (a === '--all') out.all = true;
    else if (a === '--repo') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) return { ...out, error: '--repo のあとに、製品のフォルダー（名前か絶対の道）を書いてください' };
      out.repo = v;
    } else if (/^--[a-z-]+$/.test(a)) return { ...out, error: `知らない指定です：${a}` };
    else rest.push(a);
  }
  if (out.all && out.repo) return { ...out, error: '--repo と --all は一緒に使えません' };
  out.query = rest.join(' ').trim();
  return out;
}

/**
 * 探すリポジトリの一覧 { name, root, src } を決める。
 * 本体のコード（src/）まで探すのは本体だけ。ほかの製品は文書・CLAUDE.md・スキルだけ。
 * 本体は、台本のあるワークツリーをそのまま使う（書きかけの文書も引けるように）
 * @param {{ all?: boolean, repo?: string | null }} args
 * @param {string} ownRoot
 */
export function selectRepos({ all = false, repo = null } = {}, ownRoot, cwd = process.cwd()) {
  const own = { name: repoName(ownRoot), root: ownRoot, src: true };
  if (!all && !repo) return { repos: [own], missing: [] };
  // 本体がワークツリーの奥にあっても、製品は「本体の本来の置き場」の隣にある
  const home = dirname(mainRoot(ownRoot));
  if (all) {
    const others = PRODUCTS.filter((n) => n !== own.name).map((name) => ({ name, root: join(home, name), src: name === OWN }));
    return { repos: [own, ...others.filter((r) => isSearchable(r.root))], missing: others.filter((r) => !isSearchable(r.root)).map((r) => r.root) };
  }
  if (repo === own.name) return { repos: [own], missing: [] };
  const candidates = isAbsolute(repo) ? [repo] : [join(home, repo), resolve(cwd, repo)];
  const root = candidates.find(isSearchable);
  if (!root) return { repos: [], missing: candidates };
  const name = repoName(root);
  return { repos: [{ name, root: resolve(root), src: name === OWN }], missing: [] };
}

function isSearchable(root) {
  return existsSync(join(root, 'docs')) || existsSync(join(root, 'CLAUDE.md'));
}
