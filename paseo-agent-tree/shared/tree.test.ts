import { describe, expect, test } from "vitest";
import { groupInbox } from "./inbox";
import {
  agentFamily,
  agentTitle,
  archiveFailure,
  archiveRisks,
  backgroundCount,
  bucketOf,
  buildTree,
  sweepableAgentIds,
  countByBucket,
  directoryName,
  displayTitle,
  hasOpenTab,
  mainChats,
  matchesQuery,
  mergedWorkspaceIds,
  modelLabel,
  parentAgentId,
  relativeTime,
  stateLabel,
  waitingSince,
  workspaceLine,
  type AgentEntry,
  type AgentFields,
  type WorkspaceInfo,
} from "./tree";

const NOW = Date.parse("2026-09-22T12:00:00Z");

function entry(overrides: Partial<AgentFields> & { id: string }, project?: Partial<AgentEntry["project"]>): AgentEntry {
  return {
    agent: {
      title: overrides.id,
      provider: "claude/claude-opus-5",
      model: "claude-opus-5",
      status: "idle",
      cwd: "/Users/me/projects/app",
      workspaceId: "wks_main",
      createdAt: "2026-09-22T10:00:00Z",
      updatedAt: "2026-09-22T11:00:00Z",
      labels: {},
      ...overrides,
    },
    project: { projectKey: "app", projectName: "app", workspaceName: "main", ...project },
  };
}

function child(id: string, parent: string, overrides: Partial<AgentFields> = {}, project?: Partial<AgentEntry["project"]>): AgentEntry {
  return entry({ id, labels: { "paseo.parent-agent-id": parent }, ...overrides }, project);
}

describe("agentFamily", () => {
  test("keeps the active agent's workspace, ordered ancestors and only live direct children", () => {
    const root = entry({ id: "root" });
    const parent = child("parent", "root");
    const self = child("self", "parent", { workspaceId: "other" });
    const sub = child("sub", "self");
    const entries = [self, parent, sub, root, child("gone", "self", { archivedAt: "yesterday" }), child("nested", "sub")];
    expect(agentFamily(entries, "self")).toEqual({ self, ancestors: [root, parent], children: [sub] });
    expect(agentFamily(entries, "gone")).toBeNull();
  });

  test("a cycle supplies neither a link to self nor a false handoff", () => {
    const self = child("a", "b");
    expect(agentFamily([self, child("b", "a")], "a")).toEqual({ self, ancestors: [], children: [] });
  });
});

describe("labels", () => {
  test("a blank or whitespace parent label is no parent", () => {
    expect(parentAgentId({ "paseo.parent-agent-id": "  parent \n" })).toBe("parent");
    expect(parentAgentId({ "paseo.parent-agent-id": "   " })).toBeNull();
    expect(parentAgentId(undefined)).toBeNull();
  });

  test("an open tab needs the label value to be true, not merely present", () => {
    expect(hasOpenTab({ "paseo.open-agent-tab.desktop": "true" })).toBe(true);
    expect(hasOpenTab({ "paseo.open-agent-tab.desktop": "false" })).toBe(false);
    expect(hasOpenTab({ "paseo.parent-agent-id": "true" })).toBe(false);
    expect(hasOpenTab({})).toBe(false);
  });
});

describe("row labels", () => {
  test("falls back when the title, model, or path is empty", () => {
    expect(agentTitle({ title: "   ", id: "abcdefgh-1" } as AgentFields)).toBe("Untitled abcdefg");
    expect(modelLabel({ model: null, provider: "omp/openai-codex/gpt-6" } as AgentFields)).toBe("gpt-6");
    expect(modelLabel({ model: "anthropic/claude-opus-5" } as AgentFields)).toBe("claude-opus-5");
    expect(directoryName("/Users/me/projects/app/")).toBe("app");
  });

  test("relative time rounds down and never reads negative", () => {
    expect(relativeTime("2026-09-22T11:59:30Z", NOW)).toBe("now");
    expect(relativeTime("2026-09-22T11:00:00Z", NOW)).toBe("1h");
    expect(relativeTime("2026-09-22T11:01:00Z", NOW)).toBe("59m");
    expect(relativeTime("2026-09-22T09:00:00Z", NOW)).toBe("3h");
    expect(relativeTime("2026-09-19T12:00:00Z", NOW)).toBe("3d");
    expect(relativeTime("2026-09-22T12:05:00Z", NOW)).toBe("now");
    expect(relativeTime("not a date", NOW)).toBe("");
  });
});

