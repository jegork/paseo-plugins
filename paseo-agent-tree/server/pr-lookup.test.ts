import { describe, expect, test } from "vitest";
import {
  cliPath,
  createAzureBadges,
  describeCliFailure,
  resolvePr,
  type Directory,
  type DirectoryAgent,
  type Exec,
  type ExecOutcome,
} from "./pr-lookup";

type Call = { command: string; args: readonly string[] };

/** Answers each CLI call by the first matching rule; an unmatched call fails like a missing binary. */
function stubExec(rules: [(call: Call) => boolean, ExecOutcome][]): Exec & { calls: Call[] } {
  const calls: Call[] = [];
  const exec = async (command: string, args: readonly string[]) => {
    const call = { command, args };
    calls.push(call);
    return rules.find(([matches]) => matches(call))?.[1] ?? { ok: false as const, missing: true, stderr: "" };
  };
  return Object.assign(exec, { calls });
}

const ok = (value: unknown): ExecOutcome => ({ ok: true, stdout: typeof value === "string" ? value : JSON.stringify(value) });
const fail = (stderr: string): ExecOutcome => ({ ok: false, missing: false, stderr });
const isGh = ({ command }: Call) => command === "gh";
const isAz = ({ command }: Call) => command === "az";
const gitAt = (dir: string) => ({ command, args }: Call) => command === "git" && args[1] === dir;

function remotes(...urls: string[]): ExecOutcome {
  return ok(urls.map((url, index) => `${index === 0 ? "origin" : `r${index}`}\t${url} (fetch)\n`).join(""));
}

function agent(overrides: Partial<DirectoryAgent> & { id: string }): DirectoryAgent {
  return {
    title: overrides.id,
    status: "idle",
    updatedAt: "2026-10-01T00:00:00Z",
    workspaceId: "wks_a",
    archivedAt: null,
    projectId: "prj_app",
    projectName: "app",
    workspaceName: "login",
    branch: "feat/login",
    repoRoots: ["/repos/app"],
    ...overrides,
  };
}

function directory(overrides: Partial<Directory> = {}): Directory {
  return {
    projects: [{ projectId: "prj_app", rootPath: "/repos/app" }],
    workspaces: [],
    agents: [],
    ...overrides,
  };
}

const ghPr = {
  headRefName: "feat/login",
  headRepositoryOwner: { login: "acme" },
  headRepository: { name: "app" },
  isDraft: false,
  state: "OPEN",
  title: "Add login",
  url: "https://github.com/acme/app/pull/42",
};

async function resolve(text: string, exec: Exec, dir: Directory, workspaceId?: string, readActivity: (agentId: string) => Promise<string> = async () => "") {
  return resolvePr({ text, workspaceId }, { exec, loadDirectory: async () => dir, readActivity });
}

