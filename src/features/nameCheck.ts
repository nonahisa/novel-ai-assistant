import * as vscode from "vscode";
import { listenForFocusWithoutPointer, showQuickPickKeepingFocus } from "../views/pickerFocus";
import { wideViewColumn } from "./editorColumn";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { Character } from "../models/character";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import { CharacterStore } from "../core/characterStore";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
} from "../core/abilityStore";
import { expandNameVariants } from "../core/termIndex";
import { findNameOccurrences } from "../core/nameOccurrences";
import {
  buildNameEntries,
  findNameCollisions,
  screenNameCandidates,
  type NameEntry,
} from "../core/nameCollision";
// **切り出した先を再輸出する**（0.66.0。MCP の束から使うため core へ移した）。
// 使う側（テスト・画面）の書き方は今までどおりでよい
export { buildNameEntries } from "../core/nameCollision";
import { readPlotText } from "../core/plotFile";
import { settingFromPlotText } from "../core/plotNameTargets";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import { AIError } from "../ai/types";
import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import {
  buildNameSuggestPrompt,
  buildNameSuggestSchema,
  NAME_ORIGINS,
  NAME_SUGGEST_COUNT,
  NAME_SUGGEST_SYSTEM_PROMPT,
  NAME_SUGGEST_TEMPERATURE,
  NAME_SUGGEST_VERSION,
  parseNameSuggestAnswer,
  type NameCandidate,
  type NameOrigin,
} from "../prompts/nameSuggest";
import {
  fitNameCandidates,
  originToRemember,
  planNameOrigin,
  type NameOriginPlan,
} from "../core/nameOriginFit";
import {
  readRememberedNameOrigin,
  rememberNameOrigin,
} from "../core/nameOriginStore";
import { buildNameCheckPanelHtml } from "../views/nameCheckPanelHtml";
import { withCancellableProgress } from "../views/progress";
import { reportAIError } from "./reportAIError";
import { cancelItem } from "../views/dialogs";
import { confirmPaidUsage, confirmProviderReachable } from "./aiConnectivity";
import { revealTextLocation, type RevealInManuscript } from "./revealLocation";
import { relocateQuote } from "../core/relocateQuote";
import {
  logStep,
  responseExcerptForLog,
  useLogFile,
  workLog,
  type WorkLog,
} from "../core/logger";
import { warnWithLog } from "../views/notify";
import { createNonce } from "../core/webviewNonce";

/**
 * 名前の点検（設計書6.37.5）。
 *
 * 上に衝突の組（AIを使わない判定）、下に人物一覧を並べる。
 * **この画面は何も書き換えない。** 押せるのは「候補を出す」（AI・P-29）、
 * 「付け替える」（提案パネルへ流す）、「登場箇所」（本文へ飛ぶ）の3つで、
 * どれも本体側の確認を通ってから動く。
 *
 * 作品ごとに1枚だけ開く。同じ作品を何枚も開いても見比べる意味がない。
 */

const openPanels = new Map<string, vscode.WebviewPanel>();

/** 1人あたり画面へ送る登場箇所の上限。全部送ると数万件になる作品がある */
const MAX_PLACES_PER_PERSON = 30;

export interface NameCheckPanelDeps {
  registry: AIRegistry;
  /** 原稿エディタで示す口（提案パネルと同じもの） */
  revealInManuscript?: RevealInManuscript;
  /** 「付け替える」を押されたときに走らせる処理。実体は `extension.ts` が繋ぐ */
  startRename: (
    work: WorkEntry,
    characterId: string,
    suggested?: { name: string; reading?: string }
  ) => Promise<void>;
}

