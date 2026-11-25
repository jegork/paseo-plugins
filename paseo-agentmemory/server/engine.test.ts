import { describe, expect, test } from "vitest";
import { createEngineKeeper, probeEngine, spawnDetached, type StartResult } from "./engine";

const LOCAL = "http://localhost:3111";

function harness(options: { url?: string; reachable?: boolean; start?: () => Promise<StartResult> } = {}) {
  let now = 0;
  let reachable = options.reachable ?? false;
  const starts: number[] = [];
  const keeper = createEngineKeeper({
    url: options.url ?? LOCAL,
    now: () => now,
    probe: async () => reachable,
    start:
      options.start ??
      (async () => {
        starts.push(now);
        return { ok: true };
      }),
  });
  return {
    keeper,
    starts,
    advance: (ms: number) => (now += ms),
    setReachable: (value: boolean) => (reachable = value),
  };
}

describe("createEngineKeeper", () => {
  test("leaves a running engine alone", async () => {
    const h = harness({ reachable: true });
    expect((await h.keeper.check()).state).toBe("up");
    expect(h.starts).toEqual([]);
  });

  test("starts a local engine that does not answer, once, and reports starting until it answers", async () => {
    const h = harness();
    expect((await h.keeper.check()).state).toBe("starting");
    h.advance(30_000);
    expect((await h.keeper.check()).state).toBe("starting");
    expect(h.starts).toHaveLength(1);
    h.setReachable(true);
    expect((await h.keeper.check()).state).toBe("up");
  });

  test("concurrent checks start the engine only once", async () => {
    const h = harness();
    await Promise.all([h.keeper.check(), h.keeper.check(), h.keeper.check()]);
    expect(h.starts).toHaveLength(1);
  });

  test("gives up on a start that never answers, then retries only after the cooldown", async () => {
    const h = harness();
    await h.keeper.check();
    h.advance(181_000);
    const down = await h.keeper.check();
    expect(down.state).toBe("down");
    expect(down.reason).toMatch(/did not answer/);
    h.advance(60_000);
    expect((await h.keeper.check()).state).toBe("down");
    expect(h.starts).toHaveLength(1);
    h.advance(300_000);
    expect((await h.keeper.check()).state).toBe("starting");
    expect(h.starts).toHaveLength(2);
  });

  test("reports why the start command failed and waits out the cooldown", async () => {
    let calls = 0;
    const h = harness({
      start: async () => {
        calls++;
        return { ok: false, reason: "agentmemory is not on the daemon's PATH" };
      },
    });
    const first = await h.keeper.check();
    expect(first).toMatchObject({ state: "down", reason: "agentmemory is not on the daemon's PATH" });
    h.advance(60_000);
    await h.keeper.check();
    expect(calls).toBe(1);
  });

  test("a start that throws is reported, not raised", async () => {
    const h = harness({
      start: async () => {
        throw new Error("spawn EACCES");
      },
    });
    expect(await h.keeper.check()).toMatchObject({ state: "down", reason: "spawn EACCES" });
  });

  test("an engine that went away after being up is started again at once", async () => {
    const h = harness({ reachable: true });
    await h.keeper.check();
    h.setReachable(false);
    h.advance(60_000);
    expect((await h.keeper.check()).state).toBe("starting");
    expect(h.starts).toHaveLength(1);
  });

  test("never starts a remote engine", async () => {
    const h = harness({ url: "http://10.0.0.2:3111" });
    expect(await h.keeper.check()).toMatchObject({ state: "down", reason: expect.stringMatching(/remote/) });
    expect(h.starts).toEqual([]);
    expect((await h.keeper.startNow()).state).toBe("down");
    expect(h.starts).toEqual([]);
  });

  test("startNow skips the cooldown but not a start in flight", async () => {
    const h = harness();
    await h.keeper.check();
    h.advance(181_000);
    await h.keeper.check();
    expect((await h.keeper.startNow()).state).toBe("starting");
    expect(h.starts).toHaveLength(2);
    await h.keeper.startNow();
    expect(h.starts).toHaveLength(2);
  });

  test("tells listeners only when the status changes", async () => {
    const h = harness({ reachable: true });
    const seen: string[] = [];
    h.keeper.subscribe((status) => seen.push(status.state));
    await h.keeper.check();
    await h.keeper.check();
    h.setReachable(false);
    await h.keeper.check();
    expect(seen).toEqual(["up", "starting"]);
  });
});

describe("probeEngine", () => {
  test("counts any HTTP answer as up, a 401 included, and a closed port as down", async () => {
    const { createServer } = await import("node:http");
    const server = createServer((_req, res) => {
      res.writeHead(401);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    expect(await probeEngine(`http://127.0.0.1:${port}`)).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await probeEngine(`http://127.0.0.1:${port}`)).toBe(false);
  });
});

describe("spawnDetached", () => {
  test("reports a command that is not on the PATH", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const log = `${mkdtempSync(`${tmpdir()}/engine-`)}/start.log`;
    expect(await spawnDetached("paseo-no-such-command", [], log)).toEqual({
      ok: false,
      reason: "paseo-no-such-command is not on the Paseo daemon's PATH.",
    });
  });

  test("starts a command with its output appended to the log", async () => {
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const log = `${mkdtempSync(`${tmpdir()}/engine-`)}/start.log`;
    expect(await spawnDetached("/bin/sh", ["-c", "echo hello"], log)).toEqual({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readFileSync(log, "utf8")).toContain("hello");
  });
});