describe("resolvePr github", () => {
  test("finds the agent on the PR's branch and asks gh read-only", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [gitAt("/repos/app"), remotes("git@github.com:acme/app.git")],
    ]);
    const result = await resolve("https://github.com/acme/app/pull/42/files", exec, directory({ agents: [agent({ id: "a" })] }));
    expect(result).toMatchObject({ ok: true, pr: { forge: "github", number: 42, branch: "feat/login", state: "open" } });
    expect(result.ok && result.agents.map((match) => match.agentId)).toEqual(["a"]);
    expect(exec.calls[0]).toEqual({
      command: "gh",
      args: ["pr", "view", "42", "--repo", "acme/app", "--json", "headRefName,headRepositoryOwner,headRepository,isDraft,state,title,url"],
    });
  });

  test("a fork PR finds the workspace whose only remote is the fork", async () => {
    const exec = stubExec([
      [isGh, ok({ ...ghPr, headRepositoryOwner: { login: "contributor" }, headRepository: { name: "app" } })],
      [gitAt("/repos/fork"), remotes("https://github.com/contributor/app.git")],
      [gitAt("/repos/app"), remotes("https://github.com/acme/app.git")],
    ]);
    const dir = directory({
      projects: [
        { projectId: "prj_fork", rootPath: "/repos/fork" },
        { projectId: "prj_app", rootPath: "/repos/app" },
      ],
      agents: [agent({ id: "fork", workspaceId: "wks_fork", projectId: "prj_fork", repoRoots: [] })],
    });
    const result = await resolve("https://github.com/acme/app/pull/42", exec, dir);
    expect(result.ok && result.agents.map((match) => match.agentId)).toEqual(["fork"]);
  });

  test("a fork's same-named branch does not match a project that only has an unrelated remote", async () => {
    const exec = stubExec([
      [isGh, ok({ ...ghPr, headRefName: "main", headRepositoryOwner: { login: "contributor" } })],
      [gitAt("/repos/app"), remotes("https://github.com/someone/else.git")],
    ]);
    const result = await resolve("https://github.com/acme/app/pull/42", exec, directory({ agents: [agent({ id: "a", branch: "main" })] }));
    expect(result).toMatchObject({ ok: true, agents: [] });
  });

  test("archived workspaces are searched, using the project root when the worktree is gone", async () => {
    const exec = stubExec([
      [isGh, ok({ ...ghPr, state: "MERGED" })],
      [gitAt("/repos/app"), remotes("git@github.com:acme/app.git")],
    ]);
    const dir = directory({
      agents: [agent({ id: "gone", archivedAt: "2026-10-02T00:00:00Z", repoRoots: ["/repos/app-worktrees/login"] })],
    });
    const result = await resolve("https://github.com/acme/app/pull/42", exec, dir);
    expect(result).toMatchObject({ ok: true, pr: { state: "merged" }, agents: [{ agentId: "gone", archived: true }] });
  });

  test("an archived project falls back to the agent's recorded repo root for remotes", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [gitAt("/repos/old"), remotes("git@github.com:acme/app.git")],
    ]);
    const dir = directory({ projects: [], agents: [agent({ id: "a", projectId: "prj_old", repoRoots: ["/repos/gone", "/repos/old"] })] });
    const result = await resolve("https://github.com/acme/app/pull/42", exec, dir);
    expect(result.ok && result.agents.map((match) => match.agentId)).toEqual(["a"]);
  });

  test("a live workspace that moved onto the branch matches through its live branch and remote", async () => {
    const exec = stubExec([[isGh, ok(ghPr)]]);
    const dir = directory({
      projects: [],
      workspaces: [
        {
          id: "wks_a",
          name: "main checkout",
          projectId: "prj_app",
          projectName: "app",
          directory: "/repos/app",
          branch: "feat/login",
          remoteUrl: "https://github.com/acme/app",
        },
      ],
      agents: [agent({ id: "a", branch: "main", repoRoots: [] })],
    });
    const result = await resolve("https://github.com/acme/app/pull/42", exec, dir);
    expect(result).toMatchObject({ ok: true, agents: [{ agentId: "a", workspaceName: "main checkout", archived: false }] });
  });

  test("several agents across workspaces come back newest first", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [gitAt("/repos/app"), remotes("git@github.com:acme/app.git")],
    ]);
    const dir = directory({
      agents: [
        agent({ id: "older", updatedAt: "2026-10-01T00:00:00Z" }),
        agent({ id: "newer", workspaceId: "wks_b", updatedAt: "2026-10-03T00:00:00Z" }),
        agent({ id: "elsewhere", workspaceId: "wks_c", branch: "main", updatedAt: "2026-10-09T00:00:00Z" }),
      ],
    });
    const result = await resolve("https://github.com/acme/app/pull/42", exec, dir);
    expect(result.ok && result.agents.map((match) => match.agentId)).toEqual(["newer", "older"]);
  });

  test("a branch no workspace was on yields an empty match, not an error", async () => {
    const exec = stubExec([[isGh, ok({ ...ghPr, headRefName: "hotfix" })]]);
    const result = await resolve("https://github.com/acme/app/pull/42", exec, directory({ agents: [agent({ id: "a" })] }));
    expect(result).toMatchObject({ ok: true, pr: { branch: "hotfix" }, agents: [] });
  });

  test("#n resolves against the current workspace's remote", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [gitAt("/repos/app"), remotes("git@github.com:acme/app.git")],
    ]);
    const dir = directory({
      workspaces: [
        { id: "wks_a", name: "login", projectId: "prj_app", projectName: "app", directory: "/repos/app", branch: "feat/login", remoteUrl: null },
      ],
      agents: [agent({ id: "a" })],
    });
    const result = await resolve("#42", exec, dir, "wks_a");
    expect(result.ok).toBe(true);
    expect(exec.calls.find(isGh)?.args.slice(0, 5)).toEqual(["pr", "view", "42", "--repo", "acme/app"]);
  });

  test("#n without a workspace never calls a CLI", async () => {
    const exec = stubExec([]);
    const result = await resolve("#42", exec, directory());
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/needs a repo/) });
    expect(exec.calls).toEqual([]);
  });

  test("#n from a workspace the daemon no longer lists is treated as no repo", async () => {
    const result = await resolve("#42", stubExec([]), directory(), "wks_missing");
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/needs a repo/) });
  });
});

