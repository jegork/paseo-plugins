import { describe, expect, test } from "vitest";
import { collectObservations, configFromEnv, formatRecall, memoryMcpServer, needsOlder, providerId, recallQuery, resolveSecret, sessionSummary, toolFields, truncate, withRecall, type TimelineEntry } from "./bridge";

const shell = (status: "completed" | "failed" | "running", output = "ok"): any => ({
  type: "tool_call",
  callId: "c1",
  name: "bash",
  status,
  error: status === "failed" ? { message: "boom" } : null,
  detail: { type: "shell", command: "ls", cwd: "/p", output, exitCode: status === "failed" ? 1 : 0 },
});

describe("providerId", () => {
  test("keeps the provider before the model", () => {
    expect(providerId("omp/openai-codex/gpt-6-astra")).toBe("omp");
    expect(providerId("omp")).toBe("omp");
    expect(providerId("omp-plugin")).toBe("omp-plugin");
  });
});

describe("toolFields", () => {
  test("splits a shell call into command input and output with exit code", () => {
    expect(toolFields(shell("completed"))).toEqual({
      tool_name: "bash",
      tool_input: { command: "ls", cwd: "/p" },
      tool_output: "ok\n[exit 0]",
    });
  });

  test("appends the failure to the output of a failed call", () => {
    expect(toolFields(shell("failed")).tool_output).toBe('ok\n[exit 1]\n[failed] {"message":"boom"}');
  });

  test("bounds output like the hooks do", () => {
    const out = toolFields(shell("completed", "x".repeat(10_000))).tool_output;
    expect(out.length).toBeLessThan(8_100);
    expect(out).toMatch(/truncated 2009 chars/);
  });

  test("handles every detail type without throwing", () => {
    const details = [
      { type: "read", filePath: "a.ts", content: "x" },
      { type: "edit", filePath: "a.ts", oldString: "a", newString: "b", unifiedDiff: "-a+b" },
      { type: "write", filePath: "a.ts", content: "z" },
      { type: "search", query: "q", filePaths: ["a", "b"] },
      { type: "fetch", url: "https://x", result: "r" },
      { type: "sub_agent", description: "d", log: "l" },
      { type: "plan", text: "t" },
      { type: "unknown", input: { a: 1 }, output: { b: 2 } },
      { type: "worktree_setup", worktreePath: "/w", branchName: "b", log: "", commands: [] },
    ];
    for (const detail of details) {
      const f = toolFields({ type: "tool_call", callId: "x", name: "t", status: "completed", error: null, detail } as any);
      expect(typeof f.tool_output).toBe("string");
      expect(f.tool_input).toBeDefined();
    }
    expect(toolFields({ type: "tool_call", callId: "x", name: "t", status: "completed", error: null, detail: { type: "search", query: "q", filePaths: ["a", "b"] } } as any).tool_output).toBe("a\nb");
  });
});

