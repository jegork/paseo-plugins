import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentToolDefinition, PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { ProjectConfig } from "../shared/beads";

const hasBr = (() => {
  try {
    execFileSync("br", ["--version"]);
    return true;
  } catch {
    return false;
  }
})();

// config.ts resolves PASEO_HOME at import time, so modules load after it is pointed at a temp dir
process.env.PASEO_HOME = mkdtempSync(join(tmpdir(), "beads-queue-home-"));
const beads = await import("./beads");
const config = await import("./config");
const { dispatchLabels } = await import("./dispatcher");
const { default: contribute } = await import("../index.server");

type SessionOpen = (input: { request: PluginSessionOpenRequest }, context: unknown) => Promise<PluginSessionOpenRequest | void>;

const external = config.defaultProject(mkdtempSync(join(tmpdir(), "beads-queue-ext-")));
const inRepo: ProjectConfig = { ...config.defaultProject(mkdtempSync(join(tmpdir(), "beads-queue-repo-"))), mode: "repo" };
config.saveConfig({ ...config.loadConfig(), projects: [external, inRepo] });

const hooks = new Map<string, SessionOpen>();
contribute({
  handle: () => () => {},
  on: () => () => {},
  before: (name: string, handler: SessionOpen) => {
    hooks.set(name, handler);
    return () => {};
  },
} as unknown as PluginServerContext);
const sessionOpen = hooks.get("agent.session_open")!;

// any workspace lookup fails the test: labelled agents must resolve their project without one
const noPaseo = { paseo: new Proxy({}, { get: () => { throw new Error("unexpected paseo call"); } }), signal: new AbortController().signal };

const earlier: AgentToolDefinition = { name: "other_plugin_tool", description: "x", input: {} as never, execute: () => ({}) };

function request(overrides: Partial<PluginSessionOpenRequest>): PluginSessionOpenRequest {
  return {
    agentId: "agent-1",
    workspaceId: "ws-1",
    provider: "claude",
    cwd: "/somewhere/else/worktree",
    reason: "resume",
    purpose: "interactive",
    title: null,
    labels: {},
    tools: [earlier],
    env: { KEEP: "1" },
    mcpServers: {},
    metadata: {}, background: false,
    ...overrides,
  };
}

const toolNames = (result: PluginSessionOpenRequest | void) => (result ? result.tools.map((t) => t.name) : null);

describe("agent.session_open", () => {
  it("does nothing for history opens, even for a dispatched agent", async () => {
    expect(await sessionOpen({ request: request({ purpose: "history", labels: dispatchLabels(external, "x-1") }) }, noPaseo)).toBeUndefined();
  });

  it("appends issue tools after other plugins' tools for a dispatched agent outside the project root", async () => {
    const result = await sessionOpen({ request: request({ labels: dispatchLabels(external, "x-1") }) }, noPaseo);
    expect(toolNames(result)).toEqual(["other_plugin_tool", "beads_show", "beads_comment", "beads_close", "beads_block", "beads_create"]);
    expect(result!.env).toEqual({ KEEP: "1", ...beads.beadsEnv(external) });
  });

  it("gives tools but no BEADS_DIR to a dispatched agent in a repo-mode project", async () => {
    const result = await sessionOpen({ request: request({ labels: dispatchLabels(inRepo, "r-1") }) }, noPaseo);
    expect(toolNames(result)).toContain("beads_close");
    expect(result!.env).toEqual({ KEEP: "1" });
  });

  it("gives an unlabelled agent in an external project the env but no tools", async () => {
    const result = await sessionOpen({ request: request({ cwd: `${external.root}/src` }) }, noPaseo);
    expect(toolNames(result)).toEqual(["other_plugin_tool"]);
    expect(result!.env.BEADS_DIR).toBe(beads.beadsDir(external));
  });

  it("ignores an unlabelled agent in a repo-mode project", async () => {
    expect(await sessionOpen({ request: request({ cwd: inRepo.root }) }, noPaseo)).toBeUndefined();
  });

  it("ignores labels that point at a project no longer in the queue", async () => {
    const gone = config.defaultProject("/not/configured");
    expect(await sessionOpen({ request: request({ labels: dispatchLabels(gone, "g-1") }) }, noPaseo)).toBeUndefined();
  });

  it("does not treat a half-labelled agent as dispatched", async () => {
    const result = await sessionOpen({ request: request({ cwd: external.root, labels: { "beads.issue": "x-1" } }) }, noPaseo);
    expect(toolNames(result)).toEqual(["other_plugin_tool"]);
  });
});

describe.skipIf(!hasBr)("issue tools", () => {
  let mine: string;
  let other: string;
  let tools: AgentToolDefinition[];

  beforeAll(async () => {
    await beads.ensureInitialized(external);
    mine = (await beads.create(external, { title: "mine" })).id;
    other = (await beads.create(external, { title: "other" })).id;
    tools = (await sessionOpen({ request: request({ labels: dispatchLabels(external, mine) }) }, noPaseo))!.tools;
  });

  const call = (name: string, input: unknown) => {
    const tool = tools.find((t) => t.name === name)!;
    return tool.execute(tool.input.parse(input), noPaseo as never);
  };

  it("shows the agent's own issue by default and another issue by id", async () => {
    expect((await call("beads_show", {})).text).toContain(`${mine}: mine`);
    expect((await call("beads_show", { id: other })).text).toContain(`${other}: other`);
  });

  it("returns an error result instead of throwing for an unknown issue", async () => {
    const result = await call("beads_show", { id: "nope-404" });
    expect(result.isError).toBe(true);
  });

  it("comments on another issue as the agent actor without touching its own", async () => {
    await call("beads_comment", { id: other, text: "found while working" });
    expect((await beads.show(external, other)).comments.at(-1)).toMatchObject({ author: "paseo-agent", text: "found while working" });
    expect((await beads.show(external, mine)).comments).toEqual([]);
  });

  it("blocks the agent's own issue with the reason as a comment", async () => {
    await call("beads_block", { reason: "needs an API key" });
    const { issue, comments } = await beads.show(external, mine);
    expect(issue.status).toBe("blocked");
    expect(comments.at(-1)).toMatchObject({ author: "paseo-agent", text: "needs an API key" });
  });

  it("closes only the agent's own issue", async () => {
    await call("beads_close", { reason: "Completed: tests pass" });
    expect((await beads.show(external, mine)).issue.status).toBe("closed");
    expect((await beads.show(external, other)).issue.status).toBe("open");
  });

  it("rejects empty reasons before reaching br", () => {
    expect(() => call("beads_close", { reason: "" })).toThrow();
  });

  it("files new issues in the same project", async () => {
    const result = await call("beads_create", { title: "follow-up", priority: 1 });
    const created = (result.structuredContent as { issue: { id: string } }).issue.id;
    expect((await beads.show(external, created)).issue).toMatchObject({ title: "follow-up", priority: 1 });
  });
});
