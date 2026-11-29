import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { McpChild, McpError } from "./child";

const FAKE = join(__dirname, "fixtures", "fake-mcp.mjs");

let dir: string;
let child: McpChild | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mcp-child-"));
});
afterEach(() => {
  void child?.close();
  child = null;
  rmSync(dir, { force: true, recursive: true });
});

function start(options: { timeoutMs?: number; log?: string } = {}): McpChild {
  child = new McpChild(process.execPath, [FAKE], { requestTimeoutMs: options.timeoutMs, env: options.log ? { FAKE_MCP_LOG: options.log } : {} });
  return child;
}

function pidOf(result: unknown): number {
  const text = (result as { content: { text: string }[] }).content[0]!.text;
  return (JSON.parse(text) as { pid: number }).pid;
}

describe("McpChild", () => {
  test("starts on first use, initializes, then forwards a call", async () => {
    const log = join(dir, "log.jsonl");
    const mcp = start({ log });
    const result = await mcp.request("tools/call", { name: "list_windows", arguments: { app: "Finder" } });
    expect((result as { content: { text: string }[] }).content[0]!.text).toContain('"app":"Finder"');
    const methods = readFileSync(log, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { method?: string }).method);
    expect(methods).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    expect(mcp.serverInfo()?.instructions).toBe("fake driver");
  });

  test("an error reply rejects with the child's code and message", async () => {
    const mcp = start();
    await expect(mcp.request("resources/list", {})).rejects.toMatchObject({ code: -32601, message: "no resources/list" });
    await expect(mcp.request("resources/list", {})).rejects.toBeInstanceOf(McpError);
  });

  test("concurrent calls get their own replies, out of order", async () => {
    const mcp = start();
    const slow = mcp.request("tools/call", { name: "a", arguments: { delayMs: 150 } });
    const fast = mcp.request("tools/call", { name: "b", arguments: { delayMs: 0 } });
    const [first, second] = await Promise.all([slow, fast]);
    expect(JSON.stringify(first)).toContain('\\"tool\\":\\"a\\"');
    expect(JSON.stringify(second)).toContain('\\"tool\\":\\"b\\"');
  });

  test("a child that dies rejects the call in flight, and the next call starts a new child", async () => {
    const mcp = start();
    const firstPid = pidOf(await mcp.request("tools/call", { name: "x" }));
    const pending = mcp.request("tools/call", { name: "y", arguments: { delayMs: 5_000 } });
    await expect(mcp.request("tools/call", { name: "die" })).rejects.toThrow(/cua-driver stopped/);
    await expect(pending).rejects.toThrow(/cua-driver stopped/);
    const secondPid = pidOf(await mcp.request("tools/call", { name: "x" }));
    expect(secondPid).not.toBe(firstPid);
  });

  test("a binary that cannot start rejects instead of hanging", async () => {
    child = new McpChild(join(dir, "missing-binary"), []);
    await expect(child.request("tools/list", {})).rejects.toThrow(/cua-driver/);
  });

  test("a call that never answers times out", async () => {
    const mcp = start({ timeoutMs: 100 });
    await expect(mcp.request("tools/call", { name: "slow", arguments: { delayMs: 2_000 } })).rejects.toThrow(/did not answer/);
  });

  test("requests the child sends are refused so it does not wait on them", async () => {
    const log = join(dir, "log.jsonl");
    const mcp = start({ log });
    await mcp.request("tools/call", { name: "ask_client" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const answers = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id?: string; error?: { code: number } });
    expect(answers.find((message) => message.id === "srv-1")?.error?.code).toBe(-32601);
  });

  test("close stops the child and rejects later calls only until restarted", async () => {
    const mcp = start();
    const pid = pidOf(await mcp.request("tools/call", { name: "x" }));
    await mcp.close();
    expect(() => process.kill(pid, 0)).toThrow();
    // a closed child is restarted on demand: close is for idle cleanup, not a kill switch
    expect(pidOf(await mcp.request("tools/call", { name: "x" }))).not.toBe(pid);
  });
});