describe("workspaces that moved off the branch", () => {
  const URL = "https://github.com/acme/app/pull/42";
  const REMOTE = "git@github.com:acme/app.git";
  const reflogAt = (dir: string) => ({ command, args }: Call) => command === "git" && args[1] === dir && args[2] === "reflog";
  const live = (id: string, dir: string, branch: string) => ({
    id, name: id, projectId: "prj_app", projectName: "app", directory: dir, branch, remoteUrl: REMOTE,
  });
  const matched = (result: Awaited<ReturnType<typeof resolve>>) => (result.ok ? result.agents.map((match) => match.agentId) : result.error);

  test("finds an agent whose checkout has since switched to another branch", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [reflogAt("/wt/dog"), ok("rebase (finish): returning to refs/heads/feat/other\ncheckout: moving from feat/login to feat/other\ncommit: x\n")],
      [gitAt("/repos/app"), remotes(REMOTE)],
    ]);
    const dir = directory({
      workspaces: [live("wks_a", "/wt/dog", "feat/other")],
      agents: [agent({ id: "a", branch: "feat/other", repoRoots: ["/repos/app", "/wt/dog"] })],
    });
    expect(matched(await resolve(URL, exec, dir))).toEqual(["a"]);
  });

  test("finds one that moved onto the branch and off again, whichever side it is on", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [reflogAt("/wt/dog"), ok("checkout: moving from feat/other to feat/login\ncheckout: moving from feat/login to feat/third\n")],
      [gitAt("/repos/app"), remotes(REMOTE)],
    ]);
    const dir = directory({ workspaces: [live("wks_a", "/wt/dog", "feat/third")], agents: [agent({ id: "a", branch: "feat/third" })] });
    expect(matched(await resolve(URL, exec, dir))).toEqual(["a"]);
  });

  test("a workspace on the branch now wins over one that only passed through it", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [reflogAt("/wt/review"), ok("checkout: moving from feat/login to main\n")],
      [gitAt("/repos/app"), remotes(REMOTE)],
    ]);
    const dir = directory({
      workspaces: [live("wks_a", "/wt/dog", "feat/login"), live("wks_b", "/wt/review", "main")],
      agents: [agent({ id: "now" }), agent({ id: "past", workspaceId: "wks_b", branch: "main", updatedAt: "2026-10-09T00:00:00Z" })],
    });
    expect(matched(await resolve(URL, exec, dir))).toEqual(["now"]);
  });

  test("lists every workspace that passed through it when none is on it now", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [reflogAt("/wt/one"), ok("checkout: moving from feat/login to a\n")],
      [reflogAt("/wt/two"), ok("checkout: moving from feat/login to b\n")],
      [gitAt("/repos/app"), remotes(REMOTE)],
    ]);
    const dir = directory({
      workspaces: [live("wks_a", "/wt/one", "a"), live("wks_b", "/wt/two", "b")],
      agents: [agent({ id: "one", branch: "a" }), agent({ id: "two", workspaceId: "wks_b", branch: "b" })],
    });
    expect(matched(await resolve(URL, exec, dir))).toHaveLength(2);
  });

  test("does not match a longer branch name, or a commit message that mentions the branch", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [reflogAt("/wt/dog"), ok("checkout: moving from feat/login-2 to feat/other\ncommit: checkout: moving from feat/login to main\n")],
      [gitAt("/repos/app"), remotes(REMOTE)],
    ]);
    const dir = directory({ workspaces: [live("wks_a", "/wt/dog", "feat/other")], agents: [agent({ id: "a", branch: "feat/other" })] });
    expect(matched(await resolve(URL, exec, dir))).toEqual([]);
  });

  test("an unreadable reflog just means no match", async () => {
    const exec = stubExec([[isGh, ok(ghPr)], [reflogAt("/wt/dog"), fail("fatal: not a git repository")], [gitAt("/repos/app"), remotes(REMOTE)]]);
    const dir = directory({ workspaces: [live("wks_a", "/wt/dog", "feat/other")], agents: [agent({ id: "a", branch: "feat/other" })] });
    expect(matched(await resolve(URL, exec, dir))).toEqual([]);
  });

  // an archived worktree is gone, and the main checkout's reflog says nothing about that workspace
  test("never reads a reflog for an archived workspace", async () => {
    const exec = stubExec([
      [isGh, ok(ghPr)],
      [reflogAt("/repos/app"), ok("checkout: moving from feat/login to main\n")],
      [gitAt("/repos/app"), remotes(REMOTE)],
    ]);
    const dir = directory({ agents: [agent({ id: "a", branch: "feat/other", archivedAt: "2026-10-02T00:00:00Z" })] });
    expect(matched(await resolve(URL, exec, dir))).toEqual([]);
    expect(exec.calls.some((call) => call.args[2] === "reflog")).toBe(false);
  });
});

