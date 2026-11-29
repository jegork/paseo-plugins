import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { parsePermissions, parseVersion, type DriverStatus } from "../shared/status";

const run = promisify(execFile);

interface Exec {
  stdout: string;
  stderr: string;
  code: number;
}

async function exec(command: string, args: string[], timeoutMs: number): Promise<Exec> {
  try {
    const { stdout, stderr } = await run(command, args, { encoding: "utf8", timeout: timeoutMs, env: { ...process.env, NO_COLOR: "1" } });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as Error & { stdout?: string; stderr?: string; code?: number | string };
    return { stdout: failure.stdout ?? "", stderr: (failure.stderr ?? "").trim() || failure.message, code: typeof failure.code === "number" ? failure.code : -1 };
  }
}

/** where the installer puts the binary; the daemon's PATH often lacks ~/.local/bin */
export function binaryCandidates(home = homedir()): string[] {
  return ["cua-driver", join(home, ".local", "bin", "cua-driver"), "/Applications/CuaDriver.app/Contents/MacOS/cua-driver"];
}

/** the app a process belongs to: the .app bundle name, else the executable name */
export function appNameFromCommand(command: string): string | null {
  const trimmed = command.trim();
  if (trimmed.length === 0) return null;
  // a helper app nested in another bundle is its own app, so the innermost bundle wins
  const bundles = [...trimmed.matchAll(/([^/]+)\.app(?=\/|$)/g)];
  return bundles.at(-1)?.[1] ?? basename(trimmed);
}

const STATUS_TTL_MS = 30_000;

export class Driver {
  private binaryLookup: Promise<{ binary: string; version: string } | null> | null = null;
  private statusCache: { at: number; value: Promise<DriverStatus> } | null = null;

  constructor(private readonly candidates = binaryCandidates()) {}

  /** the first candidate that runs, probed once per plugin start */
  private probe(): Promise<{ binary: string; version: string } | null> {
    this.binaryLookup ??= (async () => {
      for (const candidate of this.candidates) {
        const out = await exec(candidate, ["--version"], 5_000);
        const version = parseVersion(out.stdout);
        if (out.code === 0 && version !== null) return { binary: candidate, version };
      }
      return null;
    })();
    return this.binaryLookup;
  }

  async binary(): Promise<string | null> {
    return (await this.probe())?.binary ?? null;
  }

  /** `permissions status` starts the driver daemon briefly, so a fresh read is reused for 30 s */
  status(force = false): Promise<DriverStatus> {
    if (force) this.binaryLookup = null;
    if (!force && this.statusCache !== null && Date.now() - this.statusCache.at < STATUS_TTL_MS) return this.statusCache.value;
    const value = this.readStatus();
    this.statusCache = { at: Date.now(), value };
    return value;
  }

  private async readStatus(): Promise<DriverStatus> {
    const found = await this.probe();
    if (found === null) return { installed: false, version: null, binary: null, permissions: null, error: null };
    const out = await exec(found.binary, ["permissions", "status", "--json"], 20_000);
    const permissions = parsePermissions(out.stdout);
    return {
      installed: true,
      version: found.version,
      binary: found.binary,
      permissions,
      error: permissions === null ? out.stderr || "cua-driver permissions status gave no readable answer" : null,
    };
  }

  /** app names for pids, for approval and timeline text; a pid that is gone is left out */
  async appNames(pids: number[]): Promise<Record<number, string>> {
    const names: Record<number, string> = {};
    await Promise.all(
      [...new Set(pids)].map(async (pid) => {
        const out = await exec("ps", ["-p", String(pid), "-o", "comm="], 3_000);
        const name = out.code === 0 ? appNameFromCommand(out.stdout) : null;
        if (name !== null) names[pid] = name;
      }),
    );
    return names;
  }
}
