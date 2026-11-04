export type Repo =
  | { readonly forge: "github"; readonly owner: string; readonly name: string }
  | { readonly forge: "azure"; readonly org: string; readonly project: string; readonly name: string };

export interface PrTarget {
  readonly repo: Repo;
  readonly number: number;
}

export type ParsedPrInput =
  | { readonly ok: true; readonly target: PrTarget }
  | { readonly ok: false; readonly error: string };

export type PrState = "open" | "draft" | "merged" | "closed";

/** Case-insensitive identity, since both forges treat owner, project, and repo names that way. */
export function repoKey(repo: Repo): string {
  const parts =
    repo.forge === "github"
      ? ["github.com", repo.owner, repo.name]
      : ["dev.azure.com", repo.org, repo.project, repo.name];
  return parts.join("/").toLowerCase();
}

export function repoLabel(repo: Repo): string {
  return repo.forge === "github" ? `${repo.owner}/${repo.name}` : `${repo.org}/${repo.project}/${repo.name}`;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Scheme, host, and path segments of a URL. A regex rather than `URL`, whose React Native
 * implementation accepts anything and only knows the host of http(s) URLs.
 */
function splitUrl(text: string): { protocol: string; host: string; segments: string[] } | null {
  const match = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/?#\s]*@)?([^/:?#\s]+)(?::\d+)?([^?#\s]*)(?:[?#]\S*)?$/i.exec(text);
  if (match === null) return null;
  return {
    protocol: match[1]!.toLowerCase(),
    host: match[2]!.toLowerCase(),
    segments: match[3]!.split("/").filter((segment) => segment !== ""),
  };
}

function stripGit(name: string): string {
  return name.replace(/\.git$/i, "");
}

function githubRepo(owner: string | undefined, name: string | undefined): Repo | null {
  if (!owner || !name) return null;
  const repo = stripGit(name);
  return repo === "" ? null : { forge: "github", owner, name: repo };
}

function azureRepo(
  org: string | undefined,
  project: string | undefined,
  name: string | undefined,
): Repo | null {
  if (!org || !project || !name) return null;
  const repo = stripGit(decode(name));
  return repo === "" ? null : { forge: "azure", org: decode(org), project: decode(project), name: repo };
}

/** The `<org>.visualstudio.com` host, or null for any other host. */
function visualStudioOrg(host: string): string | null {
  const match = /^([^.]+)\.visualstudio\.com$/.exec(host);
  return match === null || match[1] === "vs-ssh" ? null : match[1]!;
}

/** Path segments after an Azure DevOps host: `[DefaultCollection/]project/_git/repo/...`. */
function azureFromPath(org: string, segments: readonly string[]): { repo: Repo; rest: string[] } | null {
  const git = segments.indexOf("_git");
  if (git < 1) return null;
  const project = segments[git - 1];
  const repo = azureRepo(org, project, segments[git + 1]);
  return repo === null ? null : { repo, rest: segments.slice(git + 2) };
}

/**
 * Normalizes a git remote to the repo it points at. Hosts other than github.com and Azure
 * DevOps return null, so an enterprise mirror never matches by accident.
 */
export function parseRemote(remote: string): Repo | null {
  const url = remote.trim();

  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(url);
  if (scp !== null) {
    const host = scp[1]!.toLowerCase();
    const segments = scp[2]!.split("/").filter((segment) => segment !== "");
    if (host === "github.com" && segments.length === 2) return githubRepo(segments[0], segments[1]);
    if ((host === "ssh.dev.azure.com" || host === "vs-ssh.visualstudio.com") && segments[0] === "v3") {
      return segments.length === 4 ? azureRepo(segments[1], segments[2], segments[3]) : null;
    }
    return null;
  }

  const parsed = splitUrl(url);
  if (parsed === null || !["https", "http", "ssh", "git"].includes(parsed.protocol)) return null;
  const { host, segments } = parsed;

  if (host === "github.com" || host === "www.github.com") {
    return segments.length === 2 ? githubRepo(segments[0], segments[1]) : null;
  }
  if ((host === "ssh.dev.azure.com" || host === "vs-ssh.visualstudio.com") && segments[0] === "v3") {
    return segments.length === 4 ? azureRepo(segments[1], segments[2], segments[3]) : null;
  }
  if (host === "dev.azure.com") {
    const found = segments.length > 0 ? azureFromPath(segments[0]!, segments.slice(1)) : null;
    return found !== null && found.rest.length === 0 ? found.repo : null;
  }
  const org = visualStudioOrg(host);
  if (org !== null) {
    const found = azureFromPath(org, segments);
    return found !== null && found.rest.length === 0 ? found.repo : null;
  }
  return null;
}

function positiveInt(text: string | undefined): number | null {
  if (text === undefined || !/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value > 0 && Number.isSafeInteger(value) ? value : null;
}

const UNSUPPORTED =
  "Paste a github.com or dev.azure.com pull request URL, or #123 / !123 from a workspace.";

/**
 * Reads a pasted PR reference. `#123` and `!123` resolve against `currentRemote`, the git
 * remote of the workspace the command ran from; there is no repo to guess without one.
 */
export function parsePrInput(text: string, currentRemote: string | null): ParsedPrInput {
  const input = text.trim();
  if (input === "") return { ok: false, error: UNSUPPORTED };

  const shorthand = /^[#!](\d+)$/.exec(input);
  if (shorthand !== null) {
    const number = positiveInt(shorthand[1]);
    if (number === null) return { ok: false, error: `${input} is not a pull request number.` };
    if (currentRemote === null) {
      return {
        ok: false,
        error: `${input} needs a repo. Run this from a workspace, or paste the full PR URL.`,
      };
    }
    const repo = parseRemote(currentRemote);
    if (repo === null) {
      return {
        ok: false,
        error: `This workspace's remote is not on github.com or Azure DevOps, so ${input} cannot be resolved.`,
      };
    }
    return { ok: true, target: { repo, number } };
  }

  const url = splitUrl(input);
  if (url === null || (url.protocol !== "https" && url.protocol !== "http")) return { ok: false, error: UNSUPPORTED };
  const { host, segments } = url;

  if (host === "github.com" || host === "www.github.com") {
    const repo = githubRepo(segments[0], segments[1]);
    const number = segments[2] === "pull" ? positiveInt(segments[3]) : null;
    if (repo === null || number === null) {
      return { ok: false, error: "That github.com URL is not a pull request." };
    }
    return { ok: true, target: { repo, number } };
  }

  const org = host === "dev.azure.com" ? (segments[0] ?? null) : visualStudioOrg(host);
  if (org !== null) {
    const found = azureFromPath(org, host === "dev.azure.com" ? segments.slice(1) : segments);
    const number =
      found !== null && found.rest[0]?.toLowerCase() === "pullrequest" ? positiveInt(found.rest[1]) : null;
    if (found === null || number === null) {
      return { ok: false, error: "That Azure DevOps URL is not a pull request." };
    }
    return { ok: true, target: { repo: found.repo, number } };
  }

  return { ok: false, error: `${host} is not supported. ${UNSUPPORTED}` };
}

export function stripHeadsRef(ref: string): string {
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

/** GitHub-style state from the forge, also what Paseo reports for GitLab, Gitea, and Forgejo. */
export function forgePrState(input: {
  readonly state: string;
  readonly isMerged?: boolean;
  readonly isDraft?: boolean;
}): PrState {
  const state = input.state.toLowerCase();
  if (input.isMerged === true || state === "merged") return "merged";
  if (state === "closed") return "closed";
  return input.isDraft === true ? "draft" : "open";
}

export function azurePrState(input: { readonly status: string; readonly isDraft?: boolean }): PrState {
  const status = input.status.toLowerCase();
  if (status === "completed") return "merged";
  if (status === "abandoned") return "closed";
  return input.isDraft === true ? "draft" : "open";
}

export function prBadgeLabel(forge: string, number: number, state: PrState): string {
  const prefix = forge === "azure" || forge === "gitlab" ? "!" : "#";
  return `${prefix}${number} ${state}`;
}

export interface PrSource {
  readonly branch: string;
  /** the base repo and, for a fork, the head repo; a workspace on either can own the branch */
  readonly repos: readonly Repo[];
}

export interface WorkspaceCandidate {
  readonly workspaceId: string;
  readonly name: string;
  readonly projectName: string;
  /** the branch Paseo recorded for the workspace plus the live one, which can differ */
  readonly branches: readonly (string | null)[];
  /** branches the checkout has since moved off, from its reflog */
  readonly pastBranches: readonly string[];
  readonly repoKeys: readonly string[];
  readonly archived: boolean;
}

export interface AgentCandidate {
  readonly id: string;
  readonly title: string | null;
  readonly workspaceId: string | null;
  readonly status: string;
  readonly updatedAt: string;
  readonly archived: boolean;
}

export interface AgentMatch {
  readonly agentId: string;
  readonly title: string | null;
  readonly status: string;
  readonly updatedAt: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly projectName: string;
  /** the agent or its whole workspace is archived */
  readonly archived: boolean;
}

function activity(updatedAt: string): number {
  const parsed = Date.parse(updatedAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Agents in workspaces on the PR's branch in a project whose remote is that repo, newest first. */
export function matchAgents(
  source: PrSource,
  workspaces: readonly WorkspaceCandidate[],
  agents: readonly AgentCandidate[],
): AgentMatch[] {
  const branch = stripHeadsRef(source.branch);
  const keys = new Set(source.repos.map(repoKey));
  const sameRepo = workspaces.filter((workspace) => workspace.repoKeys.some((key) => keys.has(key)));
  const onBranch = sameRepo.filter((workspace) => workspace.branches.some((candidate) => candidate !== null && stripHeadsRef(candidate) === branch));
  // a checkout that only passed through the branch may have been reviewing it, so it counts when nothing is on it now
  const found = onBranch.length > 0 ? onBranch : sameRepo.filter((workspace) => workspace.pastBranches.includes(branch));
  const matched = new Map(found.map((workspace) => [workspace.workspaceId, workspace] as const));
  const matches: AgentMatch[] = [];
  for (const agent of agents) {
    const workspace = agent.workspaceId === null ? undefined : matched.get(agent.workspaceId);
    if (workspace === undefined) continue;
    matches.push({
      agentId: agent.id,
      title: agent.title,
      status: agent.status,
      updatedAt: agent.updatedAt,
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.name,
      projectName: workspace.projectName,
      archived: agent.archived || workspace.archived,
    });
  }
  return matches.sort((left, right) => activity(right.updatedAt) - activity(left.updatedAt));
}
