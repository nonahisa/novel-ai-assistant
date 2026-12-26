import { afterEach, beforeEach, describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { setOneStepReplaceForTests } from "../../../src/core/atomicWrite";
import { placeDocument, placeRegistration } from "../../../src/features/writeAiInstructions";
import { AI_INSTRUCTION_TARGETS } from "../../../src/core/aiInstructions";
import { useRealFilesAndScreen } from "../support/twoMachines";
import { workspace } from "../support/vscodeStub";

/** AI用の指示書と登録の置き直しで、書けなくても、もとのファイルが無くならないこと（設計書5.4.1） */
const screen = useRealFilesAndScreen();
let folder: string;
const at = (name: string): string => nodePath.join(folder, name);
const backups = (): string[] => (fs.existsSync(at(".novelai-recovery")) ? fs.readdirSync(at(".novelai-recovery")) : []);
const registration = { name: "novel", command: "node", args: ["server.js"] };
const byJson = AI_INSTRUCTION_TARGETS.find((one) => one.registrationFormat === "json" && !one.registrationPath?.includes("/"))!;

beforeEach(() => {
  screen.reset();
  setOneStepReplaceForTests(undefined);
  folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "shijisho_"));
});
afterEach(() => {
  setOneStepReplaceForTests(false);
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** 控えのほかは書けない（ディスクの空きが足りない） */
function refuseWriting(): void {
  const write = workspace.fs.writeFile;
  workspace.fs.writeFile = (async (uri: { fsPath: string }, bytes: Uint8Array) => {
    if (!uri.fsPath.includes(".novelai-recovery")) throw new Error("ディスクの空きが足りない");
    return write(uri as never, bytes as never);
  }) as never;
}

describe("AI用の指示書の置き直し", () => {
  test.each([true, false])("書けなくても、もとの指示書がその場所に残る（退避する：%s）", async (keepBackup) => {
    fs.writeFileSync(at("AGENTS.md"), "作者が書いた指示\n");
    refuseWriting();
    await expect(placeDocument(at("AGENTS.md"), "新しい指示\n", keepBackup)).rejects.toThrow();
    expect(fs.readFileSync(at("AGENTS.md"), "utf8")).toBe("作者が書いた指示\n");
  });

  test("書けなくても、ほかの登録の入った設定ファイルがその場所に残る", async () => {
    const mine = '{ "mcpServers": { "ほかの登録": { "command": "x" } } }\n';
    fs.writeFileSync(at(byJson.registrationPath!), mine);
    refuseWriting();
    await expect(placeRegistration(folder, byJson, registration)).rejects.toThrow();
    expect(fs.readFileSync(at(byJson.registrationPath!), "utf8")).toBe(mine);
  });

  test("置き換えたら、選んだとおりに前の中身が残る・残らない", async () => {
    fs.writeFileSync(at("AGENTS.md"), "作者が書いた指示\n");
    await placeDocument(at("AGENTS.md"), "二つ目\n", false);
    expect(fs.readFileSync(at("AGENTS.md"), "utf8")).toBe("二つ目\n");
    expect(backups()).toEqual([]);
    await placeDocument(at("AGENTS.md"), "三つ目\n", true);
    expect(fs.readFileSync(at("AGENTS.md"), "utf8")).toBe("三つ目\n");
    expect(backups().map((name) => fs.readFileSync(nodePath.join(at(".novelai-recovery"), name), "utf8"))).toEqual(["二つ目\n"]);
  });

  test("UTF-8 で読めない登録のファイルは、化けた文字で書き戻さずに止める", async () => {
    const sjis = Buffer.concat([Buffer.from('{ "memo": "'), Buffer.from([0x82, 0xa0]), Buffer.from('" }\n')]);
    fs.writeFileSync(at(byJson.registrationPath!), sjis);
    await expect(placeRegistration(folder, byJson, registration)).rejects.toThrow("文字コード");
    expect(fs.readFileSync(at(byJson.registrationPath!)).equals(sjis)).toBe(true);
  });
});
