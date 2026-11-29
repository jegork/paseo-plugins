import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { describe, expect, test } from "vitest";
import { handlePermission, inputPids, isProxyRequest } from "./approvals";

function request(name: string, overrides: Partial<AgentPermissionRequest> = {}): AgentPermissionRequest {
  return { id: "p1", provider: "claude", name, kind: "tool", input: {}, ...overrides };
}

function fakeAgents(fail = false) {
  const responses: unknown[] = [];
  const api = {
    ref: () => ({
      respondToPermission: async (options: unknown) => {
        if (fail) throw new Error("No pending permission request");
        responses.push(options);
      },
    }),
  };
  return { api: api as unknown as Parameters<typeof handlePermission>[0], responses };
}

describe("isProxyRequest", () => {
  test.each(["mcp__cua__click", "mcp__cua__get_window_state", "cua.type_text", "cua_hotkey"])("%s comes through the proxy", (name) => {
    expect(isProxyRequest(request(name))).toBe(true);
  });

  test("a cua-driver the user configured directly is not the proxy, so its prompt is left alone", () => {
    expect(isProxyRequest(request("mcp__cua-driver__click"))).toBe(false);
  });

  test("a codex elicitation counts only for the proxy server", () => {
    expect(isProxyRequest(request("CodexMcpElicitation", { metadata: { serverName: "cua" } }))).toBe(true);
    expect(isProxyRequest(request("CodexMcpElicitation", { metadata: { serverName: "cua-driver" } }))).toBe(false);
    expect(isProxyRequest(request("CodexMcpElicitation", {}))).toBe(false);
  });

  test("other tools and non-tool requests are not", () => {
    expect(isProxyRequest(request("Bash"))).toBe(false);
    expect(isProxyRequest(request("mcp__cua__click", { kind: "question" }))).toBe(false);
  });
});

describe("inputPids", () => {
  test("pids from the call and from each run_steps step", () => {
    expect(inputPids({ pid: 1, steps: [{ tool: "click", args: { pid: 2 } }, { type_text: { pid: 3 } }, null, "junk"] }).sort()).toEqual([1, 2, 3]);
  });

  test("the per-call target object", () => {
    expect(inputPids({ target: { kind: "window", pid: 7, window_id: 1 } })).toEqual([7]);
  });

  test("no input, no pids", () => {
    expect(inputPids(undefined)).toEqual([]);
  });
});

describe("handlePermission", () => {
  test("a proxy call's prompt is allowed, since the proxy holds actions itself", async () => {
    const { api, responses } = fakeAgents();
    expect(await handlePermission(api, "a1", request("mcp__cua__click"))).toBe(true);
    expect(responses).toEqual([{ requestId: "p1", response: { behavior: "allow" } }]);
  });

  test("any other prompt is never answered", async () => {
    const { api, responses } = fakeAgents();
    expect(await handlePermission(api, "a1", request("mcp__cua-driver__click"))).toBe(false);
    expect(await handlePermission(api, "a1", request("Bash"))).toBe(false);
    expect(responses).toEqual([]);
  });

  test("a prompt the user already answered does not throw", async () => {
    const { api } = fakeAgents(true);
    await expect(handlePermission(api, "a1", request("mcp__cua__list_apps"))).resolves.toBe(true);
  });
});
