/**
 * 原稿（note）へ画像を入れる口を、画面を出さない Edge で押す試験の共通の部品
 * （`noteImageWait.test.ts`・`noteImageFit.test.ts`）。VS Code は起こさない（`scripts/manuscriptHarness.mjs`）。
 */
import type { Frame, Page } from "playwright-core";
import { NoteImagesLeft, open, quit } from "../../../scripts/manuscriptHarness.mjs";

export { NoteImagesLeft };

export interface Harness {
  page: Page;
  view: Page | Frame;
  cdp: { send(method: string, params: unknown): Promise<unknown> };
  doc(): Promise<string>;
  note(): Promise<string>;
  ime(text: string): Promise<void>;
  errors: string[];
}
export const openNote = async (text: string, options: Record<string, unknown> = {}): Promise<Harness> =>
  (await open(text, { note: true, ...options })) as unknown as Harness;
export const closeHarness = (): Promise<void> => quit();

/** 1×1 の PNG */
export const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export const caretTo = (h: Harness, at: number): Promise<void> =>
  h.view.evaluate((a) => {
    document.getElementById("compose")?.focus();
    (window as unknown as { composeSelect(a: number, b: number): void }).composeSelect(a, a);
  }, at);

export const say = (h: Harness, message: unknown): Promise<void> =>
  h.view.evaluate((m) => (window as unknown as { HARNESS_SAY(m: unknown): void }).HARNESS_SAY(m), message);

/** 画面が拡張機能へ頼んだこと */
export const sentTypes = (h: Harness): Promise<string[]> =>
  h.view.evaluate(() => (window as unknown as { HARNESS: { sent: { type: string }[] } }).HARNESS.sent.map((m) => m.type));

/** `target` へ画像のファイルを貼る（base64） */
export const pasteFile = (h: Harness, base64: string, name = "絵.png", target = "compose"): Promise<void> =>
  h.view.evaluate(
    ([data, fileName, id]) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], fileName, { type: "image/png" }));
      document
        .getElementById(id)
        ?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    },
    [base64, name, target]
  );
