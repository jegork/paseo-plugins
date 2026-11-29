# mlx-serve

A Paseo plugin that starts and manages local MLX models served by
[mlx-serve](https://github.com/ddalcu/mlx-serve) (the Homebrew formula `ddalcu/mlx-serve/mlx-serve`).

Open it from the **Models** row in the sidebar header, or **Open MLX models** in the Command Center.
The sidebar row says how many servers are running, or how many failed.

## Models screen

- **Servers.** Each configured server shows its name, model, base URL, context size, state
  (running, starting, stopped, failed with the reason), pid, and MLX's active memory from
  `GET /props`. Start, stop and restart it, show the tail of its log, turn keep running on or off,
  or remove it from the list. Removing a server does not stop it.
- **Add a server.** A name, an `org/name` model from `~/.mlx-serve/models`, a port, optional
  context size, KV quantization (`8`, `4`, `off`), prefix cache RAM/disk budgets, prefill chunk,
  and keep running.
- **Downloaded models.** `mlx-serve list`. Pick one to fill in the model of a new server.
- **Pull a model.** `mlx-serve pull <ref>` with a short name like `gemma4:26b` or a Hugging Face
  `org/repo`, showing its last output line and the percent when the CLI prints one.

The log is mlx-serve's own `~/.mlx-serve/logs/mlx-serve-<port>.log`. For a server the plugin started,
its stdout and stderr also go to `~/.mlx-serve/logs/paseo-<port>.out.log`, which catches failures
from before mlx-serve opens its log.

## Starting servers

Every server is started as

```sh
mlx-serve --model ~/.mlx-serve/models/<org>/<name> --serve --host 127.0.0.1 --port <port> --metrics \
  [--ctx-size <n>] [--kv-quant off|4|8] [--prefix-cache-mem <size>] [--prefix-cache-disk <size>] [--prefill-chunk <n>]
```

detached in its own process group, with output appended to the log above, so plugin reloads and
daemon restarts do not stop it. `--host 127.0.0.1` is always passed: mlx-serve itself defaults to
`0.0.0.0`, which is open to the network.

`--metrics` turns on mlx-serve's `GET /metrics.json`, which the load timeline reads.

## Load timeline

The top of the Models screen charts GPU, CPU and memory for the last 1, 6 or 24 hours on one time
axis, so a moment the Mac lagged can be traced to what was running. Each bar is the GPU's busiest moment in its slice of time:
mlx-serve's share in the accent colour, everything else muted, and amber at 90% or more. Point at a
bar for its time, the GPU and CPU load, the five apps that used the GPU most, and each server's share
and queue. A stretch with no bar is a time nothing was sampled, such as when Paseo was not running.

- **Sampling.** Every 5 seconds the plugin reads the whole GPU's load and each process's running GPU
  time from `ioreg` (no sudo; about 20 ms), each core's busy and idle time and the 1-minute load average, memory from `vm_stat` and
  `sysctl` (used memory counted like Activity Monitor: app memory, wired and compressed; swap used;
  macOS memory pressure), and `/metrics.json` from each running or starting server. A process's share is the growth of its GPU time since the previous
  sample. A server's share is found by its pid. A sample still reading when the next is due skips
  that tick.
- **Charts.** GPU: the whole GPU, mlx-serve's share in the accent colour, amber at 90% or more.
  CPU: how busy all cores really were since the previous sample, from `os.cpus()`, with kernel time
  (sys, irq) highlighted over app time (user, nice), amber at 90% or more. The load average is in the
  hover text only: it counts threads waiting for a core too, so on a Mac running many agents it sits
  above the core count while a quarter of the CPU is idle. High kernel time with heavy swap points at
  memory pressure.
  Memory: used memory with the part mlx servers hold in the accent colour, amber at warning pressure
  and red at critical.
- **What `/metrics.json` adds.** Running and waiting requests and process memory per server. mlx-serve counts chat
  requests there, not `/v1/embeddings`, so an embedding server always reports 0; its GPU share still
  shows its load. A server started before this plugin version runs without `--metrics` and reports
  no queue until it restarts.
- **Storage.** One JSON line per sample in `~/.mlx-serve/paseo-metrics/<UTC hour>.jsonl`, about
  150 KB an hour. Hour files that ended more than 24 hours ago are deleted on the first sample of
  each hour. A line cut short by a crash is skipped when reading.
- **Sidebar.** While the GPU has stayed at 90% or more for over a minute, the Models row says so:
  "Models · GPU 96% for 3 min".

## Keep running

A server with keep running on is checked when the plugin loads and every minute. When nothing
answers on its port, it is started. A start gets three minutes to answer `GET /health`; after a
failed start the plugin waits five minutes before trying again. Pressing Start skips that wait.

Stopping a server from the Models screen also turns its keep running off, so it stays down
after a plugin reload or a daemon restart. Start it, or turn keep running back on, to bring it
back.

## Adopting servers started elsewhere

If mlx-serve already listens on a configured port, for example one started by hand in a terminal,
the server is reported as running and marked "started outside Paseo". The plugin never starts a
second copy. An mlx-serve that listens but does not answer `/health` yet, as while it loads a model,
is reported as starting.

Stopping or restarting an adopted server asks first, and stops only the process whose command
line is `mlx-serve` serving on that port (SIGTERM, then up to 15 seconds for the port to free).

## Safety

- Ports below 1024 are refused when a server is added.
- A port held by a program other than mlx-serve fails the server with that program's name and pid;
  it is never started and never stopped.
- Model names must be `org/name` inside `~/.mlx-serve/models`, and pull references are checked
  before they reach the CLI, so neither can climb out of the models folder or read as a flag.

## Server list

The server list is a plain file, `~/.mlx-serve/servers.json`, not Paseo's plugin settings, so removing
and reinstalling the plugin keeps it, and a dotfile manager such as chezmoi can track it:

```json
{ "servers": [{ "name": "embed", "model": "mlx-community/embeddinggemma-2-8bit", "port": 11234, "keepRunning": true }] }
```

- Without the file the plugin uses one server, `clef` (`mlx-community/clef-flash-4bit` on 11235,
  keep running on), and creates the file on the first change made on the Models screen.
- Edits from the Models screen and edits to the file by hand both apply within a second; the
  plugin watches the file.
- A save from the Models screen is refused when the file changed since the screen read it, for
  example by `chezmoi apply`, so neither side's change is lost silently. Make the change again.
- A file that is not valid JSON or breaks a rule keeps the last valid list running and shows why
  above the list. Two servers may not share a name or a port.
- With chezmoi, capture changes made on the Models screen with `chezmoi re-add ~/.mlx-serve/servers.json`.

## RPC

`mlx.servers` returns every configured server with its `baseUrl` (`http://127.0.0.1:<port>`),
`state`, `adopted`, `pid` and `memoryBytes`, so callers can ask where a model is instead of
hardcoding a port.

Paseo does not let one plugin call another plugin's RPC, so the plugin also keeps
`~/.mlx-serve/paseo-servers.json` current for other plugins and scripts. It is rewritten whenever a
server's state or the server list changes:

```json
{ "version": 1, "updatedAt": "…", "servers": [
  { "name": "clef", "model": "mlx-community/clef-flash-4bit",
    "baseUrl": "http://127.0.0.1:11235", "state": "running", "keepRunning": true } ] }
```

## Install

```sh
paseo plugin add npm:@jegormeister/paseo-mlx-serve
```

Requires Paseo 0.18 and macOS on Apple Silicon. mlx-serve is looked up at `/opt/homebrew/bin`, then
`/usr/local/bin`, then the daemon's PATH.

## Not included

No agent tools, no MCP server, no `mlx-serve launch`, and no distributed or worker mode.