describe("agents working outside a paseo workspace", () => {
  const URL = "https://github.com/acme/app/pull/42";
  const REMOTE = "git@github.com:acme/app.git";
  const exec = () => stubExec([[isGh, ok(ghPr)], [gitAt("/repos/app"), remotes(REMOTE)], [gitAt("/repos/other"), remotes("git@github.com:acme/other.git")]]);
  const elsewhere = (id: string, overrides: Partial<DirectoryAgent> = {}) => agent({ id, branch: "main", ...overrides });
  const ids = (result: Awaited<ReturnType<typeof resolve>>) => (result.ok ? result.agents.map((match) => match.agentId) : result.error);
  const reader = (text: Record<string, string>) => {
    const read: string[] = [];
    return Object.assign(async (id: string) => {
      read.push(id);
      return text[id] ?? "";
    }, { read });
  };

  test("finds the agent whose recent activity names the branch, and says how it matched", async () => {
    const read = reader({ a: "[Shell] git worktree add ../wt -b feat/login", b: "unrelated" });
    const result = await resolve(URL, exec(), directory({ agents: [elsewhere("a"), elsewhere("b")] }), undefined, read);
    expect(ids(result)).toEqual(["a"]);
    expect(result.ok && result.matchedBy).toBe("activity");
  });

  test("does not read any activity when a workspace matched", async () => {
    const read = reader({ b: "feat/login" });
    const result = await resolve(URL, exec(), directory({ agents: [agent({ id: "a" }), elsewhere("b", { workspaceId: "wks_b" })] }), undefined, read);
    expect(ids(result)).toEqual(["a"]);
    expect(result.ok && result.matchedBy).toBe("branch");
    expect(read.read).toEqual([]);
  });

  test.each([
    ["git push -u origin feat/login", true],
    ["refs/heads/feat/login\n", true],
    ["origin/feat/login:", true],
    ["Pushed feat/login.", true],
    ['"branch":"feat/login"', true],
    ["feat/login-2", false],
    ["feat/login.v2", false],
    ["feat/login/sub", false],
    ["xfeat/login", false],
    ["my-feat/login", false],
  ])("branch name in %j counts: %s", async (text, expected) => {
    const result = await resolve(URL, exec(), directory({ agents: [elsewhere("a")] }), undefined, reader({ a: text }));
    expect(ids(result)).toEqual(expected ? ["a"] : []);
  });

  test("only reads agents of a project with the PR's remote", async () => {
    const read = reader({ other: "feat/login" });
    const dir = directory({
      projects: [{ projectId: "prj_app", rootPath: "/repos/app" }, { projectId: "prj_other", rootPath: "/repos/other" }],
      agents: [elsewhere("other", { projectId: "prj_other", repoRoots: ["/repos/other"] })],
    });
    expect(ids(await resolve(URL, exec(), dir, undefined, read))).toEqual([]);
    expect(read.read).toEqual([]);
  });

  test("reads only the 30 most recently active agents", async () => {
    const agents = Array.from({ length: 40 }, (_, n) => elsewhere(`a${n}`, { updatedAt: `2026-10-${String(n % 28 + 1).padStart(2, "0")}T00:${String(n).padStart(2, "0")}:00Z` }));
    const read = reader({});
    await resolve(URL, exec(), directory({ agents }), undefined, read);
    expect(read.read).toHaveLength(30);
    expect(read.read).toContain("a27");
    expect(read.read).not.toContain("a0");
  });

  test("an agent whose activity cannot be read, or that has no workspace, is skipped", async () => {
    const read = async (id: string) => {
      if (id === "broken") throw new Error("no timeline");
      return "feat/login";
    };
    const agents = [elsewhere("broken"), elsewhere("loose", { workspaceId: null }), elsewhere("good")];
    expect(ids(await resolve(URL, exec(), directory({ agents }), undefined, read))).toEqual(["good"]);
  });

  test("marks an archived agent, most recent first", async () => {
    const agents = [
      elsewhere("old", { archivedAt: "2026-10-02T00:00:00Z", updatedAt: "2026-10-02T00:00:00Z" }),
      elsewhere("new", { updatedAt: "2026-10-05T00:00:00Z" }),
    ];
    const dir = directory({ agents, workspaces: [{ id: "wks_a", name: "login", projectId: "prj_app", projectName: "app", directory: "/wt/a", branch: "main", remoteUrl: REMOTE }] });
    const result = await resolve(URL, exec(), dir, undefined, reader({ old: "feat/login", new: "feat/login" }));
    expect(result.ok && result.agents.map((match) => [match.agentId, match.archived])).toEqual([["new", false], ["old", true]]);
  });
});

