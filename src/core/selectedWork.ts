import { isSamePath } from "./pathText";

/**
 * 選んだ作品（設計書6.124.5）。**「いまの作品」は、拡張機能の中でここ1か所だけが持つ。**
 *
 * ## なぜ1か所にするか
 *
 * 簡単ステップメニュー・相談・作品一覧・開いている原稿が、それぞれ別に「いまの作品」を
 * 持っていて、メニューで作品を選んでも相談は前の作品のまま答えていた。写しを持たせず、
 * どの画面もここを読み、替わった知らせもここから受け取る。
 *
 * ## 覚えは3通り
 *
 * - `undefined`：まだ何も覚えていない（入れたばかり）
 * - `CLOSED_WORK`：作者が作品を閉じた。1作品しか無くても、自動では選ばない
 * - それ以外：選んだ作品の ID
 *
 * ## 「登録に無い」は、読むときに導くだけで覚えには書かない
 *
 * 起動の直後は、作品の一覧がまだそろっていないことがある（編集者モードの参加した作品は
 * フォルダーの印を読み終えるまで分からない）。そこで覚えを消すと、次に開いたときに
 * 作者の選んだ作品が失われる。覚えはそのままにして、一覧に無い間だけ「選んでいない」と答える。
 *
 * VS Code API に依存しない。
 */

/** 「作品を閉じた」の覚え。作品の ID は空にならないので、どの作品とも重ならない */
export const CLOSED_WORK = "";

/**
 * 覚えと作品の一覧から、いまの作品を導く。
 *
 * 1作品しか無ければ、選ぶ手間を取らせない。ただし作者が閉じたときは選ばない。
 */
export function resolveSelectedWork<T extends { id: string }>(
  works: readonly T[],
  savedId: string | undefined
): T | undefined {
  if (savedId === CLOSED_WORK) return undefined;
  if (works.length === 1) return works[0];
  return works.find((work) => work.id === savedId);
}

/** 覚えておく先（製品では globalState） */
export interface SelectedWorkMemory {
  read(): string | undefined;
  write(value: string): void;
  /**
   * 1つにまとめる前に、相談が別に持っていた覚え。`read()` が空のときだけ使う。
   * 一度でも選ぶか閉じれば `read()` が埋まるので、そのあとは読まれない
   */
  readLegacy?(): string | undefined;
}

/**
 * 替わった理由。
 * - `"chosen"`：作者が選んだ
 * - `"file"`：別の作品のファイルが前に出た
 * - `"closed"`：作者が作品を閉じた
 * - `"list"`：作品の登録が増減した・編集者モードの切り替えで、出せる作品が変わった
 */
export type SelectedWorkChangeReason = "chosen" | "file" | "closed" | "list";

export interface SelectedWorkDeps<T extends { id: string }> {
  /** いま選べる作品。編集者モードでは参加した作品だけ */
  works(): readonly T[];
  /** そのファイルが属する作品の ID（入れ子なら内側） */
  workIdOfFile(filePath: string): string | undefined;
  memory?: SelectedWorkMemory;
}

type Listener = (reason: SelectedWorkChangeReason) => void;

export class SelectedWork<T extends { id: string }> {
  private savedId: string | undefined;
  /** 最後に知らせた作品。登録の増減で答えが変わったかを見るのに使う */
  private announcedId: string | undefined;
  /** 最後に前へ出たファイル（どの作品にも属さないものを含む） */
  private frontPath: string | undefined;
  /**
   * そのファイルの作品へ合わせ終えたか。作品の一覧がまだそろわず合わせられなかった
   * ときは false のまま残し、次に同じファイルへ戻ったときに合わせる
   */
  private frontApplied = false;
  private readonly listeners = new Set<Listener>();

  constructor(private readonly deps: SelectedWorkDeps<T>) {
    this.savedId = deps.memory?.read() ?? deps.memory?.readLegacy?.();
    this.announcedId = this.id();
  }

  /** いまの作品。選んでいなければ undefined */
  work(): T | undefined {
    return resolveSelectedWork(this.deps.works(), this.savedId);
  }

  id(): string | undefined {
    return this.work()?.id;
  }

  /** 覚えの生の値（`resolveSelectedWork` へ渡す用）。いまの作品を知るには `work()` を使う */
  saved(): string | undefined {
    return this.savedId;
  }

  /** いま選べる作品か（編集者モードでは、参加していない作品は選べない） */
  has(id: string): boolean {
    return this.deps.works().some((work) => work.id === id);
  }

  /**
   * 作者が作品を選んだ。
   *
   * 一覧に無い ID も受け取る。参加・登録の直後は、一覧の側があとから追いつくため
   * （追いつくまでは「選んでいない」と答える）。
   */
  select(id: string): void {
    this.remember(id);
    this.announce("chosen");
  }

  /** 作者が作品を閉じた */
  close(): void {
    this.remember(CLOSED_WORK);
    this.announce("closed");
  }

  /**
   * ファイルが前に出た。別の作品のファイルなら、その作品へ合わせる。
   *
   * **前と同じファイルなら何もしない。** パネルやメニューを触って原稿へ戻るだけでも
   * 知らせは来る。そのたびに合わせると、作者がメニューで選び直した作品や、閉じた作品が、
   * 原稿に触れた瞬間に元へ戻ってしまう。
   *
   * @param restored 起動したときに、もう前に出ていたファイル。作品を閉じたまま VS Code を
   *   終えたのなら、同じファイルが戻ってきただけなので、閉じたままにする
   */
  frontFile(filePath: string, options: { restored?: boolean } = {}): void {
    const same =
      this.frontPath !== undefined && isSamePath(this.frontPath, filePath);
    if (same && this.frontApplied) return;
    this.frontPath = filePath;
    const id = this.deps.workIdOfFile(filePath);
    this.frontApplied = id !== undefined && this.has(id);
    if (id === undefined || !this.frontApplied) return;
    if (options.restored && this.savedId === CLOSED_WORK) return;
    this.remember(id);
    this.announce("file");
  }

  /** 選べる作品の一覧が変わった。覚えには触らず、答えが変わったときだけ知らせる */
  worksChanged(): void {
    this.announce("list");
  }

  onDidChange(listener: Listener): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => void this.listeners.delete(listener) };
  }

  private remember(value: string): void {
    if (this.savedId === value) return;
    this.savedId = value;
    this.deps.memory?.write(value);
  }

  private announce(reason: SelectedWorkChangeReason): void {
    const id = this.id();
    if (id === this.announcedId) return;
    this.announcedId = id;
    for (const listener of [...this.listeners]) listener(reason);
  }
}
