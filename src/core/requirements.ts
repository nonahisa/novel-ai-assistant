/**
 * 「初期状態から何を足せば使えるようになるか」の一覧。
 *
 * ## なぜ一覧にするか
 *
 * この拡張機能を入れただけでは、AIを使う機能は動かない。足りないものは
 * Ollama本体・会話モデル・埋め込みモデル・Git・GitHub CLIと複数あり、
 * どれが欠けても作者からは「AIが動かない」としか見えない。
 * **何が要って、何のために要るのかを1か所に書く。**
 *
 * ## 必須と任意を分ける
 *
 * 全部を必須にすると、クラウドAIだけ使う作者にも十数GBの取得を強いる。
 * 逆に全部を任意にすると、何から始めればよいか分からない。
 * **「これが無いと何ができないか」を項目ごとに書く。**
 *
 * VS Code APIに依存しない（判定の材料は呼び出し側が渡す）。
 */

export type RequirementId =
  | "ollama"
  | "chatModel"
  | "embeddingModel"
  | "git"
  | "gh";

export type RequirementLevel =
  /** 無いとAI機能がまったく使えない */
  | "必須"
  /** 無くても使えるが、できないことがある */
  | "任意";

export interface Requirement {
  id: RequirementId;
  label: string;
  /** 何のために要るのか。作者が入れるかどうかを判断する材料 */
  purpose: string;
  /** 無いと何ができないか */
  withoutIt: string;
  level: RequirementLevel;
  /** 取得の目安。作者が待ち時間と容量を見積もれるように */
  size?: string;
  /** winget のパッケージID。モデルは winget では入らないので持たない */
  wingetId?: string;
  /** Homebrew の formula 名（macOS） */
  brewFormula?: string;
  /**
   * 自分で入れる場合の手順。**Linuxと、Homebrewの無いmacOSで使う。**
   *
   * **走らせる中身をそのまま見せる。** Linuxの公式の案内は
   * 「取ってきたスクリプトを実行する」形なので、拡張機能が黙って
   * 実行してよいものではない。
   */
  manualSteps?: {
    /** 打ち込む1行。無ければ配布ページだけ示す */
    command?: string;
    page: string;
    /** Linux など、Mac 以外で添える一言 */
    note: string;
    /**
     * Mac（Homebrew が無いとき）で添える一言。無ければ `note` を使う。
     * `note` を Linux 向けに書いた項目で、Mac に「Linuxでは」と出さないため
     */
    macNote?: string;
    /** Mac（Homebrew が無いとき）に打つ1行。無ければ `command` を使う */
    macCommand?: string;
  };
}

/** 自分で入れてもらう案内の1行を、OS に合わせて選ぶ（`manualInstallNote` と同じく OS は呼び出し側から） */
export function manualInstallCommand(
  steps: NonNullable<Requirement["manualSteps"]>,
  platform: string | undefined
): string | undefined {
  if (platform === "darwin" && steps.macCommand) return steps.macCommand;
  return steps.command;
}

/** 入れ方の案内（Git が見つからないときの窓に出す） */
export interface InstallGuide {
  /** 何をすれば入るかの文（コマンドの前に出す） */
  lead: string;
  /** コピーできる1行。無ければ配布ページだけを示す */
  command?: string;
}

/**
 * 導入の手引きと同じ表（`REQUIREMENTS`）から、その OS での入れ方の案内を作る。
 * 画面ごとに「Windows なら winget」と書くと、Mac の案内が片方にしか入らない（0.148.0 で
 * Git の窓が Windows の1行しか持っていなかった）
 */
export function installGuideFor(id: RequirementId, platform: string | undefined): InstallGuide {
  const requirement = REQUIREMENTS.find((entry) => entry.id === id);
  const steps = requirement?.manualSteps;
  if (platform === "win32" && requirement?.wingetId) {
    return {
      lead: "Windowsなら、ターミナルで次を実行すると入ります。",
      command: `winget install --id ${requirement.wingetId} -e`,
    };
  }
  if (platform === "darwin") {
    const command = steps ? manualInstallCommand(steps, platform) : undefined;
    const brew = requirement?.brewFormula
      ? `Homebrew を使っているなら、ターミナルで brew install ${requirement.brewFormula} でも入ります。`
      : "";
    return {
      lead: [steps ? manualInstallNote(steps, platform) : "", brew].filter(Boolean).join("\n"),
      command,
    };
  }
  return { lead: steps ? manualInstallNote(steps, platform ?? "") : "", command: steps?.command };
}

/**
 * 自分で入れてもらう案内に添える一言を、OS に合わせて選ぶ。
 *
 * OS は呼び出し側から受け取る（`process.platform` の値）。ここで `node:os` を
 * 読まないのは、`core` がブラウザ版の束にも入るため（設計書5.8）。
 */