export async function openNameCheckPanel(
  context: vscode.ExtensionContext,
  work: WorkEntry,
  deps: NameCheckPanelDeps
): Promise<void> {
  const existing = openPanels.get(work.id);
  if (existing) {
    existing.reveal();
    await postNames(existing, work);
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    "novelai.nameCheck",
    `名前の点検: ${work.title}`,
    wideViewColumn(),
    { enableScripts: true, retainContextWhenHidden: true }
  );
  openPanels.set(work.id, panel);
  context.subscriptions.push(panel);
  panel.onDidDispose(() => openPanels.delete(work.id));

  const nonce = createNonce();
  panel.webview.html = buildNameCheckPanelHtml(nonce, panel.webview.cspSource);

  // 窓が出ている間に押さずに焦点を受けたら、窓へ戻す（views/pickerFocus.ts）
  listenForFocusWithoutPointer(panel.webview, "名前の点検");
  panel.webview.onDidReceiveMessage(async (message: unknown) => {
    const parsed = message as {
      type?: string;
      id?: string;
      name?: string;
      reading?: string;
      filePath?: string;
      line?: number;
      quote?: string;
    };

    if (parsed.type === "ready" || parsed.type === "refresh") {
      // HTMLを流し込んだ直後は受け手がまだ居ない。
      // WebView側から準備完了を知らせてもらってから送る
      await postNames(panel, work);
      return;
    }
    if (parsed.type === "jump" && parsed.filePath && parsed.line) {
      /*
        **行番号は、数えたときのものである。** 本文を1か所直すと、そこから
        先の行がずれる（作者の報告、2026-09-12。推敲で同じことが起きた）。
        飛ぶ直前に、いまの本文から引用を探し直す。見つからなければ
        数えたときの行へ落とす（`relocateQuote` が undefined を返す）。
      */
      const line = await relocatedLine(
        parsed.filePath,
        parsed.quote,
        parsed.line
      );
      await revealTextLocation(
        parsed.filePath,
        line,
        deps.revealInManuscript,
        "名前の点検",
        work
      );
      return;
    }
    if (parsed.type === "rename" && parsed.id) {
      await deps.startRename(
        work,
        parsed.id,
        parsed.name ? { name: parsed.name, reading: parsed.reading } : undefined
      );
      // 付け替えの入力で名前が変わっていることがある。読み直して出す
      await postNames(panel, work);
      return;
    }
    if (parsed.type === "suggest" && parsed.id) {
      await suggestNames(panel, work, deps.registry, parsed.id);
    }
  });
}

/** 開いているパネルがあれば内容を作り直す */
export async function refreshNameCheckPanel(work: WorkEntry): Promise<void> {
  const panel = openPanels.get(work.id);
  if (panel) await postNames(panel, work);
}

async function postNames(
  panel: vscode.WebviewPanel,
  work: WorkEntry
): Promise<void> {
  void panel.webview.postMessage({
    type: "names",
    data: await buildNameCheckData(work),
  });
}

/** 画面へ送る1件の登場箇所 */
interface PlaceView {
  filePath: string;
  fileName: string;
  line: number;
  /** 当たった呼び方。別名で出ていることもある */
  name: string;
  before: string;
  after: string;
}

interface PersonView {
  id: string;
  name: string;
  reading: string;
  aliases: string[];
  occurrences: number;
  places: PlaceView[];
}

/**
 * 画面に出すものを集める。
 *
 * **人物以外（場所・組織・能力）も衝突の相手として読む。** 地名と人名が
 * 同じ響きなら、読者はやはり取り違える（設計書6.37.1）。
 */
async function buildNameCheckData(work: WorkEntry) {
  const [characters, abilities, locations, organizations] = await Promise.all([
    new CharacterStore(work).loadAll(),
    createAbilityStore(work).loadAll(),
    createLocationStore(work).loadAll(),
    createOrganizationStore(work).loadAll(),
  ]);

  const entries = buildNameEntries({
    characters: characters.characters,
    abilities: abilities.records,
    locations: locations.records,
    organizations: organizations.records,
  });
  const collisions = findNameCollisions(entries);
  const occurrences = await collectOccurrences(work, characters.characters);

  const people: PersonView[] = characters.characters.map((character) => {
    const found = occurrences.get(character.id) ?? [];
    return {
      id: character.id,
      name: character.name,
      reading: character.reading ?? "",
      aliases: character.aliases,
      occurrences: found.length,
      places: found.slice(0, MAX_PLACES_PER_PERSON),
    };
  });

  return {
    title: `名前の点検：${work.title}`,
    collisions: collisions.collisions,
    unreadable: collisions.unreadable,
    people,
    notice:
      "判定はAIを使わず、読みと表記の規則だけで行っています。" +
      "この画面では何も書き換わりません。",
  };
}


/**
 * 本文のどこに誰が出ているかを数える。
 *
 * **本文は1回だけ走査する。** 人物ごとに読み直すと、人数×話数の
 * 読み込みになる（用語ハイライトが索引方式を採っているのと同じ理由）。
 *
 * 1つの呼び方を2人が持っていることがある（それ自体が衝突である）。
 * そのときは**両方に数える**——どちらかへ寄せると、片方の登場回数が
 * 実際より少なく見える。
 */
