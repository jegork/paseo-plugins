import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, test } from "vitest";
import { createServerKeeper, probeHealth, spawnDetached, type Probe, type StartResult } from "./keeper";

function harness(options: { probe?: Probe; keepRunning?: boolean; start?: () => Promise<StartResult> } = {}) {
  let now = 0;
  let probe: Probe = options.probe ?? { kind: "down" };
  let keepRunning = options.keepRunning ?? true;
  const starts: number[] = [];
  const keeper = createServerKeeper({
    now: () => now,
    keepRunning: () => keepRunning,
    probe: async () => probe,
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
    setProbe: (next: Probe) => (probe = next),
    setKeepRunning: (value: boolean) => (keepRunning = value),
  };
}

const ours: Probe = { kind: "up", pid: 42, ours: true };

describe("createServerKeeper", () => {
  test("adopts a server started elsewhere, like a terminal, and never starts a second copy", async () => {
    const h = harness({ probe: { kind: "up", pid: 14468, ours: false } });
    expect(await h.keeper.check()).toMatchObject({ state: "running", adopted: true, pid: 14468 });
    await h.keeper.start();
    expect(h.starts).toEqual([]);
  });

  test("adopts a server that answers on the port even when its pid cannot be seen", async () => {
    const h = harness({ probe: { kind: "up", ours: false } });
    expect(await h.keeper.check()).toMatchObject({ state: "running", adopted: true });
    expect(h.starts).toEqual([]);
  });

  test("an mlx-serve still loading its model is starting, and is not started again", async () => {
    const h = harness({ probe: { kind: "loading", pid: 7, ours: false } });
    expect(await h.keeper.check()).toMatchObject({ state: "starting", adopted: true });
    h.advance(600_000);
    await h.keeper.check();
    expect(h.starts).toEqual([]);
  });

  test("a server it started is running and not adopted", async () => {
    const h = harness({ probe: ours });
    expect(await h.keeper.check()).toMatchObject({ state: "running", adopted: false, pid: 42 });
  });

  test("a port held by another program is failed with the reason and never started", async () => {
    const h = harness({ probe: { kind: "blocked", reason: "Port 11235 is used by python (pid 9), not mlx-serve." } });
    expect(await h.keeper.check()).toMatchObject({ state: "failed", reason: expect.stringMatching(/python/) });
    expect(await h.keeper.start()).toMatchObject({ state: "failed" });
    expect(h.starts).toEqual([]);
  });

  test("starts a keep-running server that does not answer, once, and reports starting until it answers", async () => {
    const h = harness();
    expect((await h.keeper.check()).state).toBe("starting");
    h.advance(30_000);
    expect((await h.keeper.check()).state).toBe("starting");
    expect(h.starts).toHaveLength(1);
    h.setProbe(ours);
    expect((await h.keeper.check()).state).toBe("running");
  });

  test("a server without keep running is stopped and left alone", async () => {
    const h = harness({ keepRunning: false });
    expect((await h.keeper.check()).state).toBe("stopped");
    expect(h.starts).toEqual([]);
  });

  test("concurrent checks start the server only once", async () => {
    const h = harness();
    await Promise.all([h.keeper.check(), h.keeper.check(), h.keeper.start()]);
    expect(h.starts).toHaveLength(1);
  });

  test("gives up on a start that never answers after 3 minutes, then retries only after the 5 minute cooldown", async () => {
    const h = harness();
    await h.keeper.check();
    h.advance(181_000);
    const failed = await h.keeper.check();
    expect(failed).toMatchObject({ state: "failed", reason: expect.stringMatching(/did not answer within 3 minutes/) });
    h.advance(60_000);
    expect((await h.keeper.check()).state).toBe("failed");
    expect(h.starts).toHaveLength(1);
    h.advance(300_000);
    expect((await h.keeper.check()).state).toBe("starting");
    expect(h.starts).toHaveLength(2);
  });

  test("still starting just under the timeout", async () => {
    const h = harness();
    await h.keeper.check();
    h.advance(179_999);
    expect((await h.keeper.check()).state).toBe("starting");
  });

  test("reports why the start failed and waits out the cooldown", async () => {
    let calls = 0;
    const h = harness({
      start: async () => {
        calls++;
        return { ok: false, reason: "mlx-serve is not on the Paseo daemon's PATH." };
      },
    });
    expect(await h.keeper.check()).toMatchObject({ state: "failed", reason: "mlx-serve is not on the Paseo daemon's PATH." });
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
    expect(await h.keeper.check()).toMatchObject({ state: "failed", reason: "spawn EACCES" });
  });

  test("a server that went away after running is started again at once", async () => {
    const h = harness({ probe: ours });
    await h.keeper.check();
    h.setProbe({ kind: "down" });
    expect((await h.keeper.check()).state).toBe("starting");
    expect(h.starts).toHaveLength(1);
  });

  test("a stopped keep-running server stays stopped until started by hand", async () => {
    const h = harness({ probe: ours });
    await h.keeper.check();
    h.keeper.hold();
    h.setProbe({ kind: "down" });
    expect((await h.keeper.check()).state).toBe("stopped");
    h.advance(600_000);
    expect((await h.keeper.check()).state).toBe("stopped");
    expect(h.starts).toEqual([]);
    expect((await h.keeper.start()).state).toBe("starting");
    expect(h.starts).toHaveLength(1);
  });

  test("start skips the cooldown but not a start in flight", async () => {
    const h = harness();
    await h.keeper.check();
    h.advance(181_000);
    await h.keeper.check();
    expect((await h.keeper.start()).state).toBe("starting");
    expect(h.starts).toHaveLength(2);
    await h.keeper.start();
    expect(h.starts).toHaveLength(2);
  });

  test("start on a stopped server without keep running starts it", async () => {
    const h = harness({ keepRunning: false });
    await h.keeper.check();
    expect((await h.keeper.start()).state).toBe("starting");
    expect(h.starts).toHaveLength(1);
  });

  test("tells listeners only when the status changes", async () => {
    const h = harness({ probe: ours });
    const seen: string[] = [];
    h.keeper.subscribe((status) => seen.push(status.state));
    await h.keeper.check();
    await h.keeper.check();
    h.setProbe({ kind: "down" });
    await h.keeper.check();
    expect(seen).toEqual(["running", "starting"]);
  });
});

describe("probeHealth", () => {
  test("counts any HTTP answer on /health as up and a closed port as down", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(503);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    expect(await probeHealth(port)).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await probeHealth(port)).toBe(false);
  });
});

describe("spawnDetached", () => {
  const logIn = () => `${mkdtempSync(`${tmpdir()}/mlx-`)}/start.log`;

  test("reports a command that is not on the PATH", async () => {
    expect(await spawnDetached("paseo-no-such-command", [], logIn())).toEqual({
      ok: false,
      reason: "paseo-no-such-command is not on the Paseo daemon's PATH.",
    });
  });

  test("starts a command in its own process group with its output appended to the log", async () => {
    const log = logIn();
    const result = await spawnDetached("/bin/sh", ["-c", "echo hello"], log);
    expect(result).toMatchObject({ ok: true, pid: expect.any(Number) });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readFileSync(log, "utf8")).toContain("hello");
  });
});
