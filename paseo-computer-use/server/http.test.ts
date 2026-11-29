import { afterEach, describe, expect, test } from "vitest";
import { ProxyServer } from "./http";

let server: ProxyServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(): Promise<ProxyServer> {
  server = new ProxyServer(async (agentId, message) =>
    message.id === undefined ? null : { jsonrpc: "2.0", id: message.id, result: { agentId, method: message.method } },
  );
  await server.start();
  return server;
}

function post(url: string, body: unknown) {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
}

describe("ProxyServer", () => {
  test("serves each agent on its own url and answers in JSON", async () => {
    const proxy = await start();
    const url = proxy.urlFor("agent-1");
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/agent-1\/[0-9a-f]{32}$/);
    const response = await post(url, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 1, result: { agentId: "agent-1", method: "ping" } });
  });

  test("the url stays the same for an agent across opens", async () => {
    const proxy = await start();
    expect(proxy.urlFor("a")).toBe(proxy.urlFor("a"));
    expect(proxy.urlFor("a")).not.toBe(proxy.urlFor("b"));
  });

  test("a wrong token, another agent's token or a forgotten agent is not found", async () => {
    const proxy = await start();
    const mine = proxy.urlFor("a");
    const theirs = proxy.urlFor("b");
    const token = theirs.split("/").at(-1);
    expect((await post(`${mine.slice(0, mine.lastIndexOf("/"))}/${"0".repeat(32)}`, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
    expect((await post(mine.replace(/[0-9a-f]{32}$/, token!), { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
    proxy.forget("a");
    expect((await post(mine, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
  });

  test("a notification is accepted with no body", async () => {
    const proxy = await start();
    const response = await post(proxy.urlFor("a"), { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  test("a batch gets the replies of its requests", async () => {
    const proxy = await start();
    const response = await post(proxy.urlFor("a"), [
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);
    expect(((await response.json()) as { id: number }[]).map((reply) => reply.id)).toEqual([1, 2]);
  });

  test("a body that is not JSON is a parse error", async () => {
    const proxy = await start();
    const response = await fetch(proxy.urlFor("a"), { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32700 } });
  });

  test("GET for a server stream is not offered", async () => {
    const proxy = await start();
    expect((await fetch(proxy.urlFor("a"))).status).toBe(405);
  });

  test("a handler that throws is an internal error, not a dropped connection", async () => {
    server = new ProxyServer(async () => {
      throw new Error("boom");
    });
    await server.start();
    const response = await post(server.urlFor("a"), { jsonrpc: "2.0", id: 9, method: "ping" });
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 9, error: { code: -32603, message: "boom" } });
  });
});
