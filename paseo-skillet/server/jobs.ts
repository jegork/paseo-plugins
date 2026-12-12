import { randomUUID } from "node:crypto";
import type { JobResult } from "../shared/contracts";

type Finished = Exclude<JobResult, { state: "running" }>;

interface Job {
  title: string;
  finished: Promise<Finished>;
}

const KEPT = 20;

/** runs one change at a time, because two writers of the same lock file would lose one entry */
export class Jobs {
  private readonly jobs = new Map<string, Job>();
  private current: string | null = null;

  constructor(private readonly waitMs = 45_000) {}

  start(title: string, work: () => Promise<string>): Promise<JobResult> {
    if (this.current !== null) return Promise.resolve({ state: "failed", message: `Wait for this to finish first: ${this.current}` });
    this.current = title;
    const id = randomUUID();
    const finished = work()
      .then(
        (message): Finished => ({ state: "done", message }),
        (error: unknown): Finished => ({ state: "failed", message: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => {
        this.current = null;
      });
    this.jobs.set(id, { title, finished });
    for (const old of [...this.jobs.keys()].slice(0, -KEPT)) this.jobs.delete(old);
    return this.wait(id);
  }

  async wait(id: string): Promise<JobResult> {
    const job = this.jobs.get(id);
    if (job === undefined) return { state: "failed", message: "The plugin restarted during this change. Refresh to see what it did." };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<JobResult>((resolve) => {
      timer = setTimeout(() => resolve({ state: "running", id }), this.waitMs);
    });
    return Promise.race([job.finished, timeout]).finally(() => clearTimeout(timer));
  }
}
