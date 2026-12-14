import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import type { NewerFile, SyncChoice, SyncStatus } from "../shared/contracts";
import { count } from "../shared/list";
import { type Exec, ExecError, exec } from "./exec";
import { isMissing } from "./fs";

interface StatusJson {
  branch: string;
  ahead: number;
  uncaptured: unknown[];
  stale: StaleJson[];
  uncommitted: unknown[];
}

/** `take` and `keep` are the commands that settle a file, each followed by its path */
interface StaleJson {
  path: string;
  conflict: boolean;
  take: string;
  keep: string;
}

interface Step {
  path: string;
  command: string;
}

const KNOWN = /^(rm|chezmoi (apply|add|forget|chattr)( \S+)?)$/;
const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);

/**
 * A folder command covers everything below it, so a file in the folder goes first and the folder then
 * finds both sides equal. Only adding below a path that is still a file in the dotfiles has to wait
 * until that file is forgotten.
 */
function inOrder(steps: Step[]): Step[] {
  const deepest = [...steps].sort((a, b) => b.path.split("/").length - a.path.split("/").length);
  const ordered = new Set<Step>();
  for (const step of deepest) {
    if (step.command === "chezmoi add") for (const other of deepest) if (other.command === "chezmoi forget" && inside(step.path, other.path)) ordered.add(other);
    ordered.add(step);
  }
  return [...ordered];
}

/** the skillet cli, which is only needed to carry changes into the dotfiles repo */
export class Dotfiles {
  constructor(
    private readonly home: string,
    private readonly run: Exec = exec,
  ) {}

  private skillet(args: string[], timeoutMs: number) {
    return this.run("skillet", ["-home", this.home, ...args], { cwd: this.home, timeoutMs, env: { HOME: this.home } });
  }

  private chezmoi(args: string[]) {
    return this.run("chezmoi", ["--no-tty", ...args], { cwd: this.home, timeoutMs: 60_000, env: { HOME: this.home } });
  }

  async status(): Promise<SyncStatus> {
    let out: string;
    try {
      out = await this.skillet(["status", "--json"], 40_000);
    } catch (error) {
      if (error instanceof ExecError && error.notFound) return { state: "missing" };
      return { state: "unusable", reason: error instanceof Error ? error.message : String(error) };
    }
    let ready: Extract<SyncStatus, { state: "ready" }>;
    let stale: StaleJson[];
    try {
      const status = JSON.parse(out) as StatusJson;
      ready = { state: "ready", branch: status.branch, ahead: status.ahead, pending: status.uncaptured.length + status.uncommitted.length, newer: [] };
      stale = status.stale;
    } catch {
      return { state: "unusable", reason: "This skillet has no `status --json`; install a newer one" };
    }
    if (stale.length === 0) return ready;
    try {
      return { ...ready, newer: await this.sides(stale) };
    } catch (error) {
      return { state: "unusable", reason: error instanceof Error ? error.message : String(error) };
    }
  }

  async sync(push: boolean): Promise<string> {
    const out = await this.skillet(["sync", ...(push ? ["--push"] : [])], 3 * 60_000);
    return out.trim().split("\n").at(-1) || "Synced";
  }

  /** settles every file that blocks a sync, each for the side that was chosen */
  async resolve(choices: SyncChoice[]): Promise<string> {
    const stale = await this.stale();
    const chosen = new Map(choices.map((choice) => [choice.path, choice]));
    const same = choices.length === stale.length && stale.every((file) => chosen.get(file.path)?.conflict === file.conflict);
    if (!same) throw new Error("These files changed since you looked. Check them and choose again");
    const steps = stale.map((file) => ({ path: file.path, command: chosen.get(file.path)!.use === "theirs" ? file.take : file.keep }));
    const unknown = steps.find((step) => !KNOWN.test(step.command));
    if (unknown !== undefined) throw new Error(`This plugin does not know the command "${unknown.command}". Update it, or resolve ${unknown.path} in a terminal`);
    for (const step of inOrder(steps)) await this.settle(step);

    const left = (await this.stale()).length;
    if (left > 0) return `${count(left, "file")} still ${left === 1 ? "differs" : "differ"} from your dotfiles`;
    const taken = choices.filter((choice) => choice.use === "theirs").length;
    const kept = choices.length - taken;
    if (kept === 0) return `Took ${count(taken, "file")} from your dotfiles`;
    return taken === 0 ? `Kept ${count(kept, "file")} of yours` : `Took ${count(taken, "file")} from your dotfiles and kept ${kept} of yours`;
  }

  private async sides(stale: StaleJson[]): Promise<NewerFile[]> {
    // without the exclude it also lists what an apply would delete
    const managed = new Set((await this.chezmoi(["managed", "--exclude=remove", "--path-style=relative"])).split("\n"));
    const here = (path: string) =>
      lstat(join(this.home, path)).then(
        () => true,
        (error: unknown) => {
          if (isMissing(error)) return false;
          throw error;
        },
      );
    return Promise.all(stale.map(async ({ path, conflict }) => ({ path, conflict, here: await here(path), there: managed.has(path) })));
  }

  private async stale(): Promise<StaleJson[]> {
    return (JSON.parse(await this.skillet(["status", "--json"], 40_000)) as StatusJson).stale;
  }

  private async settle({ path, command }: Step): Promise<void> {
    const target = join(this.home, path);
    if (command === "rm") return rm(target, { force: true });
    // both sides were shown and chosen, so chezmoi must not ask again
    await this.chezmoi(["--force", ...command.split(" ").slice(1), target]);
  }
}
