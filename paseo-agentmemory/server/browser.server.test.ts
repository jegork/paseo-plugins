import { createServer, type IncomingMessage, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { remove, search, summaries } from "./browser.server";

type Seen = { method: string; url: string; auth: string | undefined; body: unknown };
type Route = (req: Seen) => { status: number; body?: unknown };

function listen(server: Server): Promise<number> {
  const { promise, resolve } = Promise.withResolvers<number>();
  server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  return promise;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : undefined;
}

let server: Server;
let url: string;
let route: Route;
let seen: Seen[];

beforeAll(async () => {
  vi.stubEnv("AGENTMEMORY_SECRET", "s3cret");
  server = createServer(async (req, res) => {
    const entry: Seen = { method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization, body: await readBody(req) };
    seen.push(entry);
    const { status, body } = route(entry);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  });
  url = `http://127.0.0.1:${await listen(server)}`;
});

afterEach(() => {
  seen = [];
});

afterAll(() => {
  vi.unstubAllEnvs();
  const { promise, resolve } = Promise.withResolvers<void>();
  server.close(() => resolve());
  return promise;
});

seen = [];

const engine: Route = ({ url: path }) => {
  if (path.startsWith("/agentmemory/memories")) {
    return { status: 200, body: { memories: [{ id: "mem_1", type: "decision", title: "Use pg", content: "Use Postgres", project: "api", updatedAt: "2026-11-02T00:00:00Z" }] } };
  }
  if (path.startsWith("/agentmemory/lessons")) {
    return { status: 200, body: { success: true, lessons: [{ id: "les_1", content: "Run migrations first", createdAt: "2026-11-03T00:00:00Z" }] } };
  }
  if (path.startsWith("/agentmemory/sessions")) return { status: 200, body: { sessions: [], facets: { projects: [{ value: "api", count: 3 }] } } };
  return { status: 404, body: { error: "not found" } };
};

describe("search", () => {
  test("sends the resolved secret as a bearer token on every call", async () => {
    route = engine;
    await search(url, { query: "", project: null });
    expect(seen).toHaveLength(3);
    expect(seen.every((s) => s.auth === "Bearer s3cret")).toBe(true);
  });

  test("lists latest memories and lessons newest first without a query", async () => {
    route = engine;
    const result = await search(url, { query: "  ", project: null });
    expect(result).toEqual({
      state: "ok",
      items: [
        expect.objectContaining({ id: "les_1", kind: "lesson", type: "lesson", project: null }),
        expect.objectContaining({ id: "mem_1", kind: "memory", type: "decision", project: "api" }),
      ],
      projects: ["api"],
    });
    expect(seen.map((s) => `${s.method} ${s.url}`).sort()).toEqual([
      "GET /agentmemory/lessons?limit=50",
      "GET /agentmemory/memories?latest=true&limit=50",
      "GET /agentmemory/sessions?limit=1&facets=true",
    ]);
  });

  test("a query goes to the engine's search, with the project on both lists and encoded", async () => {
    route = engine;
    await search(url, { query: "auth & tokens", project: "my app" });
    expect(seen.find((s) => s.url.startsWith("/agentmemory/memories"))?.url).toBe(
      "/agentmemory/memories?latest=true&limit=50&q=auth%20%26%20tokens&project=my%20app",
    );
    const lessons = seen.find((s) => s.url === "/agentmemory/lessons/search");
    expect(lessons).toMatchObject({ method: "POST", body: { query: "auth & tokens", limit: 50, project: "my app" } });
  });

  test("an engine with nothing stored is an empty ok, not an error", async () => {
    route = ({ url: path }) => ({ status: 200, body: path.includes("sessions") ? { sessions: [] } : path.includes("lessons") ? { lessons: [] } : { memories: [] } });
    await expect(search(url, { query: "", project: null })).resolves.toEqual({ state: "ok", items: [], projects: [] });
  });

  test("a 401 on any call is unauthorized", async () => {
    route = (req) => (req.url.includes("lessons") ? { status: 401, body: { error: "unauthorized" } } : engine(req));
    await expect(search(url, { query: "", project: null })).resolves.toEqual({ state: "unauthorized" });
  });

  test("another error status carries the engine's message", async () => {
    route = () => ({ status: 413, body: { error: "payload too large" } });
    await expect(search(url, { query: "", project: null })).resolves.toEqual({ state: "error", message: "The engine answered 413: payload too large" });
  });

  test("nothing listening is down", async () => {
    const closed = createServer();
    const port = await listen(closed);
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await expect(search(`http://127.0.0.1:${port}`, { query: "", project: null })).resolves.toEqual({ state: "down" });
  });
});

describe("summaries", () => {
  test("keeps only summarised sessions, newest summary first, filtered by project", async () => {
    route = () => ({
      status: 200,
      body: {
        sessions: [
          { id: "a", project: "api", summary: { title: "Old", createdAt: "2026-11-01T00:00:00Z" } },
          { id: "b", project: "api" },
          { id: "c", summary: { title: "New", narrative: "n", createdAt: "2026-11-05T00:00:00Z" } },
        ],
      },
    });
    const result = await summaries(url, { project: "api" });
    expect(seen[0]?.url).toBe("/agentmemory/sessions?limit=100&project=api");
    expect(result.state === "ok" && result.summaries.map((s) => [s.sessionId, s.title, s.project])).toEqual([
      ["c", "New", null],
      ["a", "Old", "api"],
    ]);
  });

  test("a 401 is unauthorized", async () => {
    route = () => ({ status: 401 });
    await expect(summaries(url, { project: null })).resolves.toEqual({ state: "unauthorized" });
  });
});

describe("remove", () => {
  test("a memory goes through governance delete with its id", async () => {
    route = () => ({ status: 200, body: { success: true, deleted: 1, total: 1, notFound: [] } });
    await expect(remove(url, { id: "mem_1", kind: "memory" })).resolves.toEqual({ state: "ok", deleted: true });
    expect(seen[0]).toMatchObject({ method: "DELETE", url: "/agentmemory/governance/memories", auth: "Bearer s3cret", body: { memoryIds: ["mem_1"] } });
  });

  test("a memory that is already gone reports deleted false", async () => {
    route = () => ({ status: 200, body: { success: true, deleted: 0, total: 1, notFound: ["mem_1"] } });
    await expect(remove(url, { id: "mem_1", kind: "memory" })).resolves.toEqual({ state: "ok", deleted: false });
  });

  test("a lesson goes through the lesson delete; a 404 there means it is already gone", async () => {
    route = () => ({ status: 200, body: { success: true } });
    await expect(remove(url, { id: "les_1", kind: "lesson" })).resolves.toEqual({ state: "ok", deleted: true });
    expect(seen[0]).toMatchObject({ method: "POST", url: "/agentmemory/lessons/delete", body: { lessonId: "les_1" } });
    route = () => ({ status: 404, body: { error: "lesson not found" } });
    await expect(remove(url, { id: "les_1", kind: "lesson" })).resolves.toEqual({ state: "ok", deleted: false });
  });

  test("a 404 on the memory delete is an error, not a silent miss", async () => {
    route = () => ({ status: 404, body: { error: "not found" } });
    await expect(remove(url, { id: "mem_1", kind: "memory" })).resolves.toEqual({ state: "error", message: "The engine answered 404: not found" });
  });

  test("a 401 is unauthorized", async () => {
    route = () => ({ status: 401 });
    await expect(remove(url, { id: "les_1", kind: "lesson" })).resolves.toEqual({ state: "unauthorized" });
  });
});
