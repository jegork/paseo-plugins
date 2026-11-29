import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parsePermissions, parseVersion, statusLabel, statusProblems, showStatusRow, type DriverStatus } from "./status";

const missingFixture = readFileSync(join(__dirname, "fixtures", "permissions-missing.json"), "utf8");

describe("parseVersion", () => {
  test.each([
    ["cua-driver 0.68.1\n", "0.68.1"],
    ["cua-driver 1.0.0-nightly.3", "1.0.0-nightly.3"],
    ["0.70.0", "0.70.0"],
  ])("%j is %s", (stdout, version) => {
    expect(parseVersion(stdout)).toBe(version);
  });

  test("output with no version is null", () => {
    expect(parseVersion("")).toBeNull();
    expect(parseVersion("error: unknown flag")).toBeNull();
  });
});

describe("parsePermissions", () => {
  test("the real output with nothing granted", () => {
    expect(parsePermissions(missingFixture)).toEqual({ accessibility: false, screenRecording: false });
  });

  test("both granted", () => {
    expect(parsePermissions('{"accessibility": true, "screen_recording": true, "daemon_running": true}')).toEqual({ accessibility: true, screenRecording: true });
  });

  test("a field the driver does not report is unknown, not granted", () => {
    expect(parsePermissions('{"accessibility": true}')).toEqual({ accessibility: true, screenRecording: null });
  });

  test("a log line before the JSON is skipped", () => {
    expect(parsePermissions('starting daemon…\n{"accessibility": false, "screen_recording": true}')).toEqual({ accessibility: false, screenRecording: true });
  });

  test("output that is not JSON is null", () => {
    expect(parsePermissions("")).toBeNull();
    expect(parsePermissions("permissions: not supported on linux")).toBeNull();
    expect(parsePermissions("[true, false]")).toBeNull();
  });
});

const ready: DriverStatus = { installed: true, version: "0.68.1", binary: "/x/cua-driver", permissions: { accessibility: true, screenRecording: true }, error: null };

describe("statusProblems", () => {
  test("nothing to fix when installed and granted", () => {
    expect(statusProblems(ready)).toEqual([]);
  });

  test("a missing driver is the only problem", () => {
    expect(statusProblems({ ...ready, installed: false, version: null, binary: null, permissions: null })).toEqual(["missing"]);
  });

  test("each missing permission is a problem", () => {
    expect(statusProblems({ ...ready, permissions: { accessibility: false, screenRecording: false } })).toEqual(["accessibility", "screen-recording"]);
    expect(statusProblems({ ...ready, permissions: { accessibility: true, screenRecording: false } })).toEqual(["screen-recording"]);
  });

  test("permissions that could not be read are a problem of their own", () => {
    expect(statusProblems({ ...ready, permissions: null })).toEqual(["permissions-unknown"]);
    expect(statusProblems({ ...ready, permissions: { accessibility: null, screenRecording: true } })).toEqual(["permissions-unknown"]);
  });
});

describe("showStatusRow", () => {
  test("hidden when no agent uses it and nothing needs fixing", () => {
    expect(showStatusRow(ready, 0)).toBe(false);
  });

  test("shown while any agent has it on", () => {
    expect(showStatusRow(ready, 1)).toBe(true);
  });

  test("shown for a missing permission even with no agent on", () => {
    expect(showStatusRow({ ...ready, permissions: { accessibility: false, screenRecording: true } }, 0)).toBe(true);
  });

  test("a driver that is not installed and not used stays hidden", () => {
    // nobody asked for computer use, so a missing optional tool is not something to fix
    expect(showStatusRow({ ...ready, installed: false, version: null, binary: null, permissions: null }, 0)).toBe(false);
  });
});

describe("statusLabel", () => {
  test("counts agents when all is well", () => {
    expect(statusLabel(ready, 1)).toEqual({ label: "Computer use: 1 agent", tone: "ok" });
    expect(statusLabel(ready, 3).label).toBe("Computer use: 3 agents");
  });

  test("a problem wins over the count", () => {
    expect(statusLabel({ ...ready, permissions: { accessibility: false, screenRecording: true } }, 2)).toEqual({ label: "Computer use: needs permissions", tone: "warn" });
    expect(statusLabel({ ...ready, installed: false, permissions: null }, 2)).toEqual({ label: "Computer use: cua-driver missing", tone: "bad" });
    expect(statusLabel({ ...ready, permissions: null }, 0).label).toBe("Computer use: permissions unknown");
  });
});
