import { createHash } from "node:crypto";
import { mkdirSync, watch } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DEFAULT_SERVERS, mlxSettingsSchema, type ServerConfig } from "../shared/servers";
import { MLX_HOME } from "./mlx";

/** The server list lives in a plain file, not in Paseo's plugin settings, so a reinstall keeps it and chezmoi can manage it. */
export const CONFIG_FILE = join(MLX_HOME, "servers.json");

export type ConfigState =
  | { status: "ready"; servers: ServerConfig[]; revision: string }
  | { status: "invalid"; error: string; revision: string };

const MISSING = "missing";
const revisionOf = (content: string) => createHash("sha256").update(content).digest("hex").slice(0, 16);

export async function loadConfig(path: string): Promise<ConfigState> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "ready", servers: DEFAULT_SERVERS, revision: MISSING };
    throw error;
  }
  const revision = revisionOf(content);
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch (error) {
    return { status: "invalid", error: `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, revision };
  }
  const parsed = mlxSettingsSchema.safeParse(json);
  if (!parsed.success) return { status: "invalid", error: parsed.error.issues.map((issue) => issue.message).join(" "), revision };
  return { status: "ready", servers: parsed.data.servers, revision };
}

export type SaveResult = { ok: true; revision: string } | { ok: false; error: string; revision: string };

/** Writes the list only when the file is still at `revision`, so an edit never overwrites a change made outside the plugin. */
export async function saveConfig(path: string, servers: readonly ServerConfig[], revision: string): Promise<SaveResult> {
  const current = await loadConfig(path);
  if (current.revision !== revision) {
    return { ok: false, error: `${path} changed outside Paseo, for example by chezmoi apply. The list was reloaded; make the change again.`, revision: current.revision };
  }
  const parsed = mlxSettingsSchema.safeParse({ servers });
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" "), revision: current.revision };
  const content = `${JSON.stringify(parsed.data, null, 2)}\n`;
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, content);
  await rename(temp, path);
  return { ok: true, revision: revisionOf(content) };
}

/** Calls `onChange` when the file is written or replaced. Watches the folder, since a replaced file is a new inode. */
export function watchConfig(path: string, onChange: () => void): () => void {
  mkdirSync(dirname(path), { recursive: true });
  const name = basename(path);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watcher = watch(dirname(path), (_event, file) => {
    if (file !== name) return;
    clearTimeout(timer);
    timer = setTimeout(onChange, 100);
  });
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}
