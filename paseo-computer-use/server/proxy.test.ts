import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { HoldCard } from "../shared/contracts";
import { McpChild, McpError } from "./child";
import { Holds, REPLY_WITHIN_MS } from "./holds";
import { callTool, handleMessage, type Child, type ProxyDeps } from "./proxy";

interface Call {
  method: string;
  params: { name?: string; arguments?: Record<string, unknown> };
}

function fakeChild(options: { fail?: (call: Call) => Error | null; image?: string } = {}) {
  const calls: Call[] = [];
  const child: Child = {
    async request(method, params) {
      const call = { method, params: params as Call["params"] };
      calls.push(call);
      const failure = options.fail?.(call);
      if (failure) throw failure;
      if (method === "tools/list") return { tools: [{ name: "list_windows", description: "List" }, { name: "click", description: "Click" }] };
      if (method === "tools/call" && call.params.name === "get_window_state" && options.image !== undefined) {
        return { content: [{ type: "image", mimeType: "image/jpeg", data: options.image }] };
      }
      return { content: [{ type: "text", text: `did ${call.params.name}` }] };
    },
    serverInfo: () => ({ instructions: "driver says hi" }),
  };
  const acted = () => calls.filter((call) => call.method === "tools/call" && call.params.name !== "get_window_state").map((call) => call.params.name);
  return { child, calls, acted };
}