describe("collectObservations", () => {
  const opts = { prompts: true, tools: true };
  const at = (seqStart: number, item: any, seqEnd = seqStart): TimelineEntry => ({ seqStart, seqEnd, item });
  const call = (id: string, status: "completed" | "failed" | "running") => ({ ...shell(status), callId: id });
  const hooks = (r: { observations: { hookType: string }[] }) => r.observations.map((o) => o.hookType);

  test("first turn sends its prompt and finished calls, skips reasoning, and records the highest seq", () => {
    const r = collectObservations(
      [at(1, { type: "user_message", text: "fix the bug" }), at(2, { type: "reasoning", text: "…" }), at(3, call("c1", "completed"), 5), at(6, { type: "assistant_message", text: "done" })],
      "e1",
      null,
      opts,
    );
    expect(hooks(r)).toEqual(["prompt_submit", "post_tool_use"]);
    expect(r.cursor).toEqual({ epoch: "e1", seq: 6, pending: [] });
  });

  test("without a cursor (daemon restart) only the latest turn is sent, not the history in the window", () => {
    const r = collectObservations(
      [at(1, { type: "user_message", text: "old" }), at(2, call("old", "completed")), at(3, { type: "user_message", text: "new" }), at(4, call("c2", "completed"))],
      "e1",
      null,
      opts,
    );
    expect(r.observations.map((o) => o.data)).toEqual([{ prompt: "new" }, expect.objectContaining({ tool_name: "bash" })]);
  });

  test("a window with no user message and no cursor sends everything in it", () => {
    expect(hooks(collectObservations([at(7, call("c1", "completed"))], "e1", null, opts))).toEqual(["post_tool_use"]);
  });

  test("skips entries the cursor already covers, even when entries arrive out of order", () => {
    const r = collectObservations(
      [at(4, { type: "user_message", text: "next" }), at(1, { type: "user_message", text: "old" }), at(2, call("c1", "completed"))],
      "e1",
      { epoch: "e1", seq: 3, pending: [] },
      opts,
    );
    expect(r.observations.map((o) => o.data)).toEqual([{ prompt: "next" }]);
    expect(r.cursor.seq).toBe(4);
  });

  test("a call still running at turn end is held back, then sent once it completes, even before the cursor", () => {
    const first = collectObservations([at(1, { type: "user_message", text: "go" }), at(2, call("c1", "running"))], "e1", null, opts);
    expect(hooks(first)).toEqual(["prompt_submit"]);
    expect(first.cursor).toEqual({ epoch: "e1", seq: 2, pending: ["c1"] });
    // projected entries keep the call at its original position once it finishes
    const second = collectObservations([at(1, { type: "user_message", text: "go" }), at(2, call("c1", "completed"))], "e1", first.cursor, opts);
    expect(hooks(second)).toEqual(["post_tool_use"]);
    expect(second.cursor.pending).toEqual([]);
    const third = collectObservations([at(2, call("c1", "completed"))], "e1", second.cursor, opts);
    expect(hooks(third)).toEqual([]);
  });

  test("a call that never shows up again stays pending instead of being dropped", () => {
    const r = collectObservations([at(9, { type: "user_message", text: "hi" })], "e1", { epoch: "e1", seq: 8, pending: ["gone"] }, opts);
    expect(r.cursor.pending).toEqual(["gone"]);
  });

  test("a new epoch (rewind or replacement) restarts from the latest turn and forgets pending calls", () => {
    const r = collectObservations(
      [at(1, { type: "user_message", text: "a" }), at(2, call("c1", "completed")), at(3, { type: "user_message", text: "b" })],
      "e2",
      { epoch: "e1", seq: 50, pending: ["c1"] },
      opts,
    );
    expect(r.observations.map((o) => o.data)).toEqual([{ prompt: "b" }]);
    expect(r.cursor).toEqual({ epoch: "e2", seq: 3, pending: [] });
  });

  test("an empty window keeps the cursor", () => {
    expect(collectObservations([], "e1", { epoch: "e1", seq: 5, pending: ["c"] }, opts).cursor).toEqual({ epoch: "e1", seq: 5, pending: ["c"] });
  });

  test("honours the capture switches and skips blank prompts", () => {
    const entries = [at(1, { type: "user_message", text: "   " }), at(2, { type: "user_message", text: "x" }), at(3, call("c1", "failed"))];
    expect(hooks(collectObservations(entries, "e1", { epoch: "e1", seq: 0, pending: [] }, opts))).toEqual(["prompt_submit", "post_tool_use"]);
    expect(hooks(collectObservations(entries, "e1", { epoch: "e1", seq: 0, pending: [] }, { prompts: false, tools: true }))).toEqual(["post_tool_use"]);
  });
});

describe("needsOlder", () => {
  const at = (seqStart: number, type = "assistant_message"): TimelineEntry => ({ seqStart, seqEnd: seqStart, item: { type, text: "x" } as any });

  test("with a cursor, pages back only while the window starts after it", () => {
    expect(needsOlder([at(5)], "e1", { epoch: "e1", seq: 4, pending: [] })).toBe(false);
    expect(needsOlder([at(6)], "e1", { epoch: "e1", seq: 4, pending: [] })).toBe(true);
  });

  test("without a cursor for this epoch, pages back until a user message is in the window", () => {
    expect(needsOlder([at(6)], "e1", null)).toBe(true);
    expect(needsOlder([at(6, "user_message")], "e2", { epoch: "e1", seq: 99, pending: [] })).toBe(false);
  });
});

describe("memoryMcpServer", () => {
  test("passes the engine url, and the secret only when set", () => {
    expect(memoryMcpServer({ url: "http://m:1", providers: [] })).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", "@agentmemory/mcp"],
      env: { AGENTMEMORY_URL: "http://m:1" },
    });
    expect(memoryMcpServer({ url: "http://m:1", providers: [], secret: "s" }).env).toEqual({ AGENTMEMORY_URL: "http://m:1", AGENTMEMORY_SECRET: "s" });
  });
});

describe("truncate", () => {
  test("leaves short text alone", () => {
    expect(truncate("abc")).toBe("abc");
  });
});

describe("configFromEnv", () => {
  test("defaults to the local engine and the omp providers", () => {
    expect(configFromEnv({})).toEqual({ url: "http://localhost:3111", providers: ["omp", "omp-plugin"] });
  });

  test("reads the secret, ignoring a blank one", () => {
    expect(configFromEnv({ AGENTMEMORY_SECRET: " s " }).secret).toBe("s");
    expect(configFromEnv({ AGENTMEMORY_SECRET: "  " })).not.toHaveProperty("secret");
  });

  test("reads overrides and trims a trailing slash", () => {
    expect(configFromEnv({ AGENTMEMORY_URL: "http://10.0.0.2:3111/", PASEO_AGENTMEMORY_PROVIDERS: " omp , pi " })).toEqual({
      url: "http://10.0.0.2:3111",
      providers: ["omp", "pi"],
    });
  });
});

