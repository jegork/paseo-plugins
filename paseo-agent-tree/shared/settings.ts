import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_CLEF_API_URL = "http://127.0.0.1:11235/v1/systemone";

export const clefApiUrlSchema = z.string().trim().refine((value) => {
  if (!/^https?:\/\/[^/]+/i.test(value) || /[\s\\?#]/.test(value)) return false;
  try {
    const url = new URL(value);
    if (value.split("/", 3)[2]?.includes("@")) return false;
    return url.protocol === "https:" || /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(value);
  } catch {
    return false;
  }
}, "Enter an HTTPS endpoint, or an HTTP endpoint on localhost, without credentials, a query, or a fragment.");

export const treeSettingsSchema = z.object({
  hideClosed: z.boolean().default(false),
  showDiffStats: z.boolean().default(true),
  showModel: z.boolean().default(true),
  showLastError: z.boolean().default(true),
  density: z.enum(["comfortable", "compact"]).default("comfortable"),
  textSize: z.enum(["small", "medium", "large"]).default("medium"),
  sweepAgeDays: z.enum(["1", "3", "7", "30"]).default("7"),
  suggestAgentRenames: z.boolean().default(false),
  clefApiUrl: clefApiUrlSchema.default(DEFAULT_CLEF_API_URL),
});

export type TreeSettingsValues = z.output<typeof treeSettingsSchema>;

export const DEFAULT_TREE_SETTINGS: TreeSettingsValues = {
  hideClosed: false,
  showDiffStats: true,
  showModel: true,
  showLastError: true,
  density: "comfortable",
  textSize: "medium",
  sweepAgeDays: "7",
  suggestAgentRenames: false,
  clefApiUrl: DEFAULT_CLEF_API_URL,
};

export const treeSettings = defineSettings({
  id: "tree",
  scope: "host",
  version: 1,
  schema: treeSettingsSchema,
});

export type TextSize = TreeSettingsValues["textSize"];

const TEXT_SCALE: Record<TextSize, number> = { small: 0.9, medium: 1, large: 1.15 };

/** A base font size at the chosen text size, in whole pixels and never below 10. */
export function scaledSize(base: number, textSize: TextSize): number {
  return Math.max(10, Math.round(base * TEXT_SCALE[textSize]));
}
