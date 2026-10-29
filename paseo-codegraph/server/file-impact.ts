import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import type { FileImpactReport, FileSymbolImpact, fileImpactRpc } from "../shared/codegraph";
import { buildAffected, focusedSymbols, isFileIndexed, parseNodeSymbols, pickSymbols, symbolRanges, type ImpactResult, type SymbolRange } from "../shared/parse";
import { codegraph, firstLine, git, resolveIndexRoot, spawnFailed } from "./cli";
import { affectedTests, impactKey, impactsOf } from "./impact";

/** one file's symbols each get an impact query, so the cap is looser than the diff report's per-file one */
const MAX_SYMBOLS = 30;
const CACHE_MAX = 100;

interface Analysis {
  projectRoot: string;
  relativePath: string;
  ranges: SymbolRange[];
  /** by symbol name; null when impact could not place the name in this file */
  impacts: Map<string, ImpactResult | null>;
  fileTests: string[] | null;
}

const cache = new Map<string, Analysis>();

function remember(key: string, analysis: Analysis): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, analysis);
}

/** worktrees sit outside the main checkout, so their paths are made relative to their own top level */
async function projectRootOf(path: string, indexRoot: string): Promise<string | null> {
  const inside = relative(indexRoot, path);
  if (!inside.startsWith("..") && !isAbsolute(inside)) return indexRoot;
  const top = await git(["rev-parse", "--show-toplevel"], dirname(path));
  return top.code === 0 ? top.stdout.trim() : null;
}

async function readLines(...paths: string[]): Promise<string[]> {
  for (const path of paths) {
    try {
      return (await readFile(path, "utf8")).split("\n");
    } catch {
      continue;
    }
  }
  return [];
}

export async function fileImpact({ path, lineStart, lineEnd }: RpcInput<typeof fileImpactRpc>): Promise<FileImpactReport> {
  const errors: string[] = [];
  let report: FileImpactReport = {
    status: "ok",
    path,
    indexRoot: null,
    projectRoot: null,
    relativePath: null,
    symbols: [],
    skipped: 0,
    fileTests: [],
    errors,
    takenAt: new Date().toISOString(),
    cached: false,
  };
  const indexRoot = await resolveIndexRoot(dirname(path));
  if (indexRoot === null) return { ...report, status: "no-index" };
  report = { ...report, indexRoot };
  const projectRoot = await projectRootOf(path, indexRoot);
  if (projectRoot === null) return { ...report, status: "no-index" };
  const relativePath = relative(projectRoot, path);
  report = { ...report, projectRoot, relativePath };
  let modifiedAt: number;
  try {
    modifiedAt = (await stat(path)).mtimeMs;
  } catch {
    return { ...report, status: "missing" };
  }

  const key = `${indexRoot}\0${path}\0${modifiedAt}`;
  let analysis = cache.get(key);
  const hit = analysis !== undefined;
  if (analysis === undefined) {
    const out = await codegraph(["node", "--file", relativePath, "--symbols-only"], indexRoot);
    if (spawnFailed(out)) return { ...report, status: "binary-missing" };
    if (out.code !== 0) return { ...report, errors: [`codegraph node ${relativePath}: ${firstLine(out.stderr)}`] };
    if (!isFileIndexed(out.stdout)) return { ...report, status: "file-not-indexed" };
    const all = parseNodeSymbols(out.stdout);
    const eligible = new Set(pickSymbols(all, all.length).picked.map((symbol) => `${symbol.line}:${symbol.name}`));
    if (eligible.size === 0) return { ...report, status: "no-symbols" };
    // ranges come from all symbols so a constant still ends the function above it
    const lines = await readLines(join(indexRoot, relativePath), path);
    const ranges = symbolRanges(all, lines).filter((range) => eligible.has(`${range.line}:${range.name}`));
    analysis = { projectRoot, relativePath, ranges, impacts: new Map(), fileTests: null };
    remember(key, analysis);
  }

  const focused = focusedSymbols(analysis.ranges, lineStart, lineEnd);
  const ordered = [...focused, ...analysis.ranges.filter((range) => !focused.includes(range))];
  const selected = ordered.slice(0, Math.max(MAX_SYMBOLS, focused.length));
  const pending = [...new Set(selected.map((range) => range.name))].filter((name) => !analysis.impacts.has(name));
  if (pending.length > 0) {
    const { impacts, ambiguous } = await impactsOf(pending.map((symbol) => ({ filePath: relativePath, symbol })), indexRoot, errors);
    for (const { symbol, impact } of impacts) analysis.impacts.set(symbol, impact);
    for (const symbol of pending) if (ambiguous.has(impactKey(relativePath, symbol))) analysis.impacts.set(symbol, null);
  }
  let fileTests = analysis.fileTests;
  const fresh = !hit || pending.length > 0 || fileTests === null;
  if (fileTests === null) {
    const before = errors.length;
    fileTests = await affectedTests([relativePath], indexRoot, errors);
    if (errors.length === before) analysis.fileTests = fileTests;
  }

  const symbols: FileSymbolImpact[] = [];
  let skipped = analysis.ranges.length - selected.length;
  for (const range of selected) {
    const impact = analysis.impacts.get(range.name);
    if (impact === undefined || impact === null) {
      skipped += 1;
      continue;
    }
    // only what depends on the symbol from elsewhere
    const outside = { ...impact, affected: impact.affected.filter((node) => node.filePath !== relativePath) };
    const affected = buildAffected([{ filePath: relativePath, symbol: range.name, impact: outside }], []);
    symbols.push({
      name: range.name,
      kind: range.kind,
      filePath: relativePath,
      startLine: range.line,
      endLine: range.endLine,
      focused: focused.includes(range),
      dependents: affected.affectedCode,
      tests: affected.affectedTests,
    });
  }
  const reached = new Set(symbols.flatMap((symbol) => symbol.tests.map((test) => test.filePath)));
  return {
    ...report,
    symbols,
    skipped,
    fileTests: fileTests.filter((test) => test !== relativePath && !reached.has(test)),
    cached: !fresh,
  };
}
