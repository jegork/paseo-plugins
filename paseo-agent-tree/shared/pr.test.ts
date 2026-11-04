import { describe, expect, test } from "vitest";
import {
  azurePrState,
  forgePrState,
  matchAgents,
  parsePrInput,
  parseRemote,
  prBadgeLabel,
  repoKey,
  type AgentCandidate,
  type Repo,
  type WorkspaceCandidate,
} from "./pr";

const GH: Repo = { forge: "github", owner: "acme", name: "app" };
const ADO: Repo = { forge: "azure", org: "contoso", project: "Fabrikam", name: "web" };

function target(text: string, remote: string | null = null) {
  const parsed = parsePrInput(text, remote);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.target;
}

function rejected(text: string, remote: string | null = null): string {
  const parsed = parsePrInput(text, remote);
  if (parsed.ok) throw new Error(`expected ${text} to be rejected`);
  return parsed.error;
}

describe("parsePrInput urls", () => {
  test.each([
    "https://github.com/acme/app/pull/42",
    "https://github.com/acme/app/pull/42/",
    "https://github.com/acme/app/pull/42/files",
    "https://github.com/acme/app/pull/42/commits/abc123",
    "https://github.com/acme/app/pull/42?tab=checks",
    "https://github.com/acme/app/pull/42#discussion_r1",
    "  https://www.github.com/acme/app/pull/42  ",
    "http://github.com/acme/app/pull/42",
  ])("github %s", (url) => {
    expect(target(url)).toEqual({ repo: GH, number: 42 });
  });

  test.each([
    "https://dev.azure.com/contoso/Fabrikam/_git/web/pullrequest/7",
    "https://dev.azure.com/contoso/Fabrikam/_git/web/pullrequest/7?_a=files",
    "https://dev.azure.com/contoso/Fabrikam/_git/web/pullrequest/7/",
    "https://contoso@dev.azure.com/contoso/Fabrikam/_git/web/pullrequest/7",
    "https://contoso.visualstudio.com/Fabrikam/_git/web/pullrequest/7",
    "https://contoso.visualstudio.com/DefaultCollection/Fabrikam/_git/web/pullrequest/7?_a=overview",
    "https://dev.azure.com/contoso/Fabrikam/_git/web/pullRequest/7",
  ])("azure %s", (url) => {
    expect(target(url)).toEqual({ repo: ADO, number: 7 });
  });

  test("percent-encoded azure project names decode", () => {
    expect(target("https://dev.azure.com/contoso/My%20Project/_git/web/pullrequest/7").repo).toEqual({
      forge: "azure",
      org: "contoso",
      project: "My Project",
      name: "web",
    });
  });

  test.each([
    "https://github.example.com/acme/app/pull/42",
    "https://git.corp.internal/acme/app/pull/42",
    "https://github.com.evil.io/acme/app/pull/42",
    "https://tfs.corp.local/tfs/DefaultCollection/Fabrikam/_git/web/pullrequest/7",
    "https://gitlab.com/acme/app/-/merge_requests/3",
  ])("rejects unsupported host %s", (url) => {
    expect(rejected(url)).toMatch(/not supported/);
  });

  test.each([
    "https://github.com/acme/app",
    "https://github.com/acme/app/issues/42",
    "https://github.com/acme/app/pull/",
    "https://github.com/acme/app/pull/0",
    "https://github.com/acme/app/pull/4x2",
    "https://github.com/acme/app/pull/-3",
  ])("rejects github non-PR %s", (url) => {
    expect(rejected(url)).toMatch(/not a pull request/);
  });

  test.each([
    "https://dev.azure.com/contoso/Fabrikam/_git/web",
    "https://dev.azure.com/contoso/Fabrikam/_git/web/pullrequests",
    "https://dev.azure.com/contoso/Fabrikam/_workitems/edit/7",
    "https://dev.azure.com/contoso/_git/web/pullrequest/7",
  ])("rejects azure non-PR %s", (url) => {
    expect(rejected(url)).toMatch(/not a pull request/);
  });

  test.each(["", "   ", "42", "pull 42", "https://github.com/acme/app/pull/42 and more", "ftp://github.com/acme/app/pull/42", "github.com/acme/app/pull/42"])(
    "rejects junk %j",
    (text) => {
      expect(parsePrInput(text, null).ok).toBe(false);
    },
  );
});

