import { describe, expect, test, vi } from "vitest";

vi.mock("vscode", () => ({
  window: {},
  workspace: { getConfiguration: () => ({ get: () => undefined }) },
  commands: {},
  StatusBarAlignment: { Right: 2 },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  },
}));

import {
  DEFAULT_BRANCH,
  classifyGithubApiError,
  commitAll,
  createGithubRepositoryViaApi,
  createGithubRepositoryWithFreeName,
  repositoryNameCandidates,
  currentBranch,
  describeNetworkFailure,
  ensureGithubAuthToken,
  hasCommitIdentity,
  initRepository,
  pushSetUpstream,
  suggestRepositoryName,
  validateRepositoryUrl,
} from "../../../src/core/gitSetup";
import {
  canRecordChanges,
  nextSetupStep,
} from "../../../src/features/gitOnboarding";
import type { GitCommandResult, GitCommandRunner } from "../../../src/core/git";
import { noConflictAnswer } from "../support/conflictCheck";

/** 呼ばれたコマンドを記録する差し替え口 */
function runner(
  responses: Array<Partial<GitCommandResult>> = []
): GitCommandRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const run: GitCommandRunner = async (args) => {
    const clean = noConflictAnswer(args);
    if (clean) return clean;
    // `add` の前の索引の控え（見張りは unstageKeepsIndexRealGit.test.ts。ここの並びには数えない）
    if (args[0] === "write-tree" || args.join(" ") === "rev-parse -q --verify HEAD") {
      return { code: 128, stdout: "", stderr: "" };
    }
    // 全角の大小だけの改名の確かめ（見張りは syncGuideRealGit.test.ts。ここの並びには数えない）
    if (args.join(" ") === "ls-files -z --full-name :/") return { code: 0, stdout: "", stderr: "" };
    // 途中で切れた取り込みの戻し（見張りは syncCaseTwinsRealGit.test.ts。ここの並びには数えない）
    if (["rev-parse --show-toplevel", "rev-parse -q --verify refs/novelai/dropped-names"].includes(args.join(" "))) return { code: 128, stdout: "", stderr: "" };
    calls.push(args);
    const next = responses.shift() ?? {};
    return { code: next.code ?? 0, stdout: next.stdout ?? "", stderr: next.stderr ?? "" };
  };
  // 記録は関数そのものへ持たせる（どのgitコマンドが呼ばれたかを覗くため）。
  // `as` で型を付け替えると、実体に `calls` が無いまま通ってしまう
  return Object.assign(run, { calls });
}

