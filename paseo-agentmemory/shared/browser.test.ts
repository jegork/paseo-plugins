import { describe, expect, test } from "vitest";
import { mergeItems, parseLessons, parseMemories, parseProjects, parseSummaries, type MemoryItem } from "./browser";

describe("parseMemories", () => {
  test("maps the engine's fields and prefers updatedAt", () => {
    expect(
      parseMemories({
        memories: [{ id: "mem_1", type: "workflow", title: "T", content: " body ", project: "api", createdAt: "2026-01-01", updatedAt: "2026-02-01" }],
      }),
    ).toEqual([{ id: "mem_1", kind: "memory", type: "workflow", title: "T", content: "body", project: "api", date: "2026-02-01" }]);
  });

  test("falls back to the first non-empty content line, then the id, for a title", () => {
    const [a, b] = parseMemories({ memories: [{ id: "a", content: "\n\n  first line  \nsecond" }, { id: "b" }] });
    expect(a?.title).toBe("first line");
    expect(b).toMatchObject({ title: "b", type: "memory", content: "", project: null, date: "" });
  });

  test("cuts a long first line", () => {
    const [item] = parseMemories({ memories: [{ id: "a", content: "x".repeat(300) }] });
    expect(item?.title).toHaveLength(120);
    expect(item?.title.endsWith("…")).toBe(true);
  });

  test("skips entries without an id and survives junk", () => {
    expect(parseMemories({ memories: [null, 3, "x", { title: "no id" }, { id: "  " }] })).toEqual([]);
    expect(parseMemories(null)).toEqual([]);
    expect(parseMemories({ memories: "nope" })).toEqual([]);
    expect(parseMemories([])).toEqual([]);
  });
});

describe("parseLessons", () => {
  test("appends the context and types it as a lesson", () => {
    expect(parseLessons({ lessons: [{ id: "l", content: "Do X", context: "after Y", project: "api", createdAt: "2026-03-01" }] })).toEqual([
      { id: "l", kind: "lesson", type: "lesson", title: "Do X", content: "Do X\n\nContext: after Y", project: "api", date: "2026-03-01" },
    ]);
  });

  test("drops deleted lessons and lessons without an id", () => {
    expect(parseLessons({ lessons: [{ id: "l", content: "x", deleted: true }, { content: "y" }] })).toEqual([]);
  });

  test("a failed recall body has no lessons", () => {
    expect(parseLessons({ success: false, error: "query is required" })).toEqual([]);
  });
});

describe("parseProjects", () => {
  test("keeps the engine's order and drops blank values", () => {
    expect(parseProjects({ facets: { projects: [{ value: "b", count: 9 }, { value: "" }, { count: 1 }, { value: "a", count: 1 }] } })).toEqual(["b", "a"]);
  });

  test("no facets means no projects", () => {
    expect(parseProjects({ sessions: [] })).toEqual([]);
    expect(parseProjects({ facets: null })).toEqual([]);
  });
});

function item(id: string, date: string): MemoryItem {
  return { id, kind: id.startsWith("l") ? "lesson" : "memory", type: "t", title: id, content: "", project: null, date };
}

describe("mergeItems", () => {
  test("a search interleaves the two rankings, the longer list's tail last", () => {
    const merged = mergeItems([item("m1", "1"), item("m2", "9"), item("m3", "5")], [item("l1", "2")], true);
    expect(merged.map((i) => i.id)).toEqual(["m1", "l1", "m2", "m3"]);
  });

  test("a listing is newest first across both kinds, undated last", () => {
    const merged = mergeItems([item("m1", "2026-01-01"), item("m2", "")], [item("l1", "2026-06-01")], false);
    expect(merged.map((i) => i.id)).toEqual(["l1", "m1", "m2"]);
  });

  test("empty stays empty", () => {
    expect(mergeItems([], [], true)).toEqual([]);
    expect(mergeItems([], [], false)).toEqual([]);
  });
});

describe("parseSummaries", () => {
  test("skips sessions without a summary or an id", () => {
    expect(parseSummaries({ sessions: [{ id: "a" }, { summary: { title: "orphan" } }, { id: "b", summary: "not an object" }] })).toEqual([]);
  });

  test("fills missing summary fields with empty values", () => {
    expect(parseSummaries({ sessions: [{ id: "a", project: "p", summary: { title: "T", keyDecisions: ["d", 3] } }] })).toEqual([
      { sessionId: "a", project: "p", title: "T", narrative: "", keyDecisions: ["d"], concepts: [], filesModified: [], observationCount: 0, createdAt: "" },
    ]);
  });
});