async function collectOccurrences(
  work: WorkEntry,
  characters: Character[]
): Promise<Map<string, PlaceView[]>> {
  const owners = new Map<string, string[]>();
  for (const character of characters) {
    for (const variant of expandNameVariants([
      character.name,
      ...character.aliases,
    ])) {
      const list = owners.get(variant) ?? [];
      list.push(character.id);
      owners.set(variant, list);
    }
  }

  const result = new Map<string, PlaceView[]>();
  if (owners.size === 0) return result;

  const scan = await scanWork(work, { announce: true });
  for (const episode of scan.episodes) {
    let text: string;
    try {
      const file = await readTextFile(episode.filePath);
      // 競合マーカーのあるファイルは触らない（数えるのも当てにならない）
      if (file.hasConflictMarkers) continue;
      text = file.text;
    } catch {
      continue; // 1話が読めなくても、残りは数える
    }

    for (const occurrence of findNameOccurrences(text, [...owners.keys()])) {
      for (const id of owners.get(occurrence.name) ?? []) {
        const list = result.get(id) ?? [];
        list.push({
          filePath: episode.filePath,
          fileName: path.basename(episode.filePath),
          line: occurrence.line,
          name: occurrence.name,
          before: occurrence.before,
          after: occurrence.after,
        });
        result.set(id, list);
      }
    }
  }

  return result;
}

/**
 * 響きが重ならない名前の候補を出す（P-29、設計書6.37.2）。
 *
 * **衝突の判定はコードで行う**（`screenNameCandidates`）。プロンプトで
 * 「避けて」と書いても守られない前提で、当たった候補は理由つきで落とす。
 * **キャッシュしない**——同じ人物へ何度も頼むのは、違う候補が欲しい場面である。
 *
 * 外へ出しているのは、実接続の測定（`test/live/nameSuggest.test.ts`）が
 * 製品と同じ道を通すため。画面からは上の受け口（`suggest`）だけが呼ぶ。
 */