describe("parsePrInput shorthand", () => {
  test("needs a current repo", () => {
    expect(rejected("#42")).toMatch(/needs a repo/);
    expect(rejected("!42")).toMatch(/needs a repo/);
  });

  test("resolves against the workspace remote whichever sigil is used", () => {
    expect(target("#42", "git@github.com:acme/app.git")).toEqual({ repo: GH, number: 42 });
    expect(target("!7", "git@ssh.dev.azure.com:v3/contoso/Fabrikam/web")).toEqual({ repo: ADO, number: 7 });
    expect(target(" !7 ", "https://github.com/acme/app")).toEqual({ repo: GH, number: 7 });
  });

  test("a remote on an unsupported host is named as the reason", () => {
    expect(rejected("#42", "git@github.example.com:acme/app.git")).toMatch(/not on github.com/);
  });

  test("zero and non-numeric shorthands are rejected", () => {
    expect(rejected("#0", "git@github.com:acme/app.git")).toMatch(/not a pull request number/);
    expect(parsePrInput("#abc", "git@github.com:acme/app.git").ok).toBe(false);
    expect(parsePrInput("##42", "git@github.com:acme/app.git").ok).toBe(false);
  });
});

describe("parseRemote", () => {
  test.each([
    "https://github.com/acme/app.git",
    "https://github.com/acme/app",
    "https://github.com/acme/app/",
    "https://token@github.com/acme/app.git",
    "git@github.com:acme/app.git",
    "git@github.com:acme/app",
    "ssh://git@github.com/acme/app.git",
    "ssh://git@github.com:22/acme/app.git",
    "git://github.com/acme/app.git",
  ])("github %s", (remote) => {
    expect(parseRemote(remote)).toEqual(GH);
  });

  test.each([
    "https://dev.azure.com/contoso/Fabrikam/_git/web",
    "https://contoso@dev.azure.com/contoso/Fabrikam/_git/web",
    "https://contoso.visualstudio.com/Fabrikam/_git/web",
    "https://contoso.visualstudio.com/DefaultCollection/Fabrikam/_git/web",
    "git@ssh.dev.azure.com:v3/contoso/Fabrikam/web",
    "ssh://git@ssh.dev.azure.com/v3/contoso/Fabrikam/web",
    "contoso@vs-ssh.visualstudio.com:v3/contoso/Fabrikam/web",
    "https://dev.azure.com/contoso/Fabrikam/_git/web.git",
  ])("azure %s", (remote) => {
    expect(parseRemote(remote)).toEqual(ADO);
  });

  test("case differences still produce the same key", () => {
    const upper = parseRemote("git@GitHub.com:ACME/App.git");
    expect(upper).not.toBeNull();
    expect(repoKey(upper!)).toBe(repoKey(GH));
    const ado = parseRemote("https://CONTOSO.visualstudio.com/fabrikam/_git/WEB");
    expect(repoKey(ado!)).toBe(repoKey(ADO));
  });

  test("visualstudio.com and dev.azure.com forms of one repo share a key", () => {
    const keys = [
      "https://contoso.visualstudio.com/Fabrikam/_git/web",
      "git@ssh.dev.azure.com:v3/contoso/Fabrikam/web",
      "contoso@vs-ssh.visualstudio.com:v3/contoso/Fabrikam/web",
    ].map((remote) => repoKey(parseRemote(remote)!));
    expect(new Set(keys).size).toBe(1);
  });

  test.each([
    "",
    "/Users/me/repos/app",
    "../app",
    "git@github.example.com:acme/app.git",
    "https://github.example.com/acme/app.git",
    "https://gitlab.com/acme/app.git",
    "https://github.com/acme",
    "https://github.com/acme/app/tree/main",
    "git@github.com:acme/app/extra.git",
    "git@ssh.dev.azure.com:v2/contoso/Fabrikam/web",
    "git@ssh.dev.azure.com:v3/contoso/Fabrikam",
    "https://dev.azure.com/contoso/Fabrikam/_git/web/pullrequest/7",
    "https://vs-ssh.visualstudio.com/Fabrikam/_git/web",
    "https://github.com/acme/.git",
  ])("unsupported or malformed %j is null", (remote) => {
    expect(parseRemote(remote)).toBeNull();
  });
});

describe("pr states and badges", () => {
  test("forge states", () => {
    expect(forgePrState({ state: "OPEN" })).toBe("open");
    expect(forgePrState({ state: "OPEN", isDraft: true })).toBe("draft");
    expect(forgePrState({ state: "MERGED", isDraft: true })).toBe("merged");
    expect(forgePrState({ state: "closed", isMerged: true })).toBe("merged");
    expect(forgePrState({ state: "CLOSED", isDraft: true })).toBe("closed");
    expect(forgePrState({ state: "opened" })).toBe("open");
  });

  test("azure states", () => {
    expect(azurePrState({ status: "active" })).toBe("open");
    expect(azurePrState({ status: "active", isDraft: true })).toBe("draft");
    expect(azurePrState({ status: "completed", isDraft: true })).toBe("merged");
    expect(azurePrState({ status: "abandoned" })).toBe("closed");
  });

  test("badge prefix follows the forge's convention", () => {
    expect(prBadgeLabel("github", 123, "open")).toBe("#123 open");
    expect(prBadgeLabel("azure", 456, "draft")).toBe("!456 draft");
    expect(prBadgeLabel("gitlab", 9, "merged")).toBe("!9 merged");
    expect(prBadgeLabel("gitea", 9, "closed")).toBe("#9 closed");
  });
});