describe("recallQuery", () => {
  test("uses the title without a bracketed prefix, else the directory name", () => {
    expect(recallQuery({ title: "[Handoff] Fix memory erasure replay", cwd: "/p/x" })).toBe("Fix memory erasure replay");
    expect(recallQuery({ title: null, cwd: "/Users/me/projects/liesbeth/" })).toBe("liesbeth");
  });
});

describe("formatRecall", () => {
  test("keeps scored hits above the floor, flattens whitespace and bounds each line", () => {
    const block = formatRecall([
      { observation: { title: "Erasure fix", narrative: "Restructured\n\n account   deletion." }, score: 0.9 },
      { observation: { title: "Facts only", facts: ["a", "b", "c", "d"] }, score: 0.8 },
      { observation: "ignored", score: 0.05 },
      { observation: { content: "x".repeat(700) }, score: 0.5 },
    ]);
    expect(block).toContain("- Erasure fix: Restructured account deletion.");
    expect(block).toContain("- Facts only: a; b; c");
    expect(block).not.toContain("ignored");
    expect(block?.split("\n").filter((l) => l.startsWith("- ")).length).toBe(3);
    expect(block).toMatch(/…$/);
  });

  test("returns null when nothing qualifies", () => {
    expect(formatRecall([])).toBeNull();
    expect(formatRecall([{ observation: "", score: 1 }])).toBeNull();
  });

  test("withRecall appends to an existing system prompt or stands alone", () => {
    expect(withRecall("Be terse.", "## Memory")).toBe("Be terse.\n\n## Memory");
    expect(withRecall(undefined, "## Memory")).toBe("## Memory");
  });
});

describe("sessionSummary", () => {
  test("reads a consolidated summary and ignores sessions without one", () => {
    expect(sessionSummary({ id: "s", summary: { title: "T", narrative: "N", keyDecisions: ["d", 3], concepts: ["c"], filesModified: [], observationCount: 4, createdAt: "2026-09-14T10:00:00Z" } })).toEqual({
      title: "T", narrative: "N", keyDecisions: ["d"], concepts: ["c"], filesModified: [], observationCount: 4, createdAt: "2026-09-14T10:00:00Z",
    });
    expect(sessionSummary({ id: "s" })).toBeNull();
    expect(sessionSummary(null)).toBeNull();
  });
});

describe("resolveSecret", () => {
  const HOME = "/home/u";
  const files = (map: Record<string, string>) => (path: string) => map[path] ?? null;
  const local = "http://localhost:3111";

  test("an explicit AGENTMEMORY_SECRET wins without reading any file", () => {
    const read = () => {
      throw new Error("read");
    };
    expect(resolveSecret(local, { AGENTMEMORY_SECRET: " s " }, read, HOME)).toBe("s");
  });

  test("falls back to the secret file the engine writes, trimmed", () => {
    expect(resolveSecret(local, {}, files({ "/home/u/.agentmemory/secret": "abc\n" }), HOME)).toBe("abc");
  });

  test("prefers AGENTMEMORY_SECRET in the engine's .env over the secret file, last line winning", () => {
    const env = "# AGENTMEMORY_SECRET=commented\nexport AGENTMEMORY_SECRET='first'\nOTHER=x\nAGENTMEMORY_SECRET=\"second\" # note\n";
    const read = files({ "/home/u/.agentmemory/.env": env, "/home/u/.agentmemory/secret": "file" });
    expect(resolveSecret(local, {}, read, HOME)).toBe("second");
  });

  test("honours AGENTMEMORY_ENV_FILE and AGENTMEMORY_DATA_DIR", () => {
    expect(resolveSecret(local, { AGENTMEMORY_ENV_FILE: "/e/.env" }, files({ "/e/.env": "AGENTMEMORY_SECRET=e" }), HOME)).toBe("e");
    expect(resolveSecret(local, { AGENTMEMORY_DATA_DIR: "/d" }, files({ "/d/secret": "d" }), HOME)).toBe("d");
  });

  test("ignores unexpanded placeholders and blanks", () => {
    const read = files({ "/home/u/.agentmemory/.env": "AGENTMEMORY_SECRET=${user_config.agentmemory_secret}", "/home/u/.agentmemory/secret": "  " });
    expect(resolveSecret(local, { AGENTMEMORY_SECRET: "${x}" }, read, HOME)).toBeUndefined();
  });

  test("never sends a local secret to a remote engine or in explicit credential mode", () => {
    const read = files({ "/home/u/.agentmemory/secret": "abc" });
    expect(resolveSecret("http://10.0.0.2:3111", {}, read, HOME)).toBeUndefined();
    expect(resolveSecret(local, { AGENTMEMORY_CREDENTIAL_MODE: "explicit" }, read, HOME)).toBeUndefined();
  });

  test("treats 127.x and [::1] as local", () => {
    const read = files({ "/home/u/.agentmemory/secret": "abc" });
    expect(resolveSecret("http://127.0.0.2:3111", {}, read, HOME)).toBe("abc");
    expect(resolveSecret("http://[::1]:3111", {}, read, HOME)).toBe("abc");
  });
});
