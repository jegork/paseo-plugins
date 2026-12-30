import { describe, expect, test } from "vitest";
import { applyOpenOps, MAX_KEYS, openStateSchema, type OpenState } from "./open-state";

const EMPTY: OpenState = { collapsed: [], expanded: [], environment: "all", view: "tree", inboxSubagents: false };

describe("applyOpenOps", () => {
  test("older devices keep their folds and Inbox scope when saving either summary layout", () => {
    const saved = openStateSchema.parse({ collapsed: ["project/workspace"], inboxSubagents: true });
    expect(saved.summaryExpanded).toBeUndefined();
    const folded = openStateSchema.parse(applyOpenOps(saved, [{ summaryExpanded: false }]));
    expect(folded).toEqual({ ...saved, summaryExpanded: false });
    const reopened = applyOpenOps(folded, [{ summaryExpanded: true }, { environment: "work" }]);
    expect(openStateSchema.parse(reopened)).toEqual({ ...saved, summaryExpanded: true, environment: "work" });
  });

  test("adds and removes keys in their own list", () => {
    const state = applyOpenOps(EMPTY, [
      { list: "collapsed", key: "app", on: true },
      { list: "expanded", key: "older:app", on: true },
    ]);
    expect(state).toEqual({ ...EMPTY, collapsed: ["app"], expanded: ["older:app"] });
    expect(applyOpenOps(state, [{ list: "collapsed", key: "app", on: false }])).toEqual({ ...EMPTY, expanded: ["older:app"] });
  });

  test("applying an op again after it was saved changes nothing", () => {
    const ops = [{ list: "collapsed", key: "app", on: true }] as const;
    const saved = applyOpenOps(EMPTY, ops);
    expect(applyOpenOps(saved, ops)).toEqual(saved);
  });

  test("ops made before the saved state loaded keep what was saved", () => {
    const saved: OpenState = { ...EMPTY, collapsed: ["lib"] };
    expect(applyOpenOps(saved, [{ list: "collapsed", key: "app", on: true }]).collapsed).toEqual(["lib", "app"]);
  });

  test("the last of several ops on one key wins", () => {
    const op = (on: boolean) => ({ list: "collapsed", key: "app", on }) as const;
    expect(applyOpenOps(EMPTY, [op(true), op(false), op(true)]).collapsed).toEqual(["app"]);
  });

  test("forgets the oldest keys past the limit, so archived agents do not pile up", () => {
    const full: OpenState = { ...EMPTY, collapsed: Array.from({ length: MAX_KEYS }, (_, i) => `k${i}`) };
    const next = applyOpenOps(full, [{ list: "collapsed", key: "new", on: true }]).collapsed;
    expect(next).toHaveLength(MAX_KEYS);
    expect(next[0]).toBe("k1");
    expect(next.at(-1)).toBe("new");
  });

  test("expanding all workspaces preserves individual branches and other environments", () => {
    const saved = { ...EMPTY, collapsed: ["agent", "other/project"] };
    const workspaces = ["app/main", "app/pr"];
    const folded = applyOpenOps(saved, [{ workspaces, on: true }]);
    expect(folded.collapsed).toContain("app/main");
    expect(applyOpenOps(folded, [{ workspaces, on: false }])).toEqual(saved);
  });

  test("switching environment leaves open sections alone", () => {
    const state = applyOpenOps({ ...EMPTY, collapsed: ["app"] }, [{ environment: "work" }, { environment: "setup" }]);
    expect(state).toEqual({ ...EMPTY, collapsed: ["app"], environment: "setup" });
  });

  test("a device upgrading to Inbox keeps its environment and branch state across view changes", () => {
    const saved = openStateSchema.parse({ environment: "work", collapsed: ["parent"], expanded: ["older:app"] });
    const inbox = applyOpenOps(saved, [{ view: "inbox" }]);
    expect(openStateSchema.parse(inbox)).toEqual({ ...saved, view: "inbox" });
    expect(applyOpenOps(inbox, [{ view: "tree" }])).toEqual(saved);
  });

  test("an existing Inbox starts with main chats and remembers opting in across view changes", () => {
    const saved = openStateSchema.parse({ view: "inbox", environment: "work" });
    expect(saved.inboxSubagents).toBe(false);
    const next = applyOpenOps(saved, [{ inboxSubagents: true }, { view: "tree" }, { view: "inbox" }]);
    expect(openStateSchema.parse(next)).toEqual({ ...saved, inboxSubagents: true });
    expect(applyOpenOps(next, [{ inboxSubagents: false }])).toEqual(saved);
  });

  test("with no ops the state is the same object, so nothing is saved", () => {
    expect(applyOpenOps(EMPTY, [])).toBe(EMPTY);
  });
});

test("a device that stored open sections before environments existed shows all of them", () => {
  expect(openStateSchema.parse({ collapsed: ["app"], expanded: [] })).toEqual({ ...EMPTY, collapsed: ["app"] });
});

test("a device with nothing stored parses to everything in its default place", () => {
  expect(openStateSchema.parse({})).toEqual(EMPTY);
});
