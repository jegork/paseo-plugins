import { type Exec, ExecError, exec } from "./exec";

const FIND_TIMEOUT_MS = 50_000;
const CHANGE_TIMEOUT_MS = 5 * 60_000;

export interface SearchHit {
  source: string;
  name: string;
  installs: string;
  url: string | null;
}

const HIT = /^([^@\s]+)@([^@\s]+)\s+(\S+) installs$/;

/** reads `skills find` output; a line that does not match is skipped, so a format change means fewer hits, not an error */
export function parseFind(output: string): SearchHit[] {
  const lines = output.replace(/\u001b\[[0-9;]*m/g, "").split(/\r?\n/).map((line) => line.trim());
  return lines.flatMap((line, i) => {
    const hit = HIT.exec(line);
    if (hit === null) return [];
    const next = lines[i + 1] ?? "";
    return [{ source: hit[1]!, name: hit[2]!, installs: hit[3]!, url: next.startsWith("└") ? next.slice(1).trim() : null }];
  });
}

function assertPlain(value: string, what: string, pattern: RegExp): void {
  // these become arguments of another program, where a leading dash is an option
  if (!pattern.test(value)) throw new Error(`"${value}" is not a valid ${what}`);
}

const SKILL_NAME = /^[A-Za-z0-9][\w.-]*$/;
const REPO = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/;

/** the cli frames its errors, and prints hints below them */
function failure(error: unknown): unknown {
  if (!(error instanceof ExecError)) return error;
  const reason = /\[SKILLS_[A-Z_]+\]\s*(.+)/.exec(error.output) ?? /■\s+(.+)/.exec(error.output);
  return reason === null ? error : new Error(reason[1]!.trim());
}

/** the skills cli owns the global lock file, so every change to an installed skill goes through it */
export class Registry {
  constructor(
    private readonly home: string,
    private readonly run: Exec = exec,
  ) {}

  private skills(args: string[], timeoutMs: number) {
    return this.run("pnpx", ["skills", ...args], { cwd: this.home, env: { HOME: this.home }, timeoutMs }).catch((error: unknown) => {
      throw failure(error);
    });
  }

  async find(query: string): Promise<SearchHit[]> {
    const words = query.split(/\s+/).map((word) => word.replace(/^-+/, "")).filter(Boolean);
    return words.length === 0 ? [] : parseFind(await this.skills(["find", ...words], FIND_TIMEOUT_MS));
  }

  async add(source: string, name: string): Promise<void> {
    assertPlain(source, "repo", REPO);
    assertPlain(name, "skill name", SKILL_NAME);
    // the universal agent writes the one copy in ~/.agents/skills; other agents would each get their own
    await this.skills(["add", source, "--skill", name, "-a", "universal", "-g", "-y"], CHANGE_TIMEOUT_MS);
  }

  /** null updates every global skill */
  async update(name: string | null): Promise<void> {
    if (name !== null) assertPlain(name, "skill name", SKILL_NAME);
    await this.skills(["update", ...(name === null ? [] : [name]), "-g", "-y"], CHANGE_TIMEOUT_MS);
  }

  async remove(name: string): Promise<void> {
    assertPlain(name, "skill name", SKILL_NAME);
    await this.skills(["remove", "-s", name, "-g", "-y"], CHANGE_TIMEOUT_MS);
  }
}