describe("リポジトリを作る", () => {
  test("既定ブランチを main にする", async () => {
    const run = runner();

    await initRepository("C:/work", run);

    expect(run.calls[0]).toEqual(["init", "-b", DEFAULT_BRANCH]);
  });

  test("-b を使えない古いGitでも main に揃える", async () => {
    // Git 2.28 より前は init -b が無い。失敗したら参照を書き換える
    const run = runner([{ code: 129 }, { code: 0 }, { code: 0 }]);

    const result = await initRepository("C:/work", run);

    expect(result.ok).toBe(true);
    expect(run.calls[1]).toEqual(["init"]);
    expect(run.calls[2]).toEqual([
      "symbolic-ref",
      "HEAD",
      `refs/heads/${DEFAULT_BRANCH}`,
    ]);
  });

  test("名前かメールが空なら未設定として扱う", async () => {
    expect(
      await hasCommitIdentity("C:/w", runner([{ stdout: "作者\n" }, { stdout: "" }]))
    ).toBe(false);
    expect(
      await hasCommitIdentity(
        "C:/w",
        runner([{ stdout: "作者\n" }, { stdout: "a@example.com\n" }])
      )
    ).toBe(true);
  });

  test("初回コミットは全部を対象にする", async () => {
    // 2番目は「記録するものがあるか」の確認（終了コード1＝ある）
    const run = runner([{}, { code: 1 }]);

    await commitAll("C:/work", "初回コミット: 作品", run);

    // 学習した文字変換の記録だけは外す（設計書5.5.23）
    expect(run.calls[0]).toEqual(["add", "-A", "--", ":/", ":(top,exclude,glob)**/.aiwriter/ime/**"]);
    expect(run.calls[1]).toEqual(["diff", "--cached", "--quiet"]);
    expect(run.calls[2]).toEqual(["commit", "-m", "初回コミット: 作品"]);
  });

  /**
   * 記録するものが無いのは、失敗ではない（2026-08-26、作者の実機）。
   *
   * 「作品をすべて同期」が
   * 「記録できませんでした: On branch main / nothing to commit, working tree clean」
   * で止まっていた。**しかもそこで打ち切るので、取り込みと送信まで飛んでいた。**
   */
  describe("記録するものが無いとき", () => {
    test("commit を実行せず、失敗にもしない", async () => {
      // 終了コード0＝ステージに差が無い
      const run = runner([{}, { code: 0 }]);

      const result = await commitAll("C:/work", "記録", run);

      expect(result.ok).toBe(true);
      expect(result.nothingToCommit).toBe(true);
      // 空のコミットを作らない。作ると履歴が意味の無い記録で埋まる
      expect(run.calls).toHaveLength(2);
    });

    test("直前に別の窓が記録したときも、失敗にしない", async () => {
      // 確認の時点では差があったが、commit までの間に先を越された
      const run = runner([
        {},
        { code: 1 },
        { code: 1, stdout: "On branch main / nothing to commit, working tree clean" },
        { code: 0 },
      ]);

      const result = await commitAll("C:/work", "記録", run);

      expect(result.ok).toBe(true);
      expect(result.nothingToCommit).toBe(true);
    });

    test("gitの文言では判定しない", async () => {
      // 日本語のgitは「コミットするべき変更がありません」と書く。
      // 文言で見ていると、環境の言語で結果が変わる
      const run = runner([
        {},
        { code: 1 },
        { code: 1, stdout: "現在のブランチは main です / コミットするべき変更がありません" },
        { code: 0 },
      ]);

      expect((await commitAll("C:/w", "記録", run)).nothingToCommit).toBe(true);
    });

    test("本当の失敗は失敗のまま", async () => {
      const run = runner([
        {},
        { code: 1 },
        { code: 128, stderr: "fatal: unable to write new index file" },
        // まだ記録するものは残っている
        { code: 1 },
      ]);

      const result = await commitAll("C:/w", "記録", run);

      expect(result.ok).toBe(false);
      expect(result.detail).toContain("unable to write new index file");
    });

    test("確認できなかったときは、記録を試みる", async () => {
      // 0でも1でもない＝判定できない。**「無い」と決めつけて捨てない**
      const run = runner([{}, { code: 128 }]);

      const result = await commitAll("C:/w", "記録", run);

      expect(result.ok).toBe(true);
      expect(result.nothingToCommit).toBeUndefined();
      expect(run.calls[2]).toEqual(["commit", "-m", "記録"]);
    });
  });

  test("初回の送信は上流を設定する", async () => {
    const run = runner();

    await pushSetUpstream("C:/work", "main", run);

    expect(run.calls[0]).toEqual(["push", "-u", "origin", "main"]);
  });

  test("ブランチ名を取れなければ main とみなす", async () => {
    expect(await currentBranch("C:/w", runner([{ code: 128 }]))).toBe("main");
  });
});

describe("リポジトリURLの検査", () => {
  test.each([
    "https://github.com/nonahisa/novel.git",
    "https://github.com/nonahisa/novel",
    "git@github.com:nonahisa/novel.git",
    "ssh://git@github.com/nonahisa/novel.git",
  ])("%s は通す", (url) => {
    expect(validateRepositoryUrl(url)).toBeUndefined();
  });

  test.each(["", "  ", "github.com/nonahisa/novel", "https://github.com/nonahisa"])(
    "%s は断る",
    (url) => {
      // 打ち間違いのまま登録すると、送信のたびに失敗して原因が分かりにくい
      expect(validateRepositoryUrl(url)).toBeTruthy();
    }
  );

  test.each([
    "https://ghp_1234567890abcdefghij@github.com/nonahisa/novel.git",
    "https://nonahisa:secretpassword@github.com/nonahisa/novel.git",
  ])("%s は断る（URLに鍵を書かせない）", (url) => {
    // 埋め込まれた鍵は `.git/config` に平文で残り、ログにも出る。
    // 認証はOSの保管場所（Git Credential Manager）に任せる
    expect(validateRepositoryUrl(url)).toContain("トークン");
  });

  test("http:// は断る（原稿を平文で送らせない）", () => {
    const message = validateRepositoryUrl("http://github.com/nonahisa/novel.git");

    expect(message).toBeTruthy();
    expect(message).toContain("https");
  });
});

