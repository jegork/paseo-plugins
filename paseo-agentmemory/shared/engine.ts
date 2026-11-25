import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const engineStatus = z.object({
  state: z.enum(["checking", "up", "starting", "down"]),
  reason: z.string().optional(),
  // epoch ms of the last change
  since: z.number(),
});

export type EngineStatus = z.infer<typeof engineStatus>;

export const getEngineStatus = defineRpc({ name: "agentmemory.engine.status", input: z.object({}), output: engineStatus });

// starts a local engine now, skipping the wait after a failed start
export const startEngine = defineRpc({ name: "agentmemory.engine.start", input: z.object({}), output: engineStatus });

// the status on subscribe and after every change
export const watchEngineStatus = defineSubscription({ name: "agentmemory.engine.watch", input: z.object({}), event: engineStatus });
