import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { appNameFromCommand, Driver } from "./driver";

describe("appNameFromCommand", () => {
  test.each([
    ["/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder\n", "Finder"],
    ["/Applications/Visual Studio Code.app/Contents/MacOS/Electron", "Visual Studio Code"],
    ["/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app/Contents/MacOS/Simulator", "Simulator"],
    ["-zsh", "-zsh"],
    ["/usr/bin/python3", "python3"],
  ])("%j belongs to %s", (command, app) => {
    expect(appNameFromCommand(command)).toBe(app);
  });

  test("empty output is no app", () => {
    expect(appNameFromCommand("  \n")).toBeNull();
  });
});

describe("Driver", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cua-driver-"));
  });
  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  /** a stand-in cua-driver that prints a version and a permissions answer */
  function stub(name: string, permissions: string, versionExit = 0): string {
    const path = join(dir, name);
    writeFileSync(
      path,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "cua-driver 0.68.1"; exit ${versionExit}; fi\nif [ "$1" = "permissions" ]; then printf '%s' '${permissions}'; exit 0; fi\nexit 2\n`,
    );
    chmodSync(path, 0o755);
    return path;
  }

  test("no candidate that runs means not installed", async () => {
    const status = await new Driver([join(dir, "missing")]).status();
    expect(status).toEqual({ installed: false, version: null, binary: null, permissions: null, error: null });
  });

  test("a stale binary that exits non-zero is skipped for the next candidate", async () => {
    const broken = stub("broken", "{}", 1);
    const good = stub("good", '{"accessibility": true, "screen_recording": false}');
    const status = await new Driver([broken, good]).status();
    expect(status.binary).toBe(good);
    expect(status.version).toBe("0.68.1");
    expect(status.permissions).toEqual({ accessibility: true, screenRecording: false });
  });

  test("an unreadable permissions answer is reported as an error", async () => {
    const status = await new Driver([stub("garbled", "not json")]).status();
    expect(status.installed).toBe(true);
    expect(status.permissions).toBeNull();
    expect(status.error).not.toBeNull();
  });

  test("a status read is reused until forced", async () => {
    const path = stub("cached", '{"accessibility": false, "screen_recording": false}');
    const driver = new Driver([path]);
    expect((await driver.status()).permissions?.accessibility).toBe(false);
    stub("cached", '{"accessibility": true, "screen_recording": true}');
    expect((await driver.status()).permissions?.accessibility).toBe(false);
    expect((await driver.status(true)).permissions?.accessibility).toBe(true);
  });

  test("appNames resolves a live pid and leaves out a dead one", async () => {
    const names = await new Driver([]).appNames([process.pid, 999_999]);
    expect(Object.keys(names)).toEqual([String(process.pid)]);
  });
});