describe("リポジトリ名の候補", () => {
  test("英数字の作品名はそのまま使える形にする", () => {
    expect(suggestRepositoryName("My Novel 2")).toBe("My-Novel-2");
  });

  // 作者が試した時刻（手元の暦で 2026-10-26 0:09。UTC で組むと前日になる）
  const night = new Date(2026, 9, 26, 0, 9);

  test("日本語の作品名は勝手にローマ字へ直さず、日付つきの名前にする（2026-10-26 の裁定）", () => {
    expect(suggestRepositoryName("いじめられっ子", night)).toBe("novel-20261026");
  });

  test("英字と日本語が混ざった題から、切れ端の「GitHub_」を作らない（2026-10-26 の実機の再現）", () => {
    expect(suggestRepositoryName("GitHub試験_確認用", night)).not.toBe("GitHub_");
    expect(suggestRepositoryName("GitHub試験_確認用", night)).toBe("novel-20261026");
  });

  test("英数字だけの題でも、端の _ - . は削る", () => {
    expect(suggestRepositoryName("my_novel_", night)).toBe("my_novel");
    expect(suggestRepositoryName("_draft.", night)).toBe("draft");
  });

  test("記号だけで名前が残らない題も、日付つきの名前にする", () => {
    expect(suggestRepositoryName("___", night)).toBe("novel-20261026");
  });

  test("同じ名前があったときは -2、-3 … の順に試す", () => {
    expect(repositoryNameCandidates("novel-20261026").slice(0, 3)).toEqual([
      "novel-20261026",
      "novel-20261026-2",
      "novel-20261026-3",
    ]);
  });
});

