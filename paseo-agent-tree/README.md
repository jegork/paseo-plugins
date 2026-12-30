# agent-tree

A Paseo plugin that puts every agent in one tree, with handoff children nested under
the agent that spawned them, so finding the right tab takes one click instead of several.

## What it shows

**Tree** in the sidebar, and the same screen from the Command Center. Agents are grouped
by project, then by workspace. A child agent hangs under its parent even when it lives in
another worktree, which is where Paseo's own sidebar lists it as a flat sibling. When a
child sits elsewhere, the row underneath names the workspace it actually runs in.

**Inbox** groups main chats by status, with **Needs you** first. To include subagents in
the list, search and counts, turn on **Show subagents** in Inbox filters. Each device
remembers this choice. **Tree** always includes subagents. Tap a title to
open the agent, or the panel icon to inspect its workspace and lineage. On a wide screen the
details sit alongside the list. Switching views keeps your filters. Each device remembers
the last view you used.

In **Tree**, the branching icon beside the timestamp counts all nested subagents.
The count stays visible when you fold or expand the branch with the chevron.
Tap a workspace name to fold that workspace or the project heading above the group to fold the whole project.
Search reveals matching branches without changing what you folded.

Workspace headers carry the workspace name, its git branch, its PR (such as `#123 open` or
`!456 draft`), its diff stats, and a pin marker.
Project and workspace names come from the daemon's own rows, so a renamed project reads correctly.

Parentage comes from Paseo's `paseo.parent-agent-id` label, and the open-tab marker from
`paseo.open-agent-tab.<client>`. An agent whose parent is archived or missing becomes a root
rather than disappearing.

## As the sidebar

On Paseo 0.16 and later, the Tree is also a sidebar view: choose **Tree** under Settings → Sidebar →
Sidebar view, and it replaces the default list between Paseo's header and footer, PR badges included.
It reads the agents of the host the app has selected. Opening an agent goes through the app's own agent
list, so an archived agent that list does not hold cannot be opened from there.

At the top of the sidebar, tap a status to open its filtered **Inbox**, the total for all
chats, or the tree icon for **Tree**. Counts follow the selected environment and the
Inbox **Show subagents** setting. The chevron switches between four counts and a single
row with **Needs you** and **Running**. The summary starts expanded on desktop and
collapsed on mobile. Each device remembers your choice.

## Knowing a thread is a child

Paseo itself (0.14+) links a child agent's composer back to its parent. For the whole
chain, focus an agent chat and choose **Open Lineage in Explorer** in the Command Center.
On phones, Explorer opens over the workspace. Lineage shows the agent’s
status, its own workspace, branch, PR and diff, even when a parent works elsewhere.
Select a workspace to open it, or a parent or subagent to jump to its conversation.

## Finding the agent behind a PR

**Open agent for PR…** in the Command Center takes a GitHub or Azure DevOps pull request URL
(`github.com/<owner>/<repo>/pull/<n>`, `dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<n>`,
or the `<org>.visualstudio.com` form). **Open agent for PR in this repo…** also accepts `#123` or
`!123` against the current workspace's remote.

Nothing is written to the PR. The daemon reads its source branch with `gh pr view` or
`az repos pr show`, finds the workspaces on that branch whose project has a matching git remote
(either side of a fork counts), and opens the most recently active agent there, archived ones
included. Several matches give a picker.
`gh` or `az` with the azure-devops extension has to be installed and logged in on the daemon
machine. The match follows the branch Paseo recorded for each workspace plus its live branch. When
no workspace is on the branch now, it falls back to the branches each live checkout has moved between,
from its git reflog, which finds an agent that switched branches inside its worktree. An archived
worktree has no reflog left, so only the branch Paseo recorded for it can match.

When no workspace matches at all, for example because an agent made its own worktree with
`git worktree add`, it reads the recent timeline of the 30 most recently active agents in projects with
the PR's remote, and lists those that name the branch. That takes a few seconds, and it can also list an
agent that only mentioned the branch, so the screen says when a match came from activity.

The header badge comes from the PR status Paseo already tracks for GitHub, GitLab, Gitea, and
Forgejo. For Azure DevOps, your PRs are listed once per repository every five minutes, and a worktree counts
every branch its reflog has been on, shown as `!4664 open +4`.

## Keeping it short

With no filter, work untouched for two days moves out of the way: in each workspace, idle and closed branches
with nothing recent below them sit under a collapsed **Older (n)** row, and a workspace with only such work
moves to **Older workspaces (n)** at the end of its project. Running agents and ones waiting on you never count
as older, and a pinned workspace stays in view. Searching or picking a chip shows everything that matches.

