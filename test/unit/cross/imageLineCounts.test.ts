import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import type { AIProvider } from "../../../src/ai/types";
import { countChars } from "../../../src/core/charCount";
import { buildExcerpt } from "../../../src/core/chatContext";
import { countEpisodeChars } from "../../../src/core/episodeCharCount";
import { isBlankEpisode } from "../../../src/core/latestEpisode";
import { postingBodyHash } from "../../../src/core/postingBodyHash";
import { readingChunksOf } from "../../../src/core/readingDictionary";
import { castChunksOf, castSpeakersFromText } from "../../../src/core/voiceCast";
import type { PlacedFinding } from "../../../src/core/sceneMemoRows";
import { requestChatterComment } from "../../../src/features/chatterComment";
import { consultFindingInChat } from "../../../src/features/findingConsult";
import { excerptForRecheck } from "../../../src/features/recheckProposal";
import { chatPrompt } from "../../../src/mcp/tools/chat";
import { readEpisodeFiles } from "../../../src/mcp/tools/episodeFiles";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";
import { workspace } from "../support/vscodeStub";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 画像だけの行（`![説明](道)`）は、作者の文章ではない（2026-12-26）。
 * 字数に数えず、AI へも送らない。文の途中の画像は、これまでどおり
 */
const IMAGE = "![灯台の絵](images/lighthouse.png)";

describe("字数", () => {
  const plain = "一行目。\n三行目。\n";
  const withImage = `一行目。\n${IMAGE}\n三行目。\n`;

  test("画像だけの行を数えない（純も総も）", () => {
    expect(countChars(withImage)).toMatchObject({ net: countChars(plain).net, gross: countChars(plain).gross });
    expect(countChars(`一行目。\r\n  ${IMAGE}  \r\n三行目。\r\n`).net).toBe(8);
  });

  test("作品一覧・統計・原稿の画面（countEpisodeChars）も、MCP の一覧も、同じ数", () => {
    for (const ext of [".md", ".txt"]) {
      expect(countEpisodeChars(withImage, { ext, excludeRuby: true }).net).toBe(8);
    }
    const folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-image-count-"));
    try {
      fs.mkdirSync(nodePath.join(folder, "本文"));
      fs.writeFileSync(nodePath.join(folder, "本文", "001_灯台.md"), withImage);
      expect(readEpisodeFiles(folder).episodes.map((episode) => episode.counts.net)).toEqual([8]);
      expect(chatPrompt({ folder, question: "どう読める？", filePath: "本文/001_灯台.md" }).userPrompt).toContain(
        "一行目。\n\n三行目。"
      );
    } finally {
      removeTempFolder(folder);
    }
  });

  test("文の途中の画像と、画像に見えるだけの行は、これまでどおり数える", () => {
    expect(countChars("絵は![絵](a.png)です").net).toBe(15);
    expect(countChars("![閉じていない](a.png").net).toBe(15);
  });

  test("絵だけの話を白紙とみなさない（「最新話」で開き直さない）", () => {
    expect(isBlankEpisode({ counts: countChars(`${IMAGE}\n`) })).toBe(false);
    expect(isBlankEpisode({ counts: countChars("\n\n") })).toBe(true);
  });

  test("投稿済みかの照らし合わせに使う値は変わらない（前のバージョンが覚えた値と比べる）", () => {
    expect(postingBodyHash(withImage)).not.toBe(postingBodyHash(plain));
  });
});

