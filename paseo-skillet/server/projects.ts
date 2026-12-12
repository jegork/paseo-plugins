import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { CodexHome, NativeDir, SymlinkDir, type Tool } from "./tools";

export interface ProjectLayout {
  root: string;
  skillsDir: string;
  lockFile: string;
  tools: Tool[];
}

const isDir = (path: string) => stat(path).then((s) => s.isDirectory(), () => false);

/** .agents/skills holds the skills when it exists, with links for the tools; otherwise .claude/skills does */
async function layout(root: string): Promise<ProjectLayout | null> {
  const [agents, claude, codex] = [".agents", ".claude", ".codex"].map((dir) => join(root, dir, "skills")) as [string, string, string];
  const shared = await isDir(agents);
  if (!shared && !(await isDir(claude)) && !(await isDir(codex))) return null;
  return {
    root,
    skillsDir: shared ? agents : claude,
    lockFile: join(root, "skills-lock.json"),
    tools: shared ? [new SymlinkDir("claude", claude, agents), new CodexHome(codex, agents)] : [new NativeDir("claude", claude), new SymlinkDir("codex", codex, claude)],
  };
}

/** the roots that hold skills, once each and sorted; the home folder is never a project */
export async function findProjects(home: string, roots: string[]): Promise<ProjectLayout[]> {
  const unique = [...new Set(roots.map((root) => resolve(root)))].filter((root) => root !== resolve(home)).sort();
  return (await Promise.all(unique.map(layout))).filter((p) => p !== null);
}

/** the closest folder at or above cwd that holds skills, which is what an agent started there reads */
export async function projectOf(home: string, cwd: string): Promise<string | null> {
  for (let dir = resolve(cwd); dir !== resolve(home) && dir !== dirname(dir); dir = dirname(dir)) if ((await layout(dir)) !== null) return dir;
  return null;
}
