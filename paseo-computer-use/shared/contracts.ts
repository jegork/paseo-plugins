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


export const SWITCH_KIND = "switch";
export const SWITCH_VERSION = 1;

export const switchItemSchema = switchResultSchema;

export const HOLD_KIND = "hold";
export const HOLD_VERSION = 1;

export const holdState = z.enum(["pending", "running", "approved", "rejected", "expired", "failed"]);
export type HoldState = z.infer<typeof holdState>;

export const holdCardSchema = z.object({
  id: z.string(),
  tool: z.string(),
  action: z.string(),
  app: z.string().nullable(),
  detail: z.string().nullable(),
  /** the full text a type or set-value call would enter */
  text: z.string().nullable(),
  /** a small data: URI of the target window, when one was cheap to take */
  thumbnail: z.string().nullable(),
  state: holdState,
  error: z.string().nullable(),
  expiresAt: z.string(),
  /** the card offers "allow this app for 10 minutes" */
  grantable: z.boolean(),
  /** set when the user approved with the app grant */
  grantUntil: z.string().nullable(),
  /** set only on the copy in a parent agent's timeline */
  requestedBy: z.string().optional(),
});
export type HoldCard = z.infer<typeof holdCardSchema>;

export const decideHoldRpc = defineRpc({
  name: "computer-use.hold.decide",
  input: z.object({ agentId: z.string(), id: z.string(), decision: z.enum(["approve", "approve-app", "reject"]) }),
  // expired also covers ids the server forgot when the plugin reloaded
  output: z.object({ status: z.enum(["accepted", "expired"]) }),
});
