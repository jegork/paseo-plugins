export interface Permissions {
  /** null when the driver did not report it */
  accessibility: boolean | null;
  screenRecording: boolean | null;
}

export interface DriverStatus {
  installed: boolean;
  version: string | null;
  binary: string | null;
  permissions: Permissions | null;
  /** why the status could not be read fully */
  error: string | null;
}

export type StatusProblem = "missing" | "accessibility" | "screen-recording" | "permissions-unknown";

export function parseVersion(stdout: string): string | null {
  return /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(stdout)?.[1] ?? null;
}

function flag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** reads `cua-driver permissions status --json` */
export function parsePermissions(stdout: string): Permissions | null {
  const start = stdout.indexOf("{");
  if (start === -1) return null;
  try {
    const value: unknown = JSON.parse(stdout.slice(start));
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const fields = value as Record<string, unknown>;
    return { accessibility: flag(fields.accessibility), screenRecording: flag(fields.screen_recording) };
  } catch {
    return null;
  }
}

export function statusProblems(status: DriverStatus): StatusProblem[] {
  if (!status.installed) return ["missing"];
  const permissions = status.permissions;
  if (permissions === null || permissions.accessibility === null || permissions.screenRecording === null) return ["permissions-unknown"];
  const problems: StatusProblem[] = [];
  if (!permissions.accessibility) problems.push("accessibility");
  if (!permissions.screenRecording) problems.push("screen-recording");
  return problems;
}

/** the sidebar row shows while computer use is on somewhere, or when an installed driver needs fixing */
export function showStatusRow(status: DriverStatus, enabledAgents: number): boolean {
  if (enabledAgents > 0) return true;
  return status.installed && statusProblems(status).length > 0;
}

export const GRANT_COMMAND = "cua-driver permissions grant";

/** one line for the sidebar row */
export function statusLabel(status: DriverStatus, enabledAgents: number): { label: string; tone: "ok" | "warn" | "bad" } {
  const problems = statusProblems(status);
  if (problems.includes("missing")) return { label: "Computer use: cua-driver missing", tone: "bad" };
  if (problems.length > 0) return { label: problems.includes("permissions-unknown") ? "Computer use: permissions unknown" : "Computer use: needs permissions", tone: "warn" };
  return { label: `Computer use: ${enabledAgents} agent${enabledAgents === 1 ? "" : "s"}`, tone: "ok" };
}
