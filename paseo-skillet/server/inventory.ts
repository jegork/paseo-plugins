import { join } from "node:path";
import { type Finding, runDoctor } from "./doctor";
import { type Lock, readLock } from "./lock";
import { findProjects } from "./projects";
import { scanSkills, type Skill } from "./skills";
import { CodexHome, Omp, type Report, SymlinkDir, type Tool, type ToolName } from "./tools";
import { type Cache, cachePath, evaluate, readCache, type UpstreamState } from "./upstream";

/** one folder of skills with the tools that read it: the home, or a project */
export interface Place {
  /** project root, null for the home */
  scope: string | null;
  skillsDir: string;
  lockFile: string;
  lock: Lock;
  skills: Skill[];
  tools: Tool[];
  reports: Map<ToolName, Report>;
}

export interface Inventory {
  home: string;
  readmeFile: string;
  global: Place;
  projects: Place[];
  cache: Cache;
  upstream: Map<string, UpstreamState>;
  findings: Finding[];
}

export function globalTools(home: string, skillsDir: string): Tool[] {
  return [
    new SymlinkDir("claude", join(home, ".claude", "skills"), skillsDir),
    new CodexHome(join(home, ".codex", "skills"), skillsDir),
    new Omp(join(home, ".omp", "agent", "config.yml")),
  ];
}

async function loadPlace(place: Pick<Place, "scope" | "skillsDir" | "lockFile" | "tools">): Promise<Place> {
  const lock = await readLock(place.lockFile);
  const skills = await scanSkills(place.skillsDir, lock, place.scope);
  const names = skills.map((s) => s.name);
  const reports = new Map<ToolName, Report>();
  for (const tool of place.tools) reports.set(tool.name, await tool.report(names));
  return { ...place, lock, skills, reports };
}

export interface Places {
  global: Place;
  projects: Place[];
  broken: { root: string; error: Error }[];
}

/** the skills of the home and of every given root that has some */
export async function loadPlaces(home: string, projectRoots: string[]): Promise<Places> {
  const skillsDir = join(home, ".agents", "skills");
  const global = await loadPlace({ scope: null, skillsDir, lockFile: join(home, ".agents", ".skill-lock.json"), tools: globalTools(home, skillsDir) });
  // one unreadable project must not hide every other skill
  const broken: Places["broken"] = [];
  const projects = await Promise.all(
    (await findProjects(home, projectRoots)).map(({ root, ...layout }) =>
      loadPlace({ ...layout, scope: root }).catch((error: Error) => {
        broken.push({ root, error });
        return null;
      }),
    ),
  );
  return { global, projects: projects.filter((p) => p !== null), broken };
}

/** reads local files only; the network check fills the cache separately */
export async function loadInventory(home: string, projectRoots: string[]): Promise<Inventory> {
  const { global, projects, broken } = await loadPlaces(home, projectRoots);
  const cache = await readCache(cachePath(home));
  const inventory = { home, readmeFile: join(global.skillsDir, "README.md"), global, projects, cache, upstream: evaluate(global.lock, cache) };
  const unreadable = broken.map(({ root, error }): Finding => ({ check: "project", severity: "error", skill: null, project: root, message: error.message }));
  return { ...inventory, findings: [...unreadable, ...(await runDoctor(inventory))] };
}

export const places = (inventory: Pick<Inventory, "global" | "projects">): Place[] => [inventory.global, ...inventory.projects];

export function findPlace(inventory: Inventory, scope: string | null): Place {
  const place = places(inventory).find((p) => p.scope === scope);
  if (place === undefined) throw new Error(`${scope} is not a project with skills`);
  return place;
}

export function findSkill(inventory: Inventory, scope: string | null, name: string): { place: Place; skill: Skill } {
  const place = findPlace(inventory, scope);
  const skill = place.skills.find((s) => s.name === name);
  if (skill === undefined) throw new Error(`no skill named ${name} in ${place.skillsDir}`);
  return { place, skill };
}
