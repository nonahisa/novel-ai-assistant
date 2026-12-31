import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "vitest";
import { checkLooks, LOOK_FIELDS, lookExcerpts } from "../../src/core/characterLooks";
import { checkReading } from "../../src/core/characterReading";
import type { ExcerptSource } from "../../src/core/mentionExcerpts";
import { otherRecordNamesFor, searchTermsFor } from "../../src/core/settingsEnrichCheck";
import { parseCharacter, type Character } from "../../src/models/character";
import { buildCharacterLooksPrompt, CHARACTER_LOOKS_SCHEMA, CHARACTER_LOOKS_SYSTEM_PROMPT } from "../../src/prompts/characterLooks";
import { buildCharacterReadingPrompt, CHARACTER_READING_SCHEMA, CHARACTER_READING_SYSTEM_PROMPT } from "../../src/prompts/characterReading";
import { LIVE_MODEL, OLLAMA_ENDPOINT } from "./support/liveEnv";

/**
 * 読み・容姿の補完（P-16・P-17）を、製品と同じ抜粋・頼み・検算で測る。作品は読むだけ。
 *
 *   NOVELAI_WORKS   作品のフォルダー（`;` で区切る）
 *   NOVELAI_REPORT  結果の置き場。**本文の引用が入るので、リポジトリの外を指す**
 *   NOVELAI_DRY=1   AI を呼ばず、送る量と抜粋だけを書き出す
 */
const WORKS = (process.env.NOVELAI_WORKS ?? "").split(";").map((one) => one.trim()).filter(Boolean);
const REPORT = process.env.NOVELAI_REPORT?.trim();
const DRY = process.env.NOVELAI_DRY === "1";

function manuscripts(folder: string): ExcerptSource[] {
  const files: string[] = [];
  const walk = (at: string): void => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "設定") continue;
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(txt|md)$/u.test(entry.name)) files.push(full);
    }
  };
  walk(folder);
  files.sort((a, b) => a.localeCompare(b, "ja", { numeric: true }));
  return files.map((file) => {
    const bytes = fs.readFileSync(file);
    const text = bytes.toString("utf8");
    return { label: path.parse(file).name, text: text.includes("\ufffd") ? new TextDecoder("shift_jis").decode(bytes) : text };
  });
}

async function ask(system: string, prompt: string, format: object): Promise<unknown> {
  const response = await fetch(`${OLLAMA_ENDPOINT}/api/chat`, {
    method: "POST",
    body: JSON.stringify({
      model: LIVE_MODEL,
      stream: false,
      think: false,
      format,
      messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
      options: { temperature: 0, num_ctx: 12288, num_predict: 2000 },
    }),
  });
  const body = (await response.json()) as { message?: { content?: string }; error?: string };
  if (!response.ok) throw new Error(body.error ?? String(response.status));
  return JSON.parse(body.message?.content ?? "null") as unknown;
}

test.skipIf(WORKS.length === 0 || !REPORT)("読み・容姿の補完を、作品で測る", async () => {
  const out: string[] = [`${DRY ? "（AI なし）" : LIVE_MODEL}`];
  for (const work of WORKS) {
    const folder = path.join(work, "設定", "characters");
    const people: Character[] = fs.readdirSync(folder).filter((one) => one.endsWith(".json"))
      .map((one) => parseCharacter(JSON.parse(fs.readFileSync(path.join(folder, one), "utf8"))))
      .filter((one) => !one.isMob);
    const sources = manuscripts(work);
    out.push(`\n# ${path.basename(work)}（${people.length}人）`);
    let sent = 0;
    for (const person of people) {
      const excerpts = lookExcerpts(sources, searchTermsFor("character", person, people), otherRecordNamesFor(person, people));
      if (excerpts.length === 0) {
        out.push(`- ${person.name}：訊かない`);
        continue;
      }
      const prompt = buildCharacterLooksPrompt({ workTitle: path.basename(work), name: person.name, aliases: person.aliases, excerpts });
      sent += prompt.length;
      if (DRY) {
        out.push(`- ${person.name}：${prompt.length}字・${excerpts.length}か所\n${excerpts.map((one) => `    ［${one.label}］${one.text.replace(/\n/gu, "／")}`).join("\n")}`);
        continue;
      }
      const answer = await ask(CHARACTER_LOOKS_SYSTEM_PROMPT, prompt, CHARACTER_LOOKS_SCHEMA);
      const { proposals, dropped } = checkLooks(answer, excerpts, LOOK_FIELDS.map((one) => one.key));
      out.push(`- ${person.name}`);
      for (const one of proposals) out.push(`    ○ ${one.key}：${one.value} ←［${one.label}］${one.evidence}`);
      for (const one of dropped) out.push(`    × ${one.key}：${one.reason} ${JSON.stringify((answer as Record<string, unknown>)[one.key])}`);
    }
    // 読みは、もう読みのある漢字の名前で当たりを数える（空いている名前には正解が無い）
    const known = people.filter((one) => /[\p{Script=Han}]/u.test(one.name));
    if (!DRY && known.length > 0) {
      const answer = (await ask(CHARACTER_READING_SYSTEM_PROMPT, buildCharacterReadingPrompt(path.basename(work), known.map((one) => one.name)), CHARACTER_READING_SCHEMA)) as { readings: Array<{ number: number; reading: string }> };
      for (const [at, one] of known.entries()) {
        const raw = answer.readings.find((item) => item.number === at + 1)?.reading;
        out.push(`  読み ${one.name}：${checkReading(one.name, raw) ?? `（使わない：${raw}）`}／資料 ${one.reading ?? "なし"}`);
      }
    }
    out.push(`合計 ${sent}字`);
    fs.writeFileSync(REPORT!, out.join("\n"), "utf8");
  }
  expect(out.length).toBeGreaterThan(1);
}, 3_600_000);
