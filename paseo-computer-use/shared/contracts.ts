import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** agent metadata key; `true` means computer use is on, a missing key means off */
export const METADATA_KEY = "computerUse.enabled";

export const switchResultSchema = z.object({
  enabled: z.boolean(),
  /**
   * now: session reopened; after-turn: reopens when the running turn ends; next-open: the agent is
   * not open; reopen-failed: stored, but the open session still runs as before
   */
  applied: z.enum(["now", "after-turn", "next-open", "reopen-failed"]),
});
export type SwitchResult = z.infer<typeof switchResultSchema>;

export const setComputerUseRpc = defineRpc({
  name: "computer-use.set",
  input: z.object({ agentId: z.string().min(1), enabled: z.boolean() }),
  output: switchResultSchema,
});

export const stopComputerUseRpc = defineRpc({
  name: "computer-use.stop-all",
  input: z.object({}),
  output: z.object({ stopped: z.number(), failed: z.number() }),
});

const permissionsSchema = z.object({ accessibility: z.boolean().nullable(), screenRecording: z.boolean().nullable() });

export const statusRpc = defineRpc({
  name: "computer-use.status",
  input: z.object({ refresh: z.boolean().optional() }),
  output: z.object({
    driver: z.object({
      installed: z.boolean(),
      version: z.string().nullable(),
      binary: z.string().nullable(),
      permissions: permissionsSchema.nullable(),
      error: z.string().nullable(),
    }),
    enabledAgents: z.array(z.string()),
  }),
});

export const ACTION_KIND = "action";
export const ACTION_VERSION = 1;

export const actionItemSchema = z.object({
  tool: z.string(),
  kind: z.enum(["read", "act"]),
  action: z.string(),
  app: z.string().nullable(),
  detail: z.string().nullable(),
  status: z.enum(["running", "completed", "failed", "canceled"]),
  error: z.string().nullable(),
  /** the result held an image; Paseo shows it as its own message right after this row */
  screenshot: z.boolean(),
});
export type ActionItem = z.infer<typeof actionItemSchema>;

export const APPROVAL_KIND = "approval";
export const APPROVAL_VERSION = 1;

export const approvalItemSchema = z.object({
  tool: z.string(),
  action: z.string(),
  app: z.string().nullable(),
  detail: z.string().nullable(),
  outcome: z.enum(["allowed-read", "asked"]),
});
export type ApprovalItem = z.infer<typeof approvalItemSchema>;

export const SWITCH_KIND = "switch";
export const SWITCH_VERSION = 1;

export const switchItemSchema = switchResultSchema;
