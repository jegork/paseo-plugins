import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";

const SKIPPED = new Set([".git", "node_modules"]);

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function objectSum(kind: string, body: Buffer): Buffer {
  return createHash("sha1").update(`${kind} ${body.length}\0`).update(body).digest();
}

async function treeSum(dir: string): Promise<Buffer> {
  const entries: { mode: string; name: string; sum: Buffer; key: string }[] = [];
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) entries.push({ mode: "120000", name, sum: objectSum("blob", Buffer.from(await readlink(path))), key: name });
    else if (info.isDirectory()) {
      // git sorts directories as if their name ended in a slash
      if (!SKIPPED.has(name)) entries.push({ mode: "40000", name, sum: await treeSum(path), key: `${name}/` });
    } else if (info.isFile()) entries.push({ mode: info.mode & 0o111 ? "100755" : "100644", name, sum: objectSum("blob", await readFile(path)), key: name });
  }
  entries.sort((a, b) => byText(a.key, b.key));
  return objectSum("tree", Buffer.concat(entries.flatMap((e) => [Buffer.from(`${e.mode} ${e.name}\0`), e.sum])));
}

/** the git tree id of a folder, which the global lock records for skills from GitHub */
export async function treeHash(dir: string): Promise<string> {
  return (await treeSum(dir)).toString("hex");
}

/** regular files below dir as relative paths, without .git and node_modules */
export async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) out.push(...(await listFiles(dir, rel)));
    } else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/** the sha256 the skills cli writes as `computedHash` into a project lock */
export async function contentHash(dir: string): Promise<string> {
  const paths = await listFiles(dir);
  paths.sort((a, b) => byText(a.toLowerCase(), b.toLowerCase()) || byText(a, b));
  const hash = createHash("sha256");
  for (const rel of paths) hash.update(rel).update(await readFile(join(dir, rel)));
  return hash.digest("hex");
}
