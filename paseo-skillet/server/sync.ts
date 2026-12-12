import type { SyncStatus } from "../shared/contracts";
import { type Exec, ExecError, exec } from "./exec";

interface StatusJson {
  branch: string;
  ahead: number;
  uncaptured: unknown[];
  stale: { path: string }[];
  uncommitted: unknown[];
}

/** the skillet cli, which is only needed to carry changes into the dotfiles repo */
export class Dotfiles {
  constructor(
    private readonly home: string,
    private readonly run: Exec = exec,
  ) {}

  private skillet(args: string[], timeoutMs: number) {
    return this.run("skillet", ["-home", this.home, ...args], { cwd: this.home, timeoutMs });
  }

  async status(): Promise<SyncStatus> {
    let out: string;
    try {
      out = await this.skillet(["status", "--json"], 40_000);
    } catch (error) {
      if (error instanceof ExecError && error.notFound) return { state: "missing" };
      return { state: "unusable", reason: error instanceof Error ? error.message : String(error) };
    }
    try {
      const status = JSON.parse(out) as StatusJson;
      return { state: "ready", branch: status.branch, ahead: status.ahead, pending: status.uncaptured.length + status.uncommitted.length, newer: status.stale.map((s) => s.path) };
    } catch {
      return { state: "unusable", reason: "This skillet has no `status --json`; install a newer one" };
    }
  }

  async sync(push: boolean): Promise<string> {
    const out = await this.skillet(["sync", ...(push ? ["--push"] : [])], 3 * 60_000);
    return out.trim().split("\n").at(-1) || "Synced";
  }
}
