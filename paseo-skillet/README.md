# skillet

A Paseo plugin for the skills your agents load: see which ones a chat used, run one, and manage them
all from one screen. It is the [skillet](https://github.com/jegork/skillet) terminal app, rebuilt for
Paseo on desktop and phone.

It works on the skills in `~/.agents/skills` and in your Paseo projects (`.agents/skills`, or
`.claude/skills` when a project has only that).

## What it adds

- **Skills pill** (above each agent's composer): how many skills this chat has loaded. It opens a
  list with those first, then everything the agent can load, then what is built into the agent. Pick
  one to read it or to run it with a note. A running turn is not interrupted: the command is queued.
- **Skills screen** (sidebar, and ⌘K "Manage skills"): every skill, grouped by yours, the repo it
  came from, and project.
  - **On and off** for Claude and omp. Claude sees a skill through a link in `~/.claude/skills`, omp
    hides the names under `skills.ignoredSkills` in its config. Codex reads the whole folder, so it
    has no switch. A switch with a lock says why it is fixed.
  - **Automatic or manual**: a `Manual` tag marks skills that agents never load by themselves
    (`disable-model-invocation: true`), and `Agent only` the ones you cannot run as a command
    (`user-invocable: false`). Filters list each kind; skills without a tag are automatic.
  - **Add** from [skills.sh](https://skills.sh), or pick what the repos you already use still have.
  - **Update** one or all. The plugin compares your installed versions with GitHub at most once an
    hour; press the "checked" text to do it now. A skill you switched off stays off.
  - **Rename** one of your own: the folder, its frontmatter, the mentions in your other skills, its
    switches and its README row change together. Files from other repos are never edited.
  - **Move** between your home and a project, or between projects, with its switches and lock entry.
  - **Refine**: starts an agent that reworks the skill with you.
  - **Needs attention**: broken links, missing descriptions, mentions of skills that do not exist,
    lock entries without a folder, project skills that hide a global one, and README rows that are
    out of date.
  - **Sync** commits your changes to a [chezmoi](https://chezmoi.io) or git dotfiles repo. The button
    says what is waiting: changes to commit, or commits to push. It pushes only when you ask for it,
    and stops when the dotfiles have newer files, until you take theirs or keep yours for each one.

## Requirements

- Paseo 0.18 or newer.
- `pnpm` on the daemon machine, to add, update and remove skills from repos (through `pnpx skills`).
- Optional: a signed-in `gh`, so that update checks are not held to GitHub's anonymous limit.
- Optional: the `skillet` command with `skillet sync`. Without it there is no Sync button, and
  everything else works.

## What it changes

One change runs at a time. A skill that is a link to another tool's folder is shown but never renamed,
moved or removed, and neither is one that a tool holds its own separate copy of. Removing one of your
own skills deletes its files.

It reads skill files, agent timelines and `~/.agents/.skill-lock.json`, and talks to `api.github.com`
(update checks) and skills.sh (search), both only with the names of public repos and your search text.

## Development

```bash
pnpm install
pnpm typecheck
pnpm test
```
