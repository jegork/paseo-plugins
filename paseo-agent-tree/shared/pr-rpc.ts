import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const prState = z.enum(["open", "draft", "merged", "closed"]);

export const resolvePrAgents = defineRpc({
  name: "agent-tree.pr.resolve",
  input: z.object({ text: z.string(), workspaceId: z.string().optional() }),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(false), error: z.string() }),
    z.object({
      ok: z.literal(true),
      pr: z.object({
        forge: z.enum(["github", "azure"]),
        repo: z.string(),
        number: z.number(),
        title: z.string(),
        url: z.string(),
        state: prState,
        branch: z.string(),
      }),
      /** activity means an agent's recent timeline names the branch, not that a workspace was on it */
      matchedBy: z.enum(["branch", "activity"]),
      agents: z.array(
        z.object({
          agentId: z.string(),
          title: z.string().nullable(),
          status: z.string(),
          updatedAt: z.string(),
          workspaceId: z.string(),
          workspaceName: z.string(),
          projectName: z.string(),
          archived: z.boolean(),
        }),
      ),
    }),
  ]),
});

export const azurePrBadges = defineRpc({
  name: "agent-tree.pr.azure-badges",
  input: z.object({
    workspaces: z.array(z.object({
      workspaceId: z.string(),
      remoteUrl: z.string(),
      branch: z.string(),
      directory: z.string().optional(),
      // a worktree of its own; a shared checkout's reflog is every workspace's history at once
      history: z.boolean().optional(),
    })),
  }),
  output: z.object({
    badges: z.record(z.string(), z.object({ number: z.number(), state: prState, more: z.number() })),
  }),
});
