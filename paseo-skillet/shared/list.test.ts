import { expect, test } from "vitest";
import type { FindingRow, Overview, SkillRow } from "./contracts";
import { ago, commandText, countFor, groupSkills, looseFindings, matchesText, syncLabel } from "./list";

const skill = (name: string, rest: Partial<SkillRow> = {}): SkillRow => ({ name, scope: null, description: "", source: null, linkTarget: null, dir: "", modifiedAt: 0, invocation: "auto", outdated: false, switches: [], ...rest });
const finding = (skillName: string | null, project: string | null, severity: FindingRow["severity"]): FindingRow => ({ check: "x", severity, skill: skillName, project, message: "m" });

const overview: Overview = {
  skills: [
    skill("mine"),
    skill("twin"),
    skill("z", { source: "Zed/skills", outdated: true, invocation: "manual" }),
    skill("a", { source: "acme/skills", description: "Writes commit messages" }),
    skill("twin", { scope: "/p/app", source: "acme/skills" }),
  ],
  projects: [{ root: "/p/app", name: "app" }],
  findings: [finding("twin", "/p/app", "error"), finding("mine", null, "info"), finding(null, null, "warn"), finding("gone", null, "error")],
  checkedAt: null,
};
const titles = (...args: [Parameters<typeof groupSkills>[1], string]) => groupSkills(overview, ...args).map((g) => `${g.title}: ${g.skills.map((s) => s.name).join(",")}`);

test("groups put your own skills first, then repos, then projects", () => {
  expect(titles("all", "")).toEqual(["Yours: mine,twin", "acme/skills: a", "Zed/skills: z", "app: twin"]);
});

test("a filter counts a project skill apart from its global twin", () => {
  expect(titles("attention", "")).toEqual(["app: twin"]);
  expect(titles("own", "")).toEqual(["Yours: mine,twin"]);
  expect(titles("updates", "")).toEqual(["Zed/skills: z"]);
  expect(titles("manual", "")).toEqual(["Zed/skills: z"]);
  expect(titles("auto", "")).toEqual(["Yours: mine,twin", "acme/skills: a", "app: twin"]);
  expect([countFor(overview, "all"), countFor(overview, "vendored"), countFor(overview, "projects")]).toEqual([5, 2, 1]);
});

test("search needs every word, anywhere", () => {
  expect(titles("all", "messages acme")).toEqual(["acme/skills: a"]);
  expect(titles("all", "acme nothing")).toEqual([]);
  expect(matchesText("  ", "x")).toBe(true);
});

test("findings without a row of their own are kept apart", () => {
  expect(looseFindings(overview).map((f) => f.skill)).toEqual([null, "gone"]);
});

test("the sync button names what is waiting", () => {
  const ready = { state: "ready", branch: "main", ahead: 0, pending: 0, newer: [] } as const;
  expect(syncLabel(undefined)).toBe("Checking sync…");
  expect(syncLabel({ ...ready, newer: [] })).toBe("Synced");
  expect(syncLabel({ ...ready, ahead: 17, newer: [] })).toBe("Push 17 commits");
  expect(syncLabel({ ...ready, ahead: 17, pending: 1, newer: [] })).toBe("Sync 1 change");
  // skillet says -1 when the branch has no upstream
  expect(syncLabel({ ...ready, ahead: -1, newer: [] })).toBe("Committed");
  expect(syncLabel({ ...ready, pending: 2, newer: [{ path: "a", conflict: false, here: true, there: true }] })).toBe("Sync blocked");
  expect(syncLabel({ state: "unusable", reason: "x" })).toBe("Sync unavailable");
});

test("small texts", () => {
  const now = Date.parse("2026-12-13T12:00:00Z");
  expect(["2026-12-13T12:00:30Z", "2026-12-13T11:59:01Z", "2026-12-13T11:00:01Z", "2026-12-13T11:00:00Z", "2026-12-11T11:00:00Z"].map((t) => ago(t, now))).toEqual(["just now", "just now", "59m ago", "1h ago", "2d ago"]);
  expect([commandText("tdd", "  "), commandText("tdd", " the parser ")]).toEqual(["/tdd", "/tdd the parser"]);
});
