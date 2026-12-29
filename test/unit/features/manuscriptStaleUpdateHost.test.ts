import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";

/**
 * 画面へ送る本文に「この画面の便を何番まで裁き終えたか」を添える（設計書6.25.9。2026-11-02）。
 *
 * 面を押して前へ出したときの送り直し（onDidChangeViewState → send）が、打った字の便を
 * 当てる前の本文を読んで送り、画面が打つ前の本文で描き直していた（打った字が0.1〜0.2秒
 * 消えた）。画面の側の門は `views/manuscriptStaleUpdate.test.ts`。
 *
 * 源の形で見張る（`resolveCustomTextEditor` を代役で組むには依存が多すぎる。
 * `manuscriptSendOrder.test.ts`・`manuscriptConflictSendNow.test.ts` と同じやり方）。
 */
const source = readFileSync("src/features/manuscriptEditor.ts", "utf8");

function between(startMark: string, endMark: string, from = 0): string {
  const start = source.indexOf(startMark, from);
  const end = source.indexOf(endMark, start + startMark.length);
  expect(start, `${startMark} が見つからない（形が変わったらこのテストを直す）`).toBeGreaterThan(-1);
  expect(end, `${endMark} が見つからない`).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("本文に添える番号", () => {
  test("send は、本文を読んだ直後に番号を読み、待ちを挟まずに添えて送る", () => {
    const body = between("const send = async (): Promise<void> => {", "docKey: key,");
    const readText = body.indexOf("const text = toLf(document.getText());");
    const readSeq = body.indexOf("const textHandledSeq = handledSeq;");
    const post = body.indexOf("await panel.webview.postMessage({");
    expect(readText).toBeGreaterThan(-1);
    expect(readSeq).toBeGreaterThan(readText);
    expect(post).toBeGreaterThan(readSeq);
    // 本文と番号のあいだに待ちを挟まない（挟むと、本文は古いのに番号だけ進む）
    expect(body.slice(readText, readSeq)).not.toContain("await ");
    expect(body.slice(post)).toContain("handledSeq: pageSeq.toPage(textHandledSeq),");
  });

  // 計算そのものは core/pageSeq.test.ts。ここは、番号の出入りが全部そこを通っていることを見る
  test("画面が読み込み直しても、番号を通しで数える（どの出入りでも直す）", () => {
    expect(between('case "ready":', "break;")).toContain("pageSeq.restarted();");
    expect(between('case "edit":', "break;")).toContain("seq: pageSeq.receive(message.seq)");
    expect(source).toContain("panel.webview.postMessage({ ...ack, seq: pageSeq.toPage(ack.seq) })");
    const save = between("private async saveFromButton(", "await runSaveRequest(");
    // 受付を返す待ちの間に読み込み直すと土台が変わるので、待つ前に直す
    expect(save.indexOf("const lastEdit = pageSeq.fromPage(target);")).toBeGreaterThan(-1);
    expect(save.indexOf("const lastEdit = pageSeq.fromPage(target);")).toBeLessThan(save.indexOf("await "));
    expect(source).toContain("waitApplied: () => tracker.waitFor(lastEdit, SAVE_APPLY_WAIT_MS)");
  });
});

describe("番号を進める時機", () => {
  const apply = between("const applyScreenEdit = async (item: SentEdit): Promise<ApplyOutcome> => {", "const queueEdit = createEditQueue");

  test("当てる便は、当て終えてから進める（先に進めると、番号は新しいのに本文は打つ前になる）", () => {
    // 当てるのは applyWithRebase の中（断られたら今の文書へ当て直す。core/screenEditRetry.ts）
    const applyAt = apply.indexOf("await applyWithRebase({");
    expect(applyAt).toBeGreaterThan(-1);
    expect(apply.indexOf("this.applyEdit(document, text)")).toBeGreaterThan(applyAt);
    const settled = apply.indexOf('let result = attempted ?? "failed";');
    expect(settled).toBeGreaterThan(applyAt);
    expect(apply.indexOf("markHandled(item);", settled)).toBeGreaterThan(settled);
    // 当てている間・当て直しを待っている間には進めない
    const inFlight = apply.slice(applyAt, apply.indexOf('if (decision.kind === "conflict") {'));
    expect(inFlight).not.toContain("markHandled(");
  });

  test("重なって控えへ回すときは、今の本文を送る前に進める（送った本文を画面が捨てない）", () => {
    const conflictBranch = between('if (decision.kind === "conflict") {', 'return "conflict";');
    expect(conflictBranch.indexOf("markHandled(item);")).toBeGreaterThan(-1);
    expect(conflictBranch.indexOf("markHandled(item);")).toBeLessThan(conflictBranch.indexOf("sendNow();"));
  });

  /*
    断られ続けた便は、文書に画面の知らない変更があるなら控えへ回す（2026-12-23）。送り直しに
    任せると、次に届く本文で画面が組み直され、打った字がどこにも残らない
  */
  test("当て直しても入らず、文書が変わっていたら、送る前に進めて控えへ回す", () => {
    // 最後の1回を断られた間の変更も見る（decision は当てる前の本文での判断）
    expect(apply).toContain("const screenIsBehind = decision.rebased || toLf(document.getText()) !== before;");
    const branch = between('if (result === "failed" && screenIsBehind) {', 'return "conflict";');
    expect(branch).toContain("ledger.rememberRejected(item.text, decision.baseKey);");
    expect(branch.indexOf("markHandled(item);")).toBeGreaterThan(-1);
    expect(branch.indexOf("markHandled(item);")).toBeLessThan(branch.indexOf("sendNow();"));
  });

  test("文書は、当てる直前に毎回読み直す（待ちを挟まない）", () => {
    const decide = between("decide: () => {", "apply: (text) =>");
    expect(decide).toContain("before = toLf(document.getText());");
    expect(decide).toContain("return ledger.decide(item, before);");
    expect(decide).not.toContain("await ");
  });

  test("編集部が校閲中で入れないときも、送る前に進める", () => {
    const locked = between("if (await this.lockedByEditor(document)) {", 'return "conflict";');
    expect(locked.indexOf("markHandled(item);")).toBeGreaterThan(-1);
    expect(locked.indexOf("markHandled(item);")).toBeLessThan(locked.indexOf("sendNow();"));
  });

  // 覚え直さないと、入っていない字の控えの帯を画面が下ろす（core/screenEditRebase.test.ts に理由）
  test("原稿へ入れなかった便は、どの道でも「入れなかった」と台帳に覚える", () => {
    const locked = between("if (await this.lockedByEditor(document)) {", 'return "conflict";');
    expect(locked).toContain("ledger.rememberRejected(");
    expect(locked).not.toMatch(/if \(\w*[dD]ecision\.kind/);
    expect(between("if (await lateEdits.route(", 'return "conflict";')).toContain("ledger.rememberRejected(");
    const thrown = between("const queueEdit = createEditQueue<SentEdit>(", "} finally {");
    expect(thrown).toContain("ledger.rememberRejected(item.text, item.base);");
  });

  test("差の無い便でも、裁く前の本文を送っていたら送り直す", () => {
    expect(apply).toContain('if (result === "noop" && handledSeqSent < handledSeq) sendNow();');
  });

  test("当てる途中で投げた便も裁いたことにする（画面が本体の本文を受け取れなくならない）", () => {
    const queue = between("const queueEdit = createEditQueue<SentEdit>(", "combineSentEdits(older, newer, textFingerprint)");
    const fin = queue.indexOf("} finally {");
    expect(fin).toBeGreaterThan(-1);
    expect(queue.slice(fin)).toContain("markHandled(item);");
  });
});
