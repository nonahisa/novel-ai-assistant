import { describe, expect, test } from "vitest";
import {
  unloadLocalModels,
  type UnloadDeps,
  type UnloadHold,
  type UnloadPickGroup,
} from "../../../src/features/unloadLocalModels";
import type { LoadedModel } from "../../../src/core/localModelUnload";

/**
 * ［手元のAIモデル解放］の流れ（設計書6.76.5）。通信・窓・ロックはすべて作り物で、
 * **決めていない宛先は落とす**（本物の Ollama・LM Studio へ下ろす頼みを送らない）。
 */
interface Options {
  ollama?: string[] | "down";
  lmstudio?: string[] | "down" | "old";
  /** 頼んでも下りないモデル */
  stuck?: string[];
  /** 下ろす頼みのあと、何回目の読みで消えるか（既定は1回目） */
  goneAfter?: number;
  pick?: (all: LoadedModel[]) => LoadedModel[] | undefined;
  confirm?: boolean;
  hold?: UnloadHold;
  /** 確かめの窓を出しているあいだに下りるモデル */
  goneWhileConfirming?: string[];
  /** 頼みが届く直前に下りた LM Studio のモデル（本物は 404 と `model_not_found` を返す） */
  goneBeforeAsk?: string[];
}

function setup(options: Options) {
  const loaded = {
    ollama: options.ollama === "down" ? [] : [...(options.ollama ?? [])],
    lmstudio: Array.isArray(options.lmstudio) ? [...options.lmstudio] : options.lmstudio === "old" ? ["old-model"] : [],
  };
  const log = {
    sent: [] as Array<{ url: string; body: unknown }>,
    infos: [] as string[],
    warns: [] as string[],
    confirms: [] as string[],
    groups: [] as UnloadPickGroup[],
    notes: [] as Array<string | undefined>,
    released: 0,
    held: 0,
    forgot: 0,
    sleeps: 0,
  };
  let pending: { list: "ollama" | "lmstudio"; id: string; reads: number }[] = [];
  const settle = (list: "ollama" | "lmstudio"): void => {
    pending = pending.filter((entry) => {
      if (entry.list !== list) return true;
      entry.reads -= 1;
      if (entry.reads > 0) return true;
      loaded[list] = loaded[list].filter((id) => id !== entry.id);
      return false;
    });
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const deps: UnloadDeps = {
    readEndpoint: (target) => (target === "ollama" ? "http://localhost:11434" : "http://localhost:1234/v1"),
    fetcher: async (url, init) => {
      const { port, pathname } = new URL(url);
      if (port === "11434" && options.ollama === "down") throw new Error("ECONNREFUSED");
      if (port === "1234" && options.lmstudio === "down") throw new Error("ECONNREFUSED");
      if (init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { model?: string; instance_id?: string };
        log.sent.push({ url, body });
        expect(log.held - log.released, "順番を取っているあいだだけ頼む").toBe(1);
        const id = body.model ?? body.instance_id ?? "";
        if (options.goneBeforeAsk?.includes(id)) {
          loaded.lmstudio = loaded.lmstudio.filter((one) => one !== id);
          return json({ error: { type: "model_not_found", message: `Model with instance identifier '${id}' is not loaded.` } }, 404);
        }
        if (!options.stuck?.includes(id)) {
          pending.push({ list: port === "11434" ? "ollama" : "lmstudio", id, reads: options.goneAfter ?? 1 });
        }
        return json({});
      }
      if (pathname === "/api/ps") {
        settle("ollama");
        return json({ models: loaded.ollama.map((name) => ({ name, size: 10, size_vram: 10 })) });
      }
      if (pathname === "/api/v1/models") {
        if (options.lmstudio === "old") return json({ error: "x" }, 404);
        settle("lmstudio");
        return json({ models: loaded.lmstudio.map((id) => ({ key: id, loaded_instances: [{ id }] })) });
      }
      if (pathname === "/api/v0/models") return json({ data: loaded.lmstudio.map((id) => ({ id, state: "loaded" })) });
      throw new Error(`決めていない宛先: ${url}`);
    },
    pick: async (groups, note) => {
      log.groups.push(...groups);
      log.notes.push(note);
      const all = groups.flatMap((group) => group.models);
      return (options.pick ?? ((models) => models))(all);
    },
    confirm: async (message) => {
      log.confirms.push(message);
      loaded.ollama = loaded.ollama.filter((id) => !options.goneWhileConfirming?.includes(id));
      return options.confirm ?? true;
    },
    hold: async () => {
      if (options.hold) return options.hold;
      log.held += 1;
      return { kind: "held", release: async () => void (log.released += 1) };
    },
    progress: async (_title, task) => task(),
    info: (message) => void log.infos.push(message),
    warn: (message) => void log.warns.push(message),
    sleep: async () => void (log.sleeps += 1),
    forgetLmStudioLoads: () => void (log.forgot += 1),
  };
  return { deps, log };
}

describe("手元のAIモデル解放", () => {
  test("頼む直前に LM Studio のモデルが下りていたら、古いバージョンの案内ではなく「もう載っていませんでした」と言う", async () => {
    const h = setup({ lmstudio: ["gemma"], goneBeforeAsk: ["gemma"] });
    await unloadLocalModels(h.deps);
    expect(h.log.warns).toEqual([]);
    expect(h.log.infos).toEqual(["「gemma」（LM Studio）は、すでに解放されていました。"]);
  });

  test("選んで確かめたモデルだけを下ろし、消えたのを見てから「下ろしました」と言う", async () => {
    const { deps, log } = setup({
      ollama: ["gemma4:26b", "bge-m3"],
      lmstudio: ["qwen"],
      goneAfter: 3,
      pick: (all) => all.filter((model) => model.name !== "bge-m3"),
    });
    await unloadLocalModels(deps);

    expect(log.groups.map((group) => group.heading)).toEqual(["Ollama（このパソコン）", "LM Studio（このパソコン）"]);
    expect(log.confirms).toHaveLength(1);
    expect(log.confirms[0]).toContain("gemma4:26b");
    expect(log.confirms[0]).not.toContain("bge-m3");
    expect(log.confirms[0]).toContain(
      "ほかのソフトや別のウィンドウが使用中なら、その回答が途中で終了することがあります。"
    );
    expect(log.sent.map((entry) => entry.body)).toEqual([
      { model: "gemma4:26b", keep_alive: 0 },
      { instance_id: "qwen" },
    ]);
    expect(log.sleeps).toBeGreaterThan(0);
    expect(log.warns).toEqual([]);
    expect(log.infos).toEqual(["「gemma4:26b」（Ollama）、「qwen」（LM Studio）を解放しました。"]);
    expect([log.held, log.released, log.forgot]).toEqual([1, 1, 1]);
  });

  test("下ろしたあとに残っていたら、名前を言って「下ろせませんでした」を先に書く", async () => {
    const { deps, log } = setup({ ollama: ["a", "b"], stuck: ["b"] });
    await unloadLocalModels(deps);
    expect(log.infos).toEqual([]);
    expect(log.warns).toHaveLength(1);
    expect(log.warns[0]).toMatch(/^「b」（Ollama）を解放できませんでした。.*「a」（Ollama）を解放しました。$/);
    expect(log.released).toBe(1);
  });

  test("閉じたとき・何も選ばないとき・確かめでやめたときは、何も送らず順番も取らない", async () => {
    for (const options of [
      { pick: () => undefined },
      { pick: () => [] },
      { confirm: false },
    ] satisfies Options[]) {
      const { deps, log } = setup({ ollama: ["a"], ...options });
      await unloadLocalModels(deps);
      expect(log.sent).toEqual([]);
      expect(log.held).toBe(0);
      expect(log.warns).toEqual([]);
    }
  });

  test("ほかが手元のAIを使っていれば下ろさず、何が使っているかを言う", async () => {
    const { deps, log } = setup({ ollama: ["a"], hold: { kind: "busy", who: "別の窓の「誤字脱字検知」" } });
    await unloadLocalModels(deps);
    expect(log.sent).toEqual([]);
    expect(log.warns).toEqual([
      "モデルを解放していません。別の窓の「誤字脱字検知」が実行中です。完了後に、もう一度お試しください。",
    ]);
  });

  /*
    「もう一度押してください」「もう一度お試しください」と勧めるので、2回押しても同じ結果になること
  */
  test("使われていた回・残っていた回のあと、もう一度押しても同じ知らせで、順番も返している", async () => {
    const busy = setup({ ollama: ["a"], hold: { kind: "busy", who: "この窓の「推敲」" } });
    await unloadLocalModels(busy.deps);
    await unloadLocalModels(busy.deps);
    expect(busy.log.warns).toHaveLength(2);
    expect(busy.log.warns[1]).toBe(busy.log.warns[0]);
    expect(busy.log.sent).toEqual([]);

    const stuck = setup({ ollama: ["a"], stuck: ["a"] });
    await unloadLocalModels(stuck.deps);
    await unloadLocalModels(stuck.deps);
    expect(stuck.log.warns).toHaveLength(2);
    expect(stuck.log.warns[1]).toBe(stuck.log.warns[0]);
    expect([stuck.log.held, stuck.log.released, stuck.log.sent.length]).toEqual([2, 2, 2]);
  });

  test("使っている処理があるかを確かめられないときも、下ろさない", async () => {
    const { deps, log } = setup({ ollama: ["a"], hold: { kind: "unavailable", reason: "x" } });
    await unloadLocalModels(deps);
    expect(log.sent).toEqual([]);
    expect(log.warns[0]).toMatch(/^モデルを解放していません。/);
  });

  test("片方に届かなくても、もう片方は選べる。届かなかったことは窓に出す", async () => {
    const { deps, log } = setup({ ollama: ["a"], lmstudio: "down" });
    await unloadLocalModels(deps);
    expect(log.notes[0]).toContain("LM Studio には接続できませんでした");
    expect(log.infos).toEqual(["「a」（Ollama）を解放しました。"]);
  });

  test("何も載っていなければ窓を出さずに言う。どちらにも届かなければ「ありません」と言わない", async () => {
    const none = setup({});
    await unloadLocalModels(none.deps);
    expect(none.log.groups).toEqual([]);
    expect(none.log.infos[0]).toMatch(/^読み込まれているモデルはありません。/);

    const down = setup({ ollama: "down", lmstudio: "down" });
    await unloadLocalModels(down.deps);
    expect(down.log.infos).toEqual([]);
    expect(down.log.warns[0]).toMatch(/^Ollama には接続できませんでした/);
    expect(down.log.warns[0]).not.toContain("読み込まれているモデルはありません");
  });

  test("下ろす口の無い LM Studio は、LM Studio の画面で下ろすよう案内する", async () => {
    const only = setup({ lmstudio: "old" });
    await unloadLocalModels(only.deps);
    expect(only.log.groups).toEqual([]);
    expect(only.log.warns[0]).toContain("LM Studio の画面で解放してください");

    const both = setup({ ollama: ["a"], lmstudio: "old" });
    await unloadLocalModels(both.deps);
    expect(both.log.sent.map((entry) => entry.body)).toEqual([{ model: "a", keep_alive: 0 }]);
    expect(both.log.confirms[0]).not.toContain("old-model");
    expect(both.log.warns[0]).toMatch(/^「old-model」（LM Studio）は、LM Studio の画面で/);
  });

  test("確かめているあいだに下りたモデルへは頼まない", async () => {
    const { deps, log } = setup({ ollama: ["a", "b"], goneWhileConfirming: ["a"] });
    await unloadLocalModels(deps);
    expect(log.sent.map((entry) => entry.body)).toEqual([{ model: "b", keep_alive: 0 }]);
    expect(log.infos[0]).toContain("「a」（Ollama）は、すでに解放されていました。");
  });
});
