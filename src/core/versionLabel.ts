/**
 * サイドバーの見出しの脇に出す、版の小さな札（作者の依頼、2026-09-22
 * 「開いたときにバージョンがわかるようどこか邪魔にならないところに
 * バージョンを入れてください」）。
 *
 * ## なぜ見出しの脇なのか
 *
 * 2026-09-21 に作者は**タイトルバーへ版を出す**ことを望み、VS Code が
 * そこを拡張機能に貸さないので取り下げた。だが `TreeView.description` は
 * **見出しの右に薄い字で出る**——押す物が減るわけでも、項目が1つ増える
 * わけでもないので、「邪魔にならないところ」の条件を満たす。
 *
 * ## ここで版を持たない
 *
 * 版は `package.json` から読んで渡す（`context.extension.packageJSON`）。
 * **この層に書き写すと、上げ忘れた日に画面が嘘をつく**——版を揃える6か所
 * （スキル `docs-sync`）を7か所に増やすことになる。
 *
 * VS Code API に依存しない（`core` の決まり）。
 */

/**
 * 版の札を組む。**空や空白だけなら札を出さない**（`undefined` を返す）。
 *
 * `TreeView.description` は `undefined` を渡すと何も出さないので、
 * 「版が読めなかった」ときに `v` や `v（不明）` のような字が残らない。
 * 読めないこと自体は `showVersion`（ヘルプの「バージョンを確認」）が
 * 「（不明）」と言う仕事で、**見出しの脇は、分かるときだけ静かに出す**。
 */
export function menuVersionLabel(version: string | undefined): string | undefined {
  const trimmed = (version ?? "").trim();
  if (!trimmed) return undefined;
  // 先頭の「v」を二重に付けない（package.json が "v1.2.3" で来ても耐える）
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

/**
 * 詳細メニューの見出しの脇に出す字（設計書6.124.5）。
 *
 * 詳細メニューの操作は、訊かずに選んだ作品で動く。**どの作品で動くのかを、メニューを
 * どこまで送っても見える所に出す**——見出しは送っても隠れない。作品名を先に置くのは、
 * 列が狭いと右から切れるため（バージョンは「ヘルプ」からも確かめられる）。
 *
 * @param work 選んだ作品の題（省略済み）。選んでいなければ undefined
 */
export function detailMenuDescription(
  work: string | undefined,
  hasAnyWork: boolean,
  version: string | undefined
): string | undefined {
  // 作品が1つも無ければ、選びようがないので言わない
  const name = work ?? (hasAnyWork ? "作品未選択" : undefined);
  const parts = [name, menuVersionLabel(version)].filter(
    (part): part is string => part !== undefined
  );
  return parts.length > 0 ? parts.join("　") : undefined;
}
