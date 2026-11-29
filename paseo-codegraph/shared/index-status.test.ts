import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { badgeFor, indexHealth, lastLogLine, parseStatusJson, shortAge, type CodegraphStatus, type WorkspaceIndex } from "./index-status";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function status(overrides: Partial<CodegraphStatus> & { index?: CodegraphStatus["index"] }): CodegraphStatus {
  return {
    initialized: true,
    projectPath: "/p",
    lastIndexed: "2026-11-29T10:00:00.000Z",
    pendingChanges: { added: 0, modified: 0, removed: 0 },
    rebuildInProgress: false,
    index: { state: "complete", pendingRefs: 0, filesNeedingReindex: 0 },
    ...overrides,
  };
}

describe("parseStatusJson", () => {
  test("reads an up-to-date index", () => {
    const parsed = parseStatusJson(fixture("status-fresh.json"));
    expect(parsed?.initialized).toBe(true);
    expect(parsed?.lastIndexed).toBe("2026-11-26T08:05:58.447Z");
    expect(parsed?.pendingChanges).toEqual({ added: 0, modified: 0, removed: 0 });
  });

  test("reads a project that was never initialized, which has no stats at all", () => {
    const parsed = parseStatusJson(fixture("status-not-initialized.json"));
    expect(parsed).toEqual({ initialized: false, projectPath: "/home/dev/plugins", lastIndexed: null });
  });

  test("skips a banner printed before the JSON", () => {
    expect(parseStatusJson(`warning: something\n${fixture("status-stale.json")}`)?.pendingChanges).toEqual({ added: 1, modified: 1, removed: 0 });
  });

  test("returns null for the human-readable output, truncated JSON or the wrong shape", () => {
    expect(parseStatusJson("CodeGraph Status\n\n⚠ Not initialized\n")).toBeNull();
    expect(parseStatusJson('{"initialized":true,')).toBeNull();
    expect(parseStatusJson('{"initialized":"yes","projectPath":"/p","lastIndexed":null}')).toBeNull();
    expect(parseStatusJson("")).toBeNull();
  });
});

describe("indexHealth", () => {
  test("fresh fixture is fresh even though codegraph recommends a re-index for a newer engine", () => {
    const parsed = parseStatusJson(fixture("status-fresh.json"));
    if (parsed === null) throw new Error("fixture did not parse");
    expect(indexHealth(parsed)).toEqual({ state: "fresh", pendingFiles: 0, reasons: [] });
  });

  test("stale fixture counts added, modified and removed files", () => {
    const parsed = parseStatusJson(fixture("status-stale.json"));
    if (parsed === null) throw new Error("fixture did not parse");
    const health = indexHealth(parsed);
    expect(health.state).toBe("stale");
    expect(health.pendingFiles).toBe(2);
    expect(health.reasons).toEqual(["2 files have changed since the last sync."]);
  });

  test("a single removed file is enough to be stale, with a singular reason", () => {
    expect(indexHealth(status({ pendingChanges: { added: 0, modified: 0, removed: 1 } })).reasons).toEqual(["1 file has changed since the last sync."]);
  });

  test("unresolved references from an interrupted run make it stale with no changed files", () => {
    const health = indexHealth(status({ index: { state: "complete", pendingRefs: 12, filesNeedingReindex: 0 } }));
    expect(health).toMatchObject({ state: "stale", pendingFiles: 0 });
  });

  test.each(["partial", "failed", "indexing"])("a last run left %s is stale", (state) => {
    expect(indexHealth(status({ index: { state } })).state).toBe("stale");
  });

  test("a rebuild in progress is indexing, whatever else it reports", () => {
    expect(indexHealth(status({ rebuildInProgress: true, pendingChanges: { added: 9, modified: 0, removed: 0 } })).state).toBe("indexing");
  });

  test("an older CLI without pendingChanges or index info counts as fresh rather than crashing", () => {
    expect(indexHealth({ initialized: true, projectPath: "/p", lastIndexed: null }).state).toBe("fresh");
  });

  test("an uninitialized project is not indexed", () => {
    expect(indexHealth({ initialized: false, projectPath: "/p", lastIndexed: null }).state).toBe("not-indexed");
  });
});

describe("shortAge", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  test.each([
    ["2026-11-29T11:59:30.000Z", "now"],
    ["2026-11-29T11:59:00.000Z", "1m"],
    ["2026-11-29T11:00:01.000Z", "59m"],
    ["2026-11-29T11:00:00.000Z", "1h"],
    ["2026-11-27T12:00:01.000Z", "47h"],
    ["2026-11-27T12:00:00.000Z", "2d"],
  ])("%s is %s", (iso, age) => {
    expect(shortAge(iso, now)).toBe(age);
  });

  test("a clock skewed into the future reads as now, and junk as unknown", () => {
    expect(shortAge("2026-11-29T13:00:00.000Z", now)).toBe("now");
    expect(shortAge("yesterday", now)).toBeNull();
    expect(shortAge(null, now)).toBeNull();
  });
});

describe("lastLogLine", () => {
  test("takes the last redraw of a carriage-return progress line, without colours or prompt rails", () => {
    expect(lastLogLine("│\n◇  Scanning\r◇  Parsing 10/40\r\u001b[2m◇  Parsing 40/40\u001b[0m\n│\n")).toBe("Parsing 40/40");
  });

  test("reads the real init log", () => {
    expect(lastLogLine("┌  Initializing CodeGraph\n│\n●  2 nodes, 1 edges in 379ms\n│\n└  Done\n")).toBe("Done");
  });

  test("empty and whitespace-only logs give an empty line", () => {
    expect(lastLogLine("")).toBe("");
    expect(lastLogLine("\n │ \n\r\n")).toBe("");
  });
});

describe("badgeFor", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  const entry = (overrides: Partial<WorkspaceIndex>): WorkspaceIndex => ({
    state: "fresh",
    directory: "/w/feature",
    indexRoot: "/main",
    target: "/main",
    servedFromMain: true,
    lastIndexed: "2026-11-29T09:00:00.000Z",
    pendingFiles: 0,
    reasons: [],
    job: null,
    ...overrides,
  });

  test("fresh and stale carry the sync age; a worktree names the checkout it is served from", () => {
    expect(badgeFor(entry({}), now)).toEqual({ icon: "Waypoints", tone: "success", label: "synced 3h", accessibilityLabel: "CodeGraph index fresh, last synced 3h ago, served from /main" });
    expect(badgeFor(entry({ state: "stale", servedFromMain: false }), now)).toMatchObject({ tone: "warning", label: "stale 3h", accessibilityLabel: "CodeGraph index stale, last synced 3h ago" });
  });

  test("an index with no recorded sync time still says fresh or stale", () => {
    expect(badgeFor(entry({ lastIndexed: null }), now).label).toBe("synced");
  });

  test("not indexed is quiet, indexing and errors carry no age", () => {
    expect(badgeFor(entry({ state: "not-indexed", indexRoot: null, servedFromMain: false, lastIndexed: null }), now)).toMatchObject({ tone: "muted", label: "not indexed" });
    expect(badgeFor(entry({ state: "indexing" }), now)).toMatchObject({ tone: "info", label: "indexing", icon: "LoaderCircle" });
    expect(badgeFor(entry({ state: "error" }), now)).toMatchObject({ tone: "danger", label: "index error" });
  });
});
