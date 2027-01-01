import * as vscode from "vscode";
import { introductionOf } from "../core/characterIntroduction";
import { fromUri } from "../core/paths";
import * as path from "../core/paths";
import { WorkRegistry } from "../core/workRegistry";
import { CharacterStore } from "../core/characterStore";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
} from "../core/abilityStore";
import { AbilitySystemStore } from "../core/abilityStore";
import {
  TermIndex,
  expandNameVariants,
  type TermEntry,
  type TermKind,
} from "../core/termIndex";
import { TERM_COLORS } from "../core/termColors";
import { clearSeriesCache, loadSeriesTerms } from "../core/seriesSettings";
import { TERM_LABELS } from "../core/manuscriptRender";
import { TypingPause } from "../core/typingPause";
import { SUPPORTED_EXTENSIONS, type WorkEntry } from "../models/types";
import type { Character } from "../models/character";
import type { Ability } from "../models/ability";
import type { Location } from "../models/location";
import type { Organization } from "../models/organization";
import { keysForHost } from "../core/keyLabels";

/**
 * 本文中の用語を色分けし、ホバーで設定を表示する。
 *
 * 種類ごとに色を変えるのは、人名か地名かを一目で区別するため。
 * 同じ青一色だと、地の文で「図書塔」と「灯」が並んだときに
 * どちらが人物か分からない。
 *
 * **色の定義はここに置かない。** `core/termColors.ts` の1つを、原稿
 * エディタ・設定資料パネルのタブと分け合う——以前はここに16進を書き、
 * 原稿エディタ側が「同じ色を使う」という注釈つきで写していた。**写しは
 * 片方だけが直る日が来る。** 見出しの語も `core/manuscriptRender.ts`
 * の1つだけを使う。
 */

interface WorkSettings {
  index: TermIndex;
  characters: Map<string, Character>;
  abilities: Map<string, Ability>;
  locations: Map<string, Location>;
  organizations: Map<string, Organization>;
  abilityTerm: string;
}

/**
 * **打鍵が止まってから付け直すまでの待ち時間**（作者の報告、2026-09-23）。
 *
 * 標準エディターでは日本語の変換中の文字も打鍵ごとに本文へ入る。以前は
 * 150ms 後に本文の装飾を付け直しており、変換候補を選んでいる最中に
 * 割り込んで「入力が飛ぶ」ことがあった。800ms は、変換中の打鍵の間隔
 * （ふつう 100〜300ms）より十分長く、打ち終えてから色が付くまでを
 * 待たされたと感じにくい長さとして選んだ。
 */
export const HIGHLIGHT_TYPING_PAUSE_MS = 800;

/**
 * 打鍵以外（タブの切り替え・スクロール・設定の保存）で付け直すまでの待ち時間。
 * 本文は変わっていないので、変換に割り込む心配は無い。早く色が付くほうがよい
 */
export const HIGHLIGHT_VIEW_DELAY_MS = 150;

/** 装飾1種類ぶんの「付けるもの」と、前回と比べるための控え */
interface KindDecorations {
  options: vscode.DecorationOptions[];
  keys: string[];
}

export class TermHighlighter implements vscode.Disposable {
  private readonly decorations = new Map<
    TermKind,
    vscode.TextEditorDecorationType
  >();
  /** 作品ごとの索引。作品を切り替えるたびに読み直さない */
  private readonly cache = new Map<string, WorkSettings>();
  /**
   * 作品ごとの、いま読んでいる途中のもの。起動の直後は、話・用語の色・帯が続けて同じ作品を求めるので、
   * 読むのは1回にする。**控えを捨てるときは一緒に捨てる**（古い中身を、あとから求めた相手に渡さない）
   */
  private readonly loading = new Map<string, Promise<WorkSettings | undefined>>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly pause = new TypingPause(() => {
    void this.refresh();
  });
  /**
   * **最後に付けた装飾の控え。** 同じものをもう一度付けない。
   *
   * `setDecorations` は、中身が同じでも VS Code 側の描き直しを起こす。
   * 作品の外のファイル（作者が入力飛びを見たのは、作品の外の長い
   * Markdown だった）では、以前は打鍵のたびに「空の装飾」を付け直していた。
   * 控えは1つのエディターぶんだけ持ち、エディターが替わったら捨てる
   * （隠れたエディターの装飾が残っているかは VS Code 次第なので、
   * 替わったら一度は必ず付け直す）。
   */
  private applied:
    | { editor: vscode.TextEditor; signatures: Map<TermKind, string> }
    | undefined;