Open **More actions** and choose **Clean up** to see both sweeps. It lists the workspaces whose pull request is merged or closed, that no
agent is running or waiting in, and that are not pinned, each with its project and PR; tap one to leave it out,
then archive the rest with a second press. Paseo itself refuses or asks before removing a worktree with unsaved
files or unpushed commits. Below it sits the archive for agents closed longer than the chosen age.

The archive button beside the pin archives that one workspace, whatever its PR state. It needs a second press, and
first names any running or waiting agents, uncommitted changes and unpushed commits. If Paseo refuses, as 0.22 and
later do for a worktree with uncommitted changes, Tree shows the reason and keeps the workspace; archive it from
Paseo's own sidebar to discard them.

The pin button at the end of a workspace header pins or unpins it; pinned workspaces float to the top here
and in Paseo's own sidebar.

Rows drop the `[Handoff]` prefix the nesting already shows, show only the age unless a permission or error
needs you, count background shells and monitors left running, and leave out the workspace line when it only
repeats the title. In the sidebar view, a long press on a row shows its archive button.

Rows keep their place. Agents, workspaces and projects are ordered by when their newest agent was created,
pinned ones first, so sending a message or finishing a turn changes a dot and never the order. A new top-level
agent, or old work becoming active again, is what moves things; use the filter to list what needs you.

What you collapse or open is remembered on each device, through closing the mobile drawer and restarting the app.

## Environments

Tap an environment tab in **Tree** or **Inbox** to switch between groups of projects. Scroll sideways for more tabs. Add environments
and assign projects under Tree settings; they are shared by every client of the host, while the tab you are on
is remembered per device. **All** shows everything, and **Other** appears while a project with agents is in no
environment. The number on a tab is how many agents there need you.

A subagent stays in its root agent's environment, even when it works in another project. The search, the state
filter and Clean up only see the environment you are in.

## Filtering and sweeping

The search box matches title, project, workspace, model, and path, and every term has to match.
The button beside it narrows to attention, running, idle, or closed, each with its own count. Filtering keeps
the ancestors of a match so the branch stays readable; an ancestor kept only as context is dimmed.

A closed agent is one the daemon holds no live session for, not one whose work is done. Reopening
it starts a session and it reads as idle again, so closed agents stay in the All view and have
their own chip for narrowing.

Because of that, the bulk button only offers agents that have been closed for longer than a
chosen age, seven days by default, so a thread that went quiet an hour ago is never swept up.
Every row also has its own archive button. Both need a second press to confirm.

## Settings

Under Settings → Plugins → Tree settings, saved on the host and shared by every client connected
to it: hide closed agents, the bulk archive age, density, diff stats, model, and last error.

**Suggest agent renames** is off by default. With it on, after a completed human follow-up
in a named top-level agent, Tree can show a proposed name below its row. Choose **Rename**
to use it or **Dismiss** to clear it. A new turn clears the old suggestion. Workspace names
are never changed.

Set **Clef API URL** to the full SystemOne endpoint serving `clef-flash-4bit`. It defaults to
`http://127.0.0.1:11235/v1/systemone` on the daemon host. HTTP is allowed only on loopback;
remote endpoints require HTTPS. Use a server you trust: Tree sends it the current agent title
and latest short, single-line message. Requests do not follow redirects.
Use **Check connection** to test the saved URL from the daemon host. It sends a synthetic
decision request to the model, never chat text, and works even with suggestions off.

Tree shows a suggestion only when Clef picks `new_task` with a score of at least
0.85. Suggestions are held in memory, not written to disk. If MLX Serve is unavailable,
normal use continues without a suggestion. Applying a rename requires the Paseo CLI
on the daemon host.

## Develop

```bash
pnpm install
pnpm run typecheck
pnpm test
paseo plugin install /absolute/path/to/paseo-agent-tree
paseo plugin reload agent-tree
```

`shared/tree.ts` holds the grouping, nesting, bucketing, ordering, and filtering as pure functions,
and `shared/tree.test.ts` covers the cases that bite: parent cycles, archived parents, cross-workspace
children, closed parents kept as context, pinned workspaces floating above busier ones, and which
agents the bulk sweep is allowed to touch. `shared/pr.test.ts` and `server/pr-lookup.test.ts` cover
PR URL and remote parsing, fork and archived matches, and CLI failures, with `gh`, `az`, and `git`
stubbed at one exec seam.