describe("Inbox", () => {
  test("main chats exclude nested handoffs across workspaces before counting or searching", () => {
    const entries = [
      entry({ id: "main", status: "running" }),
      child("worker", "main", { workspaceId: "other", pendingPermissions: [{}] }),
      child("nested", "worker", { status: "error" }),
      child("orphan", "gone"),
    ];
    const roots = mainChats(entries);
    expect(roots.map((entry) => entry.agent.id)).toEqual(["main", "orphan"]);
    expect(countByBucket(roots).attention).toBe(0);
    expect(buildTree(roots, { query: "worker" })).toEqual([]);
    expect(groupInbox(buildTree(entries)).attention.map((item) => item.node.id)).toEqual(["worker", "nested"]);
  });

  test("a match in another workspace keeps its lineage without listing the nonmatching parent", () => {
    const groups = groupInbox(buildTree([
      entry({ id: "root", status: "running" }),
      child("worker", "root", { workspaceId: "other", pendingPermissions: [{}] }),
    ], { bucket: "attention" }));
    expect(groups.running).toEqual([]);
    expect(groups.attention.map((item) => [item.parent?.node.id, item.node.agent.workspaceId])).toEqual([["root", "other"]]);
  });

  test("older agents stay in Inbox even if their entire workspace is folded away in Tree", () => {
    const old = [entry({ id: "old", updatedAt: "2026-09-01T00:00:00Z", status: "closed" })];
    const options = { now: NOW, splitOlder: true };
    expect(groupInbox(buildTree(old, options)).closed.map((item) => item.node.id)).toEqual(["old"]);
    expect(groupInbox(buildTree(old, { ...options, hideClosed: true })).closed).toEqual([]);
    expect(groupInbox(buildTree(old, { ...options, hideClosed: true, bucket: "closed" })).closed[0]?.node.id).toBe("old");
  });
});

