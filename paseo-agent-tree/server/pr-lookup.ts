import type { RpcOutput } from "@getpaseo/plugin";
import { execCommand, type PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  azurePrState,
  forgePrState,
  matchAgents,
  parsePrInput,
  parseRemote,
  repoKey,
  repoLabel,
  stripHeadsRef,
  type AgentCandidate,
  type AgentMatch,
  type PrState,
  type PrTarget,
  type Repo,
  type WorkspaceCandidate,
} from "../shared/pr";
import type { azurePrBadges, resolvePrAgents } from "../shared/pr-rpc";

export type ExecOutcome =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly missing: boolean; readonly stderr: string };

/** The one seam to gh, az, and git, so tests can stand in for the CLIs. */
export type Exec = (command: string, args: readonly string[]) => Promise<ExecOutcome>;

// a daemon launched from the GUI can start with a PATH that has neither Homebrew prefix
const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"];

export function cliPath(path: string | undefined): string {
  const entries = (path ?? "").split(":").filter((entry) => entry !== "");
  for (const extra of EXTRA_PATH) if (!entries.includes(extra)) entries.push(extra);
  return entries.join(":");
}

export const runCli: Exec = async (command, args) => {
  try {
    const { stdout } = await execCommand(command, [...args], {
      env: { ...process.env, PATH: cliPath(process.env.PATH) },
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, stdout };
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: unknown; message?: unknown };
    const stderr = typeof failure.stderr === "string" && failure.stderr.trim() !== "" ? failure.stderr : String(failure.message ?? "");
    return { ok: false, missing: failure.code === "ENOENT", stderr };
  }
};

export class LookupError extends Error {}

function firstLine(text: string): string {
  return text.trim().split("\n")[0]?.trim() ?? "";
}

/** Turns a failed gh or az call into the one thing the user has to do about it. */
export function describeCliFailure(command: "gh" | "az", outcome: { missing: boolean; stderr: string }): string {
  if (outcome.missing) {
    return command === "gh"
      ? "The GitHub CLI (gh) is not installed on the daemon machine, or not on its PATH."
      : "The Azure CLI (az) is not installed on the daemon machine, or not on its PATH.";
  }
  const stderr = outcome.stderr;
  if (command === "gh") {
    if (/gh auth login|not logged in|authentication required|HTTP 401/i.test(stderr)) {
      return "gh is not logged in on the daemon machine. Run `gh auth login`.";
    }
    if (/could not resolve to a (pullrequest|repository)|no pull requests? found|HTTP 404/i.test(stderr)) {
      return "GitHub has no such pull request, or this gh account cannot see it.";
    }
  } else {
    if (/'repos' is misspelled|not in the 'az' command group|azure-devops/i.test(stderr) && !/TF\d+/.test(stderr)) {
      return "The azure-devops extension is missing. Run `az extension add --name azure-devops`.";
    }
    if (/az login|az devops login|not logged in|TF400813|unauthorized|\b401\b/i.test(stderr)) {
      return "az is not logged in to Azure DevOps on the daemon machine. Run `az login`.";
    }
    if (/TF401180|could not be found|does not exist/i.test(stderr)) {
      return "Azure DevOps has no such pull request, or this az account cannot see it.";
    }
  }
  const detail = firstLine(stderr);
  return detail === "" ? `${command} failed.` : `${command} failed: ${detail}`;
}

export interface PullRequest {
  readonly forge: Repo["forge"];
  readonly repo: Repo;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: PrState;
  readonly branch: string;
  /** the base repo, plus the head repo when the PR comes from a fork */
  readonly repos: readonly Repo[];
}

