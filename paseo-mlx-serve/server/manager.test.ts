import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { afterEach, describe, expect, test } from "vitest";
import { probeServer } from "./manager";

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** A process whose command line reads `mlx-serve ... --port <port>`, like one started by hand in a terminal. */
async function fakeMlxServe(port: number, healthy: boolean): Promise<ChildProcess> {
  const script = healthy
    ? `require("http").createServer((q, s) => s.end("{}")).listen(${port}, "127.0.0.1")`
    : `require("net").createServer(() => {}).listen(${port}, "127.0.0.1")`;
  const child = spawn("/bin/bash", ["-c", `exec -a mlx-serve "${process.execPath}" -e '${script}' -- --serve --host 127.0.0.1 --port ${port}`], { stdio: "ignore" });
  children.push(child);
  for (let i = 0; i < 50; i++) {
    const res = await probeServer(port);
    if (res.kind !== "down") return child;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("the fake mlx-serve did not listen");
}

describe("probeServer", () => {
  test("adopts an mlx-serve someone else started on the port", async () => {
    const port = await freePort();
    const child = await fakeMlxServe(port, true);
    expect(await probeServer(port)).toEqual({ kind: "up", pid: child.pid, ours: false });
  });

  test("an mlx-serve that listens but does not answer /health yet is loading, not down", async () => {
    const port = await freePort();
    const child = await fakeMlxServe(port, false);
    expect(await probeServer(port)).toEqual({ kind: "loading", pid: child.pid, ours: false });
  });

  test("a port held by another program blocks the server with a plain reason", async () => {
    const port = await freePort();
    const other = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((resolve) => other.listen(port, "127.0.0.1", resolve));
    try {
      const res = await probeServer(port);
      expect(res).toMatchObject({ kind: "blocked", reason: expect.stringContaining(`Port ${port} is used by`) });
      expect(res.kind === "blocked" && res.reason).toContain(`pid ${process.pid}`);
    } finally {
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });

  test("nothing on the port is down", async () => {
    expect(await probeServer(await freePort())).toEqual({ kind: "down" });
  });

  test("an mlx-serve process on a port configured for splash reports blocked instead of adopting", async () => {
    const port = await freePort();
    const child = await fakeMlxServe(port, true);
    const res = await probeServer(port, "splash");
    expect(res).toMatchObject({ kind: "blocked", reason: expect.stringContaining("not splash") });
    expect(res.kind === "blocked" && res.reason).toContain(`pid ${child.pid}`);
  });
});