describe("resolvePr azure devops", () => {
  const azPr = {
    pullRequestId: 7,
    sourceRefName: "refs/heads/feat/login",
    status: "active",
    isDraft: true,
    title: "Add login",
    repository: { name: "web", project: { name: "Fabrikam" } },
  };

  test("reads the source branch with az and strips refs/heads/", async () => {
    const exec = stubExec([
      [isAz, ok(azPr)],
      [gitAt("/repos/app"), remotes("git@ssh.dev.azure.com:v3/contoso/Fabrikam/web")],
    ]);
    const result = await resolve(
      "https://contoso.visualstudio.com/Fabrikam/_git/web/pullrequest/7?_a=files",
      exec,
      directory({ agents: [agent({ id: "a" })] }),
    );
    expect(result).toMatchObject({
      ok: true,
      pr: {
        forge: "azure",
        number: 7,
        branch: "feat/login",
        state: "draft",
        url: "https://dev.azure.com/contoso/Fabrikam/_git/web/pullrequest/7",
      },
      agents: [{ agentId: "a" }],
    });
    expect(exec.calls[0]).toEqual({
      command: "az",
      args: ["repos", "pr", "show", "--id", "7", "--org", "https://dev.azure.com/contoso", "--detect", "false", "--output", "json"],
    });
  });

  test("the PR's own repository wins over a URL that names another repo", async () => {
    const exec = stubExec([
      [isAz, ok({ ...azPr, repository: { name: "api", project: { name: "Fabrikam" } } })],
      [gitAt("/repos/app"), remotes("https://contoso@dev.azure.com/contoso/Fabrikam/_git/api")],
    ]);
    const result = await resolve(
      "https://dev.azure.com/contoso/Fabrikam/_git/web/pullrequest/7",
      exec,
      directory({ agents: [agent({ id: "a" })] }),
    );
    expect(result).toMatchObject({ ok: true, pr: { repo: "contoso/Fabrikam/api" }, agents: [{ agentId: "a" }] });
  });
});