export async function suggestNames(
  panel: vscode.WebviewPanel,
  work: WorkEntry,
  registry: AIRegistry,
  characterId: string
): Promise<void> {
  useLogFile(work.folderPath);
  // 以後の行はこの作品のログへ書き続ける（AIを待つあいだに別の作品の画面が
  // 開かれても紛れない。`workLog` の説明、2026-10-10 の実機）
  const log = workLog(work.folderPath);

  const store = new CharacterStore(work);
  const loaded = await store.loadAll();
  const character = loaded.characters.find((entry) => entry.id === characterId);
  if (!character) {
    vscode.window.showWarningMessage(
      "その人物が見つかりません。「更新」を押して読み直してください。"
    );
    return;
  }

  // 名前の生成は「生成系」の割当に従う（あらすじ・紹介文と同じ扱い）
  const resolved = await ensureConfigured(registry, "generate");
  if (!resolved) return;

  // この作品で覚えている系統（カタカナの作品。作者の裁定、2026-09-25 昼）
  const remembered = await readRememberedNameOrigin(work);
  const origin = await pickOrigin(undefined, remembered);
  if (origin === undefined) return;

  // **繋がるかを、費用の確認より先に確かめる**（設計書6.51）。
  // 繋がらないと分かっているのに料金の話をしても意味がない。
  // 由来を選ばずに閉じた回（上で return する）はAIを呼ばないので、ここに置く。
  // モデル名を渡すのは、LM Studioをこの場から起こしたときの読み込みに要るため
  if (
    !(await confirmProviderReachable(
      resolved.provider,
      "名前の候補づくり",
      resolved.model
    ))
  ) {
    return;
  }

  const ok = await confirmPaidUsage(resolved.provider, {
    actionLabel: "名前の候補",
    remember: { id: "ai.paid.nameCheck" },
    // どの作品かを確認画面に出す（ノートPCの実機、2026-09-23）
    work,
    model: resolved.model,
    calls: 1,
    sends: "既にある名前の一覧と、作品の世界観の節",
    bodyNotSent: true,
    more: ["候補が出るだけで、何も書き換わりません。"],
  });
  if (!ok) return;

  void panel.webview.postMessage({ type: "busy", id: characterId });

  const material = await collectSuggestMaterial(
    work,
    character,
    origin === "auto" ? undefined : origin,
    remembered
  );
  const plan = material.plan;
  let responseText: string | undefined;
  let failure: unknown;

  await withCancellableProgress(
    `「${character.name}」の名前の候補を考えています`,
    async (_progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      try {
        log.step(
          `名前の候補を開始: ${work.title} / ${character.name} / ` +
            `${resolved.provider.displayName} / ${resolved.model} / ` +
            `v${NAME_SUGGEST_VERSION} / 系統 ${plan.choices.join("・")}（${plan.basis}）`
        );
        const response = await resolved.provider.generate({
          systemPrompt: NAME_SUGGEST_SYSTEM_PROMPT,
          userPrompt: buildNameSuggestPrompt({
            workTitle: work.title,
            currentName: character.name,
            gender: character.gender ?? "",
            role: character.role ?? "",
            affiliation: character.affiliation ?? "",
            existingNames: material.existingNames,
            setting: material.setting,
            plan,
          }),
          model: resolved.model,
          // 候補は広く出させる。当たり外れは作者が選ぶ（P-29）
          temperature: NAME_SUGGEST_TEMPERATURE,
          // **見込みと実上限を分けて渡す**（設計書6.77の第2段）。名前の候補は
          // 短いが、渡さないと設定値（既定16,384）ぶんの席を毎回確保する
          maxOutputTokens: resolveOutputTokensForSend(
            resolved.provider.id,
            resolved.model,
            "name_suggest"
          ),
          plannedOutputTokens: resolveOutputTokensForPlanning(
            resolved.provider.id,
            resolved.model,
            "name_suggest"
          ),
          // 選べる系統は、コードが決めた選択肢に縛る（`planNameOrigin`）
          jsonSchema: buildNameSuggestSchema(plan.choices) as unknown as object,
          disableThinking: true,
          meta: { feature: "name_suggest", workFolder: work.folderPath },
          signal: controller.signal,
        });
        if (response.truncated) {
          failure = new Error("応答が出力上限で切れました。");
          return;
        }
        responseText = response.text;
      } catch (error) {
        failure = error;
      }
    }
  );

  if (failure || responseText === undefined) {
    const cancelled = failure instanceof AIError && failure.kind === "aborted";
    // **終わり方をログに残す。** 候補が出ないまま画面が静かになるので、
    // 中止したのか落ちたのかがログだけで分かるようにする
    logNameSuggestEnd(log, { failed: !cancelled, cancelled, kept: 0, dropped: 0 });
    // 中止は失敗ではない。作者が自分で止めたことを警告で知らせ直さない
    if (!cancelled) {
      reportAIError("名前の候補づくり", failure);
    }
    void panel.webview.postMessage({
      type: "candidates",
      data: { characterId, kept: [], dropped: [] },
    });
    return;
  }

  const answer = parseNameSuggestAnswer(responseText);
  const parsed = answer.candidates;
  if (parsed.length === 0) {
    // **応答の中身は捨てない。** 通知に出さなくても、ログには残す
    log.failure("名前の候補", {
      理由: "応答を読み取れません",
      応答: responseExcerptForLog(responseText),
    });
    await warnWithLog("名前の候補を読み取れませんでした。");
  }

  /*
    **系統と表記を先に揃え、残ったものの響きを見る**（作者の裁定、2026-09-25 朝）。
    揃っていない候補を響きの判定に回しても、結局は選べない
  */
  const fitted = fitNameCandidates(parsed, plan, answer.origin);
  const screened = screenNameCandidates(fitted.kept, material.entries, {
    excludeId: character.id,
  });
  const dropped = [...fitted.dropped, ...screened.dropped];
  const originNote = describeOriginPlan(plan, fitted.origin);
  // 最初に決まった系統を覚える（次からはそれ1つで出す）
  await rememberOrigin(
    work,
    originToRemember(plan, remembered, fitted.origin, screened.kept.length),
    "名前の候補"
  );

  void panel.webview.postMessage({
    type: "candidates",
    data: {
      characterId,
      // **どの系統で揃えたかと、その根拠を画面に出す**（作者の裁定、2026-09-25
      // 午前）。「指定なし」でコードが和風と決めた理由が見えないと、
      // 作者は外国の名前が出ない理由が分からない
      originNote,
      kept: screened.kept,
      dropped: dropped.map((entry) => ({
        name: entry.candidate.name,
        reason: entry.reason,
      })),
    },
  });

  if (fitted.converted.length > 0) {
    log.step(
      `名前の候補：英字の名前を読みからカタカナに直しました（${fitted.converted
        .map((item) => `${item.from}→${item.to}`)
        .join("・")}）`
    );
  }
  logNameSuggestEnd(log, {
    failed: false,
    cancelled: false,
    kept: screened.kept.length,
    dropped: dropped.length,
    offOrigin: fitted.dropped.length,
  });

  const notes: string[] = [];
  if (fitted.dropped.length > 0) {
    notes.push(`${fitted.dropped.length}件は系統・表記が一致しないため`);
  }
  if (screened.dropped.length > 0) {
    notes.push(`${screened.dropped.length}件は既にある名前と響きが重なるため`);
  }
  if (notes.length > 0 || fitted.converted.length > 0) {
    // 黙って減らさない・黙って書き換えない。何件が何で落ちたのかは画面にも
    // 出るが、通知でも一度伝える（画面の下のほうにあると気づかれない）
    vscode.window.showInformationMessage(
      (notes.length > 0
        ? `候補 ${parsed.length}件のうち、${notes.join("、")}落としました（理由は画面に出ています）。`
        : "") +
        // 系統で落としたときは、なぜその系統なのかも添える
        (fitted.dropped.length > 0 ? `${originNote}。` : "") +
        (fitted.converted.length > 0
          ? `英字で返った${fitted.converted.length}件は、読みからカタカナに直しました。`
          : "")
    );
  }
}

