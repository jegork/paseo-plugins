import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const SWITCHES = ["claude", "codex", "omp"] as const;
export const toolSchema = z.enum(SWITCHES);
export type SwitchName = z.infer<typeof toolSchema>;
export const TOOL_LABEL: Record<SwitchName, string> = { claude: "Claude", codex: "Codex", omp: "omp" };

/** who loads a skill: the agent or you, only you, or only the agent */
export const invocationSchema = z.enum(["auto", "manual", "agent"]);
export type Invocation = z.infer<typeof invocationSchema>;

/** project root, or null for a skill in the home folder */
const scopeSchema = z.string().nullable();

export const findingSchema = z.object({
  check: z.string(),
  severity: z.enum(["info", "warn", "error"]),
  skill: z.string().nullable(),
  project: scopeSchema,
  message: z.string(),
});
export type FindingRow = z.infer<typeof findingSchema>;

export const skillSchema = z.object({
  name: z.string(),
  scope: scopeSchema,
  description: z.string(),
  /** owner/repo it was installed from, null for an own skill */
  source: z.string().nullable(),
  linkTarget: z.string().nullable(),
  dir: z.string(),
  modifiedAt: z.number(),
  invocation: invocationSchema,
  outdated: z.boolean(),
  switches: z.array(z.object({ tool: toolSchema, on: z.boolean(), locked: z.string().nullable() })),
});
export type SkillRow = z.infer<typeof skillSchema>;

export const overviewRpc = defineRpc({
  name: "skillet.overview",
  input: z.object({}),
  output: z.object({
    skills: z.array(skillSchema),
    /** every project that has skills, also when it only has broken ones */
    projects: z.array(z.object({ root: z.string(), name: z.string() })),
    findings: z.array(findingSchema),
    /** when the oldest of the installed repos was last compared with GitHub, null when one never was */
    checkedAt: z.string().nullable(),
  }),
});
export type Overview = z.infer<typeof overviewRpc.output>;

export const readRpc = defineRpc({
  name: "skillet.read",
  input: z.object({ scope: scopeSchema, name: z.string() }),
  output: z.object({ body: z.string(), files: z.array(z.string()) }),
});

/** skills an agent loaded in its chat, newest first */
export const usedRpc = defineRpc({
  name: "skillet.used",
  input: z.object({ agentId: z.string() }),
  output: z.object({ skills: z.array(z.object({ name: z.string(), count: z.number(), lastAt: z.string() })) }),
});

export const availableSchema = z.object({
  name: z.string(),
  description: z.string(),
  argumentHint: z.string(),
  kind: z.enum(["own", "vendored", "project", "built-in"]),
  source: z.string().nullable(),
  /** null for a skill that is not on disk, where nothing tells */
  invocation: invocationSchema.nullable(),
  /** set when the skill is on disk, so that it can be read */
  onDisk: z.object({ scope: scopeSchema }).nullable(),
  /** what to type after the slash, null when the session does not offer it */
  command: z.string().nullable(),
});
export type AvailableSkill = z.infer<typeof availableSchema>;

export const availableRpc = defineRpc({
  name: "skillet.available",
  input: z.object({ agentId: z.string() }),
  output: z.object({ skills: z.array(availableSchema) }),
});

export const searchRpc = defineRpc({
  name: "skillet.search",
  input: z.object({ query: z.string() }),
  output: z.object({
    hits: z.array(z.object({ source: z.string(), name: z.string(), installs: z.string().nullable(), url: z.string().nullable(), installed: z.boolean() })),
  }),
});
export type SearchHit = z.infer<typeof searchRpc.output>["hits"][number];

/**
 * A file the dotfiles repo has in a newer version; `conflict` when it changed on this machine too.
 * `here` and `there` tell whether each side has it at all, because choosing a side without it deletes it.
 */
const newerSchema = z.object({ path: z.string(), conflict: z.boolean(), here: z.boolean(), there: z.boolean() });
export type NewerFile = z.infer<typeof newerSchema>;
/** carries what was shown, so that a file that changed meanwhile is not overwritten */
const syncChoiceSchema = newerSchema.extend({ use: z.enum(["theirs", "mine"]) });
export type SyncChoice = z.infer<typeof syncChoiceSchema>;

export const syncStatusRpc = defineRpc({
  name: "skillet.sync-status",
  input: z.object({}),
  output: z.discriminatedUnion("state", [
    z.object({ state: z.literal("missing") }),
    z.object({ state: z.literal("unusable"), reason: z.string() }),
    z.object({
      state: z.literal("ready"),
      branch: z.string(),
      ahead: z.number(),
      /** changes on this machine that the dotfiles repo does not have yet */
      pending: z.number(),
      /** these block a sync until each one is resolved */
      newer: z.array(newerSchema),
    }),
  ]),
});
export type SyncStatus = z.infer<typeof syncStatusRpc.output>;

/** compares the installed repos with GitHub, at most once an hour unless forced */
export const checkRpc = defineRpc({
  name: "skillet.check",
  input: z.object({ force: z.boolean() }),
  output: z.object({ failed: z.array(z.string()) }),
});

const target = { scope: scopeSchema, name: z.string() };
export const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("toggle"), ...target, tool: toolSchema, on: z.boolean() }),
  z.object({ type: z.literal("update"), name: z.string().nullable() }),
  z.object({ type: z.literal("install"), source: z.string(), name: z.string() }),
  z.object({ type: z.literal("remove"), ...target }),
  z.object({ type: z.literal("rename"), ...target, to: z.string() }),
  z.object({ type: z.literal("move"), ...target, to: scopeSchema }),
  z.object({ type: z.literal("readme") }),
  z.object({ type: z.literal("sync"), push: z.boolean() }),
  z.object({ type: z.literal("resolve"), choices: z.array(syncChoiceSchema).min(1) }),
]);
export type SkillAction = z.infer<typeof actionSchema>;

export const jobSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running"), id: z.string() }),
  z.object({ state: z.literal("done"), message: z.string() }),
  z.object({ state: z.literal("failed"), message: z.string() }),
]);
export type JobResult = z.infer<typeof jobSchema>;

/** a plugin call is cut off after a minute, so slow work answers "running" and is asked for again with `jobRpc` */
export const runRpc = defineRpc({ name: "skillet.run", input: z.object({ action: actionSchema }), output: jobSchema });
export const jobRpc = defineRpc({ name: "skillet.job", input: z.object({ id: z.string() }), output: jobSchema });
