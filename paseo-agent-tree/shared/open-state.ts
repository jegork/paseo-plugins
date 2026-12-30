import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const openStateSchema = z.object({
  // projects, workspaces and agents the user closed
  collapsed: z.array(z.string()).default([]),
  // older sections start closed, so this holds the ones the user opened
  expanded: z.array(z.string()).default([]),
  // the environment tab shown on this device
  environment: z.string().default("all"),
  view: z.enum(["tree", "inbox"]).default("tree"),
  inboxSubagents: z.boolean().default(false),
  summaryExpanded: z.boolean().optional(),
});

export type OpenState = z.output<typeof openStateSchema>;

export const openStateSettings = defineSettings({ id: "open-state", scope: "device", version: 1, schema: openStateSchema });

// leave room for every workspace in a full directory plus the user's individual branch folds
export const MAX_KEYS = 1500;

/** Sets a value rather than toggling it, so applying an op a second time changes nothing. */
export type OpenOp =
  | { readonly list: "collapsed" | "expanded"; readonly key: string; readonly on: boolean }
  | { readonly workspaces: readonly string[]; readonly on: boolean }
  | { readonly environment: string }
  | { readonly view: OpenState["view"] }
  | { readonly inboxSubagents: boolean }
  | { readonly summaryExpanded: boolean };

export function applyOpenOps(state: OpenState, ops: readonly OpenOp[]): OpenState {
  return ops.reduce<OpenState>((current, op) => {
    if ("environment" in op) return { ...current, environment: op.environment };
    if ("view" in op) return { ...current, view: op.view };
    if ("inboxSubagents" in op) return { ...current, inboxSubagents: op.inboxSubagents };
    if ("summaryExpanded" in op) return { ...current, summaryExpanded: op.summaryExpanded };
    if ("workspaces" in op) {
      const keys = new Set(op.workspaces);
      const rest = current.collapsed.filter((key) => !keys.has(key));
      return { ...current, collapsed: op.on ? [...rest, ...keys].slice(-MAX_KEYS) : rest };
    }
    const { list, key, on } = op;
    const rest = current[list].filter((candidate) => candidate !== key);
    return { ...current, [list]: on ? [...rest, key].slice(-MAX_KEYS) : rest };
  }, state);
}