/**
 * どの系統で揃えたかと、その根拠の一言（画面と通知に出す）。
 *
 * 「系統：和風（世界観に「現代」とあり、…日本の話と見立てました）」。
 * 作者が選んだ系統なら根拠は「作者が選んだ系統」になる。
 */
export function describeOriginPlan(
  plan: NameOriginPlan,
  origin: NameOrigin | undefined
): string {
  const label = origin ?? plan.choices.join("・");
  // 覚えている系統で出した回は、変え方も添える（黙って同じ系統に縛らない）
  const change = plan.remembered ? "。変えるときは、系統を選び直してください" : "";
  return `系統：${label}（${plan.basis}${change}）`;
}

/**
 * 系統を作品の設定に覚える（`originToRemember` が決めたときだけ）。
 *
 * **覚えられなくても候補は出す**——次の回に系統が変わりうるだけなので、
 * ログに残して続ける。プロットの名前の候補（P-45）も同じ口を使う。
 */
export async function rememberOrigin(
  work: WorkEntry,
  origin: NameOrigin | undefined,
  label: string
): Promise<void> {
  if (!origin) return;
  // AIの候補を待ったあとに呼ばれるので、共有の書き先でなく作品へ束ねて書く（`workLog`）
  const log = workLog(work.folderPath);
  const result = await rememberNameOrigin(work, origin);
  if (result.ok) {
    log.step(`${label}：この作品の系統を「${origin}」と覚えました（次からはこの系統で揃えます）`);
    return;
  }
  log.failure(`${label}：系統を覚えられませんでした`, {
    作品: work.title,
    系統: origin,
    理由:
      result.reason === "missing"
        ? "作品の設定ファイル（.aiwriter/config.json）がありません"
        : "作品の設定ファイルを読み書きできません",
    詳細: result.detail ?? "",
  });
}

/**
 * 終了ログ（設計書6.77）。**開始したら必ず終わりを残す。**
 *
 * AIへの問い合わせは1回だけなので分母は常に1だが、ほかの検知と同じ
 * 「n/N（失敗 m件 …）」の形に揃える——ログを読む側が形を覚え直さずに済む。
 */
function logNameSuggestEnd(
  /** 処理の始めに作品へ束ねた記録係（途中で別の作品へ紛れないように） */
  log: WorkLog,
  counts: {
  failed: boolean;
  cancelled: boolean;
  kept: number;
  dropped: number;
  /** 落としたうち、系統・表記が揃わなかったもの */
  offOrigin?: number;
  }
): void {
  const offOrigin = counts.offOrigin ?? 0;
  log.step(
    `名前の候補を終了: ${counts.cancelled ? 0 : 1}/1（失敗 ${
      counts.failed ? 1 : 0
    }件 / 候補 ${counts.kept}件 / 系統・表記が揃わず落とした ${offOrigin}件` +
      ` / 響きが重なって落とした ${counts.dropped - offOrigin}件` +
      (counts.cancelled ? " / 中止された" : "") +
      "）"
  );
}

/**
 * 系統を選ばせる。「指定なし」は人物名と世界観からコードが決める。
 * **プロットの名前の候補（P-45）も同じ選び方を使う**（`plotNameSuggest.ts`）
 *
 * @param title 選ぶ画面の題。省略すると名前の点検のもの
 * @param remembered この作品で覚えている系統。あれば「指定なし」の説明に出す
 */