describe("buildTree", () => {
  test("nests a child under its parent even when the child sits in another workspace", () => {
    const tree = buildTree([
      entry({ id: "parent" }),
      child("worker", "parent", { workspaceId: "wks_worktree", cwd: "/Users/me/.paseo/worktrees/ab/fish" }, { workspaceName: "fish" }),
    ]);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.workspaces).toHaveLength(1);
    const root = tree[0]!.workspaces[0]!.nodes[0]!;
    expect(root.id).toBe("parent");
    expect(root.children.map((node) => node.id)).toEqual(["worker"]);
    expect(tree[0]!.count).toBe(2);
  });

  test("an agent whose parent is absent or archived becomes a root", () => {
    const tree = buildTree([
      child("orphan", "gone"),
      entry({ id: "dead", archivedAt: "2026-09-22T11:30:00Z" }),
      child("bereaved", "dead"),
    ]);
    const ids = tree[0]!.workspaces[0]!.nodes.map((node) => node.id);
    expect(ids).toContain("orphan");
    expect(ids).toContain("bereaved");
    expect(ids).not.toContain("dead");
  });

  test("a parent cycle does not swallow the agents", () => {
    const tree = buildTree([child("a", "b"), child("b", "a"), entry({ id: "self", labels: { "paseo.parent-agent-id": "self" } })]);
    const ids = tree[0]!.workspaces[0]!.nodes.map((node) => node.id).sort();
    expect(ids).toEqual(["a", "b", "self"]);
  });

  test("keeps an unmatched ancestor when a descendant matches, flagged as context", () => {
    const tree = buildTree(
      [entry({ id: "parent", title: "boring parent" }), child("worker", "parent", { title: "fix the memory erasure" })],
      { query: "erasure" },
    );
    const root = tree[0]!.workspaces[0]!.nodes[0]!;
    expect(root.id).toBe("parent");
    expect(root.matched).toBe(false);
    expect(root.children[0]!.matched).toBe(true);
  });

  test("drops a branch where nothing matches", () => {
    expect(buildTree([entry({ id: "a", title: "alpha" }), child("b", "a", { title: "beta" })], { query: "zeta" })).toEqual([]);
  });

  test("the attention bucket keeps an erroring agent and its parent chain", () => {
    const tree = buildTree(
      [entry({ id: "parent" }), child("worker", "parent", { status: "error" }), entry({ id: "calm" })],
      { bucket: "attention" },
    );
    const ids = tree[0]!.workspaces[0]!.nodes.map((node) => node.id);
    expect(ids).toEqual(["parent"]);
    expect(tree[0]!.workspaces[0]!.nodes[0]!.children[0]!.id).toBe("worker");
  });

  describe("order", () => {
    const created = (day: number) => `2026-09-${String(day).padStart(2, "0")}T10:00:00Z`;
    const other = { workspaceId: "wks_other", cwd: "/x/other" };
    const rows = (sent: Partial<AgentFields> = {}) => [
      entry({ id: "newer", createdAt: created(20) }),
      entry({ id: "older", createdAt: created(10), ...sent }),
      entry({ id: "elsewhere", createdAt: created(5), ...other, ...sent }, { workspaceName: "other" }),
      entry({ id: "lib", createdAt: created(1), workspaceId: "wks_lib", cwd: "/x/lib", ...sent }, { projectKey: "lib", projectName: "lib" }),
    ];
    const shape = (entries: AgentEntry[]) =>
      buildTree(entries, { splitOlder: true, now: NOW }).map((project) => [
        project.key,
        project.workspaces.map((workspace) => [workspace.workspaceId, workspace.nodes.map((node) => node.id)]),
      ]);

    test("newest created comes first at every level", () => {
      expect(shape(rows())).toEqual([
        ["app", [["wks_main", ["newer", "older"]], ["wks_other", ["elsewhere"]]]],
        ["lib", [["wks_lib", ["lib"]]]],
      ]);
    });

    test.each<[string, Partial<AgentFields>]>([
      ["sending a message", { status: "running", updatedAt: "2026-09-22T11:59:59Z" }],
      ["a permission prompt", { pendingPermissions: [{}] }],
      ["finishing and asking for attention", { requiresAttention: true }],
      ["closing", { status: "closed" }],
    ])("%s moves no agent, workspace or project", (_name, sent) => {
      expect(shape(rows(sent))).toEqual(shape(rows()));
    });

    test("rows created at the same moment keep their place whatever order the daemon lists them in", () => {
      expect(shape([entry({ id: "b" }), entry({ id: "a" })])).toEqual(shape([entry({ id: "a" }), entry({ id: "b" })]));
    });

    test("a new subagent does not move the workspace or project its parent is in", () => {
      const spawned = child("sub", "lib", { createdAt: created(22), workspaceId: "wks_lib" });
      expect(shape([...rows(), spawned])).toEqual(shape(rows()));
    });

    test("an unreadable creation date sorts last instead of scrambling the rest", () => {
      const tree = buildTree([entry({ id: "bad", createdAt: "?" }), ...rows()], { now: NOW });
      expect(tree[0]!.workspaces[0]!.nodes.map((node) => node.id)).toEqual(["newer", "older", "bad"]);
    });
  });

  test("splits workspaces inside a project and groups by workspace id, not name", () => {
    const tree = buildTree([
      entry({ id: "a" }),
      entry({ id: "b", workspaceId: "wks_two", cwd: "/Users/me/.paseo/worktrees/x/main" }, { workspaceName: "main" }),
    ]);
    expect(tree[0]!.workspaces.map((workspace) => workspace.workspaceId).sort()).toEqual(["wks_main", "wks_two"]);
  });

  test("a query matches across title, project, and path, requiring every term", () => {
    const row = entry({ id: "a", title: "review queue" }, { projectName: "acme" });
    expect(matchesQuery(row, "queue acme")).toBe(true);
    expect(matchesQuery(row, "queue missing")).toBe(false);
    expect(matchesQuery(row, "   ")).toBe(true);
  });
});

