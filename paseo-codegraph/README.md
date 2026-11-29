# codegraph

A Paseo plugin that puts [CodeGraph](https://github.com/colbymchenry/codegraph), the per-project
symbol and call graph behind the `codegraph_explore` agent tool, in front of the human, and
supplies that tool to agents only in projects that have an index.

- **Attach code graph** (composer attachment menu): search symbols by name across every open
  workspace whose project has a `.codegraph/` index, pick one, and the agent receives the output of
  `codegraph explore <symbol>`: the symbol's source, what calls it, what it calls, and its blast
  radius. The attachment is titled `codegraph: <symbol>`. When no open workspace is indexed the
  picker shows one row explaining how to run `codegraph init`.
- **Impact panel** (workspace tab or Explorer, ⌘K "Open impact panel"): what the workspace's diff
  reaches. Changed files against the merge-base with the default branch plus untracked files, each
  with its indexed symbols; every file and symbol that depends on those symbols within two hops,
  grouped by file and labelled with the changed symbol that reaches it; and the tests that reach
  the change. Rows show `symbol:line`. The panel refreshes on demand, every ten seconds while open,
  and as soon as Paseo reports a different diff stat.
- **Impact file panel** (the "Impact" view of a source file): for each function, method and class
  the file defines, what depends on it from other files within two hops and which tests reach it,
  plus the other tests `codegraph affected` names for the file. A file opened from a `file:12-30`
  link lists the symbols covering those lines first, expanded. Rows copy `path:line` to the
  clipboard, since plugins cannot open a file at a line. The panel re-runs at most every three
  seconds while the file changes on disk.
- **CodeGraph MCP server** (every agent session in an indexed project, any provider): the plugin
  adds `codegraph serve --mcp -p <index root>` as the `codegraph` MCP server, so it no longer needs
  to be configured globally in Claude, Codex or omp. A worktree without its own index is served
  from the main checkout's. A `codegraph` server the session already has is left alone.
- **`codegraph_diff_impact` agent tool** (same agents): the impact panel's report for the agent's
  workspace, as a short text summary plus the full report as structured content.
- **Index badge** (sidebar, under each workspace title): `synced 3h` (green) when `codegraph sync`
  would change nothing, `stale 3h` (amber) when files changed since the last sync, a run was
  interrupted or left the index partial, `indexing` while a run is going, `index error` when the CLI
  cannot read the index or the last run failed, and a quiet `not indexed` for a git workspace with
  no index. A worktree served from the main checkout's index shows that index; its accessibility
  label names the checkout. Folders outside git with no index show nothing. Hide the badge from the
  sidebar's **Show** menu ("CodeGraph index").
- **Index or sync from Paseo** (⌘K "Index this project with CodeGraph" or "Sync CodeGraph index",
  and the impact panel when the index is missing, stale or broken): opens a card that names the
  folder and asks before it runs. With no index it runs `codegraph init -y <checkout>`: for a
  worktree that is the main checkout, so every worktree of the project is served from it. With a
  stale index it runs `codegraph sync <index root>`. The run is detached from the plugin, writes
  its output to `$TMPDIR/paseo-codegraph/<folder>-<hash>-<init|sync>.log`, and the card shows
  its last line until it finishes. After an init, agents in that project get the codegraph MCP
  server the next time their session opens. The badge only reports: nothing indexes without that
  confirmation.

## Install

```sh
paseo plugin add npm:@jegormeister/paseo-codegraph
```

Requires Paseo 0.14 or later, the `codegraph` CLI on the daemon's PATH and a project indexed with
`codegraph init`. The plugin never indexes anything unless you confirm it in the index card. When `codegraph --version` fails on the
daemon, agents get neither the MCP server nor the tool.

## How it works

Everything runs on the daemon through the CLI, one `-p <project>` per call:

- `codegraph query <text> --json -l 20` lists symbols for the attachment picker; each distinct name
  then gets one `codegraph explore <name> --max-files 6`, bounded to 24 KB and cached for a minute.
- The panel resolves the workspace directory, then the index root: the nearest ancestor holding
  `.codegraph/`, or for a worktree without one the main checkout, whose index describes the same
  symbols. `git diff --name-only <merge-base>` and `git status --porcelain` give the changed files.
- Each changed file's symbols come from `codegraph node --file <f> --symbols-only`; functions,
  methods and classes (no dunders) get `codegraph impact <symbol> -f <f> --json -d 2`. When `-f`
  cannot place the name in the file, `impact` falls back to every definition, so a result whose
  root is not in the changed file is dropped as ambiguous and counted as skipped.
- Tests come from the graph walk (dependents in test-looking paths) united with
  `codegraph affected <files> --json`; when that finds nothing it is retried with `**/test_*.py`
  and `**/*_test.*`, because the built-in detection misses pytest naming.
- The file panel resolves the file's index root the same way and asks for its worktree-relative
  path. The index records only where a symbol starts, so a symbol is taken to end before the next
  symbol indented no deeper. Up to 30 symbols per file (focused ones always), each through the same
  `codegraph impact <symbol> -f <file>` call as the diff report, cached per index root, path and
  mtime.
- Bounds: 40 changed files, 12 symbols per file, depth 2, four CLI calls at a time. Reports are
  cached per workspace and reused while the patch and untracked set stay the same; Refresh
  bypasses the cache.

At every agent session open (not history replays) the plugin resolves the agent's cwd to an index
root the same way and probes `codegraph --version`; both results are cached for a minute because
Paseo reopens sessions often.

The badge comes from one `codegraph.index-statuses` call shared by every row. It lists the open
workspaces, resolves each to an index root the same way, and runs `codegraph status --json <root>`
once per root. Locations and statuses are cached for three minutes. The client refetches every
three minutes, every three seconds while an init or sync runs, and on "Check now", which bypasses
the cache. "Fresh" reads `pendingChanges`, `index.pendingRefs`, `index.filesNeedingReindex` and
`index.state` from that JSON. `index.reindexRecommended` (an index built by an older engine) does
not make the badge stale. An init is refused outside git, in the home directory or a filesystem
root, when the project already has an index, and while another run is going on the same root.
`-y` takes codegraph's defaults for its prompts: when codegraph cannot watch files in the folder,
that default installs git hooks that sync after commit, pull and checkout.

The composer does not tell a plugin which workspace it belongs to, so the attachment search covers
every open workspace's index and names the project in each row when more than one is indexed.

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test
paseo plugin install "$(pwd)"
paseo plugin reload codegraph
```

Parsers and grouping live in `shared/parse.ts` with tests against real CLI output in
`shared/fixtures/`.
