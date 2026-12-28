/**
 * 文書に未保存があるか・同期先があるかを、原稿エディターの画面へ知らせる口
 * （上の［保存］の字。設計書6.124.4）。
 *
 * **同じ値は送り直さない。** 打鍵・保存・タブの出入りのたびに見に来るので、替わったときだけ送る。
 * `resend` は覚えを捨てて送り直す（画面が読み込み直した・裏にいる間の便を取りこぼしたかも
 * しれないとき）。画面がまだ動き出していない間は送らず、覚えもしない——覚えると、
 * 動き出したあとに「もう送った」ことになって届かない。
 */
export interface DocStateReporter {
  report(): void;
  resend(): void;
}

/** 旗1つを、替わったときだけ画面へ送る */
export function createFlagReporter(deps: {
  /** 画面が動き出していて、送れば受け取れるか */
  isReady(): boolean;
  read(): boolean;
  post(value: boolean): void;
}): DocStateReporter {
  let sent: boolean | undefined;
  const report = (): void => {
    if (!deps.isReady()) return;
    const value = deps.read();
    if (value === sent) return;
    sent = value;
    deps.post(value);
  };
  return {
    report,
    resend: () => {
      sent = undefined;
      report();
    },
  };
}

export function createDocStateReporter(deps: {
  isReady(): boolean;
  isUnsaved(): boolean;
  post(unsaved: boolean): void;
}): DocStateReporter {
  return createFlagReporter({ isReady: deps.isReady, read: deps.isUnsaved, post: deps.post });
}