describe("buckets", () => {
  test("closed wins over everything, and a pending permission counts as attention", () => {
    expect(bucketOf({ status: "closed", requiresAttention: true } as AgentFields)).toBe("closed");
    expect(bucketOf({ status: "idle", pendingPermissions: [{}] } as unknown as AgentFields)).toBe("attention");
    expect(bucketOf({ status: "error" } as AgentFields)).toBe("attention");
    expect(bucketOf({ status: "initializing" } as AgentFields)).toBe("running");
    expect(bucketOf({ status: "idle" } as AgentFields)).toBe("idle");
  });

  test("the state label names what the agent waits on before its status", () => {
    expect(stateLabel({ status: "idle", pendingPermissions: [{}, {}] } as unknown as AgentFields)).toBe("2 permissions");
    expect(stateLabel({ status: "idle", pendingPermissions: [{}] } as unknown as AgentFields)).toBe("permission");
    expect(stateLabel({ status: "error" } as AgentFields)).toBe("error");
    expect(stateLabel({ status: "idle", requiresAttention: true, attentionReason: "finished" } as AgentFields)).toBe("finished");
    expect(stateLabel({ status: "initializing" } as AgentFields)).toBe("starting");
  });

  test("the wait starts when attention began, not at the last heartbeat", () => {
    const agent = { updatedAt: "2026-09-22T11:59:00Z", attentionTimestamp: "2026-09-22T09:00:00Z" } as AgentFields;
    expect(waitingSince(agent)).toBe(Date.parse("2026-09-22T09:00:00Z"));
    expect(waitingSince({ updatedAt: "2026-09-22T09:00:00Z" } as AgentFields)).toBe(Date.parse("2026-09-22T09:00:00Z"));
  });

  test("counts ignore archived agents", () => {
    const rows = [
      entry({ id: "a", status: "closed" }),
      entry({ id: "b", status: "running" }),
      entry({ id: "c", status: "closed", archivedAt: "2026-09-22T10:00:00Z" }),
      entry({ id: "d", requiresAttention: true }),
    ];
    expect(countByBucket(rows)).toEqual({ all: 3, attention: 1, running: 1, idle: 0, closed: 1 });
  });
});

describe("the bulk sweep", () => {
  const rows = [
    entry({ id: "stale", status: "closed", updatedAt: "2026-09-01T12:00:00Z" }),
    entry({ id: "dormant-2d", status: "closed", updatedAt: "2026-09-20T09:00:00Z" }),
    entry({ id: "quiet-3h", status: "closed", updatedAt: "2026-09-22T09:00:00Z" }),
    entry({ id: "archived", status: "closed", updatedAt: "2026-01-01T12:00:00Z", archivedAt: "2026-02-01T12:00:00Z" }),
    entry({ id: "idle", updatedAt: "2026-01-01T12:00:00Z" }),
    entry({ id: "undated", status: "closed", updatedAt: "not a date" }),
  ];

  test("offers only closed agents older than the age, never today's dormant thread", () => {
    expect(sweepableAgentIds(rows, { now: NOW, minAgeDays: 7 })).toEqual(["stale"]);
  });

  test("a shorter age reaches older threads but never one that went quiet hours ago", () => {
    const swept = sweepableAgentIds(rows, { now: NOW, minAgeDays: 1 }).sort();
    expect(swept).toEqual(["dormant-2d", "stale"]);
    expect(swept).not.toContain("quiet-3h");
  });

  test("skips archived agents, live agents, and unreadable timestamps", () => {
    const swept = sweepableAgentIds(rows, { now: NOW, minAgeDays: 0 });
    expect(swept).not.toContain("archived");
    expect(swept).not.toContain("idle");
    expect(swept).not.toContain("undated");
    expect(swept).toContain("quiet-3h");
  });
});

