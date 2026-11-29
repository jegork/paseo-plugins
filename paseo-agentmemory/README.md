# agentmemory-bridge

A Paseo plugin that feeds omp agents into [agentmemory](https://github.com/rohitg00/agentmemory),
the way agentmemory's own Claude Code and Codex plugins do for those CLIs.

For each captured agent it sends what the hooks send: `session/start` when the agent is created,
`observe` with `prompt_submit` for every user turn and `post_tool_use` for every finished tool call
(input and output split per tool type, output bounded to 8000 characters), and `session/end` after
every turn and on archive. Project names follow the hooks' rule: the git toplevel's basename.
After each turn the bridge reads the timeline tail and sends only what it has not sent yet; after
a daemon restart it starts from the latest turn rather than replaying history.

Configured from the daemon's environment like the hooks are:

| Variable | Default | Meaning |
| --- | --- | --- |
| `AGENTMEMORY_URL` | `http://localhost:3111` | The engine's REST endpoint |
| `AGENTMEMORY_SECRET` | unset | Sent as a bearer token. When unset and the engine is local, read like agentmemory's own clients do: `AGENTMEMORY_SECRET` in `~/.agentmemory/.env` (or `AGENTMEMORY_ENV_FILE`), then the `secret` file the engine writes in `~/.agentmemory` (or `AGENTMEMORY_DATA_DIR`) |
| `AGENTMEMORY_PROJECT_NAME` | unset | Overrides project resolution |
| `PASEO_AGENTMEMORY_PROVIDERS` | `omp,omp-plugin` | Provider ids to capture |

Claude and Codex are not captured by default: use agentmemory's upstream Claude Code and Codex
plugins for them, which hook those CLIs and bring their own MCP server. Capturing them here too
would double every observation.

## Runs the engine

The plugin keeps a local engine running instead of a launchd or systemd service. It checks
`<AGENTMEMORY_URL>/agentmemory/health` when it starts and every minute, and when nothing answers
(any HTTP status counts as an answer) it runs `agentmemory` from the daemon's PATH, detached in its
own process group, with its output appended to `~/.agentmemory/paseo-start.log`. The engine keeps
running across plugin reloads and daemon restarts. A start gets three minutes to answer, since the
first one may download the pinned iii engine; after a failed start the plugin waits five minutes
before trying again. An engine at a non-loopback `AGENTMEMORY_URL` is never started.

While the engine is not up, a **Memory engine** row in the sidebar header says so, with the reason;
press it to start the engine now. The row is hidden while the engine answers.

The engine then runs only once Paseo has started it: Claude Code or Codex sessions outside Paseo
lose capture until the daemon has run once since the last reboot.

## Memory browser

A **Memory** row in the sidebar header opens a screen for seeing and cleaning up what agentmemory
stored. The Command Center has **Browse memory**, and in a workspace **Browse memory for this
project**, which starts the screen filtered to that workspace's project (resolved like capture
does: the git toplevel's basename).

- **Memories and lessons:** the latest version of each memory (`GET /agentmemory/memories`) and
  the lessons (`GET /agentmemory/lessons`), newest first, 50 of each. Typing a query switches to
  the engine's own ranking: `?q=` on memories and `POST /agentmemory/lessons/search`, interleaved.
  Each row shows the title, the type, the project and the date, and the full text when expanded.
- **Project filter:** every project agentmemory has sessions for, most used first.
- **Delete:** after a confirm, a memory goes through `DELETE /agentmemory/governance/memories`,
  which writes an audit entry, and a lesson through `POST /agentmemory/lessons/delete`.
- **Session summaries:** the consolidated summaries of the latest 100 sessions, the same cards the
  `memory-summary` timeline rows show.
- **Engine down:** the engine status from the engine keeper and a Start button. A 401 says the
  secret does not match.
- A footer link opens agentmemory's own viewer at `http://localhost:3113` for the rest
  (observations, semantic facts, the graph and the audit log).

Calls go from the daemon with the same secret as capture, so the screen works on any client.

## Install

```sh
paseo plugin add npm:@jegormeister/paseo-agentmemory
```

Requires Paseo 0.14.

## Recall on creation

Before an agent for a captured provider starts, the bridge searches agentmemory
(`POST /agentmemory/search`) with the agent title, falling back to the directory
name, and appends the best hits as a `## Memory from earlier sessions` section of
the system prompt. Hits below a 0.2 score are dropped, at most five lines of 600
characters each. Nothing is injected when the engine is down or finds nothing.

## MCP server

Every session a captured agent opens gets agentmemory's MCP server (`npx -y @agentmemory/mcp`,
with `AGENTMEMORY_URL` and, when set, `AGENTMEMORY_SECRET`), so the agent can search and save
memories itself. An `agentmemory` entry that is already configured is left alone.

## Memory rows in the timeline

After each turn the bridge polls `GET /agentmemory/sessions` with backoff (30s up
to 10min) until the engine has consolidated a summary for the agent, then appends
a collapsible `memory-summary` row to the timeline: title, narrative, key
decisions, concepts, and counts. A new consolidation appends a new row.
