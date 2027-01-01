import { describe, expect, test } from "vitest";
import {
  STRATA_PORT_NOT_FOUND_NOTE,
  isStrataProbeAnswer,
  pickStrataLogFiles,
  readStrataHostPort,
  sameStrataPort,
  strataEndpointCandidates,
  strataEndpointForPort,
  strataEndpointOrigin,
  strataPortMovedMessage,
} from "../../../src/core/strataPortDiscovery";

/**
 * Strata の起動の記録から、いまの口の港を読む（作者の頼み 2026-12-18「港が変わる件も直してください」）。
 *
 * 見本の行は、作者の PC の本物の記録（アプリ版 0.2.33）の形を写した。港の数は作り物。
 * 本物では、この行は記録の**頭のほう**（7行目）に1回だけ出て、あとに何千行も続く。
 */

const HOST_LINE = (port: number | string, host = "127.0.0.1") =>
  `[host] strata host  ·  http://${host}:${port}`;

const HEAD = [
  "[shell] Strata desktop 0.2.33 starting (pid 30988)",
  "[shell] System: windows 10.0.26300",
  "[host] control #1 begin repair-access --output",
].join("\n");

const TAIL = [
  "[host] hardware     ·  NVIDIA GeForce RTX 4060 Ti / cuda / 8 cores / 31 GB",
  "[host] inference    ·  Ollama",
  "[host] control #2 begin runtime cleanup",
].join("\n");

describe("記録の文字列から港を読む", () => {
  test("本物と同じ形の行（区切りの前後に空白2つ）から港を読む", () => {
    expect(readStrataHostPort(`${HEAD}\n${HOST_LINE(47831)}\n${TAIL}`)).toBe(47831);
  });

  test("空白の数は決め打ちしない（1つ・3つ・タブ・無し）", () => {
    expect(readStrataHostPort("[host] strata host · http://127.0.0.1:50001")).toBe(50001);
    expect(readStrataHostPort("[host] strata host   ·   http://127.0.0.1:50002")).toBe(50002);
    expect(readStrataHostPort("[host] strata host\t·\thttp://127.0.0.1:50003")).toBe(50003);
    expect(readStrataHostPort("[host] strata host·http://127.0.0.1:50004")).toBe(50004);
  });

  test("改行が CRLF でも読む", () => {
    expect(readStrataHostPort(`${HEAD}\r\n${HOST_LINE(47831)}\r\n${TAIL}`)).toBe(47831);
  });

  test("何度も出たら、最後の1つ", () => {
    const text = [HOST_LINE(40001), TAIL, HOST_LINE(40002), TAIL, HOST_LINE(40003)].join("\n");
    expect(readStrataHostPort(text)).toBe(40003);
  });

  test("localhost と [::1] も読む", () => {
    expect(readStrataHostPort(HOST_LINE(41000, "localhost"))).toBe(41000);
    expect(readStrataHostPort(HOST_LINE(41001, "[::1]"))).toBe(41001);
  });

  test("この PC の外を指す行は読まない", () => {
    expect(readStrataHostPort(HOST_LINE(41002, "192.168.1.20"))).toBeUndefined();
    expect(readStrataHostPort(HOST_LINE(41003, "example.com"))).toBeUndefined();
  });

  test("港の範囲の外（1024 未満・65535 超え）は無視する", () => {
    expect(readStrataHostPort(HOST_LINE(80))).toBeUndefined();
    expect(readStrataHostPort(HOST_LINE(1023))).toBeUndefined();
    expect(readStrataHostPort(HOST_LINE(65536))).toBeUndefined();
    expect(readStrataHostPort(HOST_LINE(1024))).toBe(1024);
    expect(readStrataHostPort(HOST_LINE(65535))).toBe(65535);
  });

  test("壊れた行は無視し、その前の正しい行を使う", () => {
    const text = [
      HOST_LINE(42000),
      // 途中で切れた（港が無い）
      "[host] strata host  ·  http://127.0.0.1:",
      // 港の後ろに字が続く（ホスト名の一部に見える）
      "[host] strata host  ·  http://127.0.0.1:42001x",
      // 港が大きすぎる桁
      "[host] strata host  ·  http://127.0.0.1:4200100",
    ].join("\n");
    expect(readStrataHostPort(text)).toBe(42000);
  });

  test("ほかの見出しの行（hardware など）や、strata host の無い行の住所は拾わない", () => {
    expect(readStrataHostPort("[host] inference    ·  http://127.0.0.1:11434")).toBeUndefined();
    expect(readStrataHostPort("listening on http://127.0.0.1:43000")).toBeUndefined();
  });

  test("港の後ろに道が続いても読む", () => {
    expect(readStrataHostPort(`${HOST_LINE(43001)}/`)).toBe(43001);
  });

  test("何も無ければ undefined", () => {
    expect(readStrataHostPort("")).toBeUndefined();
    expect(readStrataHostPort(`${HEAD}\n${TAIL}`)).toBeUndefined();
  });
});