describe("closed agents", () => {
  test("hideClosed removes them from All but the Closed bucket still shows them", () => {
    const rows = [entry({ id: "open" }), entry({ id: "done", status: "closed" })];
    expect(buildTree(rows, { hideClosed: true })[0]!.workspaces[0]!.nodes.map((n) => n.id)).toEqual(["open"]);
    expect(buildTree(rows, { hideClosed: false })[0]!.count).toBe(2);
    expect(buildTree(rows, { bucket: "closed", hideClosed: true })[0]!.workspaces[0]!.nodes.map((n) => n.id)).toEqual(["done"]);
  });

  test("a closed parent stays as context when a live child survives the filter", () => {
    const tree = buildTree([entry({ id: "parent", status: "closed" }), child("worker", "parent", { status: "running" })], {
      hideClosed: true,
    });
    const root = tree[0]!.workspaces[0]!.nodes[0]!;
    expect(root.id).toBe("parent");
    expect(root.matched).toBe(false);
    expect(root.descendants).toBe(1);
  });
});

describe("workspace directory", () => {
  const workspaces = new Map<string, WorkspaceInfo>([
    ["wks_main", { id: "wks_main", name: "Add review queue filtering", projectName: "acme-backend", additions: 1599, deletions: 18, pinned: true }],
  ]);

  test("takes the name, project, diff stats, and pin from the workspace row", () => {
    const tree = buildTree([entry({ id: "a" }, { projectName: "fallback", workspaceName: "main" })], { workspaces });
    const group = tree[0]!.workspaces[0]!;
    expect(group.name).toBe("Add review queue filtering");
    expect(tree[0]!.name).toBe("acme-backend");
    expect([group.additions, group.deletions, group.pinned]).toEqual([1599, 18, true]);
  });

  test("a custom project name overrides both the workspace row and the agent row", () => {
    const tree = buildTree([entry({ id: "a" })], { workspaces, projects: new Map([["app", "Renamed"]]) });
    expect(tree[0]!.name).toBe("Renamed");
  });

  test("keeps the git branch only for a git checkout", () => {
    const withBranch = buildTree([entry({ id: "a" }, { checkout: { isGit: true, currentBranch: "feat/x" } })]);
    const withoutGit = buildTree([entry({ id: "b" }, { checkout: { isGit: false, currentBranch: "feat/x" } })]);
    expect(withBranch[0]!.workspaces[0]!.branch).toBe("feat/x");
    expect(withoutGit[0]!.workspaces[0]!.branch).toBeNull();
  });

  test("a pinned workspace floats above a busier one", () => {
    const rows = [
      entry({ id: "busy", requiresAttention: true, workspaceId: "wks_other", cwd: "/x/other" }, { workspaceName: "other" }),
      entry({ id: "calm" }),
    ];
    expect(buildTree(rows, { workspaces })[0]!.workspaces[0]!.workspaceId).toBe("wks_main");
  });
});