describe("cli failures", () => {
  test("missing gh, logged-out gh, and unknown PR each get their own message", async () => {
    const url = "https://github.com/acme/app/pull/42";
    const missing = await resolve(url, stubExec([]), directory());
    expect(missing).toMatchObject({ ok: false, error: expect.stringMatching(/not installed/) });
    const loggedOut = await resolve(url, stubExec([[isGh, fail("To get started with GitHub CLI, please run:  gh auth login")]]), directory());
    expect(loggedOut).toMatchObject({ ok: false, error: expect.stringMatching(/gh auth login/) });
    const unknown = await resolve(
      url,
      stubExec([[isGh, fail("GraphQL: Could not resolve to a PullRequest with the number of 42. (repository.pullRequest)")]]),
      directory(),
    );
    expect(unknown).toMatchObject({ ok: false, error: expect.stringMatching(/no such pull request/) });
  });

  test("gh output that is not JSON is reported rather than thrown", async () => {
    const result = await resolve("https://github.com/acme/app/pull/42", stubExec([[isGh, ok("<html>")]]), directory());
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/not a JSON object/) });
  });

  test("gh JSON without a branch is reported", async () => {
    const result = await resolve("https://github.com/acme/app/pull/42", stubExec([[isGh, ok({ title: "x" })]]), directory());
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/source branch/) });
  });

  test("az failures", () => {
    expect(describeCliFailure("az", { missing: true, stderr: "" })).toMatch(/Azure CLI \(az\) is not installed/);
    expect(describeCliFailure("az", { missing: false, stderr: "ERROR: Please run 'az login' to setup account." })).toMatch(/az login/);
    expect(describeCliFailure("az", { missing: false, stderr: "TF400813: The user is not authorized to access this resource." })).toMatch(
      /not logged in/,
    );
    expect(describeCliFailure("az", { missing: false, stderr: "ERROR: 'repos' is misspelled or not recognized by the system." })).toMatch(
      /azure-devops extension/,
    );
    expect(describeCliFailure("az", { missing: false, stderr: "TF401180: The requested pull request was not found." })).toMatch(
      /no such pull request/,
    );
    expect(describeCliFailure("az", { missing: false, stderr: "\n  boom\nmore" })).toBe("az failed: boom");
    expect(describeCliFailure("gh", { missing: false, stderr: "" })).toBe("gh failed.");
  });
});

describe("cliPath", () => {
  test("appends the Homebrew prefixes once, keeping the existing order", () => {
    expect(cliPath("/usr/bin:/bin")).toBe("/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");
    expect(cliPath("/usr/local/bin:/usr/bin")).toBe("/usr/local/bin:/usr/bin:/opt/homebrew/bin");
    expect(cliPath(undefined)).toBe("/opt/homebrew/bin:/usr/local/bin");
    expect(cliPath("")).toBe("/opt/homebrew/bin:/usr/local/bin");
  });
});

