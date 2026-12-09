// CHANGELOG の「新しくできること」の写しを作り直す台本。
//
//   node scripts/syncChangelogFeatures.mjs
//
// 「AIに相談」は、各版の「- 新しくできること」の下の項だけを束に埋め込んで使う（設計書6.27.9）。
// CHANGELOG（1MB を超える）を束へ丸ごと入れないため、写しを作る。CHANGELOG とずれると
// test/unit/cross/helpMaterialsData.test.ts が落ちるので、そのときにこれを走らせる。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseChangelogFeatures, renderChangelogFeaturesModule } from "./helpMaterialsLib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const entries = parseChangelogFeatures(readFileSync(join(root, "CHANGELOG.md"), "utf8"));
writeFileSync(join(root, "src", "core", "data", "changelogFeatures.ts"), renderChangelogFeaturesModule(entries));
const count = entries.reduce((sum, entry) => sum + entry.items.length, 0);
console.log(
  `CHANGELOG の「新しくできること」の写しを書きました：src/core/data/changelogFeatures.ts（${entries.length}版・${count}項）。`
);