describe("display", () => {
  test("drops the [Handoff] prefix the nesting already shows, but keeps other markers", () => {
    expect(displayTitle({ id: "a", title: "[Handoff] Fix ASYNC119 stream" })).toBe("Fix ASYNC119 stream");
    expect(displayTitle({ id: "a", title: "[handoff]   Fix it" })).toBe("Fix it");
    expect(displayTitle({ id: "a", title: "[Advisor] Review plan" })).toBe("[Advisor] Review plan");
    expect(displayTitle({ id: "a", title: "[Handoff]" })).toBe("[Handoff]");
  });

  test("a workspace line that only repeats the title is not shown", () => {
    expect(workspaceLine("Actuals: parse the sheet once", { id: "a", title: "Actuals: parse the sheet once" })).toBeNull();
    expect(workspaceLine("Stream resource lifetimes (ASYNC119)", { id: "a", title: "[Handoff] Stream resource lifetimes (ASYNC119)" })).toBeNull();
    expect(workspaceLine("  actuals:  parse the SHEET once ", { id: "a", title: "Actuals: parse the sheet once" })).toBeNull();
    expect(workspaceLine("Preprocessing: calamine", { id: "a", title: "Calamine + shared workbook reader" })).toBe("Preprocessing: calamine");
  });

  test("background work left running is counted, absent or zero counts as none", () => {
    expect(backgroundCount(entry({ id: "a", backgroundWork: { count: 2 } }).agent)).toBe(2);
    expect(backgroundCount(entry({ id: "a", backgroundWork: { count: 0 } }).agent)).toBe(0);
    expect(backgroundCount(entry({ id: "a" }).agent)).toBe(0);
  });
});

describe("older work", () => {
  const OLD = "2026-09-10T00:00:00Z";
  const options = { splitOlder: true, now: NOW };

  test("old roots move under Older in their workspace, a fresh descendant keeps its branch active", () => {
    const tree = buildTree([
      entry({ id: "fresh", updatedAt: "2026-09-22T09:00:00Z" }),
      entry({ id: "stale", updatedAt: OLD }),
      entry({ id: "stale-parent", updatedAt: OLD }),
      child("fresh-child", "stale-parent", { updatedAt: "2026-09-22T09:00:00Z" }),
    ], options);
    const workspace = tree[0]!.workspaces[0]!;
    expect(workspace.nodes.map((node) => node.id).sort()).toEqual(["fresh", "stale-parent"]);
    expect(workspace.older.map((node) => node.id)).toEqual(["stale"]);
  });

  test("running or waiting agents are never old, whatever their timestamp", () => {
    const tree = buildTree([
      entry({ id: "running", status: "running", updatedAt: OLD }),
      entry({ id: "asking", pendingPermissions: [{}], updatedAt: OLD }),
    ], options);
    expect(tree[0]!.workspaces[0]!.older).toEqual([]);
  });

  test("a workspace with only old agents moves to the project's older workspaces", () => {
    const tree = buildTree([
      entry({ id: "fresh", updatedAt: "2026-09-22T09:00:00Z" }),
      entry({ id: "stale", workspaceId: "wks_old", updatedAt: OLD }, { workspaceName: "old" }),
    ], options);
    expect(tree[0]!.workspaces.map((workspace) => workspace.workspaceId)).toEqual(["wks_main"]);
    expect(tree[0]!.olderWorkspaces.map((workspace) => workspace.workspaceId)).toEqual(["wks_old"]);
    expect(tree[0]!.count).toBe(2);
  });

  test("a project with only old work still shows, with everything under older", () => {
    const tree = buildTree([entry({ id: "stale", updatedAt: OLD })], options);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.workspaces).toEqual([]);
    expect(tree[0]!.olderWorkspaces).toHaveLength(1);
  });

  test("without splitOlder, or while filtering, nothing is set aside", () => {
    const entries = [entry({ id: "stale", updatedAt: OLD })];
    expect(buildTree(entries, { now: NOW }).flatMap((project) => project.workspaces)[0]!.older).toEqual([]);
    expect(buildTree(entries, { ...options, query: "stale" })[0]!.olderWorkspaces).toEqual([]);
    expect(buildTree(entries, { ...options, bucket: "idle" })[0]!.olderWorkspaces).toEqual([]);
  });
});

