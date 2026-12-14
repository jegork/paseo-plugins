import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { basename, join } from "node:path";
import type { AvailableSkill, JobResult, Overview, SearchHit, SkillAction, SkillRow } from "../shared/contracts";
import { installSkill, moveSkill, placeName, removeSkill, renameSkill } from "./changes";
import { readText } from "./fs";
import { listFiles } from "./hash";
import { findPlace, findSkill, type Inventory, loadInventory, loadPlaces, places } from "./inventory";
import { Jobs } from "./jobs";
import { type Lock, readLock } from "./lock";
import { projectOf } from "./projects";
import { regenerateIndex } from "./readme";
import { Registry } from "./registry";
import { availableSkills, usedSkills, type UsedSkill } from "./session";
import { splitFrontmatter } from "./skills";
import { Dotfiles } from "./sync";
import { CodexHome, toolLabel } from "./tools";
import { cachePath, type FetchTree, githubTrees, readCache, refreshUpstream, vendorSkills } from "./upstream";

type Paseo = PluginHandlerContext["paseo"];

/** enough for the longest chats; older skills than that are no longer in the agent's context anyway */
const TIMELINE_LIMIT = 2_000;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const locks = (inventory: Pick<Inventory, "global" | "projects">): Lock[] => places(inventory).map((p) => p.lock);

const projectRoots = async (paseo: Paseo) => (await paseo.projects.list()).projects.map((p) => p.projectRootPath);

export class Skillet {
  private readonly jobs = new Jobs();

  constructor(
    private readonly home: string,
    private readonly registry = new Registry(home),
    private readonly dotfiles = new Dotfiles(home),
    private readonly fetchTree: FetchTree = githubTrees(),
  ) {}

  private async inventory(paseo: Paseo): Promise<Inventory> {
    return loadInventory(this.home, await projectRoots(paseo));
  }

  async overview(paseo: Paseo): Promise<Overview> {
    const inventory = await this.inventory(paseo);
    const skills = places(inventory).flatMap((place) =>
      place.skills.map((skill): SkillRow => {
        const { name, scope, description, source, linkTarget, dir, modifiedAt, invocation } = skill;
        const switches = place.tools
          // there is nothing to decide: it reads the whole folder
          .filter((tool) => !(tool instanceof CodexHome))
          .map((tool) => {
            const report = place.reports.get(tool.name);
            return { tool: tool.name, on: report?.enabled.has(name) ?? false, locked: report?.locked.get(name) ?? null };
          });
        return { name, scope, description, source, linkTarget, dir, modifiedAt, invocation, outdated: scope === null && inventory.upstream.get(name)?.state === "outdated", switches };
      }),
    );
    const sources = new Set(Object.values(inventory.global.lock.skills).map((entry) => entry.source).filter((source) => source.includes("/")));
    const checked = [...sources].map((source) => inventory.cache.repos[source]?.fetchedAt ?? "").sort();
    return {
      skills,
      projects: inventory.projects.map(({ scope }) => ({ root: scope!, name: basename(scope!) })),
      findings: inventory.findings,
      checkedAt: checked[0] || null,
    };
  }

  async read(paseo: Paseo, scope: string | null, name: string): Promise<{ body: string; files: string[] }> {
    // an agent in a worktree reads that checkout's skills, which is not one of the projects
    const roots = scope === null ? [] : [...(await projectRoots(paseo)), ...(await paseo.workspaces.list()).entries.map((w) => w.workspaceDirectory ?? w.projectRootPath)];
    if (scope !== null && !roots.some((root) => root === scope || root.startsWith(`${scope}/`))) throw new Error(`${scope} is not open in Paseo`);
    const { global, projects } = await loadPlaces(this.home, scope === null ? [] : [scope]);
    const skill = [global, ...projects].find((p) => p.scope === scope)?.skills.find((s) => s.name === name);
    if (skill === undefined) throw new Error(`no skill named ${name}`);
    const source = await readText(join(skill.dir, "SKILL.md"));
    return { body: source === null ? "" : splitFrontmatter(source).body.trim(), files: (await listFiles(skill.dir)).sort() };
  }

  /** the home, and the project the agent works in */
  private async placesOf(cwd: string | undefined) {
    const root = cwd === undefined ? null : await projectOf(this.home, cwd);
    const { global, projects } = await loadPlaces(this.home, root === null ? [] : [root]);
    return [global, ...projects];
  }

