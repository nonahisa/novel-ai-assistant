import { CARET_FOLLOW_SOURCE } from "./caretFollow";

/**
 * **縦書きの変換中の線を、行の右に出す入力欄**（右傍線の入力欄）の中身。設計書6.25.2 の
 * 【裁定】2026-11-16 夜（作者の判断：既定は左のまま、右は設定で選んだときだけ・テスト中）。
 *
 * ここが返すのは **WebView の中へ埋める JavaScript の文字列**（`keyLabels.ts`・
 * `views/imeEnterGuardScript.ts` と同じ置き方）。テストは同じ文字列を `new Function` で動かす
 * ——出荷しない写しを試さないため。DOM には触らない（触るのは原稿エディターの台本の側）。
 *
 * ## なぜ別の入力欄なのか
 *
 * 打つ面（textarea）と組んで書く面（contenteditable）では、変換中の線を日本語入力の層が引くので、
 * 縦書きでも行の左に出る。CSS では動かせない（6.25.2）。EditContext を使うと、日本語入力は
 * 「どこをどう書き換えたか（textupdate）」と「変換中の区切りと線の形（textformatupdate）」を
 * 知らせるだけで、字は描かない。字を1字ずつ span にして並べ、変換中の字にだけ線のクラスを付け、
 * 線の向きを CSS の text-underline-position: right で決める。モバイル版の［B 右傍線］
 * （novel-ai-android の editContextModel.ts・editContextPane.ts・tapCaret.ts・caretVisible.ts）を移した。
 *
 * ## 打つ面と同じ決まりで送受する（モバイル版と違う所）
 *
 * - **変換中は送らない。** 確定の合図（compositionend）のあと1周まわしてから送る。Windows の
 *   日本語入力は、合図のあとに確定ぶんの字を知らせることがある（6.25.2）
 * - **変換中に外から届いた本文は入れ直さず溜める。** 確定して送ってから片づける（6.25.1）
 * - **自分が送った本文の返事は、打つ面と同じ履歴（sentHistory／isOwnEcho）で見分ける。**
 *   履歴を2つ持たない（hooks で原稿エディターの関数を借りる）
 * - 送るのは本文の丸ごと。受け取る側の順番待ち（core/editQueue.ts）と書き戻し
 *   （writeTextFilePreservingFormat）は打つ面と同じ道を通る
 *
 * **この文字列の中にバッククォートも ドル記号と波かっこの並び も置かない**（埋め込む先がテンプレートリテラル）。
 */
