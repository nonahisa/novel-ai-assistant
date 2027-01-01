import * as vscode from "vscode";
import * as path from "../core/paths";
import { fromUri } from "../core/paths";
import { isWebRuntime } from "../core/runtime";
import type { WorkEntry } from "../models/types";
import { readWorkConfig } from "../core/workRegistry";
import { scanWork } from "../core/scanner";
import { openGeneratedMarkdown } from "../views/openDocument";
import { markdownTableCellOneLine } from "../core/markdownTableCell";

/**
 * いまの環境で、ファイルに何ができるかを実際に試して並べる（設計書5.8.11）。
 *
 * **憶測で直さないために作った。** ブラウザのVS Code（vscode.dev）で
 * 作品を登録できなかったとき、原因の候補は複数あった——フォルダーが
 * 取れていないのか、ディレクトリを作れないのか、`rename` が無いのか。
 * どれも「たぶんこれだろう」で書き換えられる話ではない。**原稿を守る
 * 仕組みの土台**（`atomicWrite.ts`）に関わるからである。
 *
 * だから**測る**。作者に1回だけ試してもらえば、こちらは事実を得られる。
 *
 * **原稿には一切触れない。** 試すのは作品フォルダーの中に作った
 * 使い捨ての場所だけで、終わったら消す（消せなくても、消し方を伝える）。
 */

/** 試した1つの操作の結果 */
export interface ProbeResult {
  name: string;
  ok: boolean;
  detail?: string;
  /** これが駄目だと何が困るか */
  impact: string;
}

/** 試す場所の名前。作品フォルダーの中に作って、あとで消す */
const PROBE_DIR = ".novelai-probe";

export async function diagnoseWeb(
  /**
   * 登録済みの作品。
   *
   * **「登録できたのに一覧に出ない」を見分けるために要る。** 登録簿に
   * 入っていれば描画側の問題、入っていなければ登録側の問題である。
   * 見た目だけでは、この2つは区別が付かない（2026-08-22、作者の環境）。
   */
  works: readonly WorkEntry[]
): Promise<void> {
  const lines: string[] = ["# ブラウザ版の動作診断", ""];

  lines.push("## 環境", "");
  lines.push(`- 実行環境: ${isWebRuntime() ? "ブラウザ（Nodeなし）" : "手元（Nodeあり）"}`);
  lines.push(`- VS Codeの見え方: ${describeUiKind()}`);

  const folders = vscode.workspace.workspaceFolders ?? [];
  lines.push(`- 開いているフォルダー: ${folders.length}件`);
  for (const folder of folders) {
    lines.push(`  - \`${fromUri(folder.uri)}\``);
  }
  if (folders.length === 0) {
    lines.push(
      "",
      "**フォルダーが1つも開かれていません。** ブラウザ版では、ここから作品を選びます。",
      "vscode.dev でGitHubのリポジトリを開いてから、もう一度お試しください。"
    );
  }

  await appendRegisteredWorks(lines, works);

  // 試す場所を決める。作品が登録されていればその中、無ければ開いているフォルダー
  const base =
    works[0]?.folderPath ?? (folders[0] ? fromUri(folders[0].uri) : undefined);
  if (!base) {
    lines.push("", "試せる場所がないため、ここまでです。");
    await show(lines.join("\n"));
    return;
  }

  lines.push("", `## ファイル操作（\`${base}\` の中で試します）`, "");
  const scheme = path.toUri(base).scheme;
  const writable = vscode.workspace.fs.isWritableFileSystem(scheme);
  lines.push(
    `- 仕組み（scheme）: \`${scheme}\``,
    `- VS Codeの申告する書き込み可否: ${describeWritable(writable)}`,
    ""
  );

  const results = await probeAll(base);
  lines.push("| 操作 | 結果 | これが駄目だと |", "|---|---|---|");
  for (const r of results) {
    const mark = r.ok ? "○" : "×";
    const detail = r.detail ? `<br>${markdownTableCellOneLine(r.detail)}` : "";
    lines.push(`| ${r.name} | ${mark}${detail} | ${r.impact} |`);
  }

  await appendCommandCheck(lines);
  await appendWorkScan(lines, base);

  const failed = results.filter((r) => !r.ok);
  lines.push("", "## まとめ", "");
  if (failed.length === 0) {
    lines.push("**すべて通りました。** ファイル操作は原因ではありません。");
  } else {
    lines.push(`**${failed.length}件が通りませんでした。**`, "");
    for (const r of failed) {
      lines.push(`- **${r.name}** … ${r.impact}`);
    }
  }
  lines.push(
    "",
    "この内容をそのまま開発側へ伝えてください。どこを直せばよいかが決まります。"
  );

  await show(lines.join("\n"));
}

/**
 * 登録簿の中身と、その1件ずつが読めるかを並べる。
 *
 * **「登録できていない」と「登録できたが出せない」は、見た目が同じ。**
 * どちらも作品一覧が空になる（VS Codeは空のツリーに「まだ作品が
 * 登録されていません」を出す）。作者の環境では、作品の設定ファイルは
 * 5件とも作られているのに一覧が空、という形で現れた（2026-08-22）。
 *
 * ここで登録簿を直接見せれば、その先どちらを直せばよいかが決まる。
 */