  constructor(private readonly registry: WorkRegistry) {
    for (const [kind, color] of Object.entries(TERM_COLORS)) {
      this.decorations.set(
        kind as TermKind,
        vscode.window.createTextEditorDecorationType({
          light: { color: color.light },
          dark: { color: color.dark },
        })
      );
    }

    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor(() => {
        this.applied = undefined;
        this.pause.schedule(HIGHLIGHT_VIEW_DELAY_MS);
      }),
      // スクロール。**打鍵中に届いたものは、打鍵が止まるまで待つ**
      // （最後の行で打つと画面が送られて、この知らせも一緒に来る）
      vscode.window.onDidChangeTextEditorVisibleRanges(() =>
        this.pause.schedule(HIGHLIGHT_VIEW_DELAY_MS)
      ),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document === vscode.window.activeTextEditor?.document) {
          this.pause.typed(HIGHLIGHT_TYPING_PAUSE_MS);
        }
      }),
      // 設定JSONが保存されたら索引を作り直す
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (path.extname(document.fileName).toLowerCase() === ".json") {
          this.forget();
          // ホバーの紹介文も変わりうるので、範囲が同じでも付け直す
          this.applied = undefined;
          this.pause.schedule(HIGHLIGHT_VIEW_DELAY_MS);
        }
      })
    );
  }

  /** 抽出後など、設定が変わったときに呼ぶ */
  invalidate(): void {
    this.forget();
    // つないだ作品から借りた語も控えてあるので、一緒に捨てる（設計書6.95）
    clearSeriesCache();
    this.applied = undefined;
    this.pause.schedule(HIGHLIGHT_VIEW_DELAY_MS);
  }

  private forget(): void {
    this.cache.clear();
    this.loading.clear();
  }

  async refresh(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;

    const ext = path.extname(editor.document.fileName).toLowerCase();
    if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) {
      this.clear(editor);
      return;
    }

    const work = await this.findWork(fromUri(editor.document.uri));
    if (!work) {
      this.clear(editor);
      return;
    }

    const settings = await this.load(work);
    if (!settings || settings.index.size === 0) {
      this.clear(editor);
      return;
    }

    // 画面に出ている範囲だけを装飾する。
    // 73万字の作品全体を毎回走査するとスクロールが引っかかる。
    const ranges = new Map<TermKind, KindDecorations>();
    for (const kind of this.decorations.keys()) {
      ranges.set(kind, { options: [], keys: [] });
    }

    for (const visible of editor.visibleRanges) {
      // 前後に余白を取り、スクロール直後の未装飾を減らす
      const start = new vscode.Position(
        Math.max(0, visible.start.line - 50),
        0
      );
      const end = editor.document.lineAt(
        Math.min(editor.document.lineCount - 1, visible.end.line + 50)
      ).range.end;
      const region = new vscode.Range(start, end);
      const offset = editor.document.offsetAt(start);
      const text = editor.document.getText(region);

      for (const match of settings.index.find(text)) {
        const range = new vscode.Range(
          editor.document.positionAt(offset + match.start),
          editor.document.positionAt(offset + match.end)
        );
        const bucket = ranges.get(match.entry.kind);
        if (!bucket) continue;
        bucket.options.push({
          range,
          hoverMessage: buildHover(match.entry, settings),
        });
        // 同じ位置でも、別の人・別の呼び方ならホバーが変わるので控えに含める
        bucket.keys.push(
          `${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}:${match.entry.id}:${match.entry.text}`
        );
      }
    }

    this.apply(editor, ranges);
  }

  /**
   * 装飾を付ける。**前回と同じ種類は付け直さない**（作者の報告、2026-09-23）。
   *
   * 打鍵が止まってから付け直すようにしても、変換候補を眺めて手が止まれば
   * 付け直しは走る。そのとき中身が変わっていなければ、VS Code に何も
   * 渡さないのがいちばん割り込まない。
   */
  private apply(
    editor: vscode.TextEditor,
    ranges: Map<TermKind, KindDecorations>
  ): void {
    const previous =
      this.applied?.editor === editor ? this.applied.signatures : undefined;
    const signatures = new Map<TermKind, string>();
    for (const [kind, decoration] of this.decorations) {
      const bucket = ranges.get(kind) ?? { options: [], keys: [] };
      const signature = bucket.keys.join("\n");
      signatures.set(kind, signature);
      if (previous?.get(kind) === signature) continue;
      editor.setDecorations(decoration, bucket.options);
    }
    this.applied = { editor, signatures };
  }

  /**
   * カーソル位置にある用語を返す。
   *
   * 本文をクリックしたとき、その人物の資料を右側に出すために使う。
   * 装飾と違って画面の見える範囲に限らないが、行単位で照合するので
   * 走査量は小さい。
   */
  async termAt(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<{ work: WorkEntry; entry: TermEntry } | undefined> {
    const ext = path.extname(document.fileName).toLowerCase();
    if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) return;

    const work = await this.findWork(fromUri(document.uri));
    if (!work) return;

    const settings = await this.load(work);
    if (!settings || settings.index.size === 0) return;

    const line = document.lineAt(position.line);
    const column = position.character;

    for (const match of settings.index.find(line.text)) {
      // 語の直後にカーソルがある場合も、その語を指しているとみなす
      if (match.start <= column && column <= match.end) {
        return { work, entry: match.entry };
      }
    }
    return undefined;
  }

  /**
   * 装飾を外す。**既に外してあれば何もしない**——作品の外のファイルでは、
   * 最初に一度外したあとは、打鍵しても VS Code に何も渡さない
   */
  private clear(editor: vscode.TextEditor): void {
    this.apply(editor, new Map());
  }

  /** 開いているファイルが属する作品を探す */
  private async findWork(filePath: string): Promise<WorkEntry | undefined> {
    const works = this.registry.list();
    // 深い作品フォルダを先に見て、入れ子の場合に内側を選ぶ
    const sorted = [...works].sort(
      (a, b) => b.folderPath.length - a.folderPath.length
    );
    return sorted.find((work) => path.isPathInside(work.folderPath, filePath));
  }

  /**
   * ファイルが属する作品と、その用語索引を返す。
   *
   * **原稿エディタ（設計書6.25）のために開けた口。** あちらは
   * `TextEditor` の装飾が使えない（画面を自前で組み立てているため）ので、
   * 索引そのものを借りて、HTMLの側で色を当てる。**索引の作り方を
   * 2つに分けない**——分けると、色が付く語と付かない語がここと食い違う。
   */
  async indexFor(
    filePath: string
  ): Promise<{ work: WorkEntry; index: TermIndex } | undefined> {
    const work = await this.findWork(filePath);
    if (!work) return undefined;
    const settings = await this.load(work);
    if (!settings) return undefined;
    return { work, index: settings.index };
  }

  private async load(work: WorkEntry): Promise<WorkSettings | undefined> {
    const cached = this.cache.get(work.id);
    if (cached) return cached;
    const going = this.loading.get(work.id);
    if (going) return going;

    const started = this.read(work).then((settings) => {
      // 読んでいる間に控えが捨てられていたら、残さない（古い中身になっている）
      if (this.loading.get(work.id) === started) {
        this.loading.delete(work.id);
        if (settings) this.cache.set(work.id, settings);
      }
      return settings;
    });
    this.loading.set(work.id, started);
    return started;
  }

  /** 設定資料を読んで索引を作る。**投げない**（読めなければ undefined） */
  private async read(work: WorkEntry): Promise<WorkSettings | undefined> {
    try {
      const [{ characters }, { records: abilities }, { records: locations }, { records: organizations }, system] =
        await Promise.all([
          new CharacterStore(work).loadAll(),
          createAbilityStore(work).loadAll(),
          createLocationStore(work).loadAll(),
          createOrganizationStore(work).loadAll(),
          new AbilitySystemStore(work).load(),
        ]);

      const entries: TermEntry[] = [];
      for (const character of characters) {
        // モブは数が多く、地の文の普通名詞と重なりやすいので装飾しない
        if (character.isMob) continue;
        // 「マルキオ・イークェス」は本文に「マルキオ」としか出ないことが多い
        for (const text of expandNameVariants([
          character.name,
          ...character.aliases,
        ])) {
          entries.push({
            text,
            kind: "character",
            id: character.id,
            canonicalName: character.name,
            summary: introductionOf(character) ?? undefined,
          });
        }
      }
      for (const location of locations) {
        for (const text of expandNameVariants([
          location.name,
          ...location.aliases,
        ])) {
          entries.push({
            text,
            kind: "location",
            id: location.id,
            canonicalName: location.name,
            summary: location.summary ?? undefined,
          });
        }
      }
      for (const ability of abilities) {
        for (const text of [ability.name, ...ability.aliases]) {
          entries.push({
            text,
            kind: "ability",
            id: ability.id,
            canonicalName: ability.name,
            summary: ability.summary ?? undefined,
          });
        }
      }
      for (const organization of organizations) {
        // 組織名は区切りで分けない。「冒険者ギルド」を
        // 「冒険者」「ギルド」に割ると、無関係な語まで装飾してしまう
        for (const text of [organization.name, ...organization.aliases]) {
          entries.push({
            text,
            kind: "organization",
            id: organization.id,
            canonicalName: organization.name,
            summary: organization.summary ?? undefined,
          });
        }
      }

      /*
        **シリーズでつないだ作品の語も色を付ける**（設計書6.95.3）。

        借りるのは名前と読み仮名だけなので、ホバーに出す紹介は無い。
        代わりに「どの作品から借りたか」を1行だけ添える——相手の中身では
        なく、こちらが組み立てた文なので、ネタバレにならない。

        **自分の資料より後ろに積む。** `TermIndex` は同じ位置なら先に
        入ったほうを残すので、同じ名前があれば自分の資料が勝つ。
      */
      for (const term of await loadSeriesTerms(work)) {
        entries.push({
          text: term.text,
          kind: term.kind,
          // 自分のレコードのidと混ざらない形にする（ホバーで本体を引かせない）
          id: `series:${term.kind}:${term.canonicalName}`,
          canonicalName: term.canonicalName,
          summary: `${term.sourceTitle}にも出てきます`,
        });
      }

      return {
        index: new TermIndex(entries),
        characters: new Map(characters.map((c) => [c.id, c])),
        abilities: new Map(abilities.map((a) => [a.id, a])),
        locations: new Map(locations.map((l) => [l.id, l])),
        organizations: new Map(organizations.map((o) => [o.id, o])),
        abilityTerm: system.abilityTerm || "能力",
      };
    } catch {
      // 設定が壊れていてもハイライトが無いだけで執筆は続けられる。
      // ここでエラーを出すと編集のたびに通知が出てしまう。
      return undefined;
    }
  }

  dispose(): void {
    this.pause.dispose();
    for (const decoration of this.decorations.values()) decoration.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }
}

