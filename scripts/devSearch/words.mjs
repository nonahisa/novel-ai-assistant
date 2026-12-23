// 言葉の一致の検索（意味の検索が使えないときの代わり）。Ollama も索引も使わず、今の文書から直に探す。
//
// 日本語は単語の切れ目が書かれていないので、分かち書きをせず、問いを2字と3字の組に切って BM25 で点を付ける。
// 語の切れ目を外しても、いくつかの組は必ず当たる。

import { TOP_K, bestPerSection } from './lib.mjs';

const K1 = 1.2;
const B = 0.4;
// 節の見出しに出る組は、本文に出るのとは別に数えて足す（その節が何の話かを言っているため）
const HEADING_WEIGHT = 1;

/** 全角と半角・大文字と小文字の違いで外さないようにそろえる */
export const normalizeText = (s) => s.normalize('NFKC').toLowerCase();

// 英数字の語／漢字やカタカナの続き＋うしろのひらがな／ひらがなだけの続き
const PIECES = /([a-z0-9][a-z0-9_$.\-]*)|([\p{sc=Han}々]+|[\p{sc=Katakana}ー]+)([\p{sc=Hiragana}]*)|([\p{sc=Hiragana}ー]+)/gu;

function slices(chars, n) {
  const out = [];
  for (let i = 0; i + n <= chars.length; i++) out.push(chars.slice(i, i + n).join(''));
  return out;
}

/**
 * 問いを、探す字の組と重みに切る。
 * - 英数字は語のまま（2字の組にすると、どの英語にも当たる）
 * - 漢字の続き・カタカナの続きを1つの語とみなし、組の重みの合計を語ごとにそろえる
 *   （そろえないと、「パソコン」のような長い語が、組の数だけ何倍にも数えられる）
 * - 語と語の境をまたぐ組（「の名」「と入」）は作らない。どこにでも当たって点を濁すため
 * - ひらがなは、漢字のうしろの1字（送り仮名：「落ち」）と、3字の組だけを軽く数える
 */
export function queryGrams(query) {
  const grams = new Map();
  const add = (g, w) => grams.set(g, Math.max(grams.get(g) ?? 0, w));
  const addHiragana = (chars) => { for (const g of slices(chars, 3)) add(g, 0.15); };
  for (const [, latin, word, tail, kana] of normalizeText(query).matchAll(PIECES)) {
    if (latin) {
      const w = latin.replace(/[.\-]+$/, '');
      if (w.length >= 2) add(w, 1.5);
      continue;
    }
    if (kana) { addHiragana([...kana]); continue; }
    const chars = [...word];
    if (chars.length === 1) {
      // 1字だけの漢字は、送り仮名と合わせて見る（「表」だけではどこにでも当たる）
      if (tail) add(word + [...tail][0], 0.5);
      else add(word, 0.3);
    } else {
      const parts = chars.length === 2 ? [word] : [...slices(chars, 2), ...slices(chars, 3)];
      const each = Math.max(1, Math.sqrt(chars.length / 2)) / Math.sqrt(parts.length);
      for (const g of parts) add(g, each);
    }
    addHiragana([...tail]);
  }
  return grams;
}

function countOf(text, gram) {
  let n = 0;
  for (let at = text.indexOf(gram); at >= 0; at = text.indexOf(gram, at + gram.length)) n++;
  return n;
}

/** 見出しの道の最後（その節の見出し）。上の見出しは下の節すべてに付くので、重みに使わない */
const lastHeading = (hp) => hp.slice(hp.lastIndexOf(' > ') + 1).replace(/^> /, '').trim();

/**
 * 窓（collectWindows の形）を言葉の一致で並べ、節ごとに1行にまとめた上位 k 件を返す。
 * 1つも当たらない窓は返さない（0点の行を見せると、見つかったように読めるため）。
 * 目次の節は除く（見出しの写しなので、指している先の節より上に来てしまう）
 */
export function rankByWords(allWindows, query, k = TOP_K) {
  const windows = allWindows.filter((w) => lastHeading(w.hp) !== '目次');
  const grams = [...queryGrams(query)];
  if (grams.length === 0 || windows.length === 0) return [];
  const texts = windows.map((w) => normalizeText(w.embedText));
  const heads = windows.map((w) => (w.path.endsWith('.md') ? normalizeText(lastHeading(w.hp)) : ''));
  const avg = texts.reduce((a, t) => a + t.length, 0) / texts.length;
  const scores = new Float64Array(windows.length);
  for (const [gram, weight] of grams) {
    const hits = [];
    texts.forEach((t, i) => {
      const n = countOf(t, gram);
      if (n > 0) hits.push([i, n]);
    });
    const idf = Math.log(1 + (texts.length - hits.length + 0.5) / (hits.length + 0.5));
    for (const [i, tf] of hits) {
      const norm = K1 * (1 - B + (B * texts[i].length) / avg);
      const body = (tf * (K1 + 1)) / (tf + norm);
      const head = heads[i].includes(gram) ? HEADING_WEIGHT : 0;
      scores[i] += weight * idf * (body + head);
    }
  }
  const scored = [];
  scores.forEach((score, i) => { if (score > 0) scored.push({ ...windows[i], score }); });
  return bestPerSection(scored, k);
}
