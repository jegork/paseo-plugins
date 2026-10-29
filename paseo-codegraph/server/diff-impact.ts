import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { AffectedFile, ImpactReport } from "../shared/codegraph";
import { impactReport } from "./impact";

function affectedLines(files: AffectedFile[]): string[] {
  return files.map((file) => {
    const rows = file.dependents.map((dependent) => `${dependent.name}:${dependent.startLine} (via ${dependent.via.join(", ")})`);
    return `  ${file.filePath}: ${rows.join("; ")}`;
  });
}

export function formatImpact(report: ImpactReport): string {
  if (report.directory === null) return "The workspace directory is unknown.";
  if (!report.indexed) return `No CodeGraph index covers ${report.directory}. Run \`codegraph init\` in the project root to create one.`;
  const dependents = report.affectedCode.reduce((sum, file) => sum + file.dependents.length, 0);
  const lines = [
    `Diff of ${report.directory} against ${report.baseRef ?? "HEAD"} (index: ${report.indexRoot}): ${report.changedFiles.length} changed files, ${dependents} dependents in ${report.affectedCode.length} files, ${report.affectedTests.length} test files reaching the change.`,
  ];
  if (report.changedFiles.length === 0) return lines[0] as string;
  lines.push("Changed:");
  for (const file of report.changedFiles) {
    const symbols = file.symbols.map((symbol) => `${symbol.name}:${symbol.startLine}`).join(", ");
    const notes = [file.indexed ? null : "not indexed", file.skipped > 0 ? `${file.skipped} symbols skipped` : null].filter((note) => note !== null);
    lines.push(`  ${file.path}${symbols === "" ? "" : `: ${symbols}`}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`);
  }
  if (report.filesSkipped > 0) lines.push(`  ${report.filesSkipped} more changed files not analysed`);
  if (report.affectedCode.length > 0) lines.push("Dependents:", ...affectedLines(report.affectedCode));
  if (report.affectedTests.length > 0) lines.push("Tests:", ...affectedLines(report.affectedTests));
  if (report.errors.length > 0) lines.push("Errors:", ...report.errors.map((error) => `  ${error}`));
  return lines.join("\n");
}

export const diffImpactTool = defineAgentTool({
  name: "codegraph_diff_impact",
  title: "CodeGraph diff impact",
  description:
    "What your workspace's uncommitted and branch changes reach: changed files and their symbols (against the merge-base with the default branch, plus untracked files), code depending on those symbols within two hops, and the tests that reach the change. Use before finishing a change to see what else to check or test.",
  input: z.object({ force: z.boolean().optional().describe("Recompute even when the diff has not changed since the last report") }),
  async execute({ force }, { agent, paseo }) {
    if (agent.workspaceId === null) return { text: "This agent has no workspace, so there is no diff to analyse.", isError: true };
    const report = await impactReport({ workspaceId: agent.workspaceId, force }, { paseo });
    return { text: formatImpact(report), structuredContent: report, isError: report.directory === null };
  },
});