/**
 * ホバーに出す資料。**紹介だけにする**（作者の指示、2026-08-16）。
 *
 * 以前は役割・性格・外見・一人称・能力・関係・登場話・食い違い・作者メモを
 * すべて並べていた。本文を書いている最中にカーソルが用語へ触れるたび、
 * 十数行の枠が本文の上に覆いかぶさる。**思い出すための機能なのに、
 * 読み直す量のほうが多かった。**
 *
 * 詳細は右クリック →「設定情報を表示」で設定資料集パネルが開く。
 * 同じものを2か所へ出す必要は無い。ここは「これは誰だったか」に
 * 1行で答えるところに絞る。
 *
 * **食い違いの印も出さない。** はじめは「資料ではなく報せだから」と
 * 残したが、作者が要らないと判断した。書いている最中に警告が出ると、
 * それは思い出す助けではなく手を止めさせるものになる。
 * 食い違いは設定資料集パネルの「参考」で見る。
 */
export function buildHover(
  entry: TermEntry,
  settings: {
    characters: Map<string, Character>;
    abilities: Map<string, Ability>;
    locations: Map<string, Location>;
    organizations?: Map<string, Organization>;
    abilityTerm: string;
  }
): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.supportThemeIcons = true;

  const kindLabel =
    entry.kind === "ability" ? settings.abilityTerm : TERM_LABELS[entry.kind];
  md.appendMarkdown(`**${entry.canonicalName}**　_${kindLabel}_\n\n`);

  // 別名で一致した場合、どの呼び方で当たったかを示す。
  // なぜこの語が光っているのかが分からないと、誤検出と区別できない
  if (entry.text !== entry.canonicalName) {
    md.appendMarkdown(`「${entry.text}」として登場\n\n`);
  }

  const record = findRecord(entry, settings);
  if (!record) {
    /*
      **シリーズでつないだ作品から借りた語**（設計書6.95.3）。こちらの
      作品にはレコードが無いので、出せるのは「どの作品の語か」だけである
      ——相手の中身は読んでいない（`entry.summary` はこちらが組み立てた文）。
    */
    if (entry.summary) md.appendMarkdown(`${escapeMarkdown(entry.summary)}\n\n`);
    return md;
  }

  md.appendMarkdown(`${escapeMarkdown(introOf(record))}\n\n`);
  md.appendMarkdown(keysForHost(`_右クリック →「設定情報を表示」で詳しく確認できます_\n`));

  return md;
}

