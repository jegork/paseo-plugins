import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const segment = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export const engineSchema = z.enum(["mlx-serve", "splash"]);
export type ServerEngine = z.infer<typeof engineSchema>;

export const engineOf = (server: { engine?: ServerEngine }): ServerEngine => server.engine ?? "mlx-serve";

export const kvQuantSchema = z.enum(["off", "4", "8"]);
export type KvQuant = z.infer<typeof kvQuantSchema>;

const byteBudgetSchema = z.string().regex(/^(?:0|off|[1-9]\d*(?:KB|MB|GB))$/, "Use a size like 8GB, 512MB, 0, or off.");

export const serverSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Use 1 to 40 lowercase letters, digits or dashes."),
  engine: engineSchema.optional(),
  // org/name under ~/.mlx-serve/models; never a path that climbs out of it or reads as a flag
  model: z
    .string()
    .refine((value) => {
      const parts = value.split("/");
      return parts.length === 2 && parts.every((part) => segment.test(part) && part !== "..");
    }, "Use the org/name of a model in ~/.mlx-serve/models."),
  port: z.number().int().min(1024, "Ports below 1024 are refused.").max(65535),
  ctxSize: z.number().int().positive().optional(),
  kvQuant: kvQuantSchema.optional(),
  prefixCacheMem: byteBudgetSchema.optional(),
  prefixCacheDisk: byteBudgetSchema.optional(),
  prefillChunk: z.number().int().positive().optional(),
  keepRunning: z.boolean().default(false),
});

export type ServerConfig = z.output<typeof serverSchema>;

export const DEFAULT_SERVERS: ServerConfig[] = [
  { name: "clef", model: "mlx-community/clef-flash-4bit", port: 11235, keepRunning: true },
];

export const mlxSettingsSchema = z
  .object({ servers: z.array(serverSchema).default(DEFAULT_SERVERS) })
  .superRefine(({ servers }, ctx) => {
    const names = new Set<string>();
    const ports = new Set<number>();
    for (const server of servers) {
      if (names.has(server.name)) ctx.addIssue({ code: "custom", message: `Two servers are named ${server.name}.`, path: ["servers"] });
      if (ports.has(server.port)) ctx.addIssue({ code: "custom", message: `Two servers use port ${server.port}.`, path: ["servers"] });
      names.add(server.name);
      ports.add(server.port);
    }
  });

/** After a stop: the server list with that server's keep running off, or null when nothing changes. */
export function keepStopped(configs: readonly ServerConfig[], name: string): ServerConfig[] | null {
  if (!configs.some((config) => config.name === name && config.keepRunning)) return null;
  return configs.map((config) => (config.name === name ? { ...config, keepRunning: false } : config));
}

/** What ~/.mlx-serve/paseo-servers.json holds, for tools outside this plugin that need a model's address. */
export function statusFile(servers: readonly (ServerConfig & { state: ServerState })[], now: number) {
  return {
    version: 1 as const,
    updatedAt: new Date(now).toISOString(),
    servers: servers.map(({ name, engine, model, port, state, keepRunning }) => ({
      name,
      ...(engine ? { engine } : {}),
      model,
      baseUrl: `http://127.0.0.1:${port}`,
      state,
      keepRunning,
    })),
  };
}

/** The list in ~/.mlx-serve/servers.json. When the file is invalid, `servers` is the last valid list and `error` says why. */
export const getServerList = defineRpc({
  name: "mlx.config",
  input: z.object({}),
  output: z.object({ servers: z.array(serverSchema), revision: z.string(), error: z.string().optional() }),
});

/** Saves the list only if the file is still at `revision`; otherwise it was changed elsewhere and must be reloaded. */
export const saveServerList = defineRpc({
  name: "mlx.config.save",
  input: z.object({ servers: z.array(serverSchema), revision: z.string() }),
  output: z.object({ ok: z.boolean(), error: z.string().optional(), revision: z.string() }),
});

export const serverState = z.enum(["checking", "running", "starting", "stopped", "failed"]);
export type ServerState = z.infer<typeof serverState>;

export const serverStatusSchema = z.object({
  name: z.string(),
  engine: engineSchema.optional(),
  model: z.string(),
  port: z.number(),
  ctxSize: z.number().optional(),
  kvQuant: kvQuantSchema.optional(),
  prefixCacheMem: z.string().optional(),
  prefixCacheDisk: z.string().optional(),
  prefillChunk: z.number().optional(),
  keepRunning: z.boolean(),
  baseUrl: z.string(),
  state: serverState,
  reason: z.string().optional(),
  // something else started it, like a terminal; stopping it asks first
  adopted: z.boolean(),
  pid: z.number().optional(),
  // MLX active memory from /props
  memoryBytes: z.number().optional(),
  since: z.number(),
});

export type ServerStatus = z.infer<typeof serverStatusSchema>;

/** Where each configured model server is and whether it answers; other plugins ask this instead of hardcoding a port. */
export const listServers = defineRpc({
  name: "mlx.servers",
  input: z.object({}),
  output: z.object({
    servers: z.array(serverStatusSchema),
    // whole-GPU load from the last sample, and since when it has stayed at 90% or more
    load: z.object({ gpu: z.number().optional(), busySince: z.number().optional() }).optional(),
  }),
});

export const serverAction = defineRpc({
  name: "mlx.server.action",
  input: z.object({ name: z.string(), action: z.enum(["start", "stop", "restart"]), confirm: z.boolean().default(false) }),
  output: z.object({ ok: z.boolean(), message: z.string(), needsConfirm: z.boolean().default(false) }),
});

export const serverLog = defineRpc({
  name: "mlx.server.log",
  input: z.object({ name: z.string(), lines: z.number().int().min(1).max(500).default(80) }),
  output: z.object({ path: z.string(), lines: z.array(z.string()), startPath: z.string(), startLines: z.array(z.string()) }),
});

export const modelSchema = z.object({ name: z.string(), type: z.string(), size: z.string() });
export type DownloadedModel = z.infer<typeof modelSchema>;

export const listModels = defineRpc({
  name: "mlx.models",
  input: z.object({}),
  output: z.object({ models: z.array(modelSchema), error: z.string().optional() }),
});

export const pullSchema = z.object({
  ref: z.string(),
  state: z.enum(["running", "done", "failed"]),
  line: z.string(),
  percent: z.number().optional(),
  startedAt: z.number(),
});
export type Pull = z.infer<typeof pullSchema>;

export const startPull = defineRpc({
  name: "mlx.pull.start",
  input: z.object({ ref: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

export const listPulls = defineRpc({ name: "mlx.pulls", input: z.object({}), output: z.object({ pulls: z.array(pullSchema) }) });

/** The cards to draw: the saved list, each with its reported status, or "checking" until the server side reports it. */
export function serverCards(configs: readonly ServerConfig[], statuses: readonly ServerStatus[], now: number): ServerStatus[] {
  return configs.map((config) => {
    const status = statuses.find((candidate) => candidate.name === config.name && candidate.port === config.port);
    const baseUrl = `http://127.0.0.1:${config.port}`;
    return status ? { ...status, ...config, baseUrl } : { ...config, baseUrl, state: "checking", adopted: false, since: now };
  });
}
