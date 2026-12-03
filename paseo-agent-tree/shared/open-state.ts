import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const openStateSchema = z.object({
  // projects, workspaces and agents the user closed
  collapsed: z.array(z.string()).default([]),
  // older sections start closed, so this holds the ones the user opened
  expanded: z.array(z.string()).default([]),
  // the environment tab shown on this device
  environment: z.string().default("all"),
});

export type OpenState = z.output<typeof openStateSchema>;

export const openStateSettings = defineSettings({ id: "open-state", scope: "device", version: 1, schema: openStateSchema });

export const MAX_KEYS = 500;

/** Sets a value rather than toggling it, so applying an op a second time changes nothing. */
export type OpenOp =
  | { readonly list: "collapsed" | "expanded"; readonly key: string; readonly on: boolean }
  | { readonly environment: string };

export function applyOpenOps(state: OpenState, ops: readonly OpenOp[]): OpenState {
  return ops.reduce<OpenState>((current, op) => {
    if ("environment" in op) return { ...current, environment: op.environment };
    const { list, key, on } = op;
    const rest = current[list].filter((candidate) => candidate !== key);
    return { ...current, [list]: on ? [...rest, key].slice(-MAX_KEYS) : rest };
  }, state);
}