describe("候補の宛先", () => {
  test("港から http://127.0.0.1:<港>/v1 を作る", () => {
    expect(strataEndpointForPort(47831)).toBe("http://127.0.0.1:47831/v1");
  });

  test("新しい記録から順に並べ、同じ港は1つにまとめ、港の無い記録は飛ばす", () => {
    expect(
      strataEndpointCandidates([
        `${HEAD}\n${TAIL}`,
        `${HEAD}\n${HOST_LINE(47831)}`,
        HOST_LINE(47831),
        HOST_LINE(51000),
      ])
    ).toEqual(["http://127.0.0.1:47831/v1", "http://127.0.0.1:51000/v1"]);
  });
});

describe("読む記録のファイルを選ぶ", () => {
  test("desktop-*.log だけを、書き換えの新しい順に3つまで", () => {
    // 本物では、動いているアプリの記録（名前は古い）がいちばん新しく書き換わり、
    // あとから二重に起こしたときの小さい記録（名前は新しい）は港の行を持たない
    const picked = pickStrataLogFiles([
      { name: "desktop-20261217-143255.log", mtimeMs: 5000 },
      { name: "desktop-20261217-151330.log", mtimeMs: 2000 },
      { name: "desktop-20261217-221804.log", mtimeMs: 3000 },
      { name: "desktop-20261217-221832.log", mtimeMs: 3000 },
      { name: "host-20261217.log", mtimeMs: 9000 },
      { name: "desktop-20261217-143255.log.bak", mtimeMs: 9000 },
    ]);
    expect(picked).toEqual([
      "desktop-20261217-143255.log",
      "desktop-20261217-221832.log",
      "desktop-20261217-221804.log",
    ]);
  });

  test("無ければ空", () => {
    expect(pickStrataLogFiles([])).toEqual([]);
  });
});

describe("候補が Strata か", () => {
  test("一覧に owned_by: strata の行があれば Strata", () => {
    expect(
      isStrataProbeAnswer(200, {
        data: [
          {
            id: "qwen4-35b-a3b-compact",
            owned_by: "strata",
            status: { value: "loaded" },
            context_length: 131072,
          },
        ],
      })
    ).toBe(true);
  });

  test("鍵で断られた（401・403）なら、鍵を作ってある Strata とみなす", () => {
    expect(isStrataProbeAnswer(401, undefined)).toBe(true);
    expect(isStrataProbeAnswer(403, { error: "forbidden" })).toBe(true);
  });

  test("ほかのサーバーの OpenAI 互換の一覧・形の違う答え・ほかの状態番号は Strata とみなさない", () => {
    expect(isStrataProbeAnswer(200, { data: [{ id: "m", owned_by: "organization_owner" }] })).toBe(false);
    expect(isStrataProbeAnswer(200, { data: [] })).toBe(false);
    expect(isStrataProbeAnswer(200, { models: [] })).toBe(false);
    expect(isStrataProbeAnswer(200, "strata")).toBe(false);
    expect(isStrataProbeAnswer(404, undefined)).toBe(false);
    expect(isStrataProbeAnswer(500, { data: [{ owned_by: "strata" }] })).toBe(false);
  });
});

describe("宛先の比べ方と知らせ", () => {
  test("この PC の中で港が同じなら同じ口（localhost と 127.0.0.1 は揃える）", () => {
    expect(sameStrataPort("http://localhost:47831/v1", "http://127.0.0.1:47831/v1")).toBe(true);
    expect(sameStrataPort("http://[::1]:47831/v1", "http://127.0.0.1:47831/v1")).toBe(true);
    expect(sameStrataPort("http://127.0.0.1:8080/v1", "http://127.0.0.1:47831/v1")).toBe(false);
    expect(sameStrataPort("http://192.168.1.20:47831/v1", "http://127.0.0.1:47831/v1")).toBe(false);
    expect(sameStrataPort("読めない", "http://127.0.0.1:47831/v1")).toBe(false);
  });

  test("知らせには道を付けずに、前と今の宛先を書く", () => {
    expect(strataEndpointOrigin("http://127.0.0.1:8080/v1")).toBe("http://127.0.0.1:8080");
    expect(strataPortMovedMessage("http://127.0.0.1:8080/v1", "http://127.0.0.1:47831/v1")).toBe(
      "Strata のポート番号が変わっていたため、接続先を http://127.0.0.1:8080 から http://127.0.0.1:47831 に変更しました。"
    );
  });

  test("見つからなかったときに添える文", () => {
    expect(STRATA_PORT_NOT_FOUND_NOTE).toBe("起動の記録からも今の口を見つけられませんでした。");
  });
});
