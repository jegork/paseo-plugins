# computer-use

A Paseo plugin that gives an agent [cua-driver](https://cua.ai/docs/cua-driver)'s computer-use MCP
server (it clicks, types and reads the real Mac desktop) only when you switch it on for that agent.
It also lets reads through on their own, asks you before every action, keeps a compact record of
what the agent saw and did, and has one switch that stops it for every agent.

Computer use is off for every agent until you turn it on. The plugin never turns it on by itself.

## What it adds

- **Composer pill** (above each agent's composer): `Computer use` while off, `Computer use on`
  while on. Pressing it toggles the switch for that agent.
- **`/computer on` and `/computer off`** in an agent's composer: the same switch as a slash command.
- **The switch**: it is stored on the agent as metadata (`computerUse.enabled: true`), so it
  survives reloads, restarts and app reconnects. When it is on, the plugin's `agent.open.before`
  hook adds `cua-driver mcp` as the agent's `cua-driver` MCP server (stdio), for every provider
  that accepts plugin MCP servers. When it is off, the session opens without it.
- **Toggling mid-session**: the plugin reopens the agent's session with `agent.reload()`, which
  reruns the session-open hook, so the change takes effect at once. Turning it **on** while a turn
  is running waits until that turn ends, so the turn is not interrupted. Turning it **off**
  reopens at once and interrupts a running turn. A row in the agent's timeline says which of these
  happened: `session reopened`, `takes effect when the current turn ends`, `takes effect the next
  time this agent opens` (a closed agent), or that the reopen failed.
- **Status row** (sidebar header): `Computer use: 2 agents`, `Computer use: needs permissions` or
  `Computer use: cua-driver missing`. It shows only while computer use is on for at least one
  agent, or when an installed cua-driver lacks Accessibility or Screen Recording. Pressing it opens
  a card with the cua-driver version, whether Accessibility and Screen Recording are granted (from
  `cua-driver permissions status --json`, which never prompts), the number of agents with computer
  use on, and the steps to fix a missing permission: run `cua-driver permissions grant`, switch on
  CuaDriver for Accessibility and for Screen Recording under System Settings > Privacy & Security,
  then quit and reopen CuaDriver. The status is read at most every 30 seconds; **Check again**
  reads it now.
- **Stop computer use** (the status card, and ⌘K "Stop computer use for every agent"): turns the
  switch off for every agent at once, reopens their sessions without the server (interrupting any
  running turn), and sends a Paseo notification that says how many agents it stopped. An agent
  whose session could not be reopened is counted separately in the notification: its switch is off,
  but its open session keeps the server until it restarts.
- **Record** (agent timeline): each cua-driver tool call is drawn as one compact row instead of the
  raw tool call: the action (`Click`, `Type`, `Hotkey`, `Read window`, `Run 3 steps`, …), the
  target app or `pid 812`, a short detail (the element, the typed text cut to 60 characters, the
  keys, the step tools), a screenshot marker, and the status or error. Reads have an eye icon,
  actions a pointer icon.
- **Approvals**: for an agent with computer use on, a permission request for a cua-driver read is
  allowed by the plugin straight away. The reads are the tools cua-driver 0.68 marks `readOnlyHint`
  (screenshots, window and desktop state, accessibility tree, window and app lists, zoom, screen
  size, cursor position, browser state, driver config and session reads), except `clipboard_read`,
  because the clipboard can hold secrets. A request for anything else (click, type, keys, scroll,
  drag, set value, launch, quit, menus, `run_steps`, `run_script`, browser actions, the clipboard,
  driver settings, and any tool this plugin does not know) is left for you to answer in Paseo's own
  prompt. Above that prompt the plugin adds a row such as `Needs your OK: Hotkey in Mail cmd+q`,
  with the app name read from the target pid at that moment.

## Requirements

- macOS with cua-driver installed. The plugin looks for `cua-driver` on the daemon's `PATH`, then
  `~/.local/bin/cua-driver`, then `/Applications/CuaDriver.app/Contents/MacOS/cua-driver`.
- Accessibility and Screen Recording granted to CuaDriver. Until then cua-driver lists its tools but
  blocks every call.
- Paseo 0.18 or newer, on the daemon and in the app.

## Providers

| Provider | Server added | Approvals | Record |
| --- | --- | --- | --- |
| Claude Code | yes | Reads are allowed and actions ask, in the `default` and `acceptEdits` modes. `bypassPermissions`, `auto`, and tools you allow-listed in Claude raise no request, so actions run without asking. | yes (`mcp__cua-driver__*`) |
| Codex | yes | Codex asks through an MCP elicitation that names the server but not the tool or its arguments, so every request waits for you, reads included, with a row showing Codex's message. In `full-access` mode Codex asks nothing. | yes (`cua-driver.*`) |
| OpenCode | yes | Only when OpenCode's own permission config asks for the tool, and not with Auto Accept on. | yes (`cua-driver_*`) |
| OMP | yes | **None.** OMP raises Paseo permission requests only for bash, edit and write, so cua-driver calls run without asking. | likely: matches `mcp_cua-driver__<tool>_<hash>` and `cua-driver / <tool>`, not yet seen live |
| pi | **no** | pi cannot take plugin MCP servers, and adding one would fail its launch, so the switch has no effect on pi agents. | n/a |
| ACP providers | yes | Prompts carry the tool kind or title rather than the MCP tool name, so the plugin cannot classify them and leaves them all to you. | no: the tool name is not the MCP name |

## Limits

- **Approvals depend on the provider asking.** The plugin can answer a permission request but
  cannot create one, so any mode or provider that skips the request also skips the approval (see
  the table). Keep agents with computer use on in a mode that asks.
- **Screenshots in the record.** Claude and Codex take image blocks out of tool results and post
  each image as its own message right after the tool call, and Paseo trims long tool output. The
  record row therefore shows a screenshot marker, and the screenshot itself is the image message
  that follows it. The row does not embed a thumbnail.
- **App names in the record** come from the call's input (`app`, `bundle_id`, `window`) or show as
  `pid N`. The record does not look up pids, because a pid can be reused after the app quits.
  Approval rows do look them up, at the moment of the request.
- **Name clash.** Paseo refuses to open a session when two sources add an MCP server with the same
  name. If an agent's own Paseo configuration already has a `cua-driver` server, turning on
  computer use for it makes the open fail. The cua-driver entries that Claude Code, Codex and omp
  keep in their own config files are separate and are not affected.

- **First call after cua-driver starts.** `cua-driver mcp` starts the CuaDriver app when it is not
  running, and for a few seconds after that the driver refuses calls with `permissions_pending`.
  The record row shows that error. A retry a moment later works.

## Data and permissions

The plugin runs `cua-driver --version`, `cua-driver permissions status --json` and `ps -p <pid> -o
comm=` on the daemon machine. It sends nothing off the machine. What cua-driver itself does,
including its telemetry and update checks, is configured in cua-driver.

## Development

```bash
pnpm install
pnpm typecheck
pnpm test
paseo plugin install "$PWD"
paseo plugin reload computer-use
```
