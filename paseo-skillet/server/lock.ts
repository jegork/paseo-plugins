import { writeFile } from "node:fs/promises";
import { readText } from "./fs";

export interface LockEntry {
  source: string;
  skillPath?: string;
  /** global lock: the git tree id of the folder */
  skillFolderHash?: string;
  /** project lock: the sha256 of the folder */
  computedHash?: string;
  installedAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

/** `raw` keeps every field the skills cli wrote, so a rewrite never drops one; `skills` is `raw.skills` */
export interface Lock {
  missing: boolean;
  raw: Record<string, unknown>;
  skills: Record<string, LockEntry>;
}

export async function readLock(path: string): Promise<Lock> {
  const text = await readText(path);
  if (text === null) return { missing: true, raw: {}, skills: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`${path}: not a lock file`);
  const lock = raw as Record<string, unknown>;
  if (typeof lock.skills !== "object" || lock.skills === null) lock.skills = {};
  return { missing: false, raw: lock, skills: lock.skills as Record<string, LockEntry> };
}

export async function writeLock(path: string, lock: Lock, versionWhenNew: 1 | 3): Promise<void> {
  const raw = lock.missing ? { version: versionWhenNew, skills: lock.skills } : lock.raw;
  await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`);
}
