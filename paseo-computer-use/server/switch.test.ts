import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { beforeEach, describe, expect, test } from "vitest";
import { METADATA_KEY } from "../shared/contracts";
import { ComputerUseSwitch, createSessionOpen, enabledAgents } from "./switch";

type Status = "initializing" | "idle" | "running" | "error" | "closed";

interface FakeAgent {
  id: string;
  status: Status;
  metadata: Record<string, JsonValue>;
  archivedAt?: string | null;
  reloads: number;
  failReload?: boolean;
  missing?: boolean;
}

/** an in-memory stand-in for paseo.agents with the calls the switch makes */
function fakeAgents(list: FakeAgent[], pageSize = 200) {
  const byId = new Map(list.map((agent) => [agent.id, agent]));
  const listCalls: unknown[] = [];
  const api = {
    async list(options: { page?: { limit: number; cursor?: string } } = {}) {
      listCalls.push(options);
      const start = Number(options.page?.cursor ?? 0);
      const slice = list.slice(start, start + pageSize);
      const next = start + pageSize < list.length ? String(start + pageSize) : null;
      return {
        requestId: "r",
        entries: slice.map((agent) => ({ agent: { id: agent.id, metadata: agent.metadata, archivedAt: agent.archivedAt ?? null }, project: {} })),
        pageInfo: { hasMore: next !== null, nextCursor: next },
      };
    },
    ref(id: string) {
      const agent = byId.get(id)!;
      return {
        async setMetadata(patch: Record<string, JsonValue>) {
          for (const [key, value] of Object.entries(patch)) {
            if (value === null) delete agent.metadata[key];
            else agent.metadata[key] = value;
          }
        },
        async refresh() {
          return agent.missing ? null : { agent: { id, status: agent.status, metadata: agent.metadata }, project: null };
        },
        async reload() {
          if (agent.failReload) throw new Error("provider exited");
          agent.reloads += 1;
          return null;
        },
      };
    },
  };
  return { api: api as unknown as Parameters<typeof enabledAgents>[0], listCalls };
}

function agent(id: string, overrides: Partial<FakeAgent> = {}): FakeAgent {
  return { id, status: "idle", metadata: {}, reloads: 0, ...overrides };
}

function request(metadata: Record<string, JsonValue>, overrides: Partial<PluginSessionOpenRequest> = {}): PluginSessionOpenRequest {
  return {
    agentId: "a1",
    workspaceId: "w1",
    provider: "claude",
    cwd: "/tmp",
    reason: "resume",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata,
    tools: [],
    env: {},
    mcpServers: {},
    ...overrides,
  };
}

describe("session open", () => {
  const open = createSessionOpen(async (agentId) => ({ type: "http", url: `http://127.0.0.1:1/mcp/${agentId}/t` }));

  test("an agent with computer use on gets the approval proxy, never the driver itself", async () => {
    const result = await open({ request: request({ [METADATA_KEY]: true }) });
    expect(result?.mcpServers).toEqual({ cua: { type: "http", url: "http://127.0.0.1:1/mcp/a1/t" } });
    expect(result?.mcpServers).not.toHaveProperty("cua-driver");
  });

  test.each(["claude", "codex", "omp", "opencode"])("injection does not depend on the provider (%s)", async (provider) => {
    const result = await open({ request: request({ [METADATA_KEY]: true }, { provider }) });
    expect(result?.mcpServers).toHaveProperty("cua");
  });

  test("a provider that cannot take MCP servers is left alone, so its launch does not fail", async () => {
    expect(await open({ request: request({ [METADATA_KEY]: true }, { provider: "pi" }) })).toBeUndefined();
  });

  test("servers already in the request are kept", async () => {
    const other = { type: "http" as const, url: "https://example.com/mcp" };
    const result = await open({ request: request({ [METADATA_KEY]: true }, { mcpServers: { other } }) });
    expect(result?.mcpServers.other).toEqual(other);
  });

  test("an agent with computer use off is left alone", async () => {
    expect(await open({ request: request({}) })).toBeUndefined();
  });

  test.each([false, "true", 1, null])("only a stored true turns it on (%j)", async (value) => {
    expect(await open({ request: request({ [METADATA_KEY]: value }) })).toBeUndefined();
  });

  test("a history-only open gets no server", async () => {
    expect(await open({ request: request({ [METADATA_KEY]: true }, { purpose: "history" }) })).toBeUndefined();
  });

  test("when the proxy cannot serve the agent the session opens without computer use", async () => {
    const missing = createSessionOpen(async () => null);
    expect(await missing({ request: request({ [METADATA_KEY]: true }) })).toBeUndefined();
  });
});

