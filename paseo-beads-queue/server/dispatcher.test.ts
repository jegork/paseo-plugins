import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PluginHandlerContext, PluginHookAgent } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { ProjectConfig } from "../shared/beads";

type PaseoApi = PluginHandlerContext["paseo"];

const hasBr = (() => {
  try {
    execFileSync("br", ["--version"]);
    return true;
  } catch {
    return false;
  }
})();

// config.ts resolves PASEO_HOME at import time, so modules load after it is pointed at a temp dir
process.env.PASEO_HOME = mkdtempSync(join(tmpdir(), "beads-queue-home-"));
const beads = await import("./beads");
const config = await import("./config");
const { Dispatcher } = await import("./dispatcher");

function fakePaseo(tail: () => Promise<AgentTimelineItem[]>): PaseoApi {
  return {
    agents: {
      ref: () => ({
        timeline: {
          refetch: async () => ({ entries: (await tail()).map((item, seq) => ({ item, seqStart: seq, seqEnd: seq })) }),
          append: async () => ({ seq: 0, epoch: "e" }),
        },
      }),
    },
    workspaces: { ref: () => ({ refresh: async () => ({ gitRuntime: { currentBranch: "feat/beads-work" } }) }) },
  } as unknown as PaseoApi;
}

describe.skipIf(!hasBr)("Dispatcher.onTurnEnded", () => {
  let project: ProjectConfig;
  let issueId: string;
  const agent: PluginHookAgent = { id: "agent-1", workspaceId: "ws-1", parentAgentId: null, provider: "claude", cwd: "/x", title: null, metadata: {}, background: false };

  beforeAll(async () => {
    project = config.defaultProject(mkdtempSync(join(tmpdir(), "beads-queue-proj-")));
    config.saveConfig({ ...config.loadConfig(), projects: [project] });
    await beads.ensureInitialized(project);
  });

  beforeEach(async () => {
    issueId = (await beads.create(project, { title: "fix the thing" })).id;
    await beads.claim(project, issueId, "paseo");
    config.saveState({
      active: [{ issueId, root: project.root, agentId: agent.id, workspaceId: "ws-1", startedAt: new Date().toISOString() }],
    });
  });

  const lastComment = async () => (await beads.show(project, issueId)).comments.at(-1)?.text ?? "";

  it("comments the agent's last output from the fetched tail when the event timeline is empty", async () => {
    const dispatcher = new Dispatcher(fakePaseo(async () => [{ type: "assistant_message", text: "I changed parser.ts but tests still fail" }]));
    await dispatcher.onTurnEnded(agent, { kind: "completed" });
    const text = await lastComment();
    expect(text).toContain("turn ended without closing the issue");
    expect(text).toContain("I changed parser.ts but tests still fail");
    expect(text).toContain("feat/beads-work");
  });

  it("keeps only output after the last prompt and leaves out plugin rows", async () => {
    const dispatcher = new Dispatcher(fakePaseo(async () => [
      { type: "user_message", text: "the issue prompt" },
      { type: "plugin", id: `beads-${issueId}`, kind: "beads-issue", version: 1, data: { issueId }, pluginId: "paseo-beads-queue" },
      { type: "assistant_message", text: "second " },
      { type: "assistant_message", text: "half" },
    ]));
    await dispatcher.onTurnEnded(agent, { kind: "completed" });
    const text = await lastComment();
    expect(text).toContain("second half");
    expect(text).not.toContain("the issue prompt");
    expect(text).not.toContain("beads-issue");
  });

  it("still records the outcome and releases the dispatch when fetching the timeline fails", async () => {
    const dispatcher = new Dispatcher(fakePaseo(async () => {
      throw new Error("agent not loaded");
    }));
    await dispatcher.onTurnEnded(agent, { kind: "completed" });
    expect(await lastComment()).toContain("(no text output)");
    expect(config.loadState().active).toEqual([]);
  });

  it("does not post the last output when the agent closed its issue", async () => {
    await beads.close(project, issueId, "done", "paseo-agent");
    const dispatcher = new Dispatcher(fakePaseo(async () => [{ type: "assistant_message", text: "SHOULD NOT APPEAR" }]));
    await dispatcher.onTurnEnded(agent, { kind: "completed" });
    expect(await lastComment()).toBe("Work is committed on branch feat/beads-work, not pushed.");
  });
});