function parseJson(command: string, stdout: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(stdout);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new LookupError(`${command} returned output that is not a JSON object.`);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

async function fetchGithub(target: PrTarget & { repo: Extract<Repo, { forge: "github" }> }, exec: Exec): Promise<PullRequest> {
  const outcome = await exec("gh", [
    "pr",
    "view",
    String(target.number),
    "--repo",
    `${target.repo.owner}/${target.repo.name}`,
    "--json",
    "headRefName,headRepositoryOwner,headRepository,isDraft,state,title,url",
  ]);
  if (!outcome.ok) throw new LookupError(describeCliFailure("gh", outcome));
  const pr = parseJson("gh", outcome.stdout);
  const branch = text(pr.headRefName);
  if (branch === null) throw new LookupError("gh did not report the PR's source branch.");
  const repos: Repo[] = [target.repo];
  const headOwner = text(field(pr.headRepositoryOwner, "login"));
  if (headOwner !== null) {
    const head: Repo = { forge: "github", owner: headOwner, name: text(field(pr.headRepository, "name")) ?? target.repo.name };
    if (repoKey(head) !== repoKey(target.repo)) repos.push(head);
  }
  return {
    forge: "github",
    repo: target.repo,
    number: target.number,
    title: text(pr.title) ?? "",
    url: text(pr.url) ?? `https://github.com/${target.repo.owner}/${target.repo.name}/pull/${target.number}`,
    state: forgePrState({ state: text(pr.state) ?? "open", isDraft: pr.isDraft === true }),
    branch,
    repos,
  };
}

function azureOrgUrl(org: string): string {
  return `https://dev.azure.com/${encodeURIComponent(org)}`;
}

async function fetchAzure(target: PrTarget & { repo: Extract<Repo, { forge: "azure" }> }, exec: Exec): Promise<PullRequest> {
  const outcome = await exec("az", [
    "repos",
    "pr",
    "show",
    "--id",
    String(target.number),
    "--org",
    azureOrgUrl(target.repo.org),
    "--detect",
    "false",
    "--output",
    "json",
  ]);
  if (!outcome.ok) throw new LookupError(describeCliFailure("az", outcome));
  const pr = parseJson("az", outcome.stdout);
  const source = text(pr.sourceRefName);
  if (source === null) throw new LookupError("az did not report the PR's source branch.");
  // PR ids are unique per organization, so the PR's own repository wins over the pasted URL's
  const repository = pr.repository;
  const repo: Repo = {
    forge: "azure",
    org: target.repo.org,
    project: text(field(field(repository, "project"), "name")) ?? target.repo.project,
    name: text(field(repository, "name")) ?? target.repo.name,
  };
  const path = [repo.project, "_git", repo.name].map(encodeURIComponent).join("/");
  return {
    forge: "azure",
    repo,
    number: target.number,
    title: text(pr.title) ?? "",
    url: `${azureOrgUrl(repo.org)}/${path}/pullrequest/${target.number}`,
    state: azurePrState({ status: text(pr.status) ?? "active", isDraft: pr.isDraft === true }),
    branch: stripHeadsRef(source),
    repos: [repo],
  };
}

export function fetchPullRequest(target: PrTarget, exec: Exec): Promise<PullRequest> {
  const { repo } = target;
  return repo.forge === "github" ? fetchGithub({ ...target, repo }, exec) : fetchAzure({ ...target, repo }, exec);
}

/** Remote URLs of the repo at `dir`, origin first; a missing directory has none. */
export async function remoteUrls(dir: string, exec: Exec): Promise<string[]> {
  const outcome = await exec("git", ["-C", dir, "remote", "-v"]);
  if (!outcome.ok) return [];
  const byName = new Map<string, string>();
  for (const line of outcome.stdout.split("\n")) {
    const [name, url] = line.trim().split(/\s+/);
    if (name && url && !byName.has(name)) byName.set(name, url);
  }
  const origin = byName.get("origin");
  return [...(origin === undefined ? [] : [origin]), ...[...byName].filter(([name]) => name !== "origin").map(([, url]) => url)];
}

const BRANCH_MOVE = /^checkout: moving from (\S+) to (\S+)$/gm;

/** Every branch a checkout has moved between; agents often switch branches inside one worktree. */
export async function branchesInReflog(dir: string, exec: Exec): Promise<string[]> {
  const outcome = await exec("git", ["-C", dir, "reflog", "show", "HEAD", "--format=%gs"]);
  if (!outcome.ok) return [];
  return [...new Set([...outcome.stdout.matchAll(BRANCH_MOVE)].flatMap((move) => [move[1]!, move[2]!]))];
}

export interface DirectoryAgent {
  readonly id: string;
  readonly title: string | null;
  readonly status: string;
  readonly updatedAt: string;
  readonly workspaceId: string | null;
  readonly archivedAt: string | null;
  readonly projectId: string;
  readonly projectName: string;
  readonly workspaceName: string | null;
  /** the branch Paseo persisted for the workspace, which survives archiving */
  readonly branch: string | null;
  readonly repoRoots: readonly string[];
}

export interface DirectoryWorkspace {
  readonly id: string;
  readonly name: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly directory: string;
  readonly branch: string | null;
  readonly remoteUrl: string | null;
}

/** Everything the lookup reads from Paseo, as plain data. */
export interface Directory {
  readonly projects: readonly { readonly projectId: string; readonly rootPath: string }[];
  /** active workspaces; anything else an agent points at is archived */
  readonly workspaces: readonly DirectoryWorkspace[];
  /** agents including archived ones */
  readonly agents: readonly DirectoryAgent[];
}

type Paseo = PluginHandlerContext["paseo"];

const PAGE_LIMIT = 200;
const MAX_PAGES = 25;

export async function loadDirectory(paseo: Paseo): Promise<Directory> {
  const agents: DirectoryAgent[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await paseo.agents.list({
      filter: { includeArchived: true },
      page: cursor === undefined ? { limit: PAGE_LIMIT } : { limit: PAGE_LIMIT, cursor },
    });
    for (const { agent, project } of result.entries) {
      const checkout = project.checkout;
      agents.push({
        id: agent.id,
        title: agent.title,
        status: agent.status,
        updatedAt: agent.updatedAt,
        workspaceId: agent.workspaceId ?? null,
        archivedAt: agent.archivedAt ?? null,
        projectId: project.projectKey,
        projectName: project.projectName,
        workspaceName: project.workspaceName ?? null,
        branch: checkout.isGit ? checkout.currentBranch : null,
        repoRoots: checkout.isGit
          ? [checkout.mainRepoRoot, checkout.worktreeRoot].filter((root): root is string => typeof root === "string")
          : [],
      });
    }
    if (!result.pageInfo.hasMore || result.pageInfo.nextCursor === null) break;
    cursor = result.pageInfo.nextCursor;
  }

  const workspaces: DirectoryWorkspace[] = [];
  let workspaceCursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await paseo.workspaces.list({
      page: workspaceCursor === undefined ? { limit: PAGE_LIMIT } : { limit: PAGE_LIMIT, cursor: workspaceCursor },
    });
    for (const workspace of result.entries) {
      workspaces.push({
        id: workspace.id,
        name: workspace.name,
        projectId: workspace.projectId,
        projectName: workspace.projectCustomName?.trim() || workspace.projectDisplayName,
        directory: workspace.workspaceDirectory,
        branch: workspace.gitRuntime?.currentBranch ?? null,
        remoteUrl: workspace.gitRuntime?.remoteUrl ?? null,
      });
    }
    if (!result.pageInfo.hasMore || result.pageInfo.nextCursor === null) break;
    workspaceCursor = result.pageInfo.nextCursor;
  }

  const registry = await paseo.projects.list();
  const projects = registry.projects.map((project) => ({
    projectId: project.projectId,
    rootPath: project.projectRootPath,
  }));
  return { projects, workspaces, agents };
}

