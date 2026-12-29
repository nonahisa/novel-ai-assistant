import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { expect, test } from "vitest";
import { fetch as undiciFetch } from "undici";
import { setLocalFetchForTests } from "../../src/ai/fetchTimeouts";
import { settingsRun } from "../../src/mcp/tools/settings";
import { CHARACTER_EXTRACT_SCHEMA, CHARACTER_EXTRACT_VERSION } from "../../src/prompts/characterExtract";

/**
 * 手元の Ollama だけ人物の別名が抜ける件（2026-12-27）を、**答えの形（スキーマ）だけを替えて**測る。
 *
 * llama.cpp の文法（`json-schema-to-grammar.cpp` の `_build_object_rule`）は、必須の欄を先に
 * 全部書かせ、任意の欄をそのあとに、並べた順でしか書かせない。任意の `aliases` を飛ばして
 * `firstPerson` を書くと、もう `aliases` へは戻れない。頼み方の文は全部の形で同じ。
 *
 * **製品の検算まで通す**（`settingsRun`。既知の名前も話ごとに育つ）。形は、Ollama へ送る
 * `format` を送る手前で差し替える。種つきの台では `scripts/measureScoring.mjs` の採点
 * （誤った統合・でっち上げ・誤って分けた組）も出す。作品を渡したときは、別名の一覧だけを出す
 * （読むだけ。結果には作品の中身が入るので、リポジトリへ入れない）。
 *
 *   $env:NOVELAI_SCHEMA_PROBE = "1"; $env:NOVELAI_MODEL = "gemma4:26b"; $env:NOVELAI_ROUNDS = "2"
 *   $env:NOVELAI_SHAPES = "いま,別名"        # 名前の頭で選ぶ。省くと全部
 *   $env:NOVELAI_LIVE_WORK = "C:/path/to/作品"; $env:NOVELAI_FILES = "本文/a.txt,本文/b.txt"  # 任意
 *   $env:PROBE_OUT = "C:/path/to/結果.json"
 *   npx vitest run --config vitest.live.config.mts test/live/characterSchemaOrder.test.ts
 */

const MODEL = process.env.NOVELAI_MODEL ?? "gemma4:26b";
const ROUNDS = Number(process.env.NOVELAI_ROUNDS ?? "2");
const NUM_CTX = Number(process.env.NOVELAI_NUM_CTX ?? "28672");
const SEEDED = nodePath.resolve(__dirname, "../fixtures/seeded/settings");

type Json = Record<string, unknown>;
interface PersonSchema {
  properties: Json;
  required: string[];
}

/** 人物の形だけを差し替えたスキーマを作る */
function withPerson(change: (person: PersonSchema) => void): object {
  const schema = structuredClone(CHARACTER_EXTRACT_SCHEMA) as unknown as {
    properties: { characters: { items: PersonSchema } };
  };
  change(schema.properties.characters.items);
  return schema;
}

function toTail(person: PersonSchema, keys: readonly string[]): void {
  for (const key of keys) {
    const value = person.properties[key];
    delete person.properties[key];
    person.properties[key] = value;
  }
}

const SHAPES: Record<string, object> = {
  // クラウドのAIへ渡している形。1.35.2 までは Ollama へもこれを渡していた
  いまの形: CHARACTER_EXTRACT_SCHEMA,
  別名だけ必須: withPerson((person) => {
    person.required.push("aliases");
  }),
  別名と呼称を必須: withPerson((person) => {
    person.required.push("aliases", "addressTerms");
  }),
  // 1.36.0 から Ollama へ渡す形（`characterExtractSchemaFor`）。呼称を書いたあとに一人称の番が来る
  "別名と呼称を必須・呼称は後ろ": withPerson((person) => {
    toTail(person, ["addressTerms", "firstPerson", "defaultSecondPerson"]);
    person.required.push("aliases", "addressTerms");
  }),
  別名と呼称と一人称を必須: withPerson((person) => {
    person.required.push("aliases", "addressTerms", "firstPerson");
  }),
};

interface Accepted {
  data: { name: string; aliases?: string[]; firstPerson?: string | null; addressTerms?: unknown[]; relations?: unknown[] };
}

