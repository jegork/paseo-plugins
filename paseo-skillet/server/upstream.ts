import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { readText } from "./fs";
import type { Lock, LockEntry } from "./lock";
import { type Exec, exec } from "./exec";

const TTL_MS = 60 * 60 * 1000;
const CACHE_VERSION = 1;

export interface TreeEntry {
  path: string;
  type: string;
  sha: string;
}

/** one fetch of a repo: the tree id of every folder, and every folder with a SKILL.md */
interface Repo {
  fetchedAt: string;
  trees: Record<string, string>;
  skills: string[];
}

export interface Cache {
  version: number;
  repos: Record<string, Repo>;
}

export type UpstreamState = { state: "unknown" | "current" } | { state: "outdated"; upstream: string };

/** reads the recursive git tree of a repo's default branch; the root comes back as path "." */
export type FetchTree = (repo: string) => Promise<TreeEntry[]>;

export function parseTree(json: string): TreeEntry[] {
  const data = JSON.parse(json) as { sha: string; truncated: boolean; tree: TreeEntry[] };
  // a folder missing from a cut tree would look like an upstream deletion
  if (data.truncated) throw new Error("github tree truncated");
  return [{ path: ".", type: "tree", sha: data.sha }, ...data.tree];
}

/** asks api.github.com with the token of a signed-in gh, or anonymously, which is limited to 60 requests an hour */
export function githubTrees(run: Exec = exec): FetchTree {
  let token: Promise<string> | null = null;
  return async (repo) => {
    token ??= run("gh", ["auth", "token"], { timeoutMs: 5_000 }).then((out) => out.trim(), () => "");
    const auth = await token;
    // react native's types hide AbortSignal.timeout
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), 20_000);
    try {
      const response = await fetch(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`, {
        headers: { Accept: "application/vnd.github+json", ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        signal: late.signal,
      });
      if (!response.ok) throw new Error(`github api: ${response.status}`);
      return parseTree(await response.text());
    } finally {
      clearTimeout(timer);
    }
  };
}

export const cachePath = (home: string) => join(home, ".cache", "skillet", "upstream.json");

/** a missing, corrupt or older cache is an empty one: the check degrades to unknown, never to an error */
export async function readCache(path: string): Promise<Cache> {
  try {
    const cache = JSON.parse((await readText(path)) ?? "") as Cache;
    if (cache.version === CACHE_VERSION && typeof cache.repos === "object" && cache.repos !== null) return cache;
  } catch {
    // unreadable
  }
  return { version: CACHE_VERSION, repos: {} };
}

function installedAfter(entry: LockEntry, fetchedAt: string): boolean {
  const at = Date.parse(fetchedAt);
  return [entry.updatedAt, entry.installedAt].some((time) => time !== undefined && Date.parse(time) > at);
}

/** compares the lock with the cached trees */
export function evaluate(lock: Lock, cache: Cache): Map<string, UpstreamState> {
  const out = new Map<string, UpstreamState>();
  for (const [name, entry] of Object.entries(lock.skills)) {
    const repo = cache.repos[entry.source];
    // the lock names the SKILL.md file but hashes its folder
    const upstream = entry.skillPath === undefined ? undefined : repo?.trees[posix.dirname(entry.skillPath)];
    if (repo === undefined || upstream === undefined || entry.skillFolderHash?.length !== 40) out.set(name, { state: "unknown" });
    else if (upstream === entry.skillFolderHash) out.set(name, { state: "current" });
    else out.set(name, installedAfter(entry, repo.fetchedAt) ? { state: "unknown" } : { state: "outdated", upstream });
  }
  return out;
}

/**
 * Fetches every repo in the locks whose cache entry is older than an hour, or all of them when forced.
 * A repo that cannot be fetched keeps its last entry and is named in the result.
 */
export async function refreshUpstream(path: string, locks: Lock[], fetchTree: FetchTree, force: boolean, now = Date.now()): Promise<{ failed: string[] }> {
  const cache = await readCache(path);
  const stale = new Set<string>();
  for (const entry of locks.flatMap((lock) => Object.values(lock.skills))) {
    if (!/^\w[\w.-]*\/[\w.-]+$/.test(entry.source)) continue;
    const repo = cache.repos[entry.source];
    if (force || repo === undefined || now - Date.parse(repo.fetchedAt) >= TTL_MS || installedAfter(entry, repo.fetchedAt)) stale.add(entry.source);
  }
  const failed: string[] = [];
  await Promise.all(
    [...stale].map(async (source) => {
      try {
        const entries = await fetchTree(source);
        cache.repos[source] = {
          fetchedAt: new Date(now).toISOString(),
          trees: Object.fromEntries(entries.filter((e) => e.type === "tree").map((e) => [e.path, e.sha])),
          skills: entries.filter((e) => e.type === "blob" && posix.basename(e.path) === "SKILL.md").map((e) => posix.dirname(e.path)).sort(),
        };
      } catch {
        failed.push(source);
      }
    }),
  );
  if (stale.size > failed.length) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(cache, null, 2));
  }
  return { failed: failed.sort() };
}

export interface VendorSkill {
  source: string;
  name: string;
  installed: boolean;
}

/** what the repos you already install from ship; repos that were never fetched are left out */
export function vendorSkills(cache: Cache, locks: Lock[]): VendorSkill[] {
  const installed = new Map<string, Set<string>>();
  for (const [name, entry] of locks.flatMap((lock) => Object.entries(lock.skills))) {
    if (!entry.source.includes("/")) continue;
    if (!installed.has(entry.source)) installed.set(entry.source, new Set());
    installed.get(entry.source)!.add(name);
  }
  return [...installed.keys()].sort().flatMap((source) =>
    (cache.repos[source]?.skills ?? []).map((folder) => {
      // a SKILL.md at the top installs the whole repo under the repo's name
      const name = posix.basename(folder === "." ? source : folder);
      return { source, name, installed: installed.get(source)!.has(name) };
    }),
  );
}