type HoverRecord = Character | Ability | Location | Organization;

function findRecord(
  entry: TermEntry,
  settings: {
    characters: Map<string, Character>;
    abilities: Map<string, Ability>;
    locations: Map<string, Location>;
    organizations?: Map<string, Organization>;
  }
): HoverRecord | undefined {
  if (entry.kind === "character") return settings.characters.get(entry.id);
  if (entry.kind === "organization") {
    return settings.organizations?.get(entry.id);
  }
  if (entry.kind === "location") return settings.locations.get(entry.id);
  return settings.abilities.get(entry.id);
}

/**
 * 1行の紹介を選ぶ。
 *
 * `summary` は抽出時に字数を絞って作られる項目なので、あればそれが最適。
 * **無いことは珍しくない**（古い作品のデータ、作者が手で足した記録）ので、
 * その場合は同じ役目を果たす項目へ落ちる。空の枠を出すよりはよい。
 */
function introOf(record: HoverRecord): string {
  const candidates: Array<string | null | undefined> = [record.summary];
  if ("role" in record) {
    // 人物：役割 →性格 の順。「主人公」だけでも誰か思い出せる
    candidates.push(record.role, record.personality);
  } else if ("description" in record) {
    candidates.push(record.description);
  }

  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return "紹介はまだありません。";
}

/**
 * 本文由来の文字列を出すので、Markdown記法として解釈されないようにする。
 * 「*強調*」のような表記が設定に入っていても、そのまま読めるべき。
 */
function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()#+\-.!|])/g, "\\$1");
}
