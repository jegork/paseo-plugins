import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createBridge, request } from "./bridge.server";

function listen(server: Server): Promise<number> {
  const { promise, resolve } = Promise.withResolvers<number>();
  server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  return promise;
}

describe("request", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/ok") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ hello: "world" }));
      } else if (req.url === "/echo") {
        let raw = "";
        req.on("data", (chunk: Buffer) => (raw += chunk));
        req.on("end", () => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ received: JSON.parse(raw) }));
        });
      } else if (req.url === "/text") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("not json");
      } else if (req.url === "/boom") {
        res.writeHead(500);
        res.end("nope");
      } else if (req.url === "/slow") {
        // never responds; request() must hit its 3s timeout
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    baseUrl = `http://127.0.0.1:${await listen(server)}`;
  });

  afterAll(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    server.close(() => resolve());
    return promise;
  });

  test("parses a 200 JSON body", async () => {
    await expect(request(baseUrl, "/ok", { method: "GET" })).resolves.toEqual({ hello: "world" });
  });

  test("sends a JSON body with a Content-Length and returns the parsed reply", async () => {
    await expect(request(baseUrl, "/echo", { method: "POST", body: { a: 1 } })).resolves.toEqual({ received: { a: 1 } });
  });

  test("returns null on a non-2xx status", async () => {
    await expect(request(baseUrl, "/boom", { method: "GET" })).resolves.toBeNull();
    await expect(request(baseUrl, "/missing", { method: "GET" })).resolves.toBeNull();
  });

  test("returns null on a non-JSON body", async () => {
    await expect(request(baseUrl, "/text", { method: "GET" })).resolves.toBeNull();
  });

  test("returns null when the endpoint is unreachable", async () => {
    await expect(request("http://127.0.0.1:1", "/ok", { method: "GET" })).resolves.toBeNull();
  });

  test("returns null on timeout instead of hanging", async () => {
    await expect(request(baseUrl, "/slow", { method: "GET" })).resolves.toBeNull();
  });
});
type Post = { path: string; body: any };