describe("merged workspace sweep", () => {
  const workspaces = new Map<string, WorkspaceInfo>([
    ["wks_done", { id: "wks_done", name: "done", projectName: "app", additions: 0, deletions: 0, pinned: false }],
    ["wks_busy", { id: "wks_busy", name: "busy", projectName: "app", additions: 0, deletions: 0, pinned: false }],
    ["wks_pinned", { id: "wks_pinned", name: "pinned", projectName: "app", additions: 0, deletions: 0, pinned: true }],
    ["wks_open", { id: "wks_open", name: "open", projectName: "app", additions: 0, deletions: 0, pinned: false }],
    ["wks_abandoned", { id: "wks_abandoned", name: "abandoned", projectName: "app", additions: 0, deletions: 0, pinned: false }],
  ]);
  const tree = buildTree([
    entry({ id: "a", workspaceId: "wks_done" }),
    entry({ id: "b", workspaceId: "wks_busy" }),
    child("b-child", "b", { workspaceId: "wks_busy", status: "running" }),
    entry({ id: "c", workspaceId: "wks_pinned" }),
    entry({ id: "d", workspaceId: "wks_open" }),
    entry({ id: "e", workspaceId: "wks_abandoned", updatedAt: "2026-09-01T00:00:00Z" }),
    entry({ id: "f", workspaceId: "wks_nopr" }),
  ], { workspaces, splitOlder: true, now: NOW });
  const states = new Map([
    ["wks_done", "merged"], ["wks_busy", "merged"], ["wks_pinned", "merged"], ["wks_open", "open"], ["wks_abandoned", "closed"],
  ] as const);

  test("offers workspaces whose pr merged or closed, idle and unpinned, including older ones", () => {
    expect(mergedWorkspaceIds(tree, states).sort()).toEqual(["wks_abandoned", "wks_done"]);
  });

  test("an agent needing attention keeps its workspace too", () => {
    const waiting = buildTree([entry({ id: "a", workspaceId: "wks_done", pendingPermissions: [{}] })], { workspaces });
    expect(mergedWorkspaceIds(waiting, states)).toEqual([]);
  });
});

describe("archiveRisks", () => {
  const info: WorkspaceInfo = { id: "wks_main", name: "main", projectName: "app", additions: 0, deletions: 0, pinned: false };

  test("a clean, quiet worktree has nothing to warn about", () => {
    const entries = [entry({ id: "idle" }), entry({ id: "closed", status: "closed" })];
    expect(archiveRisks(entries, { ...info, ownWorktree: true, dirty: false, unpushed: 0 })).toEqual([]);
  });

  test("names running and waiting agents of this workspace only, archived ones aside", () => {
    const entries = [
      entry({ id: "run", status: "running" }),
      child("sub", "run", { status: "initializing" }),
      entry({ id: "ask", pendingPermissions: [{}] }),
      entry({ id: "elsewhere", status: "running", workspaceId: "wks_other" }),
      entry({ id: "gone", status: "running", archivedAt: "2026-09-22T10:00:00Z" }),
    ];
    expect(archiveRisks(entries, info)).toEqual(["2 agents running", "1 agent waiting on you"]);
  });

  test("unsaved work counts only where archiving removes the directory", () => {
    const git = { ...info, dirty: true, unpushed: 1 };
    expect(archiveRisks([], { ...git, ownWorktree: true })).toEqual(["uncommitted changes", "1 unpushed commit"]);
    expect(archiveRisks([], { ...git, ownWorktree: false })).toEqual([]);
  });
});

describe("archiveFailure", () => {
  test("reports a refusal the daemon returns instead of throwing", () => {
    const refused = { name: "login", error: "1 file has uncommitted changes that will be deleted." };
    expect(archiveFailure([{ name: "docs", error: null }, refused])).toBe(
      "Could not archive login: 1 file has uncommitted changes that will be deleted.",
    );
    expect(archiveFailure([{ name: "docs", error: null }])).toBeNull();
  });
});
