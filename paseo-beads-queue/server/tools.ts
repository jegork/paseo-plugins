import { defineAgentTool, type AgentToolDefinition, type AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { ProjectConfig } from "../shared/beads";
import * as beads from "./beads";

const AGENT_ACTOR = "paseo-agent";

async function attempt(task: () => Promise<AgentToolResult>): Promise<AgentToolResult> {
  try {
    return await task();
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}

// close and block act only on the dispatched issue; show and comment may reach other issues in the same project
export function issueTools(project: ProjectConfig, issueId: string): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "beads_show",
      title: "Show Beads issue",
      description: `Show a Beads issue with its comments. Defaults to your issue ${issueId}.`,
      input: z.object({ id: z.string().optional().describe("Issue id in this project; omit for your own issue") }),
      execute: ({ id }) => attempt(async () => {
        const { issue, comments } = await beads.show(project, id ?? issueId);
        return { text: beads.issueText(project, issue, comments), structuredContent: { issue, comments } };
      }),
    }),
    defineAgentTool({
      name: "beads_comment",
      title: "Comment on Beads issue",
      description: `Add a comment to a Beads issue. Defaults to your issue ${issueId}.`,
      input: z.object({
        text: z.string().min(1),
        id: z.string().optional().describe("Issue id in this project; omit for your own issue"),
      }),
      execute: ({ text, id }) => attempt(async () => {
        await beads.addComment(project, id ?? issueId, text, AGENT_ACTOR);
        return { text: `Commented on ${id ?? issueId}` };
      }),
    }),
    defineAgentTool({
      name: "beads_close",
      title: "Close Beads issue",
      description: `Close your issue ${issueId} once the work is committed and verified.`,
      input: z.object({ reason: z.string().min(1).describe("Specific proof that the work is complete") }),
      execute: ({ reason }) => attempt(async () => {
        await beads.close(project, issueId, reason, AGENT_ACTOR);
        return { text: `Closed ${issueId}` };
      }),
    }),
    defineAgentTool({
      name: "beads_block",
      title: "Block Beads issue",
      description: `Mark your issue ${issueId} as blocked and record what blocks it. The issue stays open for a human.`,
      input: z.object({ reason: z.string().min(1).describe("What blocks you") }),
      execute: ({ reason }) => attempt(async () => {
        await beads.addComment(project, issueId, reason, AGENT_ACTOR);
        await beads.setStatus(project, issueId, "blocked", AGENT_ACTOR);
        return { text: `Blocked ${issueId}` };
      }),
    }),
    defineAgentTool({
      name: "beads_create",
      title: "Create Beads issue",
      description: "File a new issue in this project's Beads queue for work outside your current issue.",
      input: z.object({
        title: z.string().min(1),
        description: z.string().optional(),
        priority: z.number().int().min(0).max(4).optional().describe("0 is highest, 2 is the default"),
        type: z.string().optional().describe("task, bug, feature, ..."),
      }),
      execute: (input) => attempt(async () => {
        const issue = await beads.create(project, input);
        return { text: `Created ${issue.id}: ${issue.title}`, structuredContent: { issue } };
      }),
    }),
  ];
}