async function currentRemote(directory: Directory, workspaceId: string | undefined, exec: Exec): Promise<string | null> {
  if (workspaceId === undefined) return null;
  const workspace = directory.workspaces.find((candidate) => candidate.id === workspaceId);
  if (workspace === undefined) return null;
  if (workspace.remoteUrl !== null) return workspace.remoteUrl;
  return (await remoteUrls(workspace.directory, exec))[0] ?? null;
}

/** Workspaces on `branch`, with the repo keys of their project's remotes. */
async function candidatesOnBranch(directory: Directory, branch: string, exec: Exec): Promise<WorkspaceCandidate[]> {
  interface Draft {
    name: string;
    projectId: string;
    projectName: string;
    branches: (string | null)[];
    pastBranches: string[];
    remotes: string[];
    roots: string[];
    archived: boolean;
  }
  const drafts = new Map<string, Draft>();
  for (const agent of directory.agents) {
    if (agent.workspaceId === null) continue;
    const draft = drafts.get(agent.workspaceId) ?? {
      name: agent.workspaceName ?? "",
      projectId: agent.projectId,
      projectName: agent.projectName,
      branches: [],
      pastBranches: [],
      remotes: [],
      roots: [],
      archived: true,
    };
    draft.branches.push(agent.branch);
    draft.roots.push(...agent.repoRoots);
    drafts.set(agent.workspaceId, draft);
  }
  for (const workspace of directory.workspaces) {
    const draft = drafts.get(workspace.id);
    if (draft === undefined) continue;
    draft.name = workspace.name;
    draft.projectName = workspace.projectName;
    draft.branches.push(workspace.branch);
    if (workspace.remoteUrl !== null) draft.remotes.push(workspace.remoteUrl);
    draft.roots.push(workspace.directory);
    draft.archived = false;
    // only a live checkout: an archived worktree is gone, and the main checkout's reflog is not about that workspace
    draft.pastBranches = await branchesInReflog(workspace.directory, exec);
  }

  const roots = new Map(directory.projects.map((project) => [project.projectId, project.rootPath] as const));
  const remotesByRoot = new Map<string, Promise<string[]>>();
  const remotesOf = (root: string) => {
    let pending = remotesByRoot.get(root);
    if (pending === undefined) {
      pending = remoteUrls(root, exec);
      remotesByRoot.set(root, pending);
    }
    return pending;
  };

  const candidates: WorkspaceCandidate[] = [];
  for (const [workspaceId, draft] of drafts) {
    if (!draft.branches.some((candidate) => candidate !== null && stripHeadsRef(candidate) === branch) && !draft.pastBranches.includes(branch)) continue;
    const projectRoot = roots.get(draft.projectId);
    // an archived worktree may be gone from disk, so the project root is asked first
    const searchRoots = [...new Set([...(projectRoot === undefined ? [] : [projectRoot]), ...draft.roots])];
    const remotes = [...draft.remotes];
    for (const root of searchRoots) {
      const found = await remotesOf(root);
      remotes.push(...found);
      if (found.length > 0) break;
    }
    const repoKeys = remotes.map(parseRemote).filter((repo): repo is Repo => repo !== null).map(repoKey);
    candidates.push({
      workspaceId,
      name: draft.name,
      projectName: draft.projectName,
      branches: draft.branches,
      pastBranches: draft.pastBranches,
      repoKeys,
      archived: draft.archived,
    });
  }
  return candidates;
}

