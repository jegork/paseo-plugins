import { mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DEFAULT_SERVERS } from "../shared/servers";
import { loadConfig, saveConfig, watchConfig } from "./config";

const embed = { name: "embed", model: "mlx-community/embeddinggemma-2-8bit", port: 11234, keepRunning: true };

function tempFile() {
  return join(mkdtempSync(join(tmpdir(), "mlx-config-")), "servers.json");
}

describe("loadConfig", () => {
  test("falls back to the default list when the file does not exist yet, without creating it", async () => {
    const path = tempFile();
    expect(await loadConfig(path)).toMatchObject({ status: "ready", servers: DEFAULT_SERVERS });
    expect(() => readFileSync(path)).toThrow();
  });

  test("reads the list and fills in keepRunning when a hand-written entry leaves it out", async () => {
    const path = tempFile();
    writeFileSync(path, JSON.stringify({ servers: [{ name: "embed", model: embed.model, port: 11234 }] }));
    expect(await loadConfig(path)).toMatchObject({ status: "ready", servers: [{ ...embed, keepRunning: false }] });
  });

  test("reports broken JSON and invalid entries instead of falling back to the defaults", async () => {
    const path = tempFile();
    writeFileSync(path, "{ servers: [");
    expect(await loadConfig(path)).toMatchObject({ status: "invalid" });
    writeFileSync(path, JSON.stringify({ servers: [embed, { ...embed, name: "embed2" }] }));
    const twoOnOnePort = await loadConfig(path);
    expect(twoOnOnePort).toMatchObject({ status: "invalid" });
    expect(twoOnOnePort.status === "invalid" && twoOnOnePort.error).toContain("port 11234");
  });

  test("gives the same revision for the same content and a new one when it changes", async () => {
    const path = tempFile();
    writeFileSync(path, JSON.stringify({ servers: [embed] }));
    const first = await loadConfig(path);
    expect((await loadConfig(path)).revision).toBe(first.revision);
    writeFileSync(path, JSON.stringify({ servers: [{ ...embed, keepRunning: false }] }));
    expect((await loadConfig(path)).revision).not.toBe(first.revision);
  });
});

describe("saveConfig", () => {
  test("writes a readable, diffable file and returns its new revision", async () => {
    const path = tempFile();
    const { revision } = await loadConfig(path);
    const saved = await saveConfig(path, [embed], revision);
    expect(saved).toMatchObject({ ok: true });
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify({ servers: [embed] }, null, 2)}\n`);
    expect(saved.revision).toBe((await loadConfig(path)).revision);
  });

  test("refuses a save based on an old revision, like an edit made before chezmoi apply changed the file", async () => {
    const path = tempFile();
    writeFileSync(path, JSON.stringify({ servers: [embed] }));
    const { revision } = await loadConfig(path);
    writeFileSync(path, JSON.stringify({ servers: [] }));
    const saved = await saveConfig(path, [embed, { ...embed, name: "other", port: 11299 }], revision);
    expect(saved).toMatchObject({ ok: false });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ servers: [] });
  });

  test("refuses an invalid list and leaves the file as it was", async () => {
    const path = tempFile();
    writeFileSync(path, JSON.stringify({ servers: [embed] }));
    const { revision } = await loadConfig(path);
    const saved = await saveConfig(path, [embed, embed], revision);
    expect(saved).toMatchObject({ ok: false });
    expect(saved.ok === false && saved.error).toContain("embed");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ servers: [embed] });
  });

  test("can replace a broken file, so a typo made by hand is fixable from the Models screen", async () => {
    const path = tempFile();
    writeFileSync(path, "not json");
    const { revision } = await loadConfig(path);
    expect(await saveConfig(path, [embed], revision)).toMatchObject({ ok: true });
  });
});

describe("watchConfig", () => {
  const until = async (check: () => boolean) => {
    // file events arrive late when the Mac is busy, as when the whole suite runs in parallel
    for (let i = 0; i < 250 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    return check();
  };

  test("notices a change written in place and one that replaces the file, as chezmoi apply does", async () => {
    const path = tempFile();
    writeFileSync(path, JSON.stringify({ servers: [] }));
    let changes = 0;
    const stop = watchConfig(path, () => changes++);
    try {
      writeFileSync(path, JSON.stringify({ servers: [embed] }));
      expect(await until(() => changes >= 1)).toBe(true);
      const before = changes;
      writeFileSync(`${path}.new`, JSON.stringify({ servers: [] }));
      renameSync(`${path}.new`, path);
      expect(await until(() => changes > before)).toBe(true);
    } finally {
      stop();
    }
  });

  test("ignores other files in the same folder, like the status file the plugin writes", async () => {
    const path = tempFile();
    let changes = 0;
    const stop = watchConfig(path, () => changes++);
    try {
      writeFileSync(join(path, "..", "paseo-servers.json"), "{}");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(changes).toBe(0);
    } finally {
      stop();
    }
  });
});
