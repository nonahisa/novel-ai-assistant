import { describe, expect, test } from "vitest";
import {
  STRATA_DEFAULT_ENDPOINT,
  nextStrataFieldToDrop,
  readStrataModels,
  strataFailureNeedsMemoryHint,
  strataMemoryHint,
  strataNotRunningMessage,
} from "../../../src/core/strataChat";

/**
 * Strata の口の読み方と出し直しの決まり（vscode に頼らない部品。2026-12-17）。
 * 口の細部は分からないので、「返れば使う・返らなければ呼ぶ側の設定へ落とす」を見張る。
 */

describe("外す指定の順", () => {
  test("名指しが無ければ、思考の量→思考を切る→温度→形式の強制の順", () => {
    const body: Record<string, unknown> = {
      reasoning_effort: "none",
      chat_template_kwargs: {},
      temperature: 0.2,
      response_format: {},
    };
    const order: string[] = [];
    for (let field = nextStrataFieldToDrop(body); field; field = nextStrataFieldToDrop(body)) {
      order.push(field);
      delete body[field];
    }
    expect(order).toEqual(["reasoning_effort", "chat_template_kwargs", "temperature", "response_format"]);
  });

  test("名指しがまだ本文にあれば、それを先に外す。無ければ順に戻る", () => {
    expect(nextStrataFieldToDrop({ temperature: 0.2, response_format: {} }, "response_format")).toBe(
      "response_format"
    );
    expect(nextStrataFieldToDrop({ temperature: 0.2 }, "response_format")).toBe("temperature");
  });

  test("外せるものが残っていなければ undefined", () => {
    expect(nextStrataFieldToDrop({ model: "m" })).toBeUndefined();
  });
});

describe("モデル一覧", () => {
  test("長さを返さない口では、長さは分からないまま（設定へ落とすのは呼ぶ側）", () => {
    const [model] = readStrataModels({ data: [{ id: "m" }] }, undefined);
    expect(model.loadedContextLength).toBeUndefined();
  });

  test("形の違う答えは空の一覧（例外にしない）", () => {
    expect(readStrataModels({ models: ["m"] }, undefined)).toEqual([]);
    expect(readStrataModels("壊れた", undefined)).toEqual([]);
  });
});

describe("知らせ", () => {
  test("既定の繋ぎ先は記事の口", () => {
    expect(STRATA_DEFAULT_ENDPOINT).toBe("http://127.0.0.1:8080/v1");
  });

  test("この PC ならアプリを起こしてモデルを読み込む一手、ほかのパソコンなら宛先の確認", () => {
    // 作者はアプリ版の Strata を使う（2026-12-18）。アプリ版に START-HERE.bat は無い
    const local = strataNotRunningMessage("http://127.0.0.1:8080/v1", true);
    expect(local).toBe(
      "Strata が動いていません（http://127.0.0.1:8080/v1）。" +
        "Strata のアプリを起動して、モデルを読み込んでから、もう一度お試しください。" +
        "（ターミナル版なら strata launch で起動します）"
    );
    expect(local).not.toContain("START-HERE.bat");
    const remote = strataNotRunningMessage("https://a.b.ts.net/v1", false);
    expect(remote).toContain("接続先のパソコンで Strata が動いているか");
    expect(remote).not.toContain("アプリを起動");
  });

  test("起動の記録から探して見つからなかったら、その旨を添える（ほかのパソコンには添えない）", () => {
    expect(strataNotRunningMessage("http://127.0.0.1:8080/v1", true, true)).toBe(
      "Strata が動いていません（http://127.0.0.1:8080/v1）。" +
        "起動の記録からも今の口を見つけられませんでした。" +
        "Strata のアプリを起動して、モデルを読み込んでから、もう一度お試しください。" +
        "（ターミナル版なら strata launch で起動します）"
    );
    expect(strataNotRunningMessage("https://a.b.ts.net/v1", false, true)).not.toContain("起動の記録");
  });

  test("メモリの案内は、動いている手元AIがあれば閉じる、無ければ小さいモデル", () => {
    expect(strataMemoryHint(["Ollama", "LM Studio"])).toContain("Ollama・LM Studioを閉じて");
    expect(strataMemoryHint([])).toContain("小さいモデル");
    // 原因を決めつけない
    expect(strataMemoryHint([])).toContain("ことがあります");
  });

  test("案内を添えるのは時間切れ・締め切り越え・5xx だけ（種別と状態番号で決める）", () => {
    expect(strataFailureNeedsMemoryHint("timeout", undefined)).toBe(true);
    expect(strataFailureNeedsMemoryHint("output_deadline", undefined)).toBe(true);
    expect(strataFailureNeedsMemoryHint("bad_response", 500)).toBe(true);
    expect(strataFailureNeedsMemoryHint("bad_response", 400)).toBe(false);
    expect(strataFailureNeedsMemoryHint("bad_response", undefined)).toBe(false);
    expect(strataFailureNeedsMemoryHint("not_running", undefined)).toBe(false);
    expect(strataFailureNeedsMemoryHint("aborted", undefined)).toBe(false);
  });
});