describe("azure badges", () => {
  const REMOTE = "git@ssh.dev.azure.com:v3/contoso/Fabrikam/web";
  const workspace = { workspaceId: "wks_a", remoteUrl: REMOTE, branch: "feat/login" };
  const listed = (prs: { id: number; branch: string; status?: string; isDraft?: boolean; at: string }[]) =>
    ok(prs.map((pr) => ({ pullRequestId: pr.id, sourceRefName: `refs/heads/${pr.branch}`, status: pr.status ?? "active", isDraft: pr.isDraft ?? false, creationDate: pr.at })));
  const reflogAt = (dir: string) => ({ command, args }: Call) => command === "git" && args[1] === dir && args[2] === "reflog";

  test("asks az once per repository for its user's prs, shared by its workspaces, and caches it", async () => {
    let now = 0;
    const exec = stubExec([[isAz, listed([{ id: 456, branch: "feat/login", isDraft: true, at: "2026-10-02" }, { id: 457, branch: "feat/other", at: "2026-10-03" }])]]);
    const badges = createAzureBadges(exec, () => now);
    const input = {
      workspaces: [
        workspace,
        { workspaceId: "wks_b", remoteUrl: REMOTE, branch: "feat/other" },
        { workspaceId: "wks_gh", remoteUrl: "git@github.com:acme/app.git", branch: "feat/login" },
      ],
    };
    expect(await badges(input)).toEqual({ badges: { wks_a: { number: 456, state: "draft", more: 0 }, wks_b: { number: 457, state: "open", more: 0 } } });
    expect(exec.calls).toHaveLength(1);
    expect(exec.calls[0]!.args).toEqual(expect.arrayContaining(["--repository", "web", "--creator", "me", "--status", "all"]));
    now = 60_000;
    await badges(input);
    expect(exec.calls).toHaveLength(1);
    now = 6 * 60_000;
    await badges(input);
    expect(exec.calls).toHaveLength(2);
  });

  test("a worktree counts the prs of every branch it has been on, the open one first", async () => {
    const exec = stubExec([
      [reflogAt("/wt/a"), ok("checkout: moving from feat/old to feat/login\ncheckout: moving from feat/older to feat/old\n")],
      [isAz, listed([
        { id: 10, branch: "feat/older", status: "completed", at: "2026-10-01" },
        { id: 11, branch: "feat/old", status: "completed", at: "2026-10-02" },
        { id: 12, branch: "feat/login", at: "2026-10-03" },
        { id: 13, branch: "feat/elsewhere", at: "2026-10-04" },
      ])],
    ]);
    const result = await createAzureBadges(exec)({ workspaces: [{ ...workspace, directory: "/wt/a", history: true }] });
    expect(result).toEqual({ badges: { wks_a: { number: 12, state: "open", more: 2 } } });
    const shared = await createAzureBadges(exec)({ workspaces: [{ ...workspace, directory: "/wt/a", history: false }] });
    expect(shared.badges.wks_a).toEqual({ number: 12, state: "open", more: 0 });
  });

  test("a branch with no PR, a failing az, and junk output give no badge without throwing", async () => {
    const empty = createAzureBadges(stubExec([[isAz, ok([])]]));
    expect(await empty({ workspaces: [workspace] })).toEqual({ badges: {} });
    const failing = stubExec([[isAz, fail("Please run 'az login'")]]);
    const logged = createAzureBadges(failing);
    const original = console.error;
    console.error = () => {};
    try {
      expect(await logged({ workspaces: [workspace] })).toEqual({ badges: {} });
      await logged({ workspaces: [workspace] });
    } finally {
      console.error = original;
    }
    expect(failing.calls).toHaveLength(1);
    const junk = createAzureBadges(stubExec([[isAz, ok("not json")]]));
    expect(await junk({ workspaces: [workspace] })).toEqual({ badges: {} });
  });
});
