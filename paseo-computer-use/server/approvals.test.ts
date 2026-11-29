import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { describe, expect, test } from "vitest";
import { decide, handlePermission, requestPids } from "./approvals";

function request(name: string, input: Record<string, unknown> | undefined, overrides: Partial<AgentPermissionRequest> = {}): AgentPermissionRequest {
  return { id: "p1", provider: "claude", name, kind: "tool", input: input as AgentPermissionRequest["input"], ...overrides };
}

function fakeAgents() {
  const responses: unknown[] = [];
  const appended: unknown[] = [];
  const api = {
    ref: () => ({
      respondToPermission: async (options: unknown) => {
        responses.push(options);
      },
      timeline: {
        append: async (item: unknown) => {
          appended.push(item);
          return { seq: 1, epoch: "e" };
        },
      },
    }),
  };
  return { api: api as unknown as Parameters<typeof handlePermission>[0], responses, appended };
}

describe("decide", () => {
  test("a screenshot read is allowed", () => {
    expect(decide(request("mcp__cua-driver__get_window_state", { pid: 4, window_id: 1 }), { 4: "Safari" })).toEqual({
      kind: "allow",
      item: { tool: "get_window_state", action: "Read window", app: "Safari", detail: null, outcome: "allowed-read" },
    });
  });

  test("a click waits for the user and says where it lands", () => {
    expect(decide(request("mcp__cua-driver__click", { pid: 4, element_token: "s00000001:3" }), { 4: "Mail" })).toEqual({
      kind: "ask",
      item: { tool: "click", action: "Click", app: "Mail", detail: "element s00000001:3", outcome: "asked" },
    });
  });

  test.each(["type_text", "hotkey", "press_key", "launch_app", "run_steps", "run_script", "kill_app"])("%s waits for the user", (tool) => {
    expect(decide(request(`mcp__cua-driver__${tool}`, {}), {}).kind).toBe("ask");
  });

  test("a codex style name is recognised", () => {
    expect(decide(request("cua-driver.list_windows", {}, { provider: "codex" }), {}).kind).toBe("allow");
  });

  test("the input of an unknown-detail request is used when input is absent", () => {
    const decision = decide(request("mcp__cua-driver__type_text", undefined, { detail: { type: "unknown", input: { pid: 2, text: "hello" }, output: null } }), { 2: "Notes" });
    expect(decision).toMatchObject({ kind: "ask", item: { app: "Notes", detail: '"hello"' } });
  });

  test("a codex elicitation for cua-driver always waits, since it names no tool", () => {
    const elicitation = request("CodexMcpElicitation", { mode: "form" }, {
      provider: "codex",
      title: "MCP approval: cua-driver",
      description: "Allow cua-driver to run tool \"get_window_state\"?",
      metadata: { serverName: "cua-driver", threadId: "t", turnId: "u", elicitationId: "e" },
    });
    expect(decide(elicitation, {})).toEqual({
      kind: "ask",
      item: { tool: "unknown", action: "cua-driver call", app: null, detail: 'Allow cua-driver to run tool "get_window_state"?', outcome: "asked" },
    });
  });

  test("a codex elicitation for another server is left alone", () => {
    expect(decide(request("CodexMcpElicitation", {}, { metadata: { serverName: "github" } }), {})).toEqual({ kind: "ignore" });
    expect(decide(request("CodexMcpElicitation", {}, {}), {})).toEqual({ kind: "ignore" });
  });

  test("other tools are left to Paseo", () => {
    expect(decide(request("Bash", { command: "ls" }), {})).toEqual({ kind: "ignore" });
    expect(decide(request("mcp__codegraph__codegraph_explore", {}), {})).toEqual({ kind: "ignore" });
  });

  test("a plan or question request named like a cua tool is left alone", () => {
    expect(decide(request("mcp__cua-driver__get_window_state", {}, { kind: "question" }), {})).toEqual({ kind: "ignore" });
  });
});

describe("requestPids", () => {
  test("pids from the call and from each run_steps step", () => {
    const pids = requestPids(request("mcp__cua-driver__run_steps", { pid: 1, steps: [{ tool: "click", args: { pid: 2 } }, { type_text: { pid: 3 } }, null, "junk"] }));
    expect(pids.sort()).toEqual([1, 2, 3]);
  });

  test("no input, no pids", () => {
    expect(requestPids(request("mcp__cua-driver__list_apps", undefined))).toEqual([]);
  });
});

describe("handlePermission", () => {
  const names = async (pids: number[]) => Object.fromEntries(pids.map((pid) => [pid, `App${pid}`]));

  test("a read is answered with allow and leaves no row", async () => {
    const { api, responses, appended } = fakeAgents();
    await handlePermission(api, "a1", request("mcp__cua-driver__zoom", { pid: 9 }), names);
    expect(responses).toEqual([{ requestId: "p1", response: { behavior: "allow" } }]);
    expect(appended).toEqual([]);
  });

  test("an action is not answered and gets a row naming the app", async () => {
    const { api, responses, appended } = fakeAgents();
    await handlePermission(api, "a1", request("mcp__cua-driver__hotkey", { pid: 9, keys: ["cmd", "q"] }), names);
    expect(responses).toEqual([]);
    expect(appended).toEqual([
      {
        type: "plugin",
        id: "approval-p1",
        kind: "approval",
        version: 1,
        data: { tool: "hotkey", action: "Hotkey", app: "App9", detail: "cmd+q", outcome: "asked" },
      },
    ]);
  });

  test("a read the user already answered does not throw", async () => {
    const api = {
      ref: () => ({
        respondToPermission: async () => {
          throw new Error("No pending permission request");
        },
      }),
    } as unknown as Parameters<typeof handlePermission>[0];
    await expect(handlePermission(api, "a1", request("mcp__cua-driver__list_apps", {}), names)).resolves.toMatchObject({ kind: "allow" });
  });

  test("another tool is never answered and resolves no pids", async () => {
    const { api, responses, appended } = fakeAgents();
    let looked = false;
    await handlePermission(api, "a1", request("Bash", { pid: 1 }), async () => {
      looked = true;
      return {};
    });
    expect([responses, appended, looked]).toEqual([[], [], false]);
  });
});