describe("AI へ送る文から外す", () => {
  test("相談の抜粋：カーソルの前後を採る所も、画像を外した本文で数える", () => {
    expect(buildExcerpt({ text: `あ\n${IMAGE}\nい`, maxChars: 100 }).text).toBe("あ\n\nい");
    const line = "0123456789\n";
    const text = `${`${IMAGE}\n`.repeat(20)}${line.repeat(50)}`;
    const result = buildExcerpt({ text, caret: text.length, maxChars: 55 });
    expect(result.text).toBe(line.repeat(5));
    expect(result.truncated).toBe(true);
    const middle = text.length - line.length * 25;
    expect(buildExcerpt({ text, caret: middle, maxChars: 44 }).text).toBe(line.repeat(4));
  });

  test("相談の抜粋：作者が選んだ範囲は、選んだとおりに送る", () => {
    expect(buildExcerpt({ text: "", selection: `あ\n${IMAGE}\nい`, maxChars: 100 }).text).toBe(`あ\n${IMAGE}\nい`);
  });

  test("読みの確かめ", () => {
    expect(readingChunksOf(`灯台の話。\n${IMAGE}\n港の話。`, 1000)).toEqual([{ text: "灯台の話。\n港の話。" }]);
  });

  test("声の推定：送る文・前後の文に入らず、話者を決める手がかりの行も飛び越える", () => {
    const text = `前の文。\n灯は言った。\n${IMAGE}\n「行こう」\n${IMAGE}\n後の文。`;
    const people = [{ id: "a", name: "灯", aliases: [], speechStyle: null }];
    const [chunk] = castChunksOf(text, 1000, castSpeakersFromText(text, people), { before: 100, after: 100 });
    expect(chunk.text).toBe("前の文。\n灯は言った。\n〔1〕「行こう」\n後の文。");
    expect(chunk.decided.get(1)).toBe("a");
    const cut = castChunksOf(text, 5, undefined, { before: 100, after: 100 });
    expect(cut.map((one) => one.before + one.text + one.after).join("")).not.toContain("lighthouse");
  });

  test("指摘の再確認：行番号は変えず、空の行にする。指摘された行そのものは残す", () => {
    const text = `一行目\n${IMAGE}\n彼は走った。\n四行目`;
    expect(excerptForRecheck(text, { quote: "彼は走った。", line: 3 }).text).toBe("1: 一行目\n2: \n3: 彼は走った。\n4: 四行目");
    expect(excerptForRecheck(text, { quote: IMAGE, line: 2 }).text).toContain(`2: ${IMAGE}`);
  });

  test("独り言の感想：画像とメモの行を送らない", async () => {
    const work: WorkEntry = { id: "w", title: "作品", folderPath: absPath("novels", "w"), registeredAt: "" };
    const body = `${"彼は剣を握り直した。\n".repeat(60)}${IMAGE}\n// 作者のメモ\nそして走った。\n`;
    (workspace.fs as Record<string, unknown>).readFile = async () => new TextEncoder().encode(body);
    const sent: string[] = [];
    const provider = {
      id: "ollama", isPaid: false,
      generate: async (params: { userPrompt: string }) => {
        sent.push(params.userPrompt);
        return { text: "{}", truncated: false, elapsedMs: 1 };
      },
    } as unknown as AIProvider;
    await requestChatterComment(work, absPath("novels", "w", "001.md"), () => ({ provider, model: "m" }), new AbortController().signal);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("そして走った。");
    expect(sent[0]).not.toContain("lighthouse");
    expect(sent[0]).not.toContain("作者のメモ");
  });

  test("指摘の相談：前後の段落に、画像の行を選ばない", async () => {
    const lines = ["前の段落。", IMAGE, "指摘の行。", IMAGE, "後ろの段落。"];
    const document = {
      uri: vscode.Uri.file(absPath("novels", "w", "001.md")),
      lineCount: lines.length,
      lineAt: (index: number) => ({ text: lines[index], range: {} }),
    } as unknown as vscode.TextDocument;
    const ask = vi.fn(async (_question: string) => true);
    await consultFindingInChat(
      { id: "w", title: "作品", folderPath: absPath("novels", "w"), registeredAt: "" },
      { original: "指摘の行。", message: "視点", filePath: absPath("novels", "w", "001.md"), line: 3 } as unknown as PlacedFinding,
      { openDocument: async () => document, episodeLabelOf: async () => "第1話", askFromOutside: ask }
    );
    expect(ask.mock.calls[0][0]).toContain("【前の段落】前の段落。");
    expect(ask.mock.calls[0][0]).toContain("【後ろの段落】後ろの段落。");
  });
});