export function manualInstallNote(
  steps: NonNullable<Requirement["manualSteps"]>,
  platform: string
): string {
  if (platform === "darwin" && steps.macNote) return steps.macNote;
  return steps.note;
}

/**
 * セットアップが取ってくる会話モデル（作者の環境で動いた実績がある。8B・131072文脈）。
 *
 * **勧めるモデルではない**（作者の裁定 2026-10-10）。誤字脱字は製品と同じ頼み方でも
 * 確実17件中3件・12件中2件だった（`docs/measurements/2026-10-10-typo-gemma4_e4b*.json`）。
 * 画面と README では「入るのはこれ、検知には gemma4:26b かクラウド」と言う
 * （`CHAT_MODEL_IS_SMALL_NOTE`）。値を変えるかは作者の判断待ち。
 */
export const RECOMMENDED_CHAT_MODEL = "gemma4:e4b";
/** 埋め込みモデル。日本語を含む多言語向け */
export const RECOMMENDED_EMBEDDING_MODEL = "bge-m3";

/**
 * 誤字脱字に向くモデルの案内（作者の裁定 2026-09-06）。
 *
 * **既定は変えない。** 薦めるモデル（`RECOMMENDED_CHAT_MODEL`）を
 * 重いほうへ動かすと、非力な機械では動かなくなる。**選ぶところで
 * 一言添えるだけ**にして、決めるのは作者に任せる。
 *
 * 根拠は実測（プロンプト設計書 P-09 の実測メモ 2026-09-06）。4Bは
 * 「目を覚まさ」（活用）「思わなかつた」（促音）を2回とも見逃し、
 * 12bは拾った。**手元の大きいモデルと外部AIの両方を挙げる**——
 * 12bだけを挙げると、鍵を持っている作者の道が閉じる。
 *
 * **文言はここだけが持つ。** Ollamaの導入画面が読む（機能別AI割当には
 * 出さない。作者の裁定 2026-10-10）。
 */
/*
  **2026-09-26 に測り直して、勧める大きさを 12b から 26b へ上げた**（作者の依頼）。
  作品の先頭10話で確実な誤り19件を正解にして比べた（設計書6.8.20・プロンプト設計書
  P-09 の実測メモ）：gemma4:26b 12件・31b 11件・さくらの Kimi-K2.6 13件、
  12b は5件、既定の e4b は3件。**既定のモデルは変えない**（作者の判断）。
  測った実名を挙げるのは、実測に基づく勧めだからである（サービス名の決め打ちの
  禁止は、失敗の案内で使っているAIと違う名前を出さないための決まり）。
*/
export const TYPO_MODEL_ADVICE =
  "誤字脱字は大きいモデルが向きます（手元なら gemma4:26b 以上、" +
  "または さくらのAI の Kimi-K2.6 などの外部AI）。" +
  "作品10話の確実な誤り19件で比べると、26b は12件・Kimi-K2.6 は13件を見つけ、" +
  "12b は5件、4B級（既定の e4b）は3件でした（測定 2026-09-26）。";

/*
  相談（［AIに相談］と相談パネル）に向くモデルの比べは、ここには置かない。
  1作品・15件だけの比べなので画面では勧めず、相談で訊かれたときだけ答える
  （`core/chatModelNotes.ts`。作者の裁定 2026-10-09）。
*/

/*
  **機能に向くモデルの大きさを、画面から自分では言わない**（作者の裁定 2026-10-10、
  A11「やっぱこれも相談の時だけ答える形にしましょう」と「割当画面の案内も外して
  ください」）。小さいモデルで検知を動かす前の右下の知らせ、機能別AI割当の選ぶ画面の
  注意と、誤字脱字・設定資料の抽出・伏線の行の「向くモデル」の案内は出さない。
  数字は相談パネルで訊かれたときだけ渡す材料にした（`core/chatModelNotes.ts` の
  `DETECTION_MODEL_NOTES`）。Ollama の導入画面だけは、モデルを取る前に言う
  （`TYPO_MODEL_ADVICE` と `CHAT_MODEL_IS_SMALL_NOTE`）。
*/

/**
 * Ollama の導入画面で、セットアップが取ってくるモデル（`RECOMMENDED_CHAT_MODEL`）に
 * 添える一言。**勧めない**（作者の裁定 2026-10-10「これすらできないのなら、
 * ドキュメント上の推奨モデルにすべきではありません」）。既定の値そのものを
 * 変えるかは作者の判断待ちなので、ここでは言い方だけを変えた。
 */