export const RIGHT_IME_LINE_SOURCE = CARET_FOLLOW_SOURCE + `
/* ── 右傍線の入力欄（設計書6.25.2） ── */

/** どの面を使うか。'rline'＝右の入力欄、'default'＝今までの面、'unsupported'＝右を選んだが使えない */
function rlChoosePane(setting, vertical, hasEditContext) {
  if (setting !== 'right') return 'default';
  if (!vertical) return 'default';
  return hasEditContext ? 'rline' : 'unsupported';
}

function rlClamp(n, min, max) {
  return Math.min(Math.max(n, min), max);
}

/* サロゲートペア（𠮷 など）を半分に割らない */
function rlPrevLength(text, at) {
  const code = text.charCodeAt(at - 1);
  return code >= 0xdc00 && code <= 0xdfff && at >= 2 ? 2 : 1;
}
function rlNextLength(text, at) {
  const code = text.charCodeAt(at);
  return code >= 0xd800 && code <= 0xdbff && at + 1 < text.length ? 2 : 1;
}

/** 変換中の字の線のクラス（形が none の区切りには引かない） */
function rlLineClassAt(state, index) {
  if (!state.composing) return '';
  /* 形の名前は大文字で始まって届く環境がある（Android の WebView）。
     同じ範囲に「線なし」の区切りも重ねて届くので、線のある区切りを選ぶ */
  let format = null;
  for (let k = 0; k < state.formats.length; k++) {
    const f = state.formats[k];
    if (index >= f.start && index < f.end && String(f.style).toLowerCase() !== 'none') {
      format = f;
      break;
    }
  }
  if (!format) return '';
  const style = String(format.style).toLowerCase();
  const classes = ['rl-comp'];
  if (String(format.thickness).toLowerCase() === 'thick') classes.push('rl-thick');
  if (style === 'dotted' || style === 'dashed' || style === 'wavy') classes.push('rl-' + style);
  return classes.join(' ');
}

function rlEscape(text) {
  return text.replace(/[&<>]/g, function (ch) { return ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : '&gt;'; });
}

/**
 * 組んで見せるルビ・傍点の並び：start・end は記法ごとの範囲、baseStart・baseEnd は親文字の範囲。
 * 記法の読み分けは持たない——partsOf に組んで書く面の composeParts（1行を部品へ割る）を渡す。
 * 読みが空の書きかけなどは、向こうが平文にするので、ここでも記法の字のまま出る
 */
function rlChunksOf(text, partsOf) {
  const chunks = [];
  let line = 0;
  while (line <= text.length) {
    const newline = text.indexOf('\\n', line);
    const end = newline < 0 ? text.length : newline;
    let at = line;
    const parts = end > line ? partsOf(text.slice(line, end)) : [];
    for (let k = 0; k < parts.length; k++) {
      const part = parts[k];
      if (part.kind !== 'text') {
        const base = at + part.src.indexOf(part.base);
        chunks.push({
          start: at, end: at + part.src.length, baseStart: base, baseEnd: base + part.base.length,
          ruby: part.kind === 'ruby', reading: part.reading,
        });
      }
      at += part.src.length;
    }
    line = end + 1;
  }
  return chunks;
}

/** at を中に含む塊。端は含まない。無ければ null */
function rlChunkAt(chunks, at) {
  for (let k = 0; k < chunks.length && chunks[k].start < at; k++) if (at < chunks[k].end) return chunks[k];
  return null;
}

/**
 * 塊の中の位置を、外の端へ出す（親文字の前半なら手前、後半と印・読みならうしろ）。押す・引く・隣の列への移動に使う
 * ——そのたびに塊が記法へ開くと字の並びがずれ、指の下の字が替わって、狙った所まで選べない
 */
function rlOutOfChunk(chunks, at) {
  const chunk = rlChunkAt(chunks, at);
  if (chunk === null) return at;
  return at - chunk.baseStart < (chunk.baseEnd - chunk.baseStart) / 2 ? chunk.start : chunk.end;
}

/** 塊に掛からない縦中横だけを残す（組んで書く面も、塊の中は立てない。塊を記法に戻している間も同じにする） */
function rlRunsOutside(runs, chunks) {
  let c = 0;
  return runs.filter(function (run) {
    while (c < chunks.length && chunks[c].end <= run.start) c++;
    return !(c < chunks.length && chunks[c].start < run.end);
  });
}

/**
 * この塊を組んで見せてよいか。**カーソル・選び始めた端が中にある間と、変換中の字が掛かる間は組まず、
 * 記法の字を出す**——中の字を直すとき、どこへ打っているかが見えなくなるため。変換中の線と傍点・読みは
 * どれも行の右に出るので、重ねない役目もある
 */
function rlCanCompose(state, chunk) {
  if (state.selection > chunk.start && state.selection < chunk.end) return false;
  if (state.anchor > chunk.start && state.anchor < chunk.end) return false;
  if (!state.composing) return true;
  return !state.formats.some(function (f) { return f.start < chunk.end && f.end > chunk.start; });
}

/**
 * まとまり（runs：start・end。縦中横）の中へ来たカーソルを、外へ出す（モバイル版の snapOutOfRuns と同じ）。
 * 立てた字の中は横組みなので、中に止まると矢印の向きが変わる。
 * dir は動いた向き（前へなら負、うしろへなら正。0 は近い側、同じなら頭）。
 * **字を書き換えたあとのカーソルには使わない**——書き換えの位置から動かすと、次に打つ字が別の所へ入る
 */
function rlSnapOutOfRuns(runs, at, dir) {
  for (let k = 0; k < runs.length; k++) {
    const run = runs[k];
    if (at > run.start && at < run.end) {
      if (dir < 0) return run.start;
      if (dir > 0) return run.end;
      return at - run.start <= run.end - at ? run.start : run.end;
    }
  }
  return at;
}

/**
 * 選んでいる範囲（start・end）。選んでいなければ start と end が同じ。
 * 状態の anchor は選び始めた端（動かないほう）、selection はカーソルのある端
 */
function rlRangeOf(state) {
  const anchor = typeof state.anchor === 'number' ? state.anchor : state.selection;
  return { start: Math.min(anchor, state.selection), end: Math.max(anchor, state.selection) };
}

/** 押した字（at）のある語の範囲（ダブルクリック）。記号・空白の上なら、その続き */
function rlWordAround(text, at) {
  const line = rlParagraphAround(text, at);
  if (line.start === line.end) return line;
  const units = rlWordUnits(text.slice(line.start, line.end));
  for (let k = 0; k < units.length; k++) {
    if (at - line.start < units[k].end) return { start: line.start + units[k].start, end: line.start + units[k].end };
  }
  const last = units[units.length - 1];
  return { start: line.start + last.start, end: line.end };
}

/** at のある段落の範囲（3回続けて押したとき。改行は含めない——消したときに前後の段落をつながない） */
function rlParagraphAround(text, at) {
  const newline = text.indexOf('\\n', at);
  return { start: at === 0 ? 0 : text.lastIndexOf('\\n', at - 1) + 1, end: newline < 0 ? text.length : newline };
}

/**
 * このまとまりを1つの字として立ててよいか。
 * - 選び始めた端が中にあるときも立てない（立てると、選んでいない字まで選んだように見える）
 * - カーソルが中にあるときは立てない（2字の間の字を消したあとなど。立てるとカーソルを描く所が無い）
 * - 線の付き方が途中で変わるときも立てない（確定した字の隣で変換中の字。どこまでが変換中か見えなくなる）
 */
function rlCanCombine(state, run) {
  if (state.selection > run.start && state.selection < run.end) return false;
  if (state.anchor > run.start && state.anchor < run.end) return false;
  const cls = rlLineClassAt(state, run.start);
  for (let i = run.start + 1; i < run.end; i++) if (rlLineClassAt(state, i) !== cls) return false;
  return true;
}

/**
 * 1字ずつ span にした HTML。候補の窓の位置を日本語入力へ返すとき、字の場所が要る。
 * サロゲートペアは1つの span（data-i は頭の位置、data-n は単位の数）。
 * runs は縦中横にする字の並び（前から順。縦書きのときだけ渡す）。**1つの字として** span.tcy で描き、
 * data-n はその字数にする——押した所も隣の列へ渡る先も、箱を1つの字として数えるので、中には止まらない。
 * memos は付箋の行の範囲（前から順。省けば無し）。中の字に rl-memo を、行の頭の字には色の丸を出す
 * rl-memo-head とタグの色のクラス（head）を付ける。
 * 三点リーダとダッシュには、書体を替える印（rl-mark）を付ける。和文のダッシュには rl-bar も（1字ずつの箱で切れる書体があるため）。
 * 選んでいる範囲の字には rl-sel を付ける（ブラウザの選択は使わない。この欄の選択は EditContext のもの）。
 * chunks は組んで見せるルビ・傍点（前から順。rlChunksOf）。**記法の字は描かず、親文字の箱に受け持たせる**：
 * 頭の箱（data-i は塊の頭）が親文字より前の印を、終わりの箱（data-n）が親文字より後ろの印と読みを持つ。
 * こうすると箱が本文をすきまなく覆い、場所から位置を引く所（押した点・隣の列・探すの印）は今までの数え方で済む。
 * 読み仮名には data-i を付けない——列の外に箱ができ、←→ がそこで止まる。
 *
 * **カーソルの印は、次の字と離れない入れ物（rl-stick）に入れる**（2026-12-26）。印だけを字の間に
 * 置くと、折り返した列の頭にいるカーソルが前の列の末に描かれる。すると Home を押すたびに1列
 * 戻り、→ は1列おきに飛び、変換の候補の窓も前の列に出た。印の中に字を入れないのは、幅の無い字
 * （U+200B）の手前では折り返せず、前の字まで次の列へ連れて行くため。
 * 改行の前と本文の末は、空の列の高さを保つために今までどおり幅の無い字を入れる。空白（全角も）の
 * 前では空の印だけを置く——離れない入れ物に入れると空白の折り返し方が変わり、カーソルを動かすだけで
 * 字の並びが動く（空白は列の頭に来ないので、前の列に描かれても困らない）
 */
function rlRenderHtml(state, runs, memos, chunks) {
  let html = '';
  let i = 0;
  let r = 0;
  let m = 0;
  let c = 0;
  const notes = memos || [];
  const parts = chunks || [];
  /* 組んでいる途中の塊。親文字を描き終えたら null */
  let chunk = null;
  /* カーソルの印の入れ物を開けているか。次の字で閉じる（ルビは塊ごと入れる） */
  let stuck = false;
  const text = state.text;
  const range = rlRangeOf(state);
  while (i <= text.length) {
    if (chunk === null) {
      while (c < parts.length && parts[c].end <= i) c++;
      if (c < parts.length && parts[c].start === i && rlCanCompose(state, parts[c])) chunk = parts[c];
    }
    /* 描く字の場所。塊の頭では、印を飛ばして親文字の頭 */
    const from = chunk !== null && i === chunk.start ? chunk.baseStart : i;
    const here = i === state.selection;
    const next = text.charAt(from);
    const blank = rlIsBlank(next);
    stuck = stuck || (here && next !== '' && next !== '\\n' && !blank);
    if (here && !stuck) html += '<span class="rl-caret" aria-hidden="true">' + (blank ? '' : '&#8203;') + '</span>';
    if (i === text.length) break;
    if (here && stuck) {
      /* 空白のすぐうしろでは、空の印だけが前の列に残る。そこは必ず折り返せる所なので、箱にして次の字と一緒に送る */
      html += '<span class="rl-stick">' + (i > 0 && rlIsBlank(text.charAt(i - 1))
        ? '<span class="rl-caret" data-box="" aria-hidden="true">&#8203;</span>'
        : '<span class="rl-caret" aria-hidden="true"></span>');
    }
    if (chunk !== null && chunk.ruby && i === chunk.start) html += '<ruby>';
    while (r < runs.length && runs[r].end <= i) r++;
    const run = r < runs.length && runs[r].start === i && rlCanCombine(state, runs[r]) ? runs[r] : null;
    const width = run ? run.end - run.start : rlNextLength(text, from);
    const ch = text.slice(from, from + width);
    const ends = chunk !== null && from + width >= chunk.baseEnd;
    const n = ends ? chunk.end - i : from + width - i;
    const picked = i >= range.start && i < range.end;
    if (ch === '\\n') {
      html += '<span data-i="' + i + '" data-n="1"' + (picked ? ' class="rl-sel"' : '') + '>\\n</span>';
    } else {
      const line = rlLineClassAt(state, i);
      while (m < notes.length && notes[m].end <= i) m++;
      /* 1字ごとに通る所なので、配列を作らずに足す */
      let cls = line;
      if (run) cls += cls ? ' tcy' : 'tcy';
      if (picked) cls += cls ? ' rl-sel' : 'rl-sel';
      if (chunk !== null && !chunk.ruby) cls += cls ? ' rl-em' : 'rl-em';
      if (ch === '…' || ch === '\\u2014' || ch === '\\u2015') cls += cls ? ' rl-mark' : 'rl-mark';
      if (ch === '\\u2015') cls += ' rl-bar';
      if (m < notes.length && notes[m].start <= i) {
        cls += cls ? ' rl-memo' : 'rl-memo';
        if (notes[m].start === i && notes[m].head) cls += ' rl-memo-head ' + notes[m].head;
      }
      html += '<span data-i="' + i + '" data-n="' + n + '"' + (cls ? ' class="' + cls + '"' : '') + '>' + rlEscape(ch) + '</span>';
    }
    if (ends) {
      if (chunk.ruby) html += '<rt' + (picked ? ' class="rl-sel"' : '') + '>' + rlEscape(chunk.reading) + '</rt></ruby>';
      chunk = null;
    }
    if (stuck && (chunk === null || !chunk.ruby)) {
      html += '</span>';
      stuck = false;
    }
    i += n;
  }
  return html;
}

/**
 * 設定資料の用語の位置（spans：start・end・kind）を、この欄が描いた字の span へ直す（色のクラスの表は rlTermClassMap）。
 * 返すのは { kind, first, last }（first は頭の字の data-i、last は終わりの字の data-i）の並び。
 * **欄の本文（text）と、用語の位置を数えた本文（forText）が違えば null**（色を消す合図）。
 * 打った直後や変換中は欄の字のほうが先に進んでいて、そのまま置くと別の字が塗られる。
 * ずれた色は、無い色より分かりにくい（組んで書く面の composeApplyHighlights と同じ考え）。
 * 終わりは「end の字」ではなく「end の手前の字」で引く。end の位置の span は本文の末や
 * カーソルの印で無いことがあり、サロゲートペアなら頭の位置（data-i）が end - 2 になる。
 * ペアの途中から始まる位置は、描いた字に当たらないので捨てる
 */
function rlTermUnits(text, forText, spans, kinds) {
  if (forText === null || forText !== text) return null;
  const units = [];
  for (let k = 0; k < spans.length; k++) {
    const span = spans[k];
    if (!span || kinds.indexOf(span.kind) < 0) continue;
    const start = span.start;
    const end = span.end;
    if (typeof start !== 'number' || typeof end !== 'number') continue;
    if (!(start >= 0 && start < end && end <= text.length)) continue;
    const code = text.charCodeAt(start);
    if (start > 0 && code >= 0xdc00 && code <= 0xdfff) {
      const before = text.charCodeAt(start - 1);
      if (before >= 0xd800 && before <= 0xdbff) continue;
    }
    const last = end - rlPrevLength(text, end);
    if (last < start) continue;
    units.push({ kind: span.kind, first: start, last: last });
  }
  return units;
}

/**
 * 用語の色を付ける字（data-i）と、付けるクラス（mark-種類。打つ面の重ね敷きと同じ色の規則）の表。
 * units は rlTermUnits の返り値で、null（照合が違う）なら空の表（どの字にも付けない）。
 * **色を Custom Highlight API で重ねず、字の span のクラスで付けるため**（2026-12-12 作者の指摘
 * 「文字が切れてますね」）。この欄は縦書きで1字ずつ span にするので、Highlight で1字を丸ごと
 * 塗ると、Chromium が字の左側（隣の行の側）を縦に約2割削った。クラスで付けると欠けない（Edge で確かめた）。
 * units は頭と終わりの字しか持たないので、間の字（サロゲートペアは頭の位置）にも付ける。
 * 改行の字は描いても色が見えないので付けない。重なった用語は先に来たほうを残す
 */
function rlTermClassMap(text, units) {
  const map = {};
  if (!units) return map;
  for (let k = 0; k < units.length; k++) {
    const unit = units[k];
    let i = unit.first;
    while (i <= unit.last && i < text.length) {
      if (text.charAt(i) !== '\\n' && map[i] === undefined) map[i] = 'mark-' + unit.kind;
      i += rlNextLength(text, i);
    }
  }
  return map;
}

/**
 * 押した字（data-i＝本文の位置 at）にある用語。右クリックの品書きの「設定資料を見る」と、ホバーのチップが使う
 * （2026-12-12 夜 作者の報告「右クリックで資料が開かない」。色は付くのに、品書きの先頭に出なかった）。
 * **欄の本文（text）と用語の位置を数えた本文（forText）が違えば null**（色の rlTermUnits と同じ照合）。
 * 打った直後は位置がずれていて、そのまま引くと別人の資料が開く。
 * 端は含めない（打つ面の termAtCaret・組んで書く面の composeTermForOffset と同じ扱い）。
 * 重なった用語は先に来たほうを返す（色の rlTermClassMap と同じ）。
 * **選択に重なる用語は見ない**：選んだ範囲の外の字を押したときに、押していない資料が開くため。
 * at が null（字でない所を押した）なら null——カーソルで引き直すと、押した点の近くへ寄せた
 * カーソルが隣の用語に掛かって、押していない資料が開く
 */
function rlTermAt(text, forText, spans, at) {
  if (forText === null || forText !== text) return null;
  if (typeof at !== 'number' || !(at >= 0 && at < text.length)) return null;
  for (let k = 0; k < spans.length; k++) {
    const span = spans[k];
    if (span && at >= span.start && at < span.end) return span;
  }
  return null;
}

/**
 * キーをこの欄で受け持つ書き換えに読み替える。受け持たないキーは null（本体のキー割り当てへ通す）。
 * **確定の Enter は改行にしない**：isComposing・229 に加えて、合図のあとに遅れて届く確定の
 * keydown を isImeEnter（views/imeEnterGuardScript.ts の watchImeEnter）で見分ける
 */
function rlKeyKind(event, vertical, isImeEnter, mac) {
  if (event.isComposing || event.keyCode === 229) return null;
  /* 全部を選ぶ。VS Code の側からも execCommand("selectAll") で届くが、同じ所を選ぶだけ */
  if ((mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey &&
    String(event.key).toLowerCase() === 'a') return 'selectAll';
  /*
    語ごと・段落ごと（2026-12-26）。Windows は Ctrl、Mac は Option と一緒。割り当ては左の面と同じで、
    縦書きは ↑↓ が語、←→ が隣の段落（折り返しは数えない）。**ほかの修飾が混ざれば受けない**
    ——AltGr は Ctrl と Alt の両方で届く。Shift と一緒の消すキーも受けない。
    Mac の縦書きの語ごとの移動だけは Control+Option：Option+↑↓ は前の話・次の話（作者の決定 2026-12-27）
  */
  if (mac && vertical && event.altKey && !event.metaKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    if (!event.ctrlKey) return null;
    return event.key === 'ArrowUp' ? 'wordBack' : 'wordForward';
  }
  const word = mac
    ? event.altKey && !event.ctrlKey && !event.metaKey
    : event.ctrlKey && !event.altKey && !event.metaKey;
  if (word) {
    if (event.key === 'Backspace') return event.shiftKey ? null : 'wordBackspace';
    if (event.key === 'Delete') return event.shiftKey ? null : 'wordDelete';
    if (event.key === (vertical ? 'ArrowUp' : 'ArrowLeft')) return 'wordBack';
    if (event.key === (vertical ? 'ArrowDown' : 'ArrowRight')) return 'wordForward';
    if (event.key === (vertical ? 'ArrowLeft' : 'ArrowDown')) return 'nextParagraph';
    if (event.key === (vertical ? 'ArrowRight' : 'ArrowUp')) return 'prevParagraph';
  }
  /* Mac の ⌘＋矢印。縦書きでも、↑↓ が話の端、←→ が行の端（左の面で Chromium が動く先と同じ） */
  if (mac && event.metaKey && !event.ctrlKey && !event.altKey) {
    if (event.key === 'ArrowUp') return 'textStart';
    if (event.key === 'ArrowDown') return 'textEnd';
    if (event.key === 'ArrowLeft') return 'lineStart';
    if (event.key === 'ArrowRight') return 'lineEnd';
  }
  /*
    行と話の端・1画面ぶんの移動（2026-12-24）。字をこの欄が描くので、ブラウザは動かしてくれない。
    Ctrl・Command と一緒の Home・End は話の端
  */
  if (!event.altKey && (event.key === 'Home' || event.key === 'End')) {
    const whole = event.ctrlKey || event.metaKey;
    if (event.key === 'Home') return whole ? 'textStart' : 'lineStart';
    return whole ? 'textEnd' : 'lineEnd';
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const key = event.key;
  if (key === 'Enter') return isImeEnter(event) ? null : 'newline';
  if (key === 'Backspace') return 'backspace';
  if (key === 'Delete') return 'delete';
  if (key === (vertical ? 'ArrowUp' : 'ArrowLeft')) return 'back';
  if (key === (vertical ? 'ArrowDown' : 'ArrowRight')) return 'forward';
  /* 隣の列（横書きは行）へ。縦書きは右から左へ読むので、← が次の列（打つ面・組んで書く面と同じ） */
  if (key === (vertical ? 'ArrowLeft' : 'ArrowDown')) return 'nextLine';
  if (key === (vertical ? 'ArrowRight' : 'ArrowUp')) return 'prevLine';
  if (key === 'PageDown') return 'nextPage';
  if (key === 'PageUp') return 'prevPage';
  return null;
}

/** カーソルを動かすだけのキーか（校閲中でも通す） */
function rlIsMoveKind(kind) {
  return ['selectAll', 'back', 'forward', 'nextLine', 'prevLine', 'nextPage', 'prevPage',
    'lineStart', 'lineEnd', 'textStart', 'textEnd',
    'wordBack', 'wordForward', 'prevParagraph', 'nextParagraph'].indexOf(kind) >= 0;
}

let rlSegmenter = null;
/**
 * 1行を語に割る（start・end は行の中の位置。word は語なら真、記号・空白・絵文字なら偽）。
 * 切れ目は左の面と同じ ICU の辞書（Intl.Segmenter）。サロゲートの対と結合文字は割らない
 */
function rlWordUnits(line) {
  if (rlSegmenter === null) rlSegmenter = new Intl.Segmenter('ja', { granularity: 'word' });
  return Array.from(rlSegmenter.segment(line), function (part) {
    return { start: part.index, end: part.index + part.segment.length, word: part.isWordLike === true };
  });
}

/* 改行のほかの空白（全角も） */
function rlIsBlank(ch) {
  return ch !== '\\n' && ch.trim() === '' && ch !== '';
}

/**
 * 次の語の頭か、語の終わり（語ごとの移動と、カーソルのうしろの削除）。左の面（Chromium）の止まり方に合わせる
 * （記号・空白・絵文字が続く所では、少し違うことがある）：
 * 語の中なら語の終わりへ、記号なら次の語の頭か行の末へ。続く空白は飛ばす。改行は1つずつ
 */
function rlWordForward(text, at) {
  if (at >= text.length) return text.length;
  let to = at + 1;
  if (text.charAt(at) !== '\\n') {
    const lineStart = at === 0 ? 0 : text.lastIndexOf('\\n', at - 1) + 1;
    const newline = text.indexOf('\\n', at);
    const lineEnd = newline < 0 ? text.length : newline;
    const units = rlWordUnits(text.slice(lineStart, lineEnd));
    let k = units.findIndex(function (u) { return at - lineStart < u.end; });
    if (units[k].word) to = lineStart + units[k].end;
    else {
      while (k < units.length && !units[k].word) k++;
      to = k < units.length ? lineStart + units[k].start : lineEnd;
    }
  }
  while (to < text.length && rlIsBlank(text.charAt(to))) to++;
  return to;
}

/** 前の語の頭（語ごとの移動と、カーソルの手前の削除）。記号のうしろなら、その前の語の終わりまで */
function rlWordBack(text, at) {
  if (at <= 0) return 0;
  const lineStart = text.lastIndexOf('\\n', at - 1) + 1;
  if (at === lineStart) return at - 1;
  let from = at;
  while (from > lineStart && rlIsBlank(text.charAt(from - 1))) from--;
  if (from === lineStart) return from;
  const units = rlWordUnits(text.slice(lineStart, from));
  let k = units.length - 1;
  if (units[k].word) return lineStart + units[k].start;
  while (k >= 0 && !units[k].word) k--;
  if (k >= 0) return lineStart + units[k].end;
  /* 記号だけなら、段落の字下げのうしろで止まる（字下げまで一緒に消さない） */
  let head = lineStart;
  while (rlIsBlank(text.charAt(head))) head++;
  return head;
}

/**
 * 隣の段落（改行で区切った行。折り返しは数えない）の、同じ字数の所。短ければその段落の末、
 * 先に段落が無ければ話の末・頭（左の面の Ctrl＋←→ と同じ）
 */
function rlParagraphStep(text, at, step) {
  const lineStart = at === 0 ? 0 : text.lastIndexOf('\\n', at - 1) + 1;
  const newline = text.indexOf('\\n', at);
  let start;
  if (step > 0) {
    if (newline < 0) return text.length;
    start = newline + 1;
  } else {
    if (lineStart === 0) return 0;
    start = lineStart === 1 ? 0 : text.lastIndexOf('\\n', lineStart - 2) + 1;
  }
  const end = text.indexOf('\\n', start);
  const to = Math.min(start + (at - lineStart), end < 0 ? text.length : end);
  /* サロゲートの対の間には置かない */
  const code = text.charCodeAt(to);
  return to > start && code >= 0xdc00 && code <= 0xdfff ? to - 1 : to;
}

/**
 * Home・End で移る所：カーソルのある列（横書きは行）の頭・末。折り返した段落では、段落ではなく
 * 見えている列の端（打つ面・組んで書く面と同じ）。空の行なら動かさない。
 * 折り返しの列の末は、末の字の前に置く（うしろは次の列の頭に描かれる。rlCaretAcross と同じ）
 */
function rlColumnEdge(chars, caret, text, at, vertical, toEnd) {
  const lineStart = at === 0 ? 0 : text.lastIndexOf('\\n', at - 1) + 1;
  const newline = text.indexOf('\\n', at);
  const lineEnd = newline < 0 ? text.length : newline;
  const across = function (c) { return vertical ? [c.left, c.right] : [c.top, c.bottom]; };
  const inLine = chars.filter(function (c) {
    const r = across(c);
    return c.i >= lineStart && c.i < lineEnd && r[1] > r[0];
  });
  if (inLine.length === 0) return at;
  const c0 = across(caret);
  const caretMiddle = (c0[0] + c0[1]) / 2;
  const gap = function (c) {
    const r = across(c);
    return caretMiddle < r[0] ? r[0] - caretMiddle : caretMiddle > r[1] ? caretMiddle - r[1] : 0;
  };
  let nearest = inLine[0];
  for (let k = 0; k < inLine.length; k++) if (gap(inLine[k]) < gap(nearest)) nearest = inLine[k];
  const n = across(nearest);
  const middle = (n[0] + n[1]) / 2;
  const column = inLine.filter(function (c) {
    const r = across(c);
    return middle >= r[0] - 0.5 && middle <= r[1] + 0.5;
  });
  if (!toEnd) return column[0].i;
  const last = column[column.length - 1];
  return last.i + last.n >= lineEnd ? lineEnd : last.i;
}

/**
 * 隣の列（横書きは行）の、同じ高さ（横書きは同じ左右の位置）へ移るときのカーソル。
 * 字をこの欄が描くので、ブラウザは列を渡ってくれない。描いた字の四隅から列を組み立てて選ぶ。
 * - caret：いまのカーソルの印の四隅。goal：続けて押したときに覚えておく高さ（初めは null）
 * - step：1 なら次の列、-1 なら前の列。先に列が無ければ本文の末・頭（打つ面と同じ）
 * - 改行だけの空の列にも止まる（改行の字は、列の幅があれば列に数える）
 */
function rlCaretAcross(chars, caret, textLength, vertical, step, goal) {
  const across = function (c) { return vertical ? [c.left, c.right] : [c.top, c.bottom]; };
  const along = function (c) { return vertical ? [c.top, c.bottom] : [c.left, c.right]; };
  const target = typeof goal === 'number' ? goal : along(caret)[0];
  const columns = [];
  chars.forEach(function (c) {
    const r = across(c);
    if (!(r[1] > r[0])) return;
    const middle = (r[0] + r[1]) / 2;
    for (let k = 0; k < columns.length; k++) {
      if (middle >= columns[k].lo - 0.5 && middle <= columns[k].hi + 0.5) { columns[k].chars.push(c); return; }
    }
    columns.push({ lo: r[0], hi: r[1], chars: [c] });
  });
  /* 読む順：縦書きは右の列が先、横書きは上の行が先 */
  columns.sort(function (p, q) { return vertical ? q.lo - p.lo : p.lo - q.lo; });
  const c0 = across(caret);
  const middle = (c0[0] + c0[1]) / 2;
  const gap = function (col) { return middle < col.lo ? col.lo - middle : middle > col.hi ? middle - col.hi : 0; };
  let current = -1;
  for (let k = 0; k < columns.length; k++) if (current < 0 || gap(columns[k]) < gap(columns[current])) current = k;
  /* 本文が改行で終わるとき、その先の空の列には字の箱が無い。カーソルがそこにいるのに
     1つ手前の列にいると読むと、前の列へ戻るときに1列飛ばす */
  if (current === columns.length - 1 && current >= 0 && gap(columns[current]) > 0.5) {
    const past = vertical ? middle < columns[current].lo : middle > columns[current].hi;
    if (past) current = columns.length;
  }
  const next = current + step;
  if (current < 0 || next < 0) return { to: 0, goal: target };
  if (next >= columns.length) return { to: textLength, goal: target };
  const column = columns[next].chars.slice().sort(function (p, q) { return along(p)[0] - along(q)[0] || p.i - q.i; });
  for (let k = 0; k < column.length; k++) {
    const c = column[k];
    const r = along(c);
    if (r[1] <= r[0] && c.newline) continue;
    if (target < (r[0] + r[1]) / 2) return { to: c.i, goal: target };
  }
  const last = column[column.length - 1];
  if (last.newline) return { to: last.i, goal: target };
  const after = last.i + last.n;
  if (after >= textLength) return { to: textLength, goal: target };
  /* 列の末の次が改行なら改行の前。そうでなければ折り返しの列なので、末の字の前に置く
     （末の字の後ろは次の列の頭に描かれ、次に押したとき2列進んでしまう） */
  const following = chars.filter(function (c) { return c.i === after; })[0];
  return { to: following && following.newline ? after : last.i, goal: target };
}

/**
 * 押した点から、カーソルを置く位置を決める（字をこの欄が描くので、ブラウザは置いてくれない）。
 * 押した点にいちばん近い列（横書きは行）を選び、その中で押した位置に置く。
 * 字の上下のまん中より上ならその字の前、どの字よりも先なら列の末（改行で終わる列は改行の前）
 */
function rlCaretFromPoint(chars, x, y, vertical) {
  const across = function (c) { return vertical ? [c.left, c.right] : [c.top, c.bottom]; };
  const along = function (c) { return vertical ? [c.top, c.bottom] : [c.left, c.right]; };
  const pAcross = vertical ? x : y;
  const pAlong = vertical ? y : x;
  /* 大きさの無い字（改行の字が大きさ0で返る環境がある）は、列を決めるのには使わない */
  const visible = chars.filter(function (c) { return c.right > c.left || c.bottom > c.top; });
  if (visible.length === 0) return chars.length > 0 ? chars[chars.length - 1].i : undefined;
  const distance = function (c) {
    const r = across(c);
    return pAcross < r[0] ? r[0] - pAcross : pAcross > r[1] ? pAcross - r[1] : 0;
  };
  let nearest = visible[0];
  for (let k = 0; k < visible.length; k++) if (distance(visible[k]) < distance(nearest)) nearest = visible[k];
  const col = across(nearest);
  const middle = (col[0] + col[1]) / 2;
  const column = chars
    .filter(function (c) {
      const r = across(c);
      return middle >= r[0] - 0.5 && middle <= r[1] + 0.5;
    })
    .sort(function (p, q) { return along(p)[0] - along(q)[0] || p.i - q.i; });
  for (let k = 0; k < column.length; k++) {
    const c = column[k];
    const r = along(c);
    if (r[1] <= r[0] && c.newline) continue;
    if (pAlong < (r[0] + r[1]) / 2) return c.i;
  }
  const last = column[column.length - 1];
  return last.newline ? last.i : last.i + last.n;
}

/**
 * カーソルの印が欄の見える所に入るよう、欄を転がす量（x：横、y：縦。正なら右・下へ）。
 * モバイル版は窓ごと送るが、ここは欄そのものが転がる（縦書きは横へ転がる）ので、量の計算だけを借りた。
 * **外へ出ていなければ 0。** margin は、外へ出た印を内側へ入れるときの余裕で、端に近いだけなら動かさない
 * （画面の offRect と同じ）。partly なら、印の3分の1が見えていれば外とみなさない
 */
function rlRevealDelta(caret, pane, margin, partly) {
  const axis = function (lo, hi, min, max) {
    if (partly && Math.min(hi, max) - Math.max(lo, min) >= (hi - lo) / 3) return 0;
    if (hi > max) return hi - (max - margin);
    if (lo < min) return lo - (min + margin);
    return 0;
  };
  return {
    x: axis(caret.left, caret.right, pane.left, pane.right),
    y: axis(caret.top, caret.bottom, pane.top, pane.bottom),
  };
}

/**
 * 右の入力欄の1回の受け持ち。hooks は原稿エディターの台本が渡す：
 * - commit(text)：打つ面の値を揃えて send する（current と同じなら送らない・送ったら履歴に覚える）
 * - isOwnEcho・forgetSent・setEditBase・current：打つ面と同じ関数・値
 * - defer(fn)：1周まわす（setTimeout 0）
 * - tellContext(start, end, text, selection)：ページが受け持った書き換えを EditContext へ伝える
 * - tellSelection(start, end)：選んだ範囲を EditContext へ伝える（範囲のあるときだけ呼ぶ）。伝えると、
 *   次に打った字・変換はその範囲と替わって届く（textupdate の updateRange）
 * - render(outside)：描き直す。outside は、打ったのでなく外から届いた本文のとき
 * - tcyRuns(text)：縦中横にする字の並び（縦書きのときだけ。規則は core/tateChuYoko.ts の1つ）
 *
 * **縦中横は描き方とカーソルの移動（moveCaret）だけの話**で、本文（text）・書き換えの位置・
 * EditContext へ伝える位置は、いつも本文の字の位置のまま。打つ・消す・確定・入れ直しの
 * あとのカーソルも動かさない
 */
function rlCreateSession(initialText, hooks) {
  /* anchor は選び始めた端。selection（カーソル）と同じなら、選んでいない */
  let state = { text: initialText, selection: initialText.length, anchor: initialText.length, composing: false, formats: [] };
  /* 変換中に外から届いた本文。確定してから片づける */
  let pending = null;
  /*
    打つ面の値と同じだと分かっている本文（最後に送った・入れ直した・揃えた本文）。
    欄の字がこれと違う間は、まだ送っていない字がある（確定の合図から送るまでの1周など）
  */
  let synced = initialText;
  /*
    変換中に押されたメモの追加（Ctrl+/）。null でなければ、確定のあとに1度だけ頼む。from は変換を始めたときの
    本文（同じなら、変換は取り消された）、outside は待つ間に外で本文が変わったか
  */
  let memo = null;
  let composedFrom = initialText;

  /** 選んだ範囲を EditContext へ伝える。選んでいなければ、tellContext が伝えたカーソルのまま */
  function tellRange() {
    const range = rlRangeOf(state);
    if (range.start !== range.end) hooks.tellSelection(range.start, range.end);
  }

  /** 本文が入れ替わったあとの選び始めた端。選んでいれば同じ字について行く */
  function anchorAcross(before, text, at) {
    return state.anchor === state.selection ? at : caretAcross(before, text, state.anchor);
  }

  /** 確定した字を送ったあとに呼ぶ。次の変換がもう始まっていれば、それが終わるまで待つ */
  function runMemo(typed) {
    if (memo === null) return;
    /* 取り消した。次の変換が始まっていても、そちらへ持ち越さない */
    if (!typed) { memo = null; return; }
    if (state.composing) return;
    const outside = memo.outside;
    memo = null;
    hooks.addMemo(outside);
  }

  function commitNow() {
    /*
      **打った字を送るなら、溜めた本文は使わない**（組んで書く面と同じ決まり）。溜めた本文は、いま
      打った字を知らない。それで入れ直すと、打った字が欄から一度消え、返事が届く前に次を打つと
      同じ所へ2つの字が入ったことになり、次の字が原稿に入らない（2026-12-24）。拡張機能は、送った字を
      外の変更のあとの本文へ当て直して、両方の入った本文を送り返してくる。
      何も打っていない（取り消した）ときと、溜めた本文が欄の字と同じときは、下の flushPending で入れる
    */
    if (state.text !== synced && pending !== state.text) pending = null;
    hooks.commit(state.text);
    synced = state.text;
  }

  /* 確定のあとに、待たせていた本文を片づける（打つ面の flushPending と同じ） */
  function flushPending() {
    const text = pending;
    pending = null;
    if (text === null) return;
    /* 打った内容のほうを優先する。まだ送っていない字があれば送り直す */
    if (state.text !== hooks.current()) { commitNow(); return; }
    incoming(text);
  }

  /* 外から届いた本文（打つ面の takeIncoming と同じ順で見る） */
  function incoming(text, undoCaret) {
    /* 自分の書き換えの返事は、いつ届いても触らない（変換中なら溜めもしない） */
    if (hooks.isOwnEcho(text)) return 'echo';
    if (state.composing) {
      /* いま入れると変換が壊れる */
      if (text !== state.text) {
        pending = text;
        if (memo !== null) memo.outside = true;
      }
      return 'held';
    }
    if (text === state.text) { hooks.setEditBase(text); return 'same'; }
    /*
      **確定の合図から送るまでの1周は、まだ送っていない字がある。** ここで入れると、確定した語が
      黙って消える（2026-12-24）。変換中と同じに溜め、送る番（commitNow・flushPending）に任せる
    */
    if (state.text !== synced) {
      pending = text;
      if (memo !== null) memo.outside = true;
      return 'held';
    }
    /* 前に溜めた本文は、いま届いたほうより古い */
    pending = null;
    memo = null;
    hooks.forgetSent();
    const before = state.text;
    const at = typeof undoCaret === 'number'
      ? rlClamp(undoCaret, 0, text.length)
      : caretAcross(before, text, state.selection);
    const anchor = typeof undoCaret === 'number' ? at : anchorAcross(before, text, at);
    state = { text: text, selection: at, anchor: anchor, composing: false, formats: [] };
    synced = text;
    hooks.tellContext(0, before.length, text, at);
    tellRange();
    hooks.render(true);
    hooks.setEditBase(text);
    return 'applied';
  }

  function replace(start, end, inserted) {
    state = {
      text: state.text.slice(0, start) + inserted + state.text.slice(end),
      selection: start + inserted.length,
      anchor: start + inserted.length,
      composing: state.composing,
      formats: state.formats,
    };
    hooks.tellContext(start, end, inserted, state.selection);
    hooks.render();
    commitNow();
  }

  return {
    state: function () { return state; },
    isComposing: function () { return state.composing; },
    textUpdate: function (u) {
      const start = rlClamp(u.start, 0, state.text.length);
      const end = rlClamp(u.end, start, state.text.length);
      const text = state.text.slice(0, start) + u.text + state.text.slice(end);
      state = {
        text: text,
        selection: rlClamp(u.selection, 0, text.length),
        anchor: rlClamp(u.selection, 0, text.length),
        composing: state.composing,
        formats: state.formats,
      };
      hooks.render();
      /* 変換中は送らない（確定前の字を本文へ入れると、確定のたびに二重に入る） */
      if (!state.composing) commitNow();
    },
    formatUpdate: function (formats) {
      state = Object.assign({}, state, { formats: formats });
      hooks.render();
    },
    compositionStart: function () {
      composedFrom = state.text;
      state = Object.assign({}, state, { composing: true, formats: [] });
    },
    compositionEnd: function () {
      state = Object.assign({}, state, { composing: false, formats: [] });
      hooks.render();
      /* 確定ぶんの字が合図のあとに来ることがある。1周まわしてから送り、溜めた本文を片づける */
      hooks.defer(function () {
        const typed = memo !== null && state.text !== memo.from;
        commitNow();
        flushPending();
        runMemo(typed);
      });
    },
    /** 変換中にメモの追加を押された。いま足すと変換が切れるので、確定を待つ（何度押しても1度） */
    memoAfterCommit: function () {
      if (state.composing && memo === null) memo = { from: composedFrom, outside: pending !== null };
    },
    /** 欄から焦点が外れた。待たせていたメモの追加はやめる（作者はもう、その行を打っていない） */
    dropMemo: function () { memo = null; },
    /** ページが受け持つキー。受け持ったら true。extend なら（Shift と一緒）、選び始めた端を残して動かす */
    key: function (kind, extend) {
      const at = state.selection;
      const text = state.text;
      const range = rlRangeOf(state);
      const picked = range.start !== range.end;
      if (kind === 'newline') { replace(range.start, range.end, '\\n'); return true; }
      if (kind === 'selectAll') { this.select(0, text.length); return true; }
      /* 選んでいれば、消すキーはどれも選んだ字だけを消す */
      if (picked && ['backspace', 'delete', 'wordBackspace', 'wordDelete'].indexOf(kind) >= 0) {
        replace(range.start, range.end, '');
        return true;
      }
      /* 選んでいるときの ↑↓（1字ずつ）は、動かさずに範囲の端へ寄せて選びを解く（ほかの面と同じ） */
      if (picked && !extend && (kind === 'back' || kind === 'forward')) {
        this.moveCaret(kind === 'back' ? range.start : range.end, kind === 'back' ? -1 : 1);
        return true;
      }
      if (kind === 'backspace') {
        if (at > 0) replace(at - rlPrevLength(text, at), at, '');
        return true;
      }
      if (kind === 'delete') {
        if (at < text.length) replace(at, at + rlNextLength(text, at), '');
        return true;
      }
      if (kind === 'back' || kind === 'forward') {
        const to = kind === 'back'
          ? at - (at > 0 ? rlPrevLength(text, at) : 0)
          : at + (at < text.length ? rlNextLength(text, at) : 0);
        this.moveCaret(to, kind === 'back' ? -1 : 1, extend);
        return true;
      }
      if (kind === 'wordBackspace') {
        if (at > 0) replace(rlWordBack(text, at), at, '');
        return true;
      }
      if (kind === 'wordDelete') {
        if (at < text.length) {
          /* 置き換えはカーソルを消した所の頭へ置く（うしろを消すので、カーソルは動かない） */
          replace(at, rlWordForward(text, at), '');
        }
        return true;
      }
      if (kind === 'wordBack' || kind === 'wordForward') {
        const back = kind === 'wordBack';
        this.moveCaret(back ? rlWordBack(text, at) : rlWordForward(text, at), back ? -1 : 1, extend);
        return true;
      }
      if (kind === 'prevParagraph' || kind === 'nextParagraph') {
        this.moveCaret(rlParagraphStep(text, at, kind === 'nextParagraph' ? 1 : -1), 0, extend);
        return true;
      }
      return false;
    },
    /** 貼り付け（カーソルの位置へ字を入れる。選んでいれば、その字と替える） */
    insert: function (inserted) {
      if (!inserted) return;
      const range = rlRangeOf(state);
      replace(range.start, range.end, inserted);
    },
    /** 範囲を選ぶ（head がカーソルのある端）。本文の外は端へ寄せる */
    select: function (anchor, head) {
      const from = rlSnapOutOfRuns(hooks.tcyRuns(state.text), rlClamp(anchor, 0, state.text.length), anchor <= head ? -1 : 1);
      state = Object.assign({}, state, { anchor: from });
      this.moveCaret(head, anchor <= head ? 1 : -1, true);
    },
    /**
     * カーソルの移動。縦中横の中には止めない（dir は動いた向き。略すと近い側）。
     * extend なら、選び始めた端を残して範囲を伸ばす。略すと選びを解く
     */
    moveCaret: function (to, dir, extend) {
      const at = rlSnapOutOfRuns(hooks.tcyRuns(state.text), rlClamp(to, 0, state.text.length), dir || 0);
      state = Object.assign({}, state, { selection: at, anchor: extend ? state.anchor : at });
      hooks.tellContext(at, at, '', at);
      tellRange();
      hooks.render();
    },
    incoming: incoming,
    /**
     * 打つ面の値に揃える（右の入力欄の外の操作——右クリックの品書きなど——が打つ面の値を
     * 書き換えて送ったとき）。送り済みの本文なので、送り直さない。変換中は触らない。
     * **まだ送っていない字があるときも触らない**——確定の合図から送るまでの1周のあいだ、
     * 打つ面の値は確定前の本文なので、揃えると確定した語が消える
     */
    adopt: function (text) {
      if (state.composing || text === state.text) return;
      if (state.text !== synced) return;
      const before = state.text;
      const at = caretAcross(before, text, state.selection);
      state = { text: text, selection: at, anchor: anchorAcross(before, text, at), composing: false, formats: [] };
      synced = text;
      hooks.tellContext(0, before.length, text, at);
      tellRange();
      hooks.render();
    },
  };
}
`;