describe("the stored switch", () => {
  let control: ComputerUseSwitch;
  beforeEach(() => {
    control = new ComputerUseSwitch();
  });

  test("turning it on stores true on the agent and reopens an idle session now", async () => {
    const a1 = agent("a1");
    const { api } = fakeAgents([a1]);
    expect(await control.set(api, "a1", true)).toEqual({ enabled: true, applied: "now" });
    expect(a1.metadata[METADATA_KEY]).toBe(true);
    expect(a1.reloads).toBe(1);
  });

  test("turning it off removes the key instead of storing false", async () => {
    const a1 = agent("a1", { metadata: { [METADATA_KEY]: true, other: "kept" } });
    const { api } = fakeAgents([a1]);
    await control.set(api, "a1", false);
    expect(a1.metadata).toEqual({ other: "kept" });
    expect(a1.reloads).toBe(1);
  });

  test("turning it on mid-turn waits for the turn to end", async () => {
    const a1 = agent("a1", { status: "running" });
    const { api } = fakeAgents([a1]);
    expect(await control.set(api, "a1", true)).toEqual({ enabled: true, applied: "after-turn" });
    expect(a1.reloads).toBe(0);
    await control.onTurnEnded(api, "a1");
    expect(a1.reloads).toBe(1);
    await control.onTurnEnded(api, "a1");
    expect(a1.reloads).toBe(1);
  });

  test("turning it off mid-turn reopens at once, interrupting the turn", async () => {
    const a1 = agent("a1", { status: "running", metadata: { [METADATA_KEY]: true } });
    const { api } = fakeAgents([a1]);
    expect(await control.set(api, "a1", false)).toEqual({ enabled: false, applied: "now" });
    expect(a1.reloads).toBe(1);
  });

  test("on then off within one turn cancels the pending reopen", async () => {
    const a1 = agent("a1", { status: "running" });
    const { api } = fakeAgents([a1]);
    await control.set(api, "a1", true);
    await control.set(api, "a1", false);
    const reloadsAfterOff = a1.reloads;
    await control.onTurnEnded(api, "a1");
    expect(a1.reloads).toBe(reloadsAfterOff);
  });

  test("a closed agent keeps the switch for its next open", async () => {
    const a1 = agent("a1", { status: "closed" });
    const { api } = fakeAgents([a1]);
    expect(await control.set(api, "a1", true)).toEqual({ enabled: true, applied: "next-open" });
    expect(a1.metadata[METADATA_KEY]).toBe(true);
    expect(a1.reloads).toBe(0);
  });

  test("an agent with no snapshot keeps the switch for its next open", async () => {
    const a1 = agent("a1", { missing: true });
    const { api } = fakeAgents([a1]);
    expect((await control.set(api, "a1", true)).applied).toBe("next-open");
  });

  test("a failed reopen is reported and keeps the stored value", async () => {
    const a1 = agent("a1", { failReload: true });
    const { api } = fakeAgents([a1]);
    expect(await control.set(api, "a1", true)).toEqual({ enabled: true, applied: "reopen-failed" });
    expect(a1.metadata[METADATA_KEY]).toBe(true);
  });
});

describe("the kill switch", () => {
  test("turns it off for every agent that has it on and reopens them", async () => {
    const on1 = agent("on1", { metadata: { [METADATA_KEY]: true } });
    const on2 = agent("on2", { status: "running", metadata: { [METADATA_KEY]: true } });
    const off = agent("off");
    const { api } = fakeAgents([on1, off, on2]);
    expect(await new ComputerUseSwitch().stopAll(api)).toEqual({ stopped: 2, failed: 0 });
    expect(on1.metadata).toEqual({});
    expect(on2.metadata).toEqual({});
    expect([on1.reloads, on2.reloads, off.reloads]).toEqual([1, 1, 0]);
  });

  test("reads every page of agents", async () => {
    const agents = Array.from({ length: 5 }, (_, index) => agent(`a${index}`, { metadata: { [METADATA_KEY]: true } }));
    const { api, listCalls } = fakeAgents(agents, 2);
    expect((await new ComputerUseSwitch().stopAll(api)).stopped).toBe(5);
    expect(listCalls).toHaveLength(3);
  });

  test("archived agents are not counted", async () => {
    const { api } = fakeAgents([agent("old", { metadata: { [METADATA_KEY]: true }, archivedAt: "2026-11-01T00:00:00Z" })]);
    expect(await enabledAgents(api)).toEqual([]);
  });

  test("drops reopens that were waiting for a turn", async () => {
    const a1 = agent("a1", { status: "running" });
    const { api } = fakeAgents([a1]);
    const control = new ComputerUseSwitch();
    await control.set(api, "a1", true);
    await control.stopAll(api);
    expect(control.pending.size).toBe(0);
    expect(a1.metadata).toEqual({});
  });

  test("an agent whose reopen fails is switched off and counted as failed", async () => {
    // its open session still has the server, so the kill switch must not report it stopped
    const stuck = agent("stuck", { metadata: { [METADATA_KEY]: true }, failReload: true });
    const fine = agent("fine", { metadata: { [METADATA_KEY]: true } });
    const { api } = fakeAgents([stuck, fine]);
    expect(await new ComputerUseSwitch().stopAll(api)).toEqual({ stopped: 1, failed: 1 });
    expect(stuck.metadata).toEqual({});
  });
});
