/**
 * 原稿（note）へ作者の画像を入れる口の、画面の部品（作者の頼み 2026-12-20。設計書6.69「画像を入れる口」）。
 *
 * **`noteSurfaceScript.ts` の部品へ足すだけ**（note の面の印があるときだけ埋まる）。
 *
 * - 受け口は3つ：貼り付け（Ctrl+V）・ドラッグ・ボタン。行き先は2つ：扉絵の枠と、文中のカーソルの所
 * - どの受け口から来ても、同じ道を通る：中身の頭の印で種類を見る → 大きさを見る → 扉絵なら 1280×670 の
 *   PNG に描き直す → 拡張機能へ渡して保存（`features/noteImageHost.ts`）→ 文中なら行を足す
 * - 保存が済んでから本文に行を足す（逆だと、まだ無い画像の行になる）。行は打った字と同じ道
 *   （`noteApplyText`）で、1回の Ctrl+Z で戻る
 * - 待つ間は作者が打ち続けてよい。頼んだ所を本文の変わりに合わせてずらして持ち（`notePicFollow`）、
 *   **焦点もカーソルも動かさずに**足す。決められなくなったら入れずに、画像の置き場所を出す
 * - **黙って何も起きない、を作らない。** 受けないときは理由を下の帯に1行出す
 *
 * 文字列の決まりは `noteSurfaceScript.ts` と同じ（バッククォートも、ドル記号と波かっこの並びも置かない）。
 */

import { NOTE_IMAGE_LIMITS, NOTE_IMAGE_RULES_SOURCE, NOTE_IMAGE_SIGNATURES } from "../core/noteImage";

export const NOTE_IMAGE_CSS = [
  "",
  "/* ── 画像を入れる口（設計書6.69。定義は views/noteImageScript.ts） ── */",
  "#noteCoverPick { display: block; margin: -10px 0 12px auto; }",
  "#noteCoverPick[hidden], #noteImagePick[hidden] { display: none; }",
  "#noteCoverFrame.drop, #noteCover.drop .nc-box, #compose.note-drop, #write.note-drop { outline: 2px solid var(--vscode-focusBorder, #0078d4); outline-offset: -2px; }",
  // Ctrl+V を受けるためだけの、見えない置き場（下の notePicArm）
  "#notePicBox { position: fixed; left: 0; top: 0; width: 1px; height: 1px; overflow: hidden; opacity: 0; pointer-events: none; }",
].join("\n");

/** 上の列のボタン（［扉絵］の前） */
export const NOTE_IMAGE_BUTTON_HTML = '  <button id="noteImagePick">画像</button>';
/** 扉絵の枠のすぐ下 */
export const NOTE_COVER_PICK_HTML = '  <button id="noteCoverPick">画像の選択</button>';
export const NOTE_IMAGE_BOX_HTML = '<div id="notePicBox" contenteditable="true" tabindex="-1" aria-hidden="true"></div>';