const ACTIVITY_AGENTS = 30;
const ACTIVITY_ITEMS = 300;
const ACTIVITY_READS_AT_ONCE = 6;

export async function readAgentActivity(paseo: Paseo, agentId: string): Promise<string> {
  return JSON.stringify(await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: ACTIVITY_ITEMS }));
}

function mentionsBranch(branch: string): RegExp {
  const escaped = branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // origin/x and refs/heads/x count, and a sentence may end right after the name
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w/-]|\\.\\w)`);
}

/** An agent can work in a worktree Paseo never registered, so only what it did links it to the branch. */
async function agentsMentioning(
  directory: Directory,
  pr: PullRequest,
  exec: Exec,
  readActivity: (agentId: string) => Promise<string>,
): Promise<AgentMatch[]> {
  const keys = new Set(pr.repos.map(repoKey));
  const projectIds = new Set<string>();
  for (const project of directory.projects) {
    const found = (await remoteUrls(project.rootPath, exec)).map(parseRemote);
    if (found.some((repo) => repo !== null && keys.has(repoKey(repo)))) projectIds.add(project.projectId);
  }
  const recent = directory.agents
    .filter((agent) => agent.workspaceId !== null && projectIds.has(agent.projectId))
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, ACTIVITY_AGENTS);
  const pattern = mentionsBranch(pr.branch);
  const hits = new Set<string>();
  for (let start = 0; start < recent.length; start += ACTIVITY_READS_AT_ONCE) {
    await Promise.all(
      recent.slice(start, start + ACTIVITY_READS_AT_ONCE).map(async (agent) => {
        const activity = await readActivity(agent.id).catch(() => "");
        if (pattern.test(activity)) hits.add(agent.id);
      }),
    );
  }
  const live = new Map(directory.workspaces.map((workspace) => [workspace.id, workspace] as const));
  return recent
    .filter((agent) => hits.has(agent.id))
    .map((agent) => {
      const workspace = live.get(agent.workspaceId!);
      return {
        agentId: agent.id,
        title: agent.title,
        status: agent.status,
        updatedAt: agent.updatedAt,
        workspaceId: agent.workspaceId!,
        workspaceName: workspace?.name ?? agent.workspaceName ?? "",
        projectName: workspace?.projectName ?? agent.projectName,
        archived: agent.archivedAt !== null || workspace === undefined,
      };
    });
}

type ResolveOutput = RpcOutput<typeof resolvePrAgents>;

export async function resolvePr(
  input: { readonly text: string; readonly workspaceId?: string },
  deps: { readonly exec: Exec; readonly loadDirectory: () => Promise<Directory>; readonly readActivity: (agentId: string) => Promise<string> },
): Promise<ResolveOutput> {
  try {
    const shorthand = /^\s*[#!]\d+\s*$/.test(input.text);
    let directory = shorthand ? await deps.loadDirectory() : null;
    const remote = directory === null ? null : await currentRemote(directory, input.workspaceId, deps.exec);
    const parsed = parsePrInput(input.text, remote);
    if (!parsed.ok) return parsed;

    const pr = await fetchPullRequest(parsed.target, deps.exec);
    directory ??= await deps.loadDirectory();
    const workspaces = await candidatesOnBranch(directory, pr.branch, deps.exec);
    const agents: AgentCandidate[] = directory.agents.map((agent) => ({
      id: agent.id,
      title: agent.title,
      workspaceId: agent.workspaceId,
      status: agent.status,
      updatedAt: agent.updatedAt,
      archived: agent.archivedAt !== null,
    }));
    const onBranch = matchAgents({ branch: pr.branch, repos: pr.repos }, workspaces, agents);
    const matches = onBranch.length > 0 ? onBranch : await agentsMentioning(directory, pr, deps.exec, deps.readActivity);
    return {
      ok: true,
      pr: {
        forge: pr.forge,
        repo: repoLabel(pr.repo),
        number: pr.number,
        title: pr.title,
        url: pr.url,
        state: pr.state,
        branch: pr.branch,
      },
      matchedBy: onBranch.length > 0 ? "branch" : "activity",
      agents: matches,
    };
  } catch (error) {
    if (error instanceof LookupError) return { ok: false, error: error.message };
    throw error;
  }
}

type BadgeOutput = RpcOutput<typeof azurePrBadges>;
type Badge = BadgeOutput["badges"][string];

const BADGE_TTL_MS = 5 * 60_000;

interface ListedPr {
  readonly number: number;
  readonly branch: string;
  readonly state: PrState;
  readonly createdAt: string;
}

const OPEN_STATES = new Set<PrState>(["open", "draft"]);

/**
 * The user's Azure DevOps PRs per repository, cached because Paseo tracks no PR status for that forge.
 * A worktree counts every branch its reflog has been on, since agents switch branches inside one;
 * a checkout shared by several workspaces counts only its current branch.
 */
export function createAzureBadges(exec: Exec, now: () => number = Date.now) {
  const cache = new Map<string, { at: number; prs: Promise<ListedPr[]> }>();

  function repoPrs(repo: Extract<Repo, { forge: "azure" }>): Promise<ListedPr[]> {
    const key = repoKey(repo);
    const cached = cache.get(key);
    if (cached !== undefined && now() - cached.at < BADGE_TTL_MS) return cached.prs;
    const prs = (async () => {
      const outcome = await exec("az", [
        "repos", "pr", "list",
        "--org", azureOrgUrl(repo.org), "--project", repo.project, "--repository", repo.name,
        "--creator", "me", "--status", "all", "--top", "300",
        "--detect", "false", "--output", "json",
      ]);
      if (!outcome.ok) {
        console.error(JSON.stringify({ event: "azure_pr_badge_failed", repo: repoLabel(repo), reason: describeCliFailure("az", outcome) }));
        return [];
      }
      try {
        const list: unknown = JSON.parse(outcome.stdout);
        if (!Array.isArray(list)) return [];
        return list.flatMap((item): ListedPr[] => {
          const number = field(item, "pullRequestId");
          const source = text(field(item, "sourceRefName"));
          if (typeof number !== "number" || source === null) return [];
          return [{
            number,
            branch: stripHeadsRef(source),
            state: azurePrState({ status: text(field(item, "status")) ?? "active", isDraft: field(item, "isDraft") === true }),
            createdAt: text(field(item, "creationDate")) ?? "",
          }];
        });
      } catch {
        return [];
      }
    })();
    // failures are cached too, so a logged-out az is not retried on every refresh
    cache.set(key, { at: now(), prs });
    return prs;
  }

  return async function badges(input: {
    readonly workspaces: readonly { workspaceId: string; remoteUrl: string; branch: string; directory?: string; history?: boolean }[];
  }): Promise<BadgeOutput> {
    const result: Record<string, Badge> = {};
    for (const workspace of input.workspaces) {
      const repo = parseRemote(workspace.remoteUrl);
      if (repo === null || repo.forge !== "azure") continue;
      const current = stripHeadsRef(workspace.branch);
      const past = workspace.history === true && workspace.directory !== undefined ? await branchesInReflog(workspace.directory, exec) : [];
      const branches = new Set([current, ...past]);
      const mine = (await repoPrs(repo))
        .filter((pr) => branches.has(pr.branch))
        .sort((left, right) => Number(OPEN_STATES.has(right.state)) - Number(OPEN_STATES.has(left.state)) || right.createdAt.localeCompare(left.createdAt));
      const [first] = mine;
      if (first !== undefined) result[workspace.workspaceId] = { number: first.number, state: first.state, more: mine.length - 1 };
    }
    return { badges: result };
  };
}