  async used(paseo: Paseo, agentId: string): Promise<{ skills: UsedSkill[] }> {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: TIMELINE_LIMIT });
    const known = new Set((await this.placesOf(page.agent?.cwd)).flatMap((p) => p.skills.map((s) => s.name)));
    return { skills: usedSkills(page.entries, (name) => known.has(name)) };
  }

  async available(paseo: Paseo, agentId: string): Promise<{ skills: AvailableSkill[] }> {
    const ref = paseo.agents.ref(agentId);
    const [found, reported] = await Promise.all([
      ref.refresh(),
      // a closed or older session cannot answer, and the disk still can
      ref.commands().then((result) => result.commands, () => []),
    ]);
    if (found === null) throw new Error("This agent is gone");
    return { skills: availableSkills(found.agent.provider, await this.placesOf(found.agent.cwd), reported) };
  }

  async check(paseo: Paseo, force: boolean): Promise<{ failed: string[] }> {
    const { global, projects } = await loadPlaces(this.home, await projectRoots(paseo));
    return refreshUpstream(cachePath(this.home), locks({ global, projects }), this.fetchTree, force);
  }

  /** a query searches skills.sh; without one, the repos you already use show what else they have */
  async search(paseo: Paseo, query: string): Promise<{ hits: SearchHit[] }> {
    const { global, projects } = await loadPlaces(this.home, await projectRoots(paseo));
    if (query.trim() === "") {
      const cache = await readCache(cachePath(this.home));
      return { hits: vendorSkills(cache, locks({ global, projects })).map((skill) => ({ ...skill, installs: null, url: `https://github.com/${skill.source}` })) };
    }
    const hits = await this.registry.find(query);
    return { hits: hits.map((hit) => ({ ...hit, installed: global.lock.skills[hit.name]?.source === hit.source })) };
  }

  syncStatus() {
    return this.dotfiles.status();
  }

  run(paseo: Paseo, action: SkillAction): Promise<JobResult> {
    return this.jobs.start(describe(action), async () => this.perform(await this.inventory(paseo), action));
  }

  job(id: string): Promise<JobResult> {
    return this.jobs.wait(id);
  }

  private async perform(inventory: Inventory, action: SkillAction): Promise<string> {
    switch (action.type) {
      case "toggle": {
        const { place } = findSkill(inventory, action.scope, action.name);
        const tool = place.tools.find((t) => t.name === action.tool);
        if (tool === undefined) throw new Error(`${toolLabel(action.tool)} does not read ${place.skillsDir}`);
        await tool.set(action.name, action.on);
        return `${action.name} is ${action.on ? "on" : "off"} for ${toolLabel(action.tool)}`;
      }
      case "update":
        return this.update(inventory, action.name);
      case "install":
        await installSkill(inventory, this.registry, action.source, action.name);
        return `Installed ${action.name} and turned it on for Claude`;
      case "remove":
        await removeSkill(inventory, this.registry, action.scope, action.name);
        return `Removed ${action.name}`;
      case "rename": {
        const { rewrittenFiles, untouchedReferences } = await renameSkill(inventory, action.scope, action.name, action.to);
        const rest = untouchedReferences.length === 0 ? "" : `. Still mentioned as ${action.name} in ${untouchedReferences.join(", ")}`;
        const also = rewrittenFiles === 0 ? "" : `, with references in ${plural(rewrittenFiles, "file")}`;
        return `Renamed to ${action.to}${also}${rest}`;
      }
      case "move":
        await moveSkill(inventory, action.scope, action.name, action.to);
        return `Moved ${action.name} to ${placeName(findPlace(inventory, action.to).scope)}`;
      case "readme": {
        const { added, removed } = await regenerateIndex(inventory.readmeFile, inventory.global.skills);
        return `README rebuilt: ${added} added, ${removed} removed`;
      }
      case "sync":
        return this.dotfiles.sync(action.push);
      case "resolve":
        return this.dotfiles.resolve(action.choices);
    }
  }

  private async update(inventory: Inventory, name: string | null): Promise<string> {
    await this.registry.update(name);
    // the skills cli links every skill it updates for Claude, also the ones you switched off
    const claude = inventory.global.tools.find((tool) => tool.name === "claude")!;
    const wasOn = inventory.global.reports.get("claude")!.enabled;
    for (const skill of inventory.global.skills) if (!wasOn.has(skill.name) && (await claude.carries(skill.name))) await claude.set(skill.name, false);
    const before = inventory.global.lock.skills;
    const after = await readLock(inventory.global.lockFile);
    const changed = Object.keys(after.skills).filter((skill) => after.skills[skill]!.skillFolderHash !== before[skill]?.skillFolderHash);
    await refreshUpstream(cachePath(this.home), [after], this.fetchTree, false);
    if (name !== null) return changed.includes(name) ? `Updated ${name}` : `${name} was already up to date`;
    return changed.length === 0 ? "Everything was already up to date" : `Updated ${changed.length > 4 ? plural(changed.length, "skill") : changed.join(", ")}`;
  }
}

function describe(action: SkillAction): string {
  switch (action.type) {
    case "toggle":
      return `switching ${action.name}`;
    case "update":
      return action.name === null ? "updating every skill" : `updating ${action.name}`;
    case "readme":
      return "rebuilding the README";
    case "sync":
      return "syncing the dotfiles";
    case "resolve":
      return "resolving the dotfiles";
    case "install":
      return `installing ${action.name}`;
    case "remove":
      return `removing ${action.name}`;
    case "rename":
      return `renaming ${action.name}`;
    case "move":
      return `moving ${action.name}`;
  }
}