// a stand-in engine that records posts; `hold` delays every reply until released
async function engine() {
  const posts: Post[] = [];
  let release: () => void = () => {};
  let held: Promise<void> | null = null;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk));
    req.on("end", async () => {
      if (held) await held;
      posts.push({ path: req.url ?? "", body: raw ? JSON.parse(raw) : null });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  const url = `http://127.0.0.1:${await listen(server)}`;
  return {
    url,
    posts,
    hold() {
      held = new Promise((resolve) => (release = () => ((held = null), resolve())));
    },
    release: () => release(),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function bridge(url: string, providers = ["omp", "omp-plugin"]) {
  const on = new Map<string, Function>();
  const before = new Map<string, Function>();
  const fake = { on: (name: string, fn: Function) => on.set(name, fn), before: (name: string, fn: Function) => before.set(name, fn) };
  const dispose = createBridge(fake as any, { url, providers });
  return { on, before, dispose };
}

const page = (entries: any[], extra: Record<string, unknown> = {}) => ({
  epoch: "e1",
  hasOlder: false,
  startCursor: null,
  error: null,
  entries,
  ...extra,
});

function paseoWith(refetch: (options: any) => Promise<any>) {
  return { agents: { ref: () => ({ timeline: { refetch } }) } };
}

const agent = (id = "a1") => ({ id, provider: "omp/gpt", cwd: "/tmp", workspaceId: null, parentAgentId: null, title: null });
const turnEnded = (a = agent()) => ({ agent: a, turnId: "t1", outcome: { kind: "completed" }, timeline: [] });
const ctx = (paseo: unknown) => ({ paseo, signal: new AbortController().signal });
const observed = (posts: Post[]) => posts.filter((p) => p.path === "/agentmemory/observe").map((p) => p.body.data);
const ended = (posts: Post[], id = "a1") => posts.filter((p) => p.path === "/agentmemory/session/end" && p.body.sessionId === id).length;

describe("agent.turn_ended", () => {
  test("reports the turn even though the event timeline is empty", async () => {
    const e = await engine();
    const b = bridge(e.url);
    const refetch = vi.fn(async () => page([{ seqStart: 1, seqEnd: 1, item: { type: "user_message", text: "fix the bug" } }]));
    await b.on.get("agent.turn_ended")!(turnEnded(), ctx(paseoWith(refetch)));
    await expect.poll(() => ended(e.posts)).toBe(1);
    expect(observed(e.posts)).toEqual([{ prompt: "fix the bug" }]);
    expect(refetch).toHaveBeenCalledWith({ direction: "tail", limit: 200 });
    b.dispose();
    await e.close();
  });

  test("a failing refetch neither throws out of the hook nor skips session/end", async () => {
    const e = await engine();
    const b = bridge(e.url);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(b.on.get("agent.turn_ended")!(turnEnded(), ctx(paseoWith(async () => Promise.reject(new Error("daemon gone")))))).resolves.toBeUndefined();
    await b.on.get("agent.turn_ended")!(turnEnded(), ctx(paseoWith(async () => page([], { error: "no such agent" }))));
    await expect.poll(() => ended(e.posts)).toBe(2);
    expect(observed(e.posts)).toEqual([]);
    expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/daemon gone[\s\S]*no such agent/);
    warn.mockRestore();
    b.dispose();
    await e.close();
  });

  test("returns before the engine answers and keeps each agent's posts in turn order", async () => {
    const e = await engine();
    const b = bridge(e.url);
    let turn = 0;
    const refetch = async () => {
      turn += 1;
      return page(Array.from({ length: turn }, (_, i) => ({ seqStart: i + 1, seqEnd: i + 1, item: { type: "user_message", text: `p${i + 1}` } })));
    };
    e.hold();
    const started = Date.now();
    await b.on.get("agent.turn_ended")!(turnEnded(), ctx(paseoWith(refetch)));
    await b.on.get("agent.turn_ended")!(turnEnded(), ctx(paseoWith(refetch)));
    expect(Date.now() - started).toBeLessThan(500);
    expect(e.posts).toEqual([]);
    e.release();
    await expect.poll(() => ended(e.posts)).toBe(2);
    expect(e.posts.map((p) => (p.path === "/agentmemory/observe" ? p.body.data.prompt : p.path))).toEqual([
      "p1",
      "/agentmemory/session/end",
      "p2",
      "/agentmemory/session/end",
    ]);
    b.dispose();
    await e.close();
  });

  test("pages back until it reaches what the previous turn reported", async () => {
    const e = await engine();
    const b = bridge(e.url);
    const user = (seq: number) => ({ seqStart: seq, seqEnd: seq, item: { type: "user_message", text: `p${seq}` } });
    let calls: any[] = [];
    let script: Record<string, any> = { tail: page([user(1)]) };
    const refetch = async (options: any) => {
      calls.push(options);
      return options.direction === "tail" ? script.tail : script[options.cursor.seq];
    };
    await b.on.get("agent.turn_ended")!(turnEnded(), ctx(paseoWith(refetch)));
    await expect.poll(() => ended(e.posts)).toBe(1);
    calls = [];
    script = {
      tail: page([user(4), user(5)], { hasOlder: true, startCursor: { epoch: "e1", seq: 4 } }),
      4: page([user(2), user(3), user(4)], { hasOlder: true, startCursor: { epoch: "e1", seq: 2 } }),
    };
    await b.on.get("agent.turn_ended")!(turnEnded(), ctx(paseoWith(refetch)));
    await expect.poll(() => ended(e.posts)).toBe(2);
    expect(calls).toEqual([
      { direction: "tail", limit: 200 },
      { direction: "before", cursor: { epoch: "e1", seq: 4 }, limit: 200 },
    ]);
    expect(observed(e.posts).map((d) => d.prompt)).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    b.dispose();
    await e.close();
  });

  test("ignores providers that are not captured", async () => {
    const b = bridge("http://127.0.0.1:1");
    const refetch = vi.fn();
    await b.on.get("agent.turn_ended")!(turnEnded({ ...agent(), provider: "claude" }), ctx(paseoWith(refetch)));
    expect(refetch).not.toHaveBeenCalled();
    b.dispose();
  });
});

describe("agent.session_open", () => {
  const open = (overrides: Record<string, unknown> = {}) => ({
    agentId: "a1",
    workspaceId: null,
    provider: "omp/openai-codex/gpt-6",
    cwd: "/tmp",
    reason: "create",
    purpose: "interactive",
    title: null,
    labels: {},
    tools: [],
    env: {},
    mcpServers: {},
    ...overrides,
  });
  const hook = (b: ReturnType<typeof bridge>, request: unknown) => b.before.get("agent.session_open")!({ request }, ctx({}));

  test("adds the agentmemory MCP server for a captured provider and keeps other servers", async () => {
    const b = bridge("http://m:1");
    const other = { type: "http", url: "https://x" };
    const result = await hook(b, open({ reason: "resume", mcpServers: { other } }));
    expect(result.mcpServers).toEqual({
      other,
      agentmemory: { type: "stdio", command: "npx", args: ["-y", "@agentmemory/mcp"], env: { AGENTMEMORY_URL: "http://m:1" } },
    });
    b.dispose();
  });

  test("leaves claude and codex to their upstream plugins under the default providers", async () => {
    const b = bridge("http://m:1");
    for (const provider of ["claude", "claude/opus", "codex", "codex/gpt-5.5"]) {
      expect(await hook(b, open({ provider }))).toBeUndefined();
    }
    b.dispose();
  });

  test("skips history-only opens and never replaces an existing agentmemory entry", async () => {
    const b = bridge("http://m:1");
    expect(await hook(b, open({ purpose: "history" }))).toBeUndefined();
    expect(await hook(b, open({ mcpServers: { agentmemory: { type: "http", url: "https://mine" } } }))).toBeUndefined();
    b.dispose();
  });
});