test.skipIf(process.env.NOVELAI_SCHEMA_PROBE !== "1")(
  `答えの形で別名の出方を比べる（${MODEL}。NOVELAI_SCHEMA_PROBE=1 で走る）`,
  async () => {
    const work = process.env.NOVELAI_LIVE_WORK;
    // 種つきの台は写してから使う（読むだけだが、置き場に印のファイルができても困らないように）
    const folder = work ?? fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-schema-"));
    if (!work) fs.cpSync(SEEDED, folder, { recursive: true });
    const files = process.env.NOVELAI_FILES?.split(",") ?? fs.readdirSync(nodePath.join(SEEDED, "本文")).sort().map((name) => `本文/${name}`);
    const answers = JSON.parse(fs.readFileSync(nodePath.join(SEEDED, "answers.json"), "utf8")) as object;
    const scoring = (await import(nodePath.resolve(__dirname, "../../scripts/measureScoring.mjs"))) as {
      scoreSettings(answers: object, results: unknown[]): Record<string, { found?: number; total?: number; count?: number; items?: unknown }>;
    };
    const wanted = process.env.NOVELAI_SHAPES?.split(",");
    const shapes = Object.entries(SHAPES).filter(([name]) => !wanted || wanted.some((head) => name.startsWith(head)));

    let format: object = CHARACTER_EXTRACT_SCHEMA;
    let swapped = 0;
    const sent = new Set<string>();
    // 手元のAIへの通信は npm の undici を通る。`globalThis.fetch` を替えても効かない（1度、全部の形で同じ物を測った）
    setLocalFetchForTests(async (url, init) => {
      const send = (sent: RequestInit): Promise<Response> =>
        undiciFetch(url, sent as unknown as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>;
      if (typeof init.body !== "string" || !init.body.includes('"format"')) return send(init);
      swapped += 1;
      const body = JSON.stringify({ ...(JSON.parse(init.body) as Json), format });
      // 送った字そのものから読み直して控える（どの形を測ったかを、あとから結果だけで言えるように）
      const person = (JSON.parse(body) as { format: { properties: { characters: { items: PersonSchema } } } }).format.properties.characters.items;
      sent.add(`必須：${person.required.join(",")}／並び：${Object.keys(person.properties).join(",")}`);
      return send({ ...init, body });
    });

    const rows: Json[] = [];
    try {
      for (let round = 1; round <= ROUNDS; round++) {
        for (const [shape, schema] of shapes) {
          format = schema;
          sent.clear();
          const results: unknown[] = [];
          const failures: unknown[] = [];
          const started = Date.now();
          for (const filePath of files) {
            const outcome = await settingsRun({ folder, filePath, numCtx: NUM_CTX, runner: "ollama", endpoint: process.env.NOVELAI_ENDPOINT, model: MODEL, timeoutSeconds: 1800 });
            const ran = outcome as unknown as { results: unknown[]; failures?: unknown };
            results.push(...ran.results);
            if (ran.failures) failures.push(ran.failures);
            // 差し替えが効いていなければ、同じ形どうしを比べることになる。1話目で止める
            expect(swapped, "形の差し替えが効いていない").toBeGreaterThan(0);
          }
          const people = results.flatMap((result) => (result as { characters: { accepted: Accepted[] } }).characters.accepted);
          const score = work ? undefined : scoring.scoreSettings(answers, results);
          rows.push({
            round,
            shape,
            送った形: [...sent],
            秒: Math.round((Date.now() - started) / 1000),
            失敗: failures,
            人物: people.length,
            別名: people.map((person) => `${person.data.name}＝${(person.data.aliases ?? []).join("・")}`),
            一人称: people.map((person) => person.data.firstPerson).filter(Boolean),
            呼称: people.reduce((sum, person) => sum + (person.data.addressTerms?.length ?? 0), 0),
            関係: people.reduce((sum, person) => sum + (person.data.relations?.length ?? 0), 0),
            score,
            results,
          });
          // 途中で止めても、済んだ分が残るように毎回書く
          if (process.env.PROBE_OUT) {
            fs.writeFileSync(
              process.env.PROBE_OUT,
              JSON.stringify({ model: MODEL, promptVersion: CHARACTER_EXTRACT_VERSION, numCtx: NUM_CTX, rows }, null, 1),
              "utf8"
            );
          }
        }
      }
    } finally {
      setLocalFetchForTests(undefined);
    }
    expect(swapped).toBeGreaterThanOrEqual(ROUNDS * shapes.length * files.length);
    if (!process.env.PROBE_OUT) console.log(JSON.stringify(rows.map(({ results: _results, ...rest }) => rest), null, 1));
  },
  14_400_000
);