export const CHAT_MODEL_IS_SMALL_NOTE =
  "検知（誤字脱字・矛盾・伏線など）に使うなら、gemma4:26b（8GBのGPUでは遅くなり、ほかのアプリがGPUを使っていると読み込めないことがあります）かクラウドのAIを勧めます。";

export const REQUIREMENTS: Requirement[] = [
  {
    id: "ollama",
    label: "Ollama（AIの実行環境）",
    purpose:
      "自分のパソコンの中でAIを動かします。無料で、原稿を外部へ送りません。",
    withoutIt:
      "AIを使う機能は、Claude・ChatGPT・GeminiのAPIキーを登録しないと使えません（こちらは従量課金です。ClaudeはMax・Teamプランなら毎月のAPIクレジットの範囲で使えます）。",
    level: "必須",
    size: "約1GB",
    wingetId: "Ollama.Ollama",
    brewFormula: "ollama",
    manualSteps: {
      command: "curl -fsSL https://ollama.com/install.sh | sh",
      page: "https://ollama.com/download",
      note:
        "Linuxでは、この1行で入ります。ダウンロードしたスクリプトをそのまま実行する形のため、" +
        "気になる場合は先に https://ollama.com/install.sh を開いて中身をご覧ください。",
      // Mac でもこの1行は Ollama の公式の配布ページが示す入れ方で、アプリを
      // /Applications へ置く（2026-11-06 に配布ページと install.sh で確かめた）。
      // 「管理者のアカウントが要る」かは確かめていないので書かない
      macNote:
        "Macでも、この1行で入ります。ダウンロードしたスクリプトをそのまま実行する形のため、" +
        "気になる場合は先に https://ollama.com/install.sh を開いて中身をご覧ください。" +
        "配布ページからアプリをダウンロードしてインストールすることもできます。",
    },
  },
  {
    id: "chatModel",
    label: `会話モデル（${RECOMMENDED_CHAT_MODEL}）`,
    purpose:
      "設定資料の抽出、あらすじ・紹介文の生成、誤字脱字の検知、AIへの相談に使います。" +
      CHAT_MODEL_IS_SMALL_NOTE,
    withoutIt: "Ollamaは動いてもAIの機能が何も使えません。",
    level: "必須",
    size: "約9.6GB",
  },
  {
    id: "embeddingModel",
    label: `埋め込みモデル（${RECOMMENDED_EMBEDDING_MODEL}）`,
    purpose:
      "相談のときに、質問に近い場面を作品全体から探すために使います（意味検索）。" +
      "「妬ましさを感じる場面は？」のような言い換えでも見つけられるようになります。",
    withoutIt:
      "相談は語句一致で場面を探します。これでも十分に使えます（実データで6問中4問。入れると5問）。" +
      "非力なパソコンでは入れないほうが軽く動きます。",
    level: "任意",
    size: "約1.2GB",
  },
  {
    id: "git",
    label: "Git",
    purpose:
      "複数のパソコンで同じ作品を書くために使います。原稿を以前の状態へ戻すこともできます。",
    withoutIt: "GitHubでの同期と、以前の状態への復元ができません。",
    level: "任意",
    size: "約60MB",
    wingetId: "Git.Git",
    brewFormula: "git",
    manualSteps: {
      page: "https://git-scm.com/downloads",
      note: "多くのLinuxでは、パッケージ管理から入ります（例：sudo apt install git）。",
      // git-scm.com の Mac の頁が示す、Homebrew を使わない道（2026-11-06 に確かめた）
      macNote:
        "Macでは、ターミナルで xcode-select --install を実行すると、" +
        "Apple のコマンドラインツールと一緒に入ります。",
      macCommand: "xcode-select --install",
    },
  },
  {
    id: "gh",
    label: "GitHub CLI",
    purpose:
      "非公開のリポジトリをGitHubへ作成したり、ダウンロードしたりするために使います。",
    withoutIt:
      "GitHubの同期は使えますが、リポジトリの新規作成と非公開リポジトリのダウンロードは手作業になります。",
    level: "任意",
    size: "約12MB",
    wingetId: "GitHub.cli",
    brewFormula: "gh",
    manualSteps: {
      page: "https://cli.github.com/",
      note: "多くのLinuxでは、パッケージ管理から入ります（例：sudo apt install gh）。",
      // cli.github.com が Homebrew のほかに示すのは、Mac 用の zip だけ（2026-11-06 に確かめた）
      macNote: "Macでは、配布ページから Mac 用のファイル（zip）を取ってきて入れられます。",
    },
  },
];

export interface RequirementState {
  id: RequirementId;
  /** 入っているか */
  present: boolean;
  /** 入っていない理由や補足（版が古いなど） */
  note?: string;
  /** 入っているが、ログインがまだ（gh）。入れ直しても直らないので「入れる」に並べない */
  needsLogin?: boolean;
}

