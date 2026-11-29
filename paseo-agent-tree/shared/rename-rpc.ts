import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const suggestion = z.object({
  agentId: z.string(),
  turnId: z.string(),
  oldTitle: z.string(),
  title: z.string(),
});

export const listRenameSuggestions = defineRpc({
  name: "tree.renames.list",
  input: z.object({}),
  output: z.array(suggestion),
});

export const resolveRenameSuggestion = defineRpc({
  name: "tree.renames.resolve",
  input: z.object({ agentId: z.string(), turnId: z.string(), action: z.enum(["rename", "dismiss"]) }),
  output: z.object({ applied: z.boolean() }),
});

export const checkClefConnection = defineRpc({
  name: "tree.renames.check-connection",
  input: z.object({}),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true) }),
    z.object({ ok: z.literal(false), message: z.string() }),
  ]),
});

export type RenameSuggestion = z.output<typeof suggestion>;