function setup(child: Child) {
  const cards: { agentId: string; card: HoldCard }[] = [];
  const sent: string[] = [];
  const notified: string[] = [];
  const holds = new Holds({
    async show(agentId, card) {
      cards.push({ agentId, card: structuredClone(card) });
    },
    async notify(agentId) {
      notified.push(agentId);
    },
    async send(_agentId, text) {
      sent.push(text);
    },
  });
  const deps: ProxyDeps = { child: () => child, holds, appNames: async (pids) => Object.fromEntries(pids.map((pid) => [pid, pid === 4 ? "Mail" : "Notes"])), parentOf: async () => null };
  const lastCard = () => cards.at(-1)?.card;
  /** waits until the hold's card is on screen */
  const waitForCard = async () => {
    for (let index = 0; index < 50 && lastCard()?.state !== "pending"; index += 1) await new Promise((resolve) => setImmediate(resolve));
    return lastCard()!;
  };
  return { deps, holds, cards, sent, notified, lastCard, waitForCard };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("callTool", () => {
  test("a read goes straight to the driver with no card", async () => {
    const fake = fakeChild();
    const t = setup(fake.child);
    expect(await callTool(t.deps, "a1", "get_window_state", { pid: 4, window_id: 1 })).toEqual({ content: [{ type: "text", text: "did get_window_state" }] });
    expect(t.cards).toEqual([]);
  });

  test("a click waits for approval, then runs once", async () => {
    const fake = fakeChild();
    const t = setup(fake.child);
    const result = callTool(t.deps, "a1", "click", { pid: 4, element_token: "s00000001:2" });
    const card = await t.waitForCard();
    expect(card).toMatchObject({ tool: "click", action: "Click", app: "Mail", grantable: true });
    expect(fake.acted()).toEqual([]);
    expect(t.notified).toEqual(["a1"]);
    t.holds.decide("a1", card.id, "approve");
    expect(await result).toEqual({ content: [{ type: "text", text: "did click" }] });
    expect(fake.acted()).toEqual(["click"]);
  });

  test("a rejected call never reaches the driver and the agent reads why", async () => {
    const fake = fakeChild();
    const t = setup(fake.child);
    const result = callTool(t.deps, "a1", "type_text", { pid: 4, text: "rm -rf ~" });
    const card = await t.waitForCard();
    expect(card.text).toBe("rm -rf ~");
    t.holds.decide("a1", card.id, "reject");
    const answer = await result;
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toMatch(/rejected "Type in Mail"/);
    expect(fake.acted()).toEqual([]);
  });

  test.each(["teleport_window", "set_config", "clipboard_read", "page"])("%s is held, never forwarded silently", async (tool) => {
    const fake = fakeChild();
    const t = setup(fake.child);
    const result = callTool(t.deps, "a1", tool, {});
    const card = await t.waitForCard();
    expect(card.tool).toBe(tool);
    expect(fake.acted()).toEqual([]);
    t.holds.decide("a1", card.id, "reject");
    await result;
  });

  test("an undecided call answers as waiting before the client gives up, and the late outcome arrives as a message", async () => {
    vi.useFakeTimers();
    const fake = fakeChild();
    const t = setup(fake.child);
    const result = callTool(t.deps, "a1", "hotkey", { pid: 4, keys: ["cmd", "s"] });
    await vi.advanceTimersByTimeAsync(0);
    const card = t.lastCard()!;
    await vi.advanceTimersByTimeAsync(REPLY_WITHIN_MS);
    const answer = await result;
    expect(answer.isError).toBeUndefined();
    expect(answer.content[0]!.text).toMatch(/waiting for the user's approval/);
    expect(fake.acted()).toEqual([]);
    t.holds.decide("a1", card.id, "approve");
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.acted()).toEqual(["hotkey"]);
    expect(t.sent.at(-1)).toMatch(/approved "Hotkey in Mail" and it ran\.\ndid hotkey/);
  });

  test("calling the same action again while it waits shows no second card", async () => {
    vi.useFakeTimers();
    const fake = fakeChild();
    const t = setup(fake.child);
    void callTool(t.deps, "a1", "click", { pid: 4, x: 1, y: 2 });
    await vi.advanceTimersByTimeAsync(0);
    const again = await callTool(t.deps, "a1", "click", { pid: 4, x: 1, y: 2 });
    expect(again.content[0]!.text).toMatch(/waiting/);
    expect(t.notified).toHaveLength(1);
    expect(new Set(t.cards.map((entry) => entry.card.id)).size).toBe(1);
  });

  test("approve-app lets later actions in that app through, visibly, and nothing else", async () => {
    const fake = fakeChild();
    const t = setup(fake.child);
    const first = callTool(t.deps, "a1", "click", { pid: 4, x: 1, y: 1 });
    t.holds.decide("a1", (await t.waitForCard()).id, "approve-app");
    await first;
    const cardsBefore = t.cards.length;
    const second = await callTool(t.deps, "a1", "type_text", { pid: 4, text: "hi" });
    expect(second.content[0]!.text).toMatch(/10-minute approval for Mail/);
    expect(t.cards.length).toBe(cardsBefore);
    // another app, or a tool the grant never covers, still waits
    const other = callTool(t.deps, "a1", "click", { pid: 5, x: 1, y: 1 });
    t.holds.decide("a1", (await t.waitForCard()).id, "reject");
    await other;
    const launch = callTool(t.deps, "a1", "launch_app", { bundle_id: "com.apple.mail" });
    expect((await t.waitForCard()).tool).toBe("launch_app");
    t.holds.decide("a1", t.lastCard()!.id, "reject");
    await launch;
    expect(fake.acted()).toEqual(["click", "type_text"]);
  });

  test("the card carries a small window picture when the call names a window", async () => {
    const fake = fakeChild({ image: "QUJD" });
    const t = setup(fake.child);
    const result = callTool(t.deps, "a1", "click", { pid: 4, window_id: 9, x: 1, y: 1 });
    const card = await t.waitForCard();
    expect(card.thumbnail).toBe("data:image/jpeg;base64,QUJD");
    const read = fake.calls.find((call) => call.params.name === "get_window_state")!;
    expect(read.params.arguments).toMatchObject({ display_only: true, include_accessibility_tree: false, screenshot_format: "jpeg" });
    t.holds.decide("a1", card.id, "reject");
    await result;
  });

  test("a picture too large for the timeline is left out", async () => {
    const fake = fakeChild({ image: "A".repeat(50_000) });
    const t = setup(fake.child);
    const result = callTool(t.deps, "a1", "click", { pid: 4, window_id: 9, x: 1, y: 1 });
    expect((await t.waitForCard()).thumbnail).toBeNull();
    t.holds.decide("a1", t.lastCard()!.id, "reject");
    await result;
  });
});

describe("handleMessage", () => {
  test("initialize answers with the approval note and the driver's own instructions", async () => {
    const t = setup(fakeChild().child);
    const response = await handleMessage(t.deps, "a1", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(response).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
    const instructions = (response as { result: { instructions: string } }).result.instructions;
    expect(instructions).toMatch(/waits for the user to approve/);
    expect(instructions).toMatch(/driver says hi/);
  });

  test("an unknown protocol version gets one this proxy speaks", async () => {
    const t = setup(fakeChild().child);
    const response = await handleMessage(t.deps, "a1", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect((response as { result: { protocolVersion: string } }).result.protocolVersion).toBe("2025-06-18");
  });

  test("tools/list marks every held tool", async () => {
    const t = setup(fakeChild().child);
    const response = (await handleMessage(t.deps, "a1", { jsonrpc: "2.0", id: 2, method: "tools/list" })) as { result: { tools: { name: string; description: string }[] } };
    expect(response.result.tools).toEqual([
      { name: "list_windows", description: "List" },
      { name: "click", description: "[Paseo holds this for the user's approval] Click" },
    ]);
  });

  test("a notification gets no reply", async () => {
    const t = setup(fakeChild().child);
    expect(await handleMessage(t.deps, "a1", { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
  });

  test("a driver protocol error reaches the agent as a JSON-RPC error", async () => {
    const t = setup(fakeChild({ fail: () => new McpError(-32601, "no resources/list") }).child);
    expect(await handleMessage(t.deps, "a1", { jsonrpc: "2.0", id: 3, method: "resources/list" })).toEqual({ jsonrpc: "2.0", id: 3, error: { code: -32601, message: "no resources/list" } });
  });

  test("tools/call without a name is invalid params", async () => {
    const t = setup(fakeChild().child);
    expect(await handleMessage(t.deps, "a1", { jsonrpc: "2.0", id: 4, method: "tools/call", params: {} })).toMatchObject({ error: { code: -32602 } });
  });
});

describe("the driver process dying", () => {
  const FAKE = join(__dirname, "fixtures", "fake-mcp.mjs");

  test("an approved call whose driver dies reports the failure, and the next read works again", async () => {
    const child = new McpChild(process.execPath, [FAKE]);
    try {
      const t = setup(child);
      const result = callTool(t.deps, "a1", "die", {});
      t.holds.decide("a1", (await t.waitForCard()).id, "approve");
      const answer = await result;
      expect(answer.isError).toBe(true);
      expect(answer.content[0]!.text).toMatch(/cua-driver stopped/);
      expect(t.lastCard()?.state).toBe("failed");
      const read = (await handleMessage(t.deps, "a1", { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_windows", arguments: {} } })) as { result: { content: { text: string }[] } };
      expect(read.result.content[0]!.text).toContain("list_windows");
    } finally {
      await child.close();
    }
  });

  test("a read whose driver dies is a tool error, not a protocol error", async () => {
    const t = setup(fakeChild({ fail: () => new Error("cua-driver stopped (exit code 1)") }).child);
    const response = (await handleMessage(t.deps, "a1", { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_windows" } })) as { result: { isError: boolean; content: { text: string }[] } };
    expect(response.result.isError).toBe(true);
    expect(response.result.content[0]!.text).toMatch(/cua-driver stopped/);
  });
});