function workspace(overrides: Partial<WorkspaceCandidate> & { workspaceId: string }): WorkspaceCandidate {
  return {
    name: overrides.workspaceId,
    projectName: "app",
    branches: ["feat/login"],
    pastBranches: [],
    repoKeys: [repoKey(GH)],
    archived: false,
    ...overrides,
  };
}

function agent(overrides: Partial<AgentCandidate> & { id: string }): AgentCandidate {
  return {
    title: overrides.id,
    workspaceId: "wks_a",
    status: "idle",
    updatedAt: "2026-10-01T10:00:00Z",
    archived: false,
    ...overrides,
  };
}

describe("matchAgents", () => {
  const source = { branch: "feat/login", repos: [GH] };

  test("no workspace on the branch matches nothing", () => {
    expect(matchAgents(source, [workspace({ workspaceId: "wks_a", branches: ["main"] })], [agent({ id: "a" })])).toEqual([]);
  });

  test("same branch name in another repo is not a match", () => {
    const other = workspace({ workspaceId: "wks_a", repoKeys: ["github.com/someone/else"] });
    expect(matchAgents(source, [other], [agent({ id: "a" })])).toEqual([]);
  });

  test("a workspace with no known remote never matches", () => {
    expect(matchAgents(source, [workspace({ workspaceId: "wks_a", repoKeys: [] })], [agent({ id: "a" })])).toEqual([]);
  });

  test("a branch prefix or case difference is not the same branch", () => {
    const workspaces = [
      workspace({ workspaceId: "wks_a", branches: ["feat/login-v2"] }),
      workspace({ workspaceId: "wks_b", branches: ["Feat/Login"] }),
    ];
    const agents = [agent({ id: "a" }), agent({ id: "b", workspaceId: "wks_b" })];
    expect(matchAgents(source, workspaces, agents)).toEqual([]);
  });

  test("refs/heads/ on either side is ignored", () => {
    const matches = matchAgents(
      { branch: "refs/heads/feat/login", repos: [GH] },
      [workspace({ workspaceId: "wks_a", branches: [null, "refs/heads/feat/login"] })],
      [agent({ id: "a" })],
    );
    expect(matches.map((match) => match.agentId)).toEqual(["a"]);
  });

  test("a fork PR matches a project whose remote is the fork, the base, or both", () => {
    const fork: Repo = { forge: "github", owner: "contributor", name: "app-fork" };
    const forkSource = { branch: "feat/login", repos: [GH, fork] };
    const workspaces = [
      workspace({ workspaceId: "wks_fork", repoKeys: [repoKey(fork)] }),
      workspace({ workspaceId: "wks_base", repoKeys: [repoKey(GH)] }),
      workspace({ workspaceId: "wks_other", repoKeys: ["github.com/contributor/unrelated"] }),
    ];
    const agents = [
      agent({ id: "fork", workspaceId: "wks_fork" }),
      agent({ id: "base", workspaceId: "wks_base" }),
      agent({ id: "other", workspaceId: "wks_other" }),
    ];
    expect(matchAgents(forkSource, workspaces, agents).map((match) => match.agentId).sort()).toEqual(["base", "fork"]);
  });

  test("several workspaces and agents come back newest first, archived ones included", () => {
    const workspaces = [
      workspace({ workspaceId: "wks_a" }),
      workspace({ workspaceId: "wks_b", archived: true, branches: ["feat/login", "main"] }),
    ];
    const agents = [
      agent({ id: "old", updatedAt: "2026-09-01T00:00:00Z" }),
      agent({ id: "newest", workspaceId: "wks_b", updatedAt: "2026-10-05T00:00:00Z" }),
      agent({ id: "mid", updatedAt: "2026-10-02T00:00:00Z", archived: true }),
      agent({ id: "unparseable", updatedAt: "not a date" }),
      agent({ id: "nowhere", workspaceId: null }),
    ];
    const matches = matchAgents(source, workspaces, agents);
    expect(matches.map((match) => match.agentId)).toEqual(["newest", "mid", "old", "unparseable"]);
    expect(matches.find((match) => match.agentId === "newest")?.archived).toBe(true);
    expect(matches.find((match) => match.agentId === "mid")?.archived).toBe(true);
    expect(matches.find((match) => match.agentId === "old")?.archived).toBe(false);
  });

  test("only archived workspaces still match", () => {
    const matches = matchAgents(
      source,
      [workspace({ workspaceId: "wks_a", archived: true })],
      [agent({ id: "a", archived: true })],
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]!.archived).toBe(true);
  });
});
