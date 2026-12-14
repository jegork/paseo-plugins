import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import type { SyncChoice } from "../shared/contracts";
import { TestHome } from "./fixtures/home";
import { Dotfiles } from "./sync";

interface Stale {
  path: string;
  conflict: boolean;
  take: string;
  keep: string;
}
const file = (path: string, over: Partial<Stale> = {}): Stale => ({ path, conflict: false, take: "chezmoi apply", keep: "chezmoi add", ...over });
const pick = (path: string, use: SyncChoice["use"], conflict = false): SyncChoice => ({ path, use, conflict, here: true, there: true });

/** answers `skillet status` with each list in turn and records the rest */
function scripted(...lists: Stale[][]) {
  const calls: string[] = [];
  const dotfiles = new Dotfiles("/h", async (command, args) => {
    if (command === "skillet") return JSON.stringify({ branch: "main", ahead: 0, uncaptured: [], uncommitted: [], stale: lists.length > 1 ? lists.shift() : lists[0] });
    calls.push(`${command} ${args.filter((arg) => arg !== "--no-tty" && arg !== "--force").join(" ")}`);
    return "";
  });
  return { dotfiles, calls };
}

describe("resolving newer dotfiles", () => {
  test("runs the command skillet names for each choice", async () => {
    const { dotfiles, calls } = scripted([file("a"), file("b"), file("c d", { keep: "chezmoi chattr noprivate,noreadonly" })], []);
    expect(await dotfiles.resolve([pick("a", "theirs"), pick("b", "mine"), pick("c d", "mine")])).toBe("Took 1 file from your dotfiles and kept 2 of yours");
    expect(calls.sort()).toEqual(["chezmoi add /h/b", "chezmoi apply /h/a", "chezmoi chattr noprivate,noreadonly /h/c d"]);
  });

  test("changes nothing when the files are no longer what was chosen", async () => {
    const now = [file("a"), file("b", { conflict: true })];
    for (const choices of [
      [pick("a", "theirs")],
      [pick("a", "theirs"), pick("b", "theirs", false)],
      [pick("a", "theirs"), pick("gone", "theirs")],
      [pick("a", "theirs"), pick("a", "mine"), pick("b", "mine", true)],
    ] satisfies SyncChoice[][]) {
      const { dotfiles, calls } = scripted(now);
      await expect(dotfiles.resolve(choices)).rejects.toThrow("changed since you looked");
      expect(calls).toEqual([]);
    }
  });

  test("a folder does not undo the choice made for a file in it", async () => {
    for (const [outer, inner] of [["theirs", "mine"], ["mine", "theirs"]] as const) {
      const { dotfiles, calls } = scripted([file("s"), file("s/x", { conflict: true })], []);
      await dotfiles.resolve([pick("s", outer), pick("s/x", inner, true)]);
      expect(calls.map((call) => call.split(" ").at(-1))).toEqual(["/h/s/x", "/h/s"]);
    }
  });

  test("a file that became a folder is forgotten before its content is added", async () => {
    const { dotfiles, calls } = scripted([file("z", { keep: "chezmoi forget" }), file("z/x")], []);
    await dotfiles.resolve([pick("z", "mine"), pick("z/x", "mine")]);
    expect(calls).toEqual(["chezmoi forget /h/z", "chezmoi add /h/z/x"]);
  });

  test("refuses a command it does not know before running any", async () => {
    const { dotfiles, calls } = scripted([file("a"), file("b", { take: "chezmoi purge" })]);
    await expect(dotfiles.resolve([pick("a", "theirs"), pick("b", "theirs")])).rejects.toThrow("chezmoi purge");
    expect(calls).toEqual([]);
  });

  test("says when files still block the sync", async () => {
    const { dotfiles } = scripted([file("a")], [file("a")]);
    expect(await dotfiles.resolve([pick("a", "theirs")])).toContain("1 file still");
  });
});

const installed = (command: string) => {
  try {
    execFileSync(command, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(!installed("chezmoi") || !installed("skillet"))("with the real chezmoi and skillet", () => {
  const A = ".agents/skills/a/SKILL.md";
  const B = ".agents/skills/b/SKILL.md";

  function setup() {
    const h = new TestHome();
    const source = join(h.dir, ".local", "share", "chezmoi");
    const env = { PATH: process.env.PATH, HOME: h.dir, GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: source, env, encoding: "utf8" });
    const theirs = (rel: string) => join(source, rel.replace(".agents/skills", "dot_agents/exact_skills"));
    const put = (path: string, content: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    };
    const commit = () => {
      git("add", "-A");
      git("commit", "-qm", "c");
    };
    put(theirs(A), "a\n");
    put(theirs(B), "b\n");
    git("init", "-qb", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@example.com");
    commit();
    execFileSync("chezmoi", ["--no-tty", "apply", "--force"], { env });
    const home = (rel: string) => join(h.dir, rel);
    const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
    return { dotfiles: new Dotfiles(h.dir), put, commit, theirs, home, read };
  }

  async function newer(dotfiles: Dotfiles) {
    const status = await dotfiles.status();
    if (status.state !== "ready") throw new Error(JSON.stringify(status));
    return status.newer;
  }

  test("takes one side per file, after which a sync goes through", async () => {
    const { dotfiles, put, commit, theirs, home, read } = setup();
    put(theirs(A), "a from dotfiles\n");
    put(theirs(B), "b from dotfiles\n");
    put(home(B), "b from here\n");
    commit();
    await expect(dotfiles.sync(false)).rejects.toThrow();
    expect(await newer(dotfiles)).toEqual([
      { path: A, conflict: false, here: true, there: true },
      { path: B, conflict: true, here: true, there: true },
    ]);
    await dotfiles.resolve([pick(A, "theirs"), pick(B, "mine", true)]);
    expect([read(home(A)), read(theirs(A))]).toEqual(["a from dotfiles\n", "a from dotfiles\n"]);
    expect([read(home(B)), read(theirs(B))]).toEqual(["b from here\n", "b from here\n"]);
    expect(await newer(dotfiles)).toEqual([]);
    expect(await dotfiles.sync(false)).toBe("committed");
  });

  test("a file the dotfiles deleted goes away or comes back", async () => {
    for (const use of ["theirs", "mine"] as const) {
      const { dotfiles, commit, theirs, home, read } = setup();
      rmSync(dirname(theirs(B)), { recursive: true });
      commit();
      const files = await newer(dotfiles);
      expect(files).toMatchObject([{ here: true, there: false }]);
      await dotfiles.resolve(files.map((f) => ({ ...f, use })));
      expect(read(home(B))).toBe(use === "theirs" ? null : "b\n");
      expect(read(theirs(B))).toBe(use === "theirs" ? null : "b\n");
      expect(await newer(dotfiles)).toEqual([]);
    }
  });

  test("a skill the dotfiles added arrives or is dropped there", async () => {
    for (const use of ["theirs", "mine"] as const) {
      const { dotfiles, put, commit, theirs, home, read } = setup();
      const C = ".agents/skills/c/SKILL.md";
      put(theirs(C), "c\n");
      commit();
      const files = await newer(dotfiles);
      expect(files).toMatchObject([{ here: false, there: true }]);
      await dotfiles.resolve(files.map((f) => ({ ...f, use })));
      expect(read(home(C))).toBe(use === "theirs" ? "c\n" : null);
      expect(read(theirs(C))).toBe(use === "theirs" ? "c\n" : null);
      expect(await newer(dotfiles)).toEqual([]);
    }
  });
});