export interface SetupPlanEntry {
  requirement: Requirement;
  present: boolean;
  note?: string;
  needsLogin?: boolean;
}

export interface SetupPlan {
  entries: SetupPlanEntry[];
  /** 足りない必須のもの */
  missingRequired: SetupPlanEntry[];
  /** 足りない任意のもの */
  missingOptional: SetupPlanEntry[];
  /** 入っているが、ログインがまだのもの */
  needsLogin: SetupPlanEntry[];
  /** すべて揃っているか（任意も含めて） */
  complete: boolean;
}

/**
 * 状態から、何を足せばよいかを組み立てる。
 *
 * **会話モデルは、Ollamaが入っていないときは「足りない」と数えない。**
 * Ollamaが無ければモデルは取得しようがなく、2件並べて見せると
 * 作者はどちらから手を付けるべきか分からなくなる。
 */
export function buildSetupPlan(states: readonly RequirementState[]): SetupPlan {
  const byId = new Map(states.map((state) => [state.id, state]));
  const ollamaPresent = byId.get("ollama")?.present ?? false;

  const entries: SetupPlanEntry[] = REQUIREMENTS.map((requirement) => {
    const state = byId.get(requirement.id);
    return {
      requirement,
      present: state?.present ?? false,
      note: state?.note,
      needsLogin: !state?.present && state?.needsLogin === true ? true : undefined,
    };
  });

  const needsOllamaFirst = (id: RequirementId): boolean =>
    (id === "chatModel" || id === "embeddingModel") && !ollamaPresent;

  const missing = entries.filter(
    (entry) =>
      !entry.present && !entry.needsLogin && !needsOllamaFirst(entry.requirement.id)
  );

  return {
    entries,
    missingRequired: missing.filter((e) => e.requirement.level === "必須"),
    missingOptional: missing.filter((e) => e.requirement.level === "任意"),
    needsLogin: entries.filter((entry) => entry.needsLogin === true),
    complete: entries.every((entry) => entry.present),
  };
}

/**
 * 必須が揃ったときの知らせ。
 *
 * **任意が残っているのに「すべて揃っています」と言わない。** 2026-11-07 の Mac の実機確認で、
 * bge-m3 や認証前の gh が残っているのに全部揃ったと読める文が出ていた
 */
export function setupCompleteMessage(plan: SetupPlan): string {
  const rest = [
    ...plan.missingOptional.map((entry) => entry.requirement.label),
    ...plan.needsLogin.map((entry) => `${entry.requirement.label}（ログインがまだ）`),
  ];
  if (rest.length === 0) return "必要なものはすべて準備できています。";
  return (
    `必須のものはすべて準備できました。任意のものが${rest.length}件まだです（${rest.join("・")}）。` +
    "あとからでも入れられます。"
  );
}

/** gh のログインの1行。ターミナルで作者が打つ（拡張機能は認証に触れない） */
export const GH_LOGIN_COMMAND = "gh auth login";
export const GH_LOGIN_HINT = `ターミナルで「${GH_LOGIN_COMMAND}」を実行すると、GitHub にログインできます。`;

/**
 * 作者に見せる一覧。
 *
 * **「入っている・いない」だけでなく、何のために要るのかを併記する。**
 * 名前だけ並べても、入れるかどうかを判断できない。
 */
export function describeSetupPlan(plan: SetupPlan): string {
  const lines: string[] = [];
  for (const entry of plan.entries) {
    if (entry.needsLogin) {
      lines.push(`[任意] ${entry.requirement.label}（入っています。ログインがまだ）`);
      lines.push(`     ${entry.requirement.purpose}`);
      lines.push(`     ${GH_LOGIN_HINT}`);
      if (entry.note) lines.push(`     ${entry.note}`);
      continue;
    }
    const mark = entry.present ? "済" : entry.requirement.level === "必須" ? "要" : "任意";
    const size = entry.requirement.size ? `／${entry.requirement.size}` : "";
    lines.push(`[${mark}] ${entry.requirement.label}${entry.present ? "" : size}`);
    lines.push(`     ${entry.requirement.purpose}`);
    if (!entry.present) {
      lines.push(`     入れない場合：${entry.requirement.withoutIt}`);
    }
    if (entry.note) lines.push(`     ${entry.note}`);
  }
  return lines.join("\n");
}

/** まとめて入れるときの合計の目安。作者が待ち時間を見積もれるように */
export function totalSizeLabel(entries: readonly SetupPlanEntry[]): string {
  const sizes = entries
    .map((entry) => entry.requirement.size)
    .filter((size): size is string => Boolean(size));
  if (sizes.length === 0) return "";
  return sizes.join(" ＋ ");
}
