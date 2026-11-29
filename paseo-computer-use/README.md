# computer-use

A Paseo plugin that gives an agent [cua-driver](https://cua.ai/docs/cua-driver)'s computer-use tools
(they click, type and read the real Mac desktop) only when you switch them on for that agent. The
agent never talks to cua-driver directly: the plugin puts an approval proxy in between, which lets
reads through and holds every action until you approve it in Paseo, whatever the provider or its
permission mode. The plugin also keeps a compact record of what the agent saw and did, and has one
switch that stops computer use for every agent.

Computer use is off for every agent until you turn it on. The plugin never turns it on by itself.

## What it adds

- **Composer pill** (above each agent's composer): `Computer use` while off, `Computer use on`
  while on. Pressing it toggles the switch for that agent.
- **`/computer on` and `/computer off`** in an agent's composer: the same switch as a slash command.
- **The switch**: it is stored on the agent as metadata (`computerUse.enabled: true`), so it
  survives reloads, restarts and app reconnects. When it is on, the plugin's `agent.open.before`
  hook adds the approval proxy as the agent's `cua` MCP server, for every provider that accepts
  plugin MCP servers. When it is off, the session opens without it. If the proxy cannot serve the
  agent (cua-driver is missing, or the proxy did not start), the session opens without computer use;
  it never falls back to cua-driver itself.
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
  switch off for every agent at once, expires every waiting call and every app approval, stops
  their cua-driver processes, revokes their proxy URLs, reopens their sessions without the server
  (interrupting any running turn), and sends a Paseo notification that says how many agents it
  stopped. An agent whose session could not be reopened is counted separately; its proxy URL is
  already revoked, so its calls are refused until it restarts.
- **Record** (agent timeline): each cua-driver tool call is drawn as one compact row instead of the
  raw tool call: the action (`Click`, `Type`, `Hotkey`, `Read window`, `Run 3 steps`, …), the
  target app or `pid 812`, a short detail (the element, the typed text cut to 60 characters, the
  keys, the step tools), a screenshot marker, and the status or error. Reads have an eye icon,
  actions a pointer icon.
- **Approval proxy**: an MCP endpoint that the plugin's own daemon process serves on `127.0.0.1`,
  at a URL with a secret token for each agent. It speaks MCP to the agent and forwards to a
  `cua-driver mcp` child process for that agent, which starts on first use and again after it
  exits. The proxy decides on its own side:
  - **Straight through**: the tools cua-driver 0.68 marks `readOnlyHint` (screenshots, window and
    desktop state, accessibility tree, window and app lists, zoom, screen size, cursor position,
    browser state, driver config and session reads), except `clipboard_read`, because the clipboard
    can hold secrets.
  - **Held**: everything else, including tools this plugin does not know. `tools/list` marks each
    held tool's description with `[Paseo holds this for the user's approval]`.
- **Approval card** (the agent's timeline, and its parent's for a subagent): the action and target
  app (the app name is read from the target pid at that moment), the tool and its detail, the full
  text it would type, and a small picture of the target window when the call names one (a 320 px
  JPEG read with `display_only`, so the agent's element tokens stay valid). A Paseo notification
  ("Computer use needs your OK") opens the agent. The buttons:
  - **Approve** runs the call once.
  - **Allow <app> for 10 min** runs it and lets that agent's later input to that one app through
    for 10 minutes. It is offered only for input to one named app (click, type, keys, scroll, drag,
    set value, menus, window moves, and `run_steps` whose every step stays in that app), never for
    launching or quitting apps, `run_script`, the clipboard, browser navigation, driver settings or
    unknown tools. Calls under it still show in the record, and their result starts with
    `Allowed by the user's 10-minute approval for <app>`. Turning computer use off or Stop computer
    use ends it.
  - **Reject** returns an error the agent reads: nothing was done, and not to retry unless asked.
  - The first decision wins; a second press, or a press from another agent's card, does nothing.
    The same call repeated while its card is open reuses that card.
  - Undecided cards expire after 10 minutes, and when the plugin reloads (a card pressed after a
    reload says it expired).
- **Long holds**: Claude Code abandons an MCP call after about a minute, so a held call answers
  within 40 seconds. Decided by then, it returns the real result. Otherwise it returns that the call
  is waiting, with nothing run yet, and the outcome reaches the agent later as a message: the
  result text when approved (images cannot travel in a message), or that it was rejected, expired
  or failed.
- **Provider prompts**: a provider's own permission prompt for a `cua` tool, and Codex's MCP
  elicitation for the `cua` server, is allowed by the plugin, because the proxy already holds the
  action. Prompts for any other server, including a `cua-driver` you configured yourself, are left
  alone.

## Requirements

- macOS with cua-driver installed. The plugin looks for `cua-driver` on the daemon's `PATH`, then
  `~/.local/bin/cua-driver`, then `/Applications/CuaDriver.app/Contents/MacOS/cua-driver`.
- Accessibility and Screen Recording granted to CuaDriver. Until then cua-driver lists its tools but
  blocks every call.
- Paseo 0.18 or newer, on the daemon and in the app.

## Providers

The proxy holds actions on its own side, so the provider's permission mode does not change what
needs your OK. What differs is whether a provider can reach the proxy and how its calls are named.

| Provider | Gets the proxy | Actions held | Provider's own prompt | Record |
| --- | --- | --- | --- | --- |
| Claude Code | yes (HTTP MCP) | yes, in every mode, `bypassPermissions` and `auto` included | allowed by the plugin for `cua` tools | yes (`mcp__cua__*`) |
| Codex | yes | yes, in every mode, `full-access` included | its MCP elicitation for `cua` is allowed by the plugin | yes (`cua.*`) |
| OpenCode | yes | yes | allowed by the plugin for `cua` tools | yes (`cua_*`) |
| OMP | yes, if its MCP bridge takes HTTP servers (not yet seen live) | yes, whenever it can reach the proxy | OMP raises none for MCP calls | likely (`mcp_cua__<tool>_<hash>`, `cua / <tool>`), not yet seen live |
| pi | **no** | n/a: pi cannot take plugin MCP servers, and adding one would fail its launch, so the switch has no effect | n/a | n/a |
| ACP providers | yes, if the agent takes HTTP MCP servers | yes | left alone: the prompt carries no MCP tool name, so you may be asked twice | no: the tool name is not the MCP name |

## Limits

- **A cua-driver configured outside the plugin is not guarded.** If you also enable a
  `cua-driver` MCP server in Claude Code, Codex or omp's own config, that server talks to the
  driver directly and the proxy never sees its calls. Keep those entries off (they are off by
  default in this setup) and use the switch instead.
- **Approving late.** A call approved after the 40-second reply runs against the window as it is
  then; its element tokens may be stale, in which case the driver refuses it and the agent hears
  the error in the late message.
- **Screenshots in the record.** Claude and Codex take image blocks out of tool results and post
  each image as its own message right after the tool call, and Paseo trims long tool output. The
  record row therefore shows a screenshot marker, and the screenshot itself is the image message
  that follows it. Only approval cards embed a picture.
- **App names in the record** come from the call's input (`app`, `bundle_id`, `window`) or show as
  `pid N`. The record does not look up pids, because a pid can be reused after the app quits.
  Approval cards do look them up, at the moment of the request.
- **Name clash.** Paseo refuses to open a session when two sources add an MCP server with the same
  name. If an agent's own Paseo configuration already has a `cua` server, turning on computer use
  for it makes the open fail.
- **Plugin reloads.** The proxy lives in the plugin's process, so a reload drops every waiting call
  (it expires) and changes the proxy's port; Paseo reopens each agent before its next prompt, which
  gives it the new URL.
- **First call after cua-driver starts.** `cua-driver mcp` starts the CuaDriver app when it is not
  running, and for a few seconds after that the driver refuses calls with `permissions_pending`.
  The record row shows that error. A retry a moment later works.

## Data and permissions

The plugin runs `cua-driver --version`, `cua-driver permissions status --json`, `cua-driver mcp`
(one per agent with computer use on) and `ps -p <pid> -o comm=` on the daemon machine. The proxy
listens on `127.0.0.1` only, and each agent's URL carries a random token. The plugin sends nothing
off the machine; approval cards and their window pictures are stored in the agent's Paseo timeline. What cua-driver itself does,
including its telemetry and update checks, is configured in cua-driver.

## Development

```bash
pnpm install
pnpm typecheck
pnpm test
paseo plugin install "$PWD"
paseo plugin reload computer-use
```