async function appendRegisteredWorks(
  lines: string[],
  works: readonly WorkEntry[]
): Promise<void> {
  lines.push("", "## 登録済みの作品", "");
  if (works.length === 0) {
    lines.push(
      "**登録簿は空です。** 作品一覧が空なのは、描画ではなく登録の問題です。",
      "",
      "（作品フォルダーに `.aiwriter/config.json` ができているのに",
      "ここが空なら、設定ファイルを書いたあとの登録で失敗しています）"
    );
    return;
  }

  lines.push(`- 登録簿にある数: **${works.length}件**`, "");
  lines.push("| 作品 | 設定 | 走査 | 場所 |", "|---|---|---|---|");
  for (const work of works) {
    let config = "—";
    try {
      const loaded = await readWorkConfig(work);
      config = loaded ? `○ 本文=${loaded.manuscriptDir}` : "無し（既定を使う）";
    } catch (error) {
      config = `**×** ${markdownTableCellOneLine(describeError(error))}`;
    }

    // **一覧と同じ道をたどる。** ここが失敗すると、以前は一覧全体が
    // 空になっていた（0.15.2で1件ずつ切り離した）
    let scan = "—";
    try {
      const result = await scanWork(work);
      scan = `○ ${result.episodes.length}話`;
    } catch (error) {
      scan = `**×** ${markdownTableCellOneLine(describeError(error))}`;
    }

    lines.push(
      `| ${markdownTableCellOneLine(work.title)} | ${config} | ${scan} | \`${markdownTableCellOneLine(
        work.folderPath
      )}\` |`
    );
  }
}

/**
 * コマンドが登録されているか。
 *
 * **`activate()` が途中で失敗すると、画面（作品一覧・操作メニュー）は
 * 出るのにコマンドが登録されない。** ツリーの項目は決まった一覧から
 * 描いているので、押しても何も起きないボタンが並ぶ。
 * 「押したのに何も起きない」の原因を、ここで見分ける。
 */
async function appendCommandCheck(lines: string[]): Promise<void> {
  lines.push("", "## コマンドの登録", "");
  try {
    const all = await vscode.commands.getCommands(true);
    const mine = all.filter((c) => c.startsWith("novelai.")).sort();
    lines.push(`- 登録されている数: **${mine.length}件**`);

    // 作品を足す道が通っているかは、ここが要
    const key = [
      "novelai.addWork",
      "novelai.createWork",
      "novelai.addWorkFromGithub",
      "novelai.diagnoseWeb",
    ];
    lines.push("", "| コマンド | 登録 |", "|---|---|");
    for (const c of key) {
      lines.push(`| \`${c}\` | ${mine.includes(c) ? "○" : "**×**"} |`);
    }
    if (mine.length < 50) {
      lines.push(
        "",
        "**数が少なすぎます。** 拡張機能の起動が途中で止まった可能性があります。"
      );
    }
  } catch (error) {
    lines.push(`- 取得できませんでした: ${describeError(error)}`);
  }
}

/**
 * 作品を探す道を、実際にたどってみせる。
 *
 * 「フォルダから作品を追加」で何が起きるはずだったかを、そのまま再現する
 * （登録はしない）。書庫として何件見つかるか、見つからないならなぜかが分かる。
 */
async function appendWorkScan(lines: string[], base: string): Promise<void> {
  lines.push("", `## 作品を探す（\`${base}\`）`, "");
  try {
    const { scanCollection, describeScan, looksLikeWork } = await import(
      "../core/workCollection.js"
    );

    const self = await looksLikeWork(base);
    lines.push(
      `- このフォルダー自体が作品か: ${self.isWork ? "はい" : "いいえ"}` +
        `（設定ファイル: ${self.hasConfig ? "あり" : "なし"}）`
    );

    const scan = await scanCollection(base, () => false);
    lines.push(`- 判定: \`${scan.kind}\``);
    lines.push(`- 説明: ${describeScan(scan, base)}`);

    if (scan.kind === "collection") {
      lines.push("", "| 作品 | 設定ファイル |", "|---|---|");
      for (const w of scan.works) {
        // 題に縦棒が入っていても表の列がずれないよう、ほかの欄と同じく逃がす
        lines.push(`| ${markdownTableCellOneLine(w.title)} | ${w.hasConfig ? "あり" : "なし"} |`);
      }
    } else if (scan.kind === "no_works") {
      // なぜ見つからないのかを、子フォルダーごとに出す
      lines.push("", "**中のフォルダーを1つずつ見た結果：**", "");
      lines.push("| フォルダー | 本文 | 設定 | .aiwriter |", "|---|---|---|---|");
      try {
        const entries = await vscode.workspace.fs.readDirectory(path.toUri(base));
        for (const [name, kind] of entries) {
          if (kind !== vscode.FileType.Directory) continue;
          if (name.startsWith(".")) continue;
          const child = path.join(base, name);
          lines.push(
            `| ${markdownTableCellOneLine(name)} | ${await mark(child, "本文")} | ${await mark(child, "設定")}` +
              ` | ${await mark(child, ".aiwriter")} |`
          );
        }
      } catch (error) {
        lines.push(`（中を確認できませんでした: ${describeError(error)}）`);
      }
      lines.push(
        "",
        "作品と見なすのは、**「本文」か「設定」のフォルダーがある**か、",
        "**`.aiwriter/config.json` がある**ものです。"
      );
    }
  } catch (error) {
    lines.push(`- 走査できませんでした: ${describeError(error)}`);
  }
}