const IMAGE_BODY = String.raw`
  const notePicButton = document.getElementById("noteImagePick");
  const notePicCoverButton = document.getElementById("noteCoverPick");
  const notePicBox = document.getElementById("notePicBox");
  /** 拡張機能の返事を待っている頼み（番号 → 頼み） */
  const notePicAsks = {};
  var notePicSeq = 0;
  /** 扉絵の1枚を通している最中か（2枚目を重ねない。上書きの確かめの窓が2つ出る） */
  var notePicCoverBusy = false;
  var notePicEditorMode = false;

  /** 知らせ。扉絵の窓が開いていれば、窓の中にも出す（窓の後ろの帯は見えない） */
  function notePicSay(text) {
    note.textContent = text;
    if (!noteCoverPanel.hidden) noteCoverSay(text);
  }
  function notePicMega(bytes) { return Math.round(bytes / 1024 / 1024) + "MB"; }

  /** 種類。中身の頭の印だけで決める（core/noteImage.ts の表） */
  function notePicSniff(bytes) {
    for (const entry of notePicSignatures) {
      if (bytes.length < entry.head.length) continue;
      if (entry.head.every(function (value, i) { return value === null || bytes[i] === value; })) return entry.mime;
    }
    return "";
  }

  function notePicAsk(message, ask) {
    notePicSeq += 1;
    notePicAsks[notePicSeq] = ask;
    ask.seq = notePicSeq;
    message.seq = notePicSeq;
    vscode.postMessage(message);
  }

  /* ── 中身をそろえる ── */

  /**
   * ファイルの中身を読む。{ images: [{ name, bytes }], problems }。
   * **読む前に大きさを見る**（申告の大きさ。読んだあとに種類を見る）
   */
  async function notePicRead(files, limit) {
    const images = [];
    const problems = [];
    for (const file of files) {
      const name = file.name || "";
      if (file.size > limit) {
        problems.push("「" + name + "」は" + notePicMega(limit) + "を超えているので入れていません");
        continue;
      }
      try {
        images.push({ name: name, bytes: new Uint8Array(await file.arrayBuffer()) });
      } catch (error) {
        problems.push("「" + name + "」を読み込めませんでした");
      }
    }
    return { images: images, problems: problems };
  }

  function notePicUnreadable(name) {
    return "「" + name + "」は PNG・JPEG・GIF・WebP の画像として読み込めないため入れていません";
  }

  /** 絵として開く。開けなければ理由を投げる（中身のおかしい絵を置くと、note に貼ったときに初めて分かる） */
  async function notePicOpen(image, mime) {
    const head = mime === "" ? null : notePicHead(image.bytes);
    if (head === null) throw notePicUnreadable(image.name);
    if (head.width * head.height > notePicMaxPixels) {
      throw "「" + image.name + "」は縦横が大きすぎるので入れていません（" + head.width + "×" + head.height + "）";
    }
    try {
      // blob: の絵は CSP が許していないので、場所を作らずに直に復元する
      return { bitmap: await createImageBitmap(new Blob([image.bytes], { type: mime })), moving: head.moving };
    } catch (error) {
      vscode.postMessage({ type: "log", text: "画像：「" + image.name + "」を開けませんでした：" + String(error) });
      throw notePicUnreadable(image.name);
    }
  }
  /** 作者へ出す理由（notePicOpen などが投げた字）。ほかの失敗はログへ書き、読めない扱いにする */
  function notePicReason(name, error) {
    if (typeof error === "string") return error;
    vscode.postMessage({ type: "log", text: "画像：「" + name + "」を描けませんでした：" + String(error) });
    return notePicUnreadable(name);
  }

  /** 絵を 1280×670 に描く。真ん中を残して端を切り落とす */
  function notePicDrawCover(bitmap) {
    const w = bitmap.width;
    const h = bitmap.height;
    const canvas = document.createElement("canvas");
    canvas.width = noteCoverW;
    canvas.height = noteCoverH;
    const ctx = canvas.getContext("2d");
    // 透けた絵は、note で地の色が変わらないように白の上に置く
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, noteCoverW, noteCoverH);
    ctx.imageSmoothingQuality = "high";
    const scale = Math.max(noteCoverW / w, noteCoverH / h);
    ctx.drawImage(bitmap, (noteCoverW - w * scale) / 2, (noteCoverH - h * scale) / 2, w * scale, h * scale);
    return { canvas: canvas, cut: Math.abs(w * noteCoverH - h * noteCoverW) > Math.max(w, h) };
  }

  /** 絵を描き直したバイト列。置ける大きさに収まるまで縮める。{ bytes, small } */
  async function notePicRedraw(bitmap, type, name) {
    let scale = 1;
    for (let tries = 0; tries < 12; tries++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(function (resolve) { canvas.toBlob(resolve, type, 0.92); });
      if (!blob) break;
      if (blob.size <= notePicBodyMax) return { bytes: new Uint8Array(await blob.arrayBuffer()), small: scale < 1 };
      // 大きさは画素の数にほぼ比例する。少し小さめを狙って、くり返しを減らす
      scale *= Math.min(0.9, Math.sqrt(notePicBodyMax / blob.size) * 0.95);
    }
    throw "「" + name + "」は置ける大きさに縮められないので入れていません";
  }

  /** 文中に置ける形にする。{ bytes, notes }。置けなければ理由を投げる */
  async function notePicFit(image) {
    const mime = notePicSniff(image.bytes);
    const opened = await notePicOpen(image, mime);
    try {
      const large = image.bytes.length > notePicBodyMax;
      if (!large && mime !== "image/webp") return { bytes: image.bytes, notes: [] };
      if (large && opened.moving && mime !== "image/webp") {
        throw "「" + image.name + "」は動く絵なので縮められず、入れていません（動く絵は" + notePicMega(notePicBodyMax) + "まで）";
      }
      // 投稿ヘルパーは本文の WebP を受けないので、PNG に直して置く
      const made = await notePicRedraw(opened.bitmap, mime === "image/jpeg" ? mime : "image/png", image.name);
      const notes = [];
      if (large || made.small) notes.push("「" + image.name + "」は大きいので縮めて入れました。元のファイルは変えていません");
      if (opened.moving) notes.push("「" + image.name + "」は動く絵ですが、止めた絵で入れました");
      return { bytes: made.bytes, notes: notes };
    } finally {
      opened.bitmap.close();
    }
  }

  /* ── 扉絵 ── */

  function notePicCanCover() {
    if (notePicEditorMode || noteCoverFrame.disabled) {
      notePicSay("編集者モードでは扉絵を替えられません");
      return false;
    }
    if (notePicCoverBusy || noteCoverWaiting !== "") {
      notePicSay("前の扉絵がまだ処理中です。完了後に、もう一度入れてください");
      return false;
    }
    return true;
  }

  function notePicCoverDone() {
    notePicCoverBusy = false;
    noteCoverSetBusy("");
  }

  /** images の1枚目を扉絵にする（呼ぶ前に notePicCoverBusy を立てておく） */
  async function notePicCoverImage(images, problems) {
    if (images.length === 0) {
      notePicCoverDone();
      if (problems.length > 0) notePicSay(problems.join("。"));
      return;
    }
    const image = images[0];
    let made = null;
    try {
      const opened = await notePicOpen(image, notePicSniff(image.bytes));
      try {
        made = notePicDrawCover(opened.bitmap);
      } finally {
        opened.bitmap.close();
      }
      if (opened.moving) problems.push("動く絵のため、止めた絵にしています");
    } catch (error) {
      notePicCoverDone();
      notePicSay(notePicReason(image.name, error));
      return;
    }
    notePicSay("扉絵を保存しています");
    notePicAsk(
      { type: "noteImageCover", dataUrl: made.canvas.toDataURL("image/png") },
      { kind: "cover", cut: made.cut, extra: problems }
    );
  }

  /** 貼られた・落とされたファイルを扉絵に */
  async function notePicCoverFiles(files) {
    if (!notePicCanCover()) return;
    notePicCoverBusy = true;
    noteCoverSetBusy("image");
    const read = await notePicRead(files.slice(0, 1), notePicCoverSource);
    if (files.length > 1) read.problems.push("扉絵にするのは最初の1枚だけです");
    await notePicCoverImage(read.images, read.problems);
  }

  function notePicTakeCover(message, ask) {
    notePicCoverDone();
    if (message.kind === "saved") {
      // 出来た絵は枠に出る。窓は枠を隠しているので閉じる
      noteCoverPanel.hidden = true;
      notePicSay(
        ["扉絵を " + message.relative + " に保存しました" +
          (ask.cut ? "（" + noteCoverW + "×" + noteCoverH + " に合わせて、真ん中を残して端を切り落としています）" : "")]
          .concat(ask.extra).join("。")
      );
    } else {
      notePicSay(message.kind === "failed" && typeof message.message === "string" ? message.message : "扉絵は替えていません");
    }
  }

  /* ── 文中 ── */

  /** 文中へ入れてよいか。だめなら理由を出して false */
  function notePicCanBody() {
    const reason = notePicBodyBlock();
    if (reason === "") return true;
    notePicSay(reason);
    return false;
  }
  /** 入れられない理由（入れてよければ空）。頼むときと、保存が済んで行を足すときの2回見る */
  function notePicBodyBlock() {
    if (notePicEditorMode) return "編集者モードでは画像を入れられません";
    if (composing) return "変換の途中のため、画像を入れていません";
    if (rlOn) return "右傍線の入力欄では、画像を入れられません";
    // 名前を変える間も校閲と同じ止め方をするので、先に見る（校閲のせいにしない）
    if (renameHeld) return "ファイル名を変えている途中のため、画像を入れていません。少し待ってから、もう一度入れてください";
    if (refuseWhileReviewLocked()) return "編集者が校閲中のため、画像を入れられません";
    if (composeOn && composeOpenChunks.length > 0) return "傍点の語の中には画像を入れられません。語の外にカーソルを置いてください";
    return "";
  }

  /*
    ── 頼んだ所を覚えておく ──

    画像を読む・選ぶ窓を待つ・保存する間も、作者は打ち続ける。頼んだ所（本文の中の位置）を、本文が変わるたびに
    ずらして持つ（決まりは core/noteImage.ts の notePicMove）。いまのカーソルの所へ入れる作りだと、
    続きを打っている文の途中に画像が割り込む
  */
  /** 待っている頼みの所。{ text, start, end, at, typed（頼んだあとに作者が打った）, order }。at が負なら、もう分からない */
  var notePicPlaces = [];
  var notePicOrder = 0;

  function notePicText() { return composeOn ? composeDomToNotation(compose) : write.value; }

  /** 本文の変わりに合わせて、待っている所をずらす。変換の途中の字は数えない（終わってから見る） */
  function notePicFollow() {
    if (notePicPlaces.length === 0 || composing) return;
    if (composeOn) composeInvalidate();
    const text = notePicText();
    for (const place of notePicPlaces) {
      if (place.text === text) continue;
      const lineOf = function (all, at) { return all.slice(notePicRow(all, at)).split("\n", 1)[0]; };
      const moved = place.at < 0 ? -1 : notePicMove(place.text, text, place.at);
      // 頼んだ行に打ち足したら、カーソルは打っている所のまま残す（notePicInsert）
      if (moved < 0 || lineOf(place.text, place.at) !== lineOf(text, moved)) place.typed = true;
      place.start += moved - place.at;
      place.end += moved - place.at;
      place.at = moved;
      place.text = text;
    }
  }
  function notePicForget(place) {
    notePicPlaces = notePicPlaces.filter(function (one) { return one !== place; });
  }
  // 打つ・組み直す・外から届く、のどれでも字の部品が変わる。打つ面（textarea）は input で見る
  new MutationObserver(function () {
    // 変換が終わった直後は、消えた記号を戻す直し（noteComposedMend）が先
    if (notePicPlaces.length > 0) setTimeout(notePicFollow, 10);
  }).observe(compose, { childList: true, characterData: true, subtree: true });
  write.addEventListener("input", notePicFollow);
  // どこを打っても「打った」とみなす。カーソルの位置だけで見ると、外からの書き換えのあとで
  // たまたま頼んだ所と同じになり、打っている作者のカーソルを画像の下へ動かしてしまう
  function notePicTouched() {
    for (const place of notePicPlaces) place.typed = true;
  }
  compose.addEventListener("input", notePicTouched);
  write.addEventListener("input", notePicTouched);

  /**
   * いま入れる所（本文の中の位置）。取れなければ null。
   * **選んである字は消さず、その後ろへ入れる**（画像と引き換えに字が消えると、気づきにくい）
   */
  function notePicPlace() {
    const now = noteCaretNow();
    if (now.start < 0) return null;
    // 太字から抜けたばかりなら、カーソルは閉じの記号の後ろ（noteFormatAsk と同じ）
    const at = noteLeftStays() && now.text === noteLeft.text ? noteLeft.to : now.end;
    return { text: now.text, start: now.start, end: now.end, at: at, typed: false, order: 0 };
  }

  /**
   * 入れる所の種類。"" はそのまま入れてよい所、"below" は行を割らずに下へ入れる所（題の行・1行のメモ）。
   * ほかは、入れられない理由
   */
  function notePicSpot(text, at) {
    const lines = text.split("\n");
    const row = text.slice(0, at).split("\n").length - 1;
    if (row < noteTitleFrom) return "頭書きの中には画像を入れられません。本文にカーソルを置いてください";
    const memo = memoScanLines(lines, MEMO_MARKERS).blocks.find(function (block) {
      return block.start <= row && row <= block.end;
    });
    if (memo && memo.start < memo.end) return "メモの中には画像を入れられません。メモの外にカーソルを置いてください";
    const spot = notePasteSpot(text, at, at, memoClassesOf, composeNotation, noteImageShown, noteTitleFrom);
    if (spot === "code") return "コードの囲みの中には画像を入れられません。囲みの外にカーソルを置いてください";
    return spot === "title" || memo ? "below" : "";
  }

  /** 入れる所を控える。入れられなければ理由を出して null */
  function notePicStart() {
    if (!notePicCanBody()) return null;
    const place = notePicPlace();
    if (place === null) {
      notePicSay("画像を入れる所にカーソルを置いてください");
      return null;
    }
    const spot = notePicSpot(place.text, place.at);
    if (spot !== "" && spot !== "below") {
      notePicSay(spot);
      return null;
    }
    notePicOrder += 1;
    place.order = notePicOrder;
    notePicPlaces.push(place);
    return place;
  }

  /** 中身をそろえて保存を頼む */
  async function notePicBodyImages(images, problems, place) {
    const ready = [];
    let total = 0;
    for (const image of images) {
      let made;
      try {
        made = await notePicFit(image);
      } catch (error) {
        problems.push(notePicReason(image.name, error));
        continue;
      }
      if (ready.length >= notePicBodyCount || total + made.bytes.length > notePicBodyTotal) {
        problems.push("1回に入れられるのは" + notePicBodyCount + "枚・合計" + notePicMega(notePicBodyTotal) + "までです");
        break;
      }
      total += made.bytes.length;
      problems.push.apply(problems, made.notes);
      ready.push({ name: image.name, bytes: made.bytes });
    }
    if (ready.length === 0) {
      notePicForget(place);
      if (problems.length > 0) notePicSay(problems.join("。"));
      return;
    }
    notePicSay("画像を保存しています");
    notePicAsk({ type: "noteImageSave", images: ready }, { kind: "body", place: place, extra: problems });
  }

  async function notePicBodyFiles(files) {
    const place = notePicStart();
    if (place === null) return;
    const read = await notePicRead(files, notePicBodySource);
    await notePicBodyImages(read.images, read.problems, place);
  }

  /** 保存は済んだが行を足せなかったときの知らせ（画像のファイルは残っている） */
  function notePicOrphan(images, reason) {
    notePicSay(
      reason + "。画像は " + images.map(function (image) { return image.relative; }).join("・") +
        " に保存しましたが、本文には入れていません"
    );
  }

  /** 行を足すのを待っている画像。変換が終わったときと、少しおきに試す */
  var notePicWaiting = [];
  /** 打っている間を待つ上限（ミリ秒）。過ぎたら、入れずに置き場所を出す */
  const notePicPatience = 60000;
  function notePicTry() {
    const waiting = notePicWaiting;
    notePicWaiting = [];
    for (const one of waiting) notePicInsert(one.images, one.ask, one.since);
  }
  document.addEventListener("compositionend", function () { setTimeout(notePicTry, 20); }, true);

  /** 保存した画像の行を、頼んだ所へ足す。作者がほかの所を打っていれば、焦点もカーソルもそのままにする */
  function notePicInsert(images, ask, since) {
    /*
      変換中は DOM に触れない。傍点の語を開いている間と、題を足す返事を待つ間も、本文を組み直さない。
      名前を変えている間は、済むまで待つ：変われば画面ごと閉じて拡張機能が置き場所を知らせ、
      変わらなければ止めが戻る（上限つき）ので、そこで入れる
    */
    const busy = composing || noteTitlePending || (composeOn && composeOpenChunks.length > 0);
    if (renameHeld || (busy && Date.now() - since < notePicPatience)) {
      if (notePicWaiting.length === 0) setTimeout(notePicTry, 100);
      notePicWaiting.push({ images: images, ask: ask, since: since });
      return;
    }
    notePicFollow();
    const place = ask.place;
    notePicForget(place);
    const reason = notePicAdd(images, place);
    if (reason === "") notePicSay(["画像を入れました"].concat(ask.extra).join("。"));
    else notePicOrphan(images, reason);
    // 拡張機能は、この知らせが来ないまま画面が閉じたら、自分で置き場所を出す
    vscode.postMessage({ type: "noteImagePlaced", seq: ask.seq });
  }

  /** 行を足す。足せなければ理由を返す */
  function notePicAdd(images, place) {
    const block = notePicBodyBlock();
    if (block !== "") return block;
    if (place.at < 0) return "待つ間に本文が変わり、入れる所が分からなくなりました";
    const now = noteCaretNow();
    const text = now.text;
    const at = place.at;
    const spot = notePicSpot(text, at);
    if (spot !== "" && spot !== "below") return spot;
    const lines = images.map(function (image) { return "![" + image.alt + "](" + image.src + ")"; }).join("\n");
    let from = at;
    let edit;
    if (spot === "below") {
      from = text.indexOf("\n", at);
      if (from < 0) from = text.length;
      edit = { text: text.slice(0, from) + "\n" + lines + text.slice(from), end: from + 1 + lines.length };
    } else {
      edit = notePasteEdit(text, at, at, lines, false, memoClassesOf, composeNotation, noteImageShown);
    }
    // 足した行が画像の行として読める所か（読めなければ、字だけが残って絵が出ない）
    const after = edit.text.split("\n");
    const last = edit.text.slice(0, edit.end).split("\n").length - 1;
    const infos = noteLineInfos(after, memoClassesOf(after), function () { return true; });
    for (let i = last - images.length + 1; i <= last; i++) {
      if (!infos[i] || infos[i].kind !== "image") return "ここには画像の行を足せません";
    }
    const added = edit.text.length - text.length;
    const lineStart = notePicRow(text, at);
    const above = edit.text.slice(lineStart, lineStart + lines.length) === lines;
    const shift = function (pos) {
      return above ? (pos >= lineStart ? pos + added : pos) : pos > from ? pos + added : pos;
    };
    // 画面の場所を先に覚える（行を組んだ時点で絵が出る。次の update で同じ物が届く）
    for (const image of images) if (image.uri) noteImageUris[image.src] = image.uri;

    const active = document.activeElement;
    // 頼んだときのまま待っていたら、続きを画像の下に打てるようにする
    const still = !place.typed && now.start === place.start && now.end === place.end &&
      (active === null || active === document.body || active === compose || active === write || active === notePicButton);
    const next = still ? notePicNextRow(edit.text, edit.end) : { text: edit.text, at: -1 };
    const quiet = !still || !document.hasFocus();
    const apply = function () {
      if (still) noteApplyText(next.text, next.at, next.at, quiet);
      else noteApplyText(next.text, now.start < 0 ? -1 : shift(now.start), now.start < 0 ? -1 : shift(now.end), quiet);
    };
    if (quiet) noteKeepSteady(apply, shift);
    else apply();

    // ほかに待っている頼みの所。同じ所へ頼んだ物は、頼んだ順に並べる
    for (const other of notePicPlaces) {
      if (other.at < 0) continue;
      const to = other.at !== at ? shift(other.at) : other.order > place.order ? edit.end : at;
      other.start += to - other.at;
      other.end += to - other.at;
      other.at = to;
      other.text = next.text;
    }
    return "";
  }

  /**
   * 入れたあとのカーソルの所。**続けて打った字が画像の行に付くと、行が画像でなくなる**ので、下の行へ送る。
   * 下に行が無いか、下が見出しや箇条書きなど（頭に字を足すと崩れる行）なら、空の行を足してそこへ
   */
  function notePicNextRow(text, end) {
    if (end >= text.length) return { text: text + "\n", at: end + 1 };
    const below = text.slice(end + 1).split("\n", 1)[0];
    const lines = text.slice(0, end + 1 + below.length).split("\n");
    const info = noteLineInfos(lines, memoClassesOf(lines), noteImageShown)[lines.length - 1];
    if (info.kind !== "text" || info.url || /^(?:\*\*|~~)/.test(below)) {
      return { text: text.slice(0, end) + "\n" + text.slice(end), at: end + 1 };
    }
    return { text: text, at: end + 1 };
  }

  /* ── 拡張機能の返事 ── */

  window.addEventListener("message", function (event) {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    if (message.type === "update" && typeof message.editorMode === "boolean") {
      notePicEditorMode = message.editorMode;
      notePicButton.hidden = message.editorMode;
      notePicCoverButton.hidden = message.editorMode;
      return;
    }
    // 右クリックの［貼り付け］と Ctrl+Shift+V は字だけ（拡張機能はクリップボードの絵を読めない）。貼れる道を添える
    if (message.type === "clipboardText" && message.text === "" && note.textContent === "クリップボードに貼れる字がありません") {
      note.textContent += novelaiKeys("。画像は Ctrl+V で貼れます");
      return;
    }
    if (message.type !== "noteImageRead" && message.type !== "noteImageSaved" &&
        message.type !== "noteImageCoverSaved" && message.type !== "noteImageFailed") return;
    const ask = notePicAsks[message.seq];
    delete notePicAsks[message.seq];
    if (!ask) return;
    const said = typeof message.message === "string" ? message.message : "";
    if (message.type === "noteImageFailed") {
      if (ask.kind === "cover") notePicCoverDone();
      else notePicForget(ask.place);
      notePicSay([said].concat(ask.extra || []).join("。"));
      return;
    }
    if (message.type === "noteImageCoverSaved") {
      notePicTakeCover(message, ask);
      return;
    }
    const images = Array.isArray(message.images) ? message.images : [];
    // 型付き配列のまま届くはずだが、ArrayBuffer で届く環境でも読めるように揃える
    for (const image of images) if (image.bytes instanceof ArrayBuffer) image.bytes = new Uint8Array(image.bytes);
    const problems = said === "" ? [] : [said];
    if (message.type === "noteImageRead") {
      if (ask.kind === "cover") void notePicCoverImage(images, problems);
      else void notePicBodyImages(images, problems, ask.place);
      return;
    }
    ask.extra = ask.extra.concat(problems);
    notePicInsert(images, ask, Date.now());
  });

  /* ── ボタン ── */

  notePicButton.addEventListener("mousedown", function (event) { event.preventDefault(); });
  notePicButton.addEventListener("click", function () {
    const place = notePicStart();
    if (place !== null) notePicAsk({ type: "noteImagePick", purpose: "body" }, { kind: "body", place: place, extra: [] });
  });
  function notePicPickCover() {
    if (!notePicCanCover()) return;
    notePicCoverBusy = true;
    noteCoverSetBusy("image");
    notePicAsk({ type: "noteImagePick", purpose: "cover" }, { kind: "cover", extra: [] });
  }
  notePicCoverButton.addEventListener("click", notePicPickCover);
  document.getElementById("noteCoverFile").addEventListener("click", notePicPickCover);

  /* ── 貼り付け ── */

  /**
   * 貼る物が画像だけなら、そのファイル。字も載っていれば空（Word・表計算から写した物は字を優先する。
   * 今までの貼り付けに任せる）。ウェブの絵を写したときの text/html は img が1つあるだけで、字は無い
   */
  function notePicFilesOnly(data) {
    const files = data ? Array.from(data.files || []) : [];
    if (files.length === 0 || data.getData(COMPOSE_NOTATION_FLAVOR)) return [];
    const plain = data.getData("text/plain").trim();
    const html = data.getData("text/html");
    if (plain !== "") {
      // Mac の Finder は、写したファイルの名前を字としても載せる
      const names = files.map(function (file) { return file.name; }).join("\n").normalize("NFC");
      return html === "" && plain.split(/\r\n?|\n/).join("\n").normalize("NFC") === names ? files : [];
    }
    if (html !== "") {
      const seen = new DOMParser().parseFromString(html, "text/html").body;
      if (seen && seen.textContent.trim() !== "") return [];
    }
    return files;
  }

  /** 扉絵の枠で Ctrl+V を押したか（貼り付けの知らせを待っている間だけ、待ちの印） */
  var notePicArmed = null;
  function notePicDisarm() {
    if (notePicArmed === null) return;
    clearTimeout(notePicArmed.timer);
    const back = notePicArmed.back;
    notePicArmed = null;
    notePicBox.textContent = "";
    if (document.activeElement === notePicBox && back && back.focus) back.focus();
  }
  /*
    枠はボタンなので、そのままでは VS Code の Ctrl+V（中で execCommand("paste") を呼ぶ）が効かない
    ——貼れるのは、字を打てる所に焦点があるときだけ。押した瞬間に、見えない打てる所へ焦点を移して受ける。
    扉絵の窓が開いているときも、字を打つ欄の外なら同じ
  */
  /** 字を打てる欄か（焦点があれば、Ctrl+V はその欄のもの） */
  function notePicTypes(element) {
    return !!element && (element.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(element.tagName));
  }
  window.addEventListener("keydown", function (event) {
    if (event.key !== "v" && event.key !== "V" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    if (event.isComposing || event.repeat) return;
    const target = document.activeElement;
    const onFrame = target === noteCoverFrame || target === notePicCoverButton;
    // 窓の後ろに隠れた本文に焦点が残っているだけのときは、窓へ貼ったとみなす
    const behind = target === write || compose.contains(target);
    if (!onFrame && (noteCoverPanel.hidden || (notePicTypes(target) && !behind))) return;
    notePicDisarm();
    notePicArmed = {
      back: target,
      timer: setTimeout(function () {
        notePicDisarm();
        notePicSay("貼り付けた画像を取得できませんでした。［画像の選択］から入れてください");
      }, 1500),
    };
    notePicBox.focus({ preventScroll: true });
  }, true);

  // 書く面の受け口（書式つきの貼り付け）より先に見る。画像だけでなければ何もせず、今までの道に任せる
  document.addEventListener("paste", function (event) {
    const target = event.target;
    const inBox = notePicArmed !== null || notePicBox.contains(target);
    const files = notePicFilesOnly(event.clipboardData);
    if (inBox) {
      event.preventDefault();
      event.stopImmediatePropagation();
      notePicDisarm();
      if (files.length === 0) notePicSay("クリップボードに画像がありません。扉絵は替えていません");
      else void notePicCoverFiles(files);
      return;
    }
    if (files.length === 0) return;
    const inBody = target === write || compose.contains(target);
    const inPanel = noteCoverPanel.contains(target);
    if (!inBody && !inPanel && target !== noteTitleInput) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (inBody) void notePicBodyFiles(files);
    else if (inPanel) void notePicCoverFiles(files);
    else notePicSay("題の欄には画像を入れられません。本文か扉絵の枠に貼ってください");
  }, true);

  /* ── ドラッグ ── */

  /** 落とす先（"cover" 扉絵・"body" 文中・"" どちらでもない） */
  function notePicZone(target) {
    if (noteCoverPanel.contains(target)) return "cover";
    if (target === noteCoverFrame || noteCoverFrame.contains(target) || target === notePicCoverButton) return "cover";
    return target === write || compose.contains(target) ? "body" : "";
  }
  function notePicMarkDrop(zone) {
    noteCoverFrame.classList.toggle("drop", zone === "cover");
    noteCoverPanel.classList.toggle("drop", zone === "cover");
    compose.classList.toggle("note-drop", zone === "body");
    write.classList.toggle("note-drop", zone === "body");
  }
  /** ファイル（か、その場所）を引いてきたか。字を引いているときは今までの動きに任せる */
  function notePicCarries(data) {
    const types = data ? Array.from(data.types || []) : [];
    return types.indexOf("Files") >= 0 || types.indexOf("application/vnd.code.uri-list") >= 0;
  }
  document.addEventListener("dragover", function (event) {
    if (!notePicCarries(event.dataTransfer)) return;
    // 止めないと drop が起きない（本文の外では、ブラウザが絵を開いて画面が消えるのも防ぐ）
    event.preventDefault();
    const zone = notePicZone(event.target);
    event.dataTransfer.dropEffect = zone === "" ? "none" : "copy";
    notePicMarkDrop(zone);
  }, true);
  document.addEventListener("dragleave", function (event) {
    if (event.relatedTarget === null) notePicMarkDrop("");
  }, true);

  /** 落とした所へカーソルを置く（書く面だけ。打つ面はブラウザが位置を教えないので、今のカーソルのまま） */
  function notePicCaretAt(event) {
    if (!composeOn) return;
    const range = document.caretRangeFromPoint(event.clientX, event.clientY);
    if (!range || !compose.contains(range.startContainer)) return;
    compose.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    noteKeepCaretVisible();
  }

  document.addEventListener("drop", function (event) {
    notePicMarkDrop("");
    const data = event.dataTransfer;
    if (!notePicCarries(data)) return;
    const zone = notePicZone(event.target);
    const files = Array.from(data.files || []);
    // VS Code のエクスプローラーからは場所だけが届く。画像の名前でなければ今までの道（場所の字）に任せる
    const uris = files.length > 0 ? [] : (data.getData("application/vnd.code.uri-list") || data.getData("text/uri-list"))
      .split(/\r\n?|\n/).map(function (line) { return line.trim(); })
      .filter(function (line) { return line !== "" && line.charAt(0) !== "#"; });
    if (zone === "body" && files.length === 0 &&
        !uris.some(function (uri) { return /\.(?:png|jpe?g|gif|webp|svg)$/i.test(uri); })) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (zone === "") return;
    if (files.length === 0 && uris.length === 0) {
      notePicSay("落とされた物に画像がありません");
      return;
    }
    if (zone === "cover") {
      if (files.length > 0) {
        void notePicCoverFiles(files);
      } else if (notePicCanCover()) {
        notePicCoverBusy = true;
        noteCoverSetBusy("image");
        notePicAsk({ type: "noteImageUris", purpose: "cover", uris: uris }, { kind: "cover", extra: [] });
      }
      return;
    }
    if (notePicBodyBlock() === "") notePicCaretAt(event);
    if (files.length > 0) {
      void notePicBodyFiles(files);
      return;
    }
    const place = notePicStart();
    if (place !== null) notePicAsk({ type: "noteImageUris", purpose: "body", uris: uris }, { kind: "body", place: place, extra: [] });
  }, true);
`;

/** 画面の台本（扉絵の窓の台本のあとに足す。窓の部品を使う） */
export const NOTE_IMAGE_SOURCE =
  "\n  /* ══ 画像を入れる口（設計書6.69。部品は views/noteImageScript.ts） ══ */\n" +
  `  var notePicSignatures = ${JSON.stringify(NOTE_IMAGE_SIGNATURES)};\n` +
  `  var notePicBodySource = ${NOTE_IMAGE_LIMITS.bodySourceBytes};\n` +
  `  var notePicBodyMax = ${NOTE_IMAGE_LIMITS.bodyBytes};\n` +
  `  var notePicBodyCount = ${NOTE_IMAGE_LIMITS.bodyCount};\n` +
  `  var notePicBodyTotal = ${NOTE_IMAGE_LIMITS.bodyTotal};\n` +
  `  var notePicCoverSource = ${NOTE_IMAGE_LIMITS.coverSourceBytes};\n` +
  `  var notePicMaxPixels = ${NOTE_IMAGE_LIMITS.sourcePixels};\n` +
  NOTE_IMAGE_RULES_SOURCE +
  IMAGE_BODY;