export async function pickOrigin(
  title = `名前の系統（${NAME_SUGGEST_COUNT}件の候補を出します）`,
  remembered?: NameOrigin
): Promise<NameOrigin | "auto" | undefined> {
  const items: Array<{
    label: string;
    description?: string;
    detail?: string;
    origin: NameOrigin | "auto";
  }> = [
    {
      label: "$(wand) 指定なし（作品に合わせる）",
      detail: remembered
        ? `カタカナの名前の作品では、前に決まった「${remembered}」で統一します。` +
          "変えるときは、下から系統を選んでください（次からはその系統で統一します）"
        : "いまある人物名（漢字かカタカナか）と世界観から系統を決め、その1つに統一します",
      origin: "auto",
    },
    ...NAME_ORIGINS.map((origin) => ({
      label: origin,
      // どれが覚えている系統かを見せる（選び直すときの手がかり）
      ...(origin === remembered ? { description: "この作品で記録している系統" } : {}),
      origin: origin as NameOrigin,
    })),
  ];

  const picked = await showQuickPickKeepingFocus([...items, cancelItem()], {
    title,
    placeHolder: "系統は混ぜません。1つだけ選んでください",
    ignoreFocusOut: true,
  });
  if (!picked || !("origin" in picked)) return undefined;
  return picked.origin;
}

interface SuggestMaterial {
  /** 「名前（よみ）」の形に整えた既存の名前 */
  existingNames: string[];
  /** 衝突判定に使う元の一覧 */
  entries: NameEntry[];
  setting: string;
  /** 系統の決め方（作者が選んだもの、または人物名と世界観からコードが決めたもの） */
  plan: NameOriginPlan;
}

async function collectSuggestMaterial(
  work: WorkEntry,
  character: Character,
  chosen: NameOrigin | undefined,
  remembered: NameOrigin | undefined
): Promise<SuggestMaterial> {
  const [characters, abilities, locations, organizations] = await Promise.all([
    new CharacterStore(work).loadAll(),
    createAbilityStore(work).loadAll(),
    createLocationStore(work).loadAll(),
    createOrganizationStore(work).loadAll(),
  ]);

  const entries = buildNameEntries({
    characters: characters.characters,
    abilities: abilities.records,
    locations: locations.records,
    organizations: organizations.records,
  });

  const existingNames = entries
    // 付け替える本人の名前は「避ける相手」ではない
    .filter((entry) => entry.id !== character.id)
    .map((entry) =>
      entry.reading ? `${entry.name}（${entry.reading}）` : entry.name
    );

  const setting = await readSetting(work);
  /*
    系統を決めるのは**人物の名前だけ**で数える（付け替える本人は除く）。
    地名・組織・能力の名前は、人名と別の付け方をする作品がある
  */
  const plan = planNameOrigin({
    chosen,
    remembered,
    existingNames: characters.characters
      .filter((entry) => entry.id !== character.id)
      .map((entry) => entry.name),
    setting,
  });
  return { existingNames, entries, setting, plan };
}

/**
 * 作品の世界観・舞台（`plot.md` の該当の節）。
 *
 * 無ければ空文字で渡す。**材料が1つ減るだけなので止めない**
 * （冒頭診断のジャンル・ログラインと同じ扱い）。
 */
async function readSetting(work: WorkEntry): Promise<string> {
  try {
    // 読み方はプロットの名前の候補（P-45）と1つにしてある
    return settingFromPlotText(await readPlotText(work));
  } catch {
    return "";
  }
}


/** 画面へ渡す候補の型を、外からも使えるようにする（テスト・報告用） */
export type { NameCandidate };

/**
 * 引用から、いまの本文の行を割り出す。
 *
 * **見つからなければ、数えたときの行をそのまま返す。** 黙って飛ばないより、
 * ずれていてもその辺りへ飛ぶほうが作者の手が止まらない（`proposalPanel.ts`
 * の `lineToReveal` と同じ考え）。
 */
async function relocatedLine(
  filePath: string,
  quote: string | undefined,
  fallback: number
): Promise<number> {
  if (!quote) return fallback;
  try {
    const file = await readTextFile(filePath);
    const found = relocateQuote(file.text, quote, fallback);
    if (found !== undefined) return found;
    logStep(
      `名前の点検：引用が見つからないので、数えたときの行（${fallback}）へ飛びました。`
    );
  } catch {
    logStep(
      `名前の点検：本文を読めないので、数えたときの行（${fallback}）へ飛びました。`
    );
  }
  return fallback;
}