/** 子フォルダーの有無を○×で */
async function mark(parent: string, child: string): Promise<string> {
  try {
    const stat = await vscode.workspace.fs.stat(path.toUri(path.join(parent, child)));
    return (stat.type & vscode.FileType.Directory) !== 0 ? "○" : "ファイル";
  } catch {
    return "×";
  }
}

/**
 * 順に試す。
 *
 * **前の操作が失敗したら、その先は試さない**（試せないので）。
 * ただし「試していない」ことが分かるように結果へ残す。
 */
async function probeAll(base: string): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  const dir = path.join(base, PROBE_DIR);
  const file = path.join(dir, "probe.txt");
  const renamed = path.join(dir, "probe-renamed.txt");
  const body = new TextEncoder().encode("novelai probe\n");

  const madeDir = await probe(
    results,
    "フォルダーを作る（createDirectory）",
    "作品の設定（.aiwriter）を保存できません。作品を登録できません",
    () => vscode.workspace.fs.createDirectory(path.toUri(dir))
  );
  if (!madeDir) return results;

  const wrote = await probe(
    results,
    "ファイルを書く（writeFile）",
    "何も保存できません",
    () => vscode.workspace.fs.writeFile(path.toUri(file), body)
  );
  if (!wrote) {
    await cleanup(dir);
    return results;
  }

  await probe(
    results,
    "ファイルの情報を見る（stat）",
    "ファイルの有無を確認できません。上書きを防げなくなります",
    () => vscode.workspace.fs.stat(path.toUri(file))
  );

  await probe(
    results,
    "ファイルを読む（readFile）",
    "本文を読み込めません",
    async () => {
      const read = await vscode.workspace.fs.readFile(path.toUri(file));
      if (new TextDecoder().decode(read) !== "novelai probe\n") {
        throw new Error("書いた内容と読んだ内容が違います");
      }
    }
  );

  await probe(
    results,
    "フォルダーの中を見る（readDirectory）",
    "作品や話数を見つけられません",
    () => vscode.workspace.fs.readDirectory(path.toUri(dir))
  );

  // **ここがいちばん知りたい。** 原稿の保存は一時ファイルを作って
  // 差し替える形（atomicWrite）で、その差し替えに rename を使っている
  const canRename = await probe(
    results,
    "ファイルを移す（rename）",
    "**原稿の保存がすべて失敗します**（設定資料・本文・キャッシュのすべて）",
    () =>
      vscode.workspace.fs.rename(path.toUri(file), path.toUri(renamed), {
        overwrite: false,
      })
  );

  await probe(
    results,
    "ファイルを消す（delete）",
    "退避や一時ファイルの削除ができません",
    () => vscode.workspace.fs.delete(path.toUri(canRename ? renamed : file))
  );

  await cleanup(dir);
  return results;
}

/** 1つ試して、結果を積む。成功したかを返す */
async function probe(
  results: ProbeResult[],
  name: string,
  impact: string,
  run: () => Thenable<unknown> | Promise<unknown>
): Promise<boolean> {
  try {
    await run();
    results.push({ name, ok: true, impact });
    return true;
  } catch (error) {
    results.push({
      name,
      ok: false,
      detail: describeError(error),
      impact,
    });
    return false;
  }
}

async function cleanup(dir: string): Promise<void> {
  try {
    await vscode.workspace.fs.delete(path.toUri(dir), { recursive: true });
  } catch {
    // 消せなくても診断の結果は出す。残ったものは作者が消せる場所にある
  }
}

function describeError(error: unknown): string {
  if (error instanceof vscode.FileSystemError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function describeWritable(value: boolean | undefined): string {
  if (value === undefined) return "分からない（VS Codeが答えていません）";
  return value ? "書ける" : "**書けない**";
}

function describeUiKind(): string {
  // 「ブラウザで見ている」と「Nodeが無い」は別物。
  // Codespaces は前者だけ当てはまる（Nodeはある）
  return vscode.env.uiKind === vscode.UIKind.Web
    ? "ブラウザ"
    : "デスクトップアプリ";
}

async function show(markdown: string): Promise<void> {
  // 表が並ぶ長い読み物なので、作者が既定にした画面で読めるようにする
  await openGeneratedMarkdown("動作の診断", markdown);
}
