import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs: number;
}

/** resolves with stdout, rejects with the last line the program printed */
export type Exec = (command: string, args: string[], options: ExecOptions) => Promise<string>;

/** a daemon started from the Dock has a short PATH */
const PATH = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), join(homedir(), "Library", "pnpm")].filter(Boolean).join(delimiter);

const lastLine = (text: string) =>
  text
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);

export class ExecError extends Error {
  constructor(
    message: string,
    readonly output: string,
    readonly notFound: boolean,
  ) {
    super(message);
  }
}

export const exec: Exec = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      { cwd: options.cwd, env: { ...process.env, PATH, NO_COLOR: "1", ...options.env }, timeout: options.timeoutMs, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) return resolve(stdout);
        const notFound = (error as NodeJS.ErrnoException).code === "ENOENT";
        const output = `${stdout}\n${stderr}`.trim();
        const why = notFound ? `${command} is not installed` : error.killed ? `${command} ${args[0] ?? ""} timed out` : (lastLine(stderr) ?? lastLine(stdout) ?? error.message);
        reject(new ExecError(why, output, notFound));
      },
    );
    // a prompt must fail instead of waiting for an answer nobody can give
    child.stdin?.end();
  });