describe("GitHub API の失敗の読み分け", () => {
  test("同じ名前の理由が errors[] に入っている形も拾う（2026-09-21 に生の Repository creation failed が出た）", () => {
    const classified = classifyGithubApiError(422, {
      message: "Repository creation failed.",
      errors: [
        {
          resource: "Repository",
          code: "custom",
          field: "name",
          message: "name already exists on this account",
        },
      ],
    });
    expect(classified.nameTaken).toBe(true);
    expect(classified.detail).toContain("既にGitHub上にあります");
    expect(classified.detail).not.toContain("Repository creation failed");
  });

  test("code が already_exists の形も同じ名前として扱う", () => {
    expect(
      classifyGithubApiError(422, {
        message: "Validation Failed",
        errors: [{ resource: "Repository", code: "already_exists", field: "name" }],
      }).nameTaken
    ).toBe(true);
  });

  test("ほかの 422 は同じ名前と決めつけず、errors[] の理由を添えて見せる", () => {
    const classified = classifyGithubApiError(422, {
      message: "Repository creation failed.",
      errors: [{ resource: "Repository", code: "custom", field: "name", message: "name is too long" }],
    });
    expect(classified.nameTaken).toBe(false);
    expect(classified.detail).toContain("name is too long");
  });

  test("同じ名前でぶつかったら -2 で作り直し、説明欄に題を入れる", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async (_url: Parameters<typeof fetch>[0], init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      bodies.push(body);
      if (body.name === "novel-20261026") {
        return new Response(
          JSON.stringify({
            message: "Repository creation failed.",
            errors: [{ field: "name", code: "custom", message: "name already exists on this account" }],
          }),
          { status: 422 }
        );
      }
      return new Response(
        JSON.stringify({ clone_url: `https://github.com/x/${String(body.name)}.git`, private: true }),
        { status: 201 }
      );
    });

    const result = await createGithubRepositoryWithFreeName(
      "tok",
      "novel-20261026",
      "GitHub試験_確認用",
      fetchImpl as unknown as typeof fetch
    );

    expect(result.ok).toBe(true);
    expect(result.name).toBe("novel-20261026-2");
    expect(result.isPrivate).toBe(true);
    expect(bodies.map((body) => body.name)).toEqual(["novel-20261026", "novel-20261026-2"]);
    expect(bodies[1]).toEqual({ name: "novel-20261026-2", private: true, description: "GitHub試験_確認用" });
  });

  test("同じ名前以外の失敗では、名前を変えて試し直さない", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })
    );
    const result = await createGithubRepositoryWithFreeName(
      "tok",
      "novel-20261026",
      undefined,
      fetchImpl as unknown as typeof fetch
    );
    expect(result.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("失敗の理由を言い分ける", () => {
  test.each([
    "fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com",
    "ssh: connect to host github.com port 22: Network is unreachable",
    "fatal: unable to access '...': Failed to connect to github.com port 443 after 21000 ms",
  ])("つながらない: %s", (detail) => {
    expect(describeNetworkFailure(detail)).toContain(
      "インターネットに接続していない"
    );
  });

  test.each([
    "remote: Support for password authentication was removed. fatal: Authentication failed for 'https://github.com/x/y.git/'",
    "git@github.com: Permission denied (publickey).",
    "fatal: could not read from remote repository.",
  ])("ログインできない: %s", (detail) => {
    expect(describeNetworkFailure(detail)).toContain("ログインができませんでした");
  });

  test("送り先が無い", () => {
    expect(describeNetworkFailure("remote: Repository not found.")).toContain(
      "リポジトリが見つかりません"
    );
  });

  test("判定できないものは言い換えない（生の理由を見せる）", () => {
    // 当てにいって外すより、gitの言い分をそのまま見せるほうが害が小さい
    expect(describeNetworkFailure("error: pathspec 'x' did not match")).toBeUndefined();
    expect(describeNetworkFailure(undefined)).toBeUndefined();
    expect(describeNetworkFailure("")).toBeUndefined();
  });
});

describe("状態に応じた次の一手", () => {
  test("リポジトリでなければ、始める操作を出す", () => {
    expect(nextSetupStep({ kind: "not_a_repo" })?.label).toContain(
      "Gitで管理を始める"
    );
  });

  test("リモートが無ければ、つなぐ操作を出す", () => {
    expect(
      nextSetupStep({ kind: "no_remote", root: "C:/w", dirty: 0, dirtyHere: 0 })
        ?.label
    ).toContain("GitHubのリポジトリとつなぐ");
  });

  test("上流が無ければ、はじめての送信を出す", () => {
    expect(
      nextSetupStep({
        kind: "no_upstream",
        root: "C:/w",
        branch: "main",
        dirty: 0,
        dirtyHere: 0,
      })?.label
    ).toContain("はじめて送信する");
  });

  test("同期済みなら何も出さない", () => {
    expect(
      nextSetupStep({
        kind: "tracked",
        root: "C:/w",
        branch: "main",
        upstream: "origin/main",
        behind: 0,
        ahead: 0,
        behindHere: 0,
        aheadHere: 0,
        dirty: 0,
        dirtyHere: 0,
        unmerged: 0,
      })
    ).toBeUndefined();
  });

  test("gitが無ければ、導入の案内を出す", () => {
    // 「見つかりません」で終わると、作者はそこから進めない
    expect(nextSetupStep({ kind: "git_missing" })?.label).toContain(
      "Gitを導入するには"
    );
  });
});

describe("VS Codeのアカウントでリポジトリを作る", () => {
  test("サインインできればトークンを返す", async () => {
    const token = await ensureGithubAuthToken(async () => ({
      accessToken: "tok",
    }));
    expect(token).toBe("tok");
  });

  test("キャンセルされたら undefined を返す（例外を外へ漏らさない）", async () => {
    const token = await ensureGithubAuthToken(async () => {
      throw new Error("User did not consent to login.");
    });
    expect(token).toBeUndefined();
  });

  test("セッションが取れなければ undefined を返す", async () => {
    const token = await ensureGithubAuthToken(async () => undefined);
    expect(token).toBeUndefined();
  });

  test("成功したら clone 用のURLを返す", async () => {
    // 送り先と本文を覗くので、引数の型を明かした偽のfetchにする。
    // 製品側はGitHub APIへPOSTするため、init を必ず渡す
    const fetchImpl = vi.fn(
      async (_url: Parameters<typeof fetch>[0], _init: RequestInit) =>
        new Response(
          JSON.stringify({ clone_url: "https://github.com/x/y.git" }),
          { status: 201 }
        )
    );

    const result = await createGithubRepositoryViaApi(
      "tok",
      "y",
      fetchImpl as unknown as typeof fetch
    );

    expect(result.ok).toBe(true);
    expect(result.cloneUrl).toBe("https://github.com/x/y.git");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.github.com/user/repos");
    expect(JSON.parse(init.body as string)).toEqual({
      name: "y",
      private: true,
    });
  });

  test("同名のリポジトリが既にあれば分かりやすい理由にする", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ message: "name already exists on this account" }),
          { status: 422 }
        )
    );

    const result = await createGithubRepositoryViaApi(
      "tok",
      "y",
      fetchImpl as unknown as typeof fetch
    );

    expect(result.ok).toBe(false);
    expect(result.detail).toContain("既にGitHub上にあります");
  });

  test("接続できなければ理由を残す", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("fetch failed");
    });

    const result = await createGithubRepositoryViaApi(
      "tok",
      "y",
      fetchImpl as unknown as typeof fetch
    );

    expect(result.ok).toBe(false);
    expect(result.detail).toContain("fetch failed");
  });
});

describe("変更を記録できる状態か", () => {
  test("送り先が無くても記録できる（GitHubを使わない作者のため）", () => {
    expect(
      canRecordChanges({ kind: "no_remote", root: "C:/w", dirty: 0, dirtyHere: 0 })
    ).toBe(true);
  });

  test("まだリポジトリでなければ記録できない", () => {
    expect(canRecordChanges({ kind: "not_a_repo" })).toBe(false);
    expect(canRecordChanges({ kind: "git_missing" })).toBe(false);
  });
});
