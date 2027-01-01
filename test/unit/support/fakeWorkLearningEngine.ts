import * as fs from "node:fs";
import type { EngineProcess } from "../../../src/features/imeWorkLearningEngine";

/**
 * 作り物の Rittoku IME のエンジン（`rittoku-ime-core` の口の形だけ。**本物は動かさない**）。
 * 引数・写しの形・返す終了コードは、IME の `core/src/main.rs` と `record.rs` の `export_day`・`import_work` に合わせる
 */
export class FakeWorkLearningEngine implements EngineProcess {
  /** 作品の番号 → 出来事の行 */
  readonly own = new Map<string, string[]>();
  readonly received = new Map<string, Set<string>>();
  readonly calls: string[][] = [];
  /** この命令を失敗させる */
  failing: string | undefined;
  stamp = "1";

  constructor(readonly device: string, private supported = true) {}

  learn(workUid: string, ...words: string[]): void {
    const rows = this.own.get(workUid) ?? [];
    for (const word of words) rows.push(JSON.stringify({ t: 0, dev: this.device, n: rows.length + 1, op: "選んだ", 作品: workUid, 読み: "よみ", 書き方: word }));
    this.own.set(workUid, rows);
  }
  /** 受け取った行（作品ごと） */
  words(workUid: string): string[] {
    return [...(this.received.get(workUid) ?? [])].map((row) => (JSON.parse(row) as { 書き方: string }).書き方).sort();
  }
  ran(name: string): number {
    return this.calls.filter(([command]) => command === name).length;
  }

  async find() {
    return { exe: "作り物", stamp: this.stamp };
  }
  upgrade(): void {
    this.supported = true;
    this.stamp = "2";
  }

  async run(_exe: string, args: readonly string[]) {
    this.calls.push([...args]);
    const answer = (code: number, stdout = "", stderr = "") => ({ code, stdout, stderr });
    if (this.failing === args[0]) return answer(1, "", "作り物の失敗");
    if (args[0] === "sync-out" && args[1] === "--work" && args[3] === "--file") {
      const rows = this.own.get(args[2]) ?? [];
      const head = `#novel-ime-sync 2 dev=${this.device} from=0 to=${rows.length} lines=${rows.length}`;
      fs.writeFileSync(args[4], `${[head, ...rows, `#end dev=${this.device} to=${rows.length}`].join("\n")}\n`);
      return answer(0, "", JSON.stringify({ lines: rows.length }));
    }
    if (args[0] === "sync-in" && args[1] === "--work") {
      const rows = fs.readFileSync(args[3], "utf8").split("\n").filter((row) => row.startsWith("{"));
      const into = this.received.get(args[2]) ?? new Set<string>();
      for (const row of rows) if ((JSON.parse(row) as { dev: string }).dev !== this.device) into.add(row);
      this.received.set(args[2], into);
      return answer(0, "{}");
    }
    const usage = this.supported
      ? "sync-out --work <作品の番号> [--file <先>] | sync-in [--work <作品の番号>] <ファイル> | sync-info"
      : "sync-out [--again] [--max <バイト>] | sync-in <ファイル> | sync-info";
    return answer(2, "", `使い方：novel-ime-core daemon | ${usage}`);
  }
}
