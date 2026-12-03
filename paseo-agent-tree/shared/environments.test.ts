import { describe, expect, test } from "vitest";
import {
  addEnvironment,
  ALL,
  assignProject,
  environmentEntries,
  environmentOf,
  environmentsSchema,
  environmentTabs,
  OTHER,
  removeEnvironment,
  renameEnvironment,
  resolveEnvironment,
  type Environments,
} from "./environments";
import type { AgentEntry, AgentFields } from "./tree";

const state: Environments = {
  environments: [{ id: "work", name: "Work" }, { id: "setup", name: "Setup" }],
  projects: { prj_api: "work", prj_dots: "setup" },
};

function entry(id: string, projectKey: string, overrides: Partial<AgentFields> = {}): AgentEntry {
  return {
    agent: {
      id, title: id, provider: "claude", model: null, status: "idle", cwd: "/x",
      createdAt: "2026-09-22T10:00:00Z", updatedAt: "2026-09-22T11:00:00Z", labels: {}, ...overrides,
    },
    project: { projectKey, projectName: projectKey },
  };
}
const child = (id: string, parent: string, projectKey: string, overrides: Partial<AgentFields> = {}) =>
  entry(id, projectKey, { labels: { "paseo.parent-agent-id": parent }, ...overrides });

describe("editing", () => {
  test("a host with nothing stored has no environments", () => {
    expect(environmentsSchema.parse({})).toEqual({ environments: [], projects: {} });
  });

  test("trims the name and refuses an empty, too long or taken one, whatever its case", () => {
    expect(addEnvironment(state, "  Gigs ", "g")).toMatchObject({ ok: true, state: { environments: [{}, {}, { id: "g", name: "Gigs" }] } });
    expect(addEnvironment(state, "   ", "g").ok).toBe(false);
    expect(addEnvironment(state, "x".repeat(25), "g").ok).toBe(false);
    expect(addEnvironment(state, "work", "g").ok).toBe(false);
  });

  test("refuses the names of the built-in tabs", () => {
    expect(addEnvironment(state, "all", "g").ok).toBe(false);
    expect(addEnvironment(state, "Other", "g").ok).toBe(false);
  });

  test("renaming keeps assignments and may keep its own name in another case", () => {
    const renamed = renameEnvironment(state, "work", "WORK");
    expect(renamed.ok && renamed.state.environments[0]).toEqual({ id: "work", name: "WORK" });
    expect(renamed.ok && renamed.state.projects).toEqual(state.projects);
    expect(renameEnvironment(state, "work", "Setup").ok).toBe(false);
  });

  test("removing one frees its projects and leaves the rest", () => {
    expect(removeEnvironment(state, "work")).toEqual({ environments: [{ id: "setup", name: "Setup" }], projects: { prj_dots: "setup" } });
  });

  test("a project moves, or is freed with null", () => {
    expect(assignProject(state, "prj_api", "setup").projects["prj_api"]).toBe("setup");
    expect("prj_api" in assignProject(state, "prj_api", null).projects).toBe(false);
  });
});

describe("environmentOf", () => {
  test("finds a project by either id the daemon uses for it", () => {
    const ids = new Map([["github.com/me/api", "prj_api"], ["prj_api", "prj_api"]]);
    expect(environmentOf(state, ids, "github.com/me/api")).toBe("work");
    expect(environmentOf(state, ids, "prj_api")).toBe("work");
  });

  test("an unassigned, unknown or orphaned project is other", () => {
    expect(environmentOf(state, new Map(), "prj_new")).toBe(OTHER);
    expect(environmentOf({ ...state, projects: { prj_api: "deleted" } }, new Map(), "prj_api")).toBe(OTHER);
  });
});

describe("resolveEnvironment", () => {
  test("falls back to all when the chosen one was deleted on another device", () => {
    expect(resolveEnvironment(state, "gone")).toBe(ALL);
    expect(resolveEnvironment(state, "work")).toBe("work");
    expect(resolveEnvironment(state, OTHER)).toBe(OTHER);
  });

  test("without environments it is always all, so nothing can be hidden with no tabs to get it back", () => {
    expect(resolveEnvironment({ environments: [], projects: {} }, OTHER)).toBe(ALL);
  });
});

describe("environmentEntries", () => {
  const at = (project: string) => (project === "api" ? "work" : "setup");

  test("a subagent follows its root, even when it works in a project of another environment", () => {
    const rows = [entry("root", "api"), child("sub", "root", "dots"), child("subsub", "sub", "dots"), entry("own", "dots")];
    expect(environmentEntries(rows, at, "work").map((row) => row.agent.id)).toEqual(["root", "sub", "subsub"]);
    expect(environmentEntries(rows, at, "setup").map((row) => row.agent.id)).toEqual(["own"]);
  });

  test("an agent whose parent is archived, missing or in a loop counts by its own project", () => {
    const rows = [
      entry("gone", "api", { archivedAt: "2026-09-22T10:00:00Z" }),
      child("orphan", "gone", "dots"),
      child("lost", "nobody", "dots"),
      child("x", "y", "dots"),
      child("y", "x", "dots"),
    ];
    expect(environmentEntries(rows, at, "setup").map((row) => row.agent.id)).toEqual(["orphan", "lost", "x", "y"]);
  });

  test("all keeps every row", () => {
    const rows = [entry("a", "api"), entry("b", "dots")];
    expect(environmentEntries(rows, at, ALL)).toBe(rows);
  });
});

describe("environmentTabs", () => {
  const ids = new Map<string, string>();

  test("no tabs without environments", () => {
    expect(environmentTabs({ environments: [], projects: {} }, ids, [entry("a", "prj_api")])).toEqual([]);
  });

  test("counts agents that need you per tab, by root, and keeps empty environments", () => {
    const rows = [
      entry("root", "prj_api"),
      child("stuck", "root", "prj_dots", { pendingPermissions: [{}] }),
      entry("new", "prj_new", { requiresAttention: true }),
    ];
    expect(environmentTabs(state, ids, rows)).toEqual([
      { id: ALL, name: "All", attention: 2 },
      { id: "work", name: "Work", attention: 1 },
      { id: "setup", name: "Setup", attention: 0 },
      { id: OTHER, name: "Other", attention: 1 },
    ]);
  });

  test("other goes away when every live project is assigned", () => {
    expect(environmentTabs(state, ids, [entry("a", "prj_api")]).map((tab) => tab.id)).toEqual([ALL, "work", "setup"]);
  });
});
