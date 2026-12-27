import * as fs from "node:fs";
import * as nodePath from "node:path";
import { expect, test, vi } from "vitest";
import { OllamaProvider } from "../../src/ai/ollamaProvider";
import {
  BASE_SYSTEM_PROMPT,
  buildCharacterExtractPrompt,
  CHARACTER_EXTRACT_SCHEMA,
  CHARACTER_EXTRACT_TEMPERATURE,
  CHARACTER_EXTRACT_VERSION,
} from "../../src/prompts/characterExtract";

/**
 * 手元の Ollama だけ人物の別名が取れない件（2026-12-27）を、**スキーマの形だけを替えて**測る。
 *
 * llama.cpp の文法（`json-schema-to-grammar.cpp` の `_build_object_rule`）は、必須の欄を先に
 * 全部書かせ、任意の欄をそのあとに、並べた順でしか書かせない。任意の `aliases` を飛ばして
 * `firstPerson` を書くと、もう `aliases` へは戻れない。頼み方の文は全部の形で同じ。
 *
 * 台は `test/fixtures/seeded/settings`（別名の正解は4つ）。作者の作品は使わない。
 *
 *   $env:NOVELAI_SCHEMA_PROBE = "1"; $env:NOVELAI_MODEL = "gemma4:26b"; $env:NOVELAI_ROUNDS = "2"
 *   $env:PROBE_OUT = "C:/path/to/結果.json"
 *   npx vitest run --config vitest.live.config.mts test/live/characterSchemaOrder.test.ts
 */

vi.mock("../../src/core/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/core/logger")>()),
  logFailure: () => undefined,
  logStep: () => undefined,
  logLine: () => undefined,
  useLogFile: () => undefined,
}));

const MODEL = process.env.NOVELAI_MODEL ?? "gemma4:26b";
const ROUNDS = Number(process.env.NOVELAI_ROUNDS ?? "2");
const ROOT = nodePath.resolve(__dirname, "../fixtures/seeded/settings");
/** 押し出されると困る欄 */
const WATCHED = ["aliases", "addressTerms"] as const;

type Json = Record<string, unknown>;

/** 人物の形だけを差し替えたスキーマを作る */
function withPerson(change: (person: { properties: Json; required: string[] }) => void): object {
  const schema = structuredClone(CHARACTER_EXTRACT_SCHEMA) as unknown as {
    properties: { characters: { items: { properties: Json; required: string[] } } };
  };
  change(schema.properties.characters.items);
  return schema;
}

const SHAPES: Record<string, object | undefined> = {
  "いまの形": CHARACTER_EXTRACT_SCHEMA,
  "必須にする（並びはそのまま＝名前のすぐ後ろ）": withPerson((person) => {
    person.required.push(...WATCHED);
  }),
  "必須にして、いちばん後ろへ": withPerson((person) => {
    for (const key of WATCHED) {
      const value = person.properties[key];
      delete person.properties[key];
      person.properties[key] = value;
    }
    person.required.push(...WATCHED);
  }),
  "口調の2欄を必須から外す（2026-09-25 より前の必須）": withPerson((person) => {
    person.required = person.required.filter((key) => key !== "speechStyle" && key !== "speechEvidence");
  }),
  "スキーマなし": undefined,
};

interface Person extends Json {
  name?: string;
  aliases?: string[];
}

test.skipIf(process.env.NOVELAI_SCHEMA_PROBE !== "1")(
  `スキーマの形で別名の出方を比べる（${MODEL}。NOVELAI_SCHEMA_PROBE=1 で走る）`,
  async () => {
    const answers = JSON.parse(fs.readFileSync(nodePath.join(ROOT, "answers.json"), "utf8")) as {
      expected: { characters: Array<{ name: string; aliases: string[] }> };
    };
    const wanted = [...new Set(answers.expected.characters.flatMap((person) => person.aliases))];
    const files = fs.readdirSync(nodePath.join(ROOT, "本文")).sort();
    const provider = new OllamaProvider();
    const rows: Json[] = [];

    for (let round = 1; round <= ROUNDS; round++) {
      for (const [shape, jsonSchema] of Object.entries(SHAPES)) {
        const people: Person[] = [];
        const raws: string[] = [];
        let failed = 0;
        const started = Date.now();
        for (const [index, file] of files.entries()) {
          const response = await provider.generate({
            systemPrompt: BASE_SYSTEM_PROMPT,
            userPrompt: buildCharacterExtractPrompt({
              chunkText: fs.readFileSync(nodePath.join(ROOT, "本文", file), "utf8"),
              chapterLabel: `第${index + 1}話`,
              // 前の話の答えを足さない。形の違いだけを見るため
              knownCharacterNames: [],
            }),
            model: MODEL,
            temperature: CHARACTER_EXTRACT_TEMPERATURE,
            maxOutputTokens: 8192,
            ...(jsonSchema ? { jsonSchema } : {}),
            disableThinking: true,
          });
          raws.push(response.text);
          try {
            const body = response.text.slice(response.text.indexOf("{"), response.text.lastIndexOf("}") + 1);
            people.push(...((JSON.parse(body) as { characters?: Person[] }).characters ?? []));
          } catch {
            failed += 1;
          }
        }
        const found = new Set(people.flatMap((person) => person.aliases ?? []));
        const filled = (key: string): number =>
          people.filter((person) => {
            const value = person[key];
            return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== "";
          }).length;
        rows.push({
          round,
          shape,
          秒: Math.round((Date.now() - started) / 1000),
          読めない: failed,
          人物: people.length,
          別名の正解: `${wanted.filter((alias) => found.has(alias)).length}/${wanted.length}`,
          別名: [...found],
          欄がある: Object.fromEntries(["aliases", "addressTerms", "isMob"].map((key) => [key, people.filter((p) => key in p).length])),
          埋まった: Object.fromEntries(
            ["aliases", "addressTerms", "firstPerson", "summary", "personality", "speechStyle", "relations"].map((key) => [key, filled(key)])
          ),
          欄の順: people[0] ? Object.keys(people[0]).join(" ") : "",
          raws,
        });
        // 途中で止めても、済んだ分が残るように毎回書く
        if (process.env.PROBE_OUT) {
          fs.writeFileSync(
            process.env.PROBE_OUT,
            JSON.stringify({ model: MODEL, promptVersion: CHARACTER_EXTRACT_VERSION, rows }, null, 1),
            "utf8"
          );
        }
      }
    }
    expect(rows).toHaveLength(ROUNDS * Object.keys(SHAPES).length);
    if (!process.env.PROBE_OUT) console.log(JSON.stringify(rows.map(({ raws: _raws, ...rest }) => rest), null, 1));
  },
  5_400_000
);
