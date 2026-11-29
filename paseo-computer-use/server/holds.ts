import { randomUUID } from "node:crypto";
import type { HoldCard, HoldState } from "../shared/contracts";

export const TIMEOUT_MS = 10 * 60_000;
// claude abandons an mcp tool call after about a minute, so a held call answers well before that
export const REPLY_WITHIN_MS = 40_000;
export const GRANT_MS = 10 * 60_000;

export interface HoldAction {
  tool: string;
  action: string;
  app: string | null;
  detail: string | null;
  text: string | null;
  /** the call targets exactly one named app, so "allow this app" can be offered */
  grantable: boolean;
}

export type HoldOutcome<T> = { status: "approved"; value: T } | { status: "rejected" } | { status: "expired" } | { status: "failed"; error: string };

/** pending: the call returned before a decision; the outcome reaches the agent later as a message */
export type HoldResult<T> = HoldOutcome<T> | { status: "pending"; id: string };

export type Decision = "approve" | "approve-app" | "reject";

export interface HoldDeps {
  show(agentId: string, card: HoldCard): Promise<void>;
  notify(agentId: string, card: HoldCard): Promise<void>;
  send(agentId: string, text: string): Promise<void>;
}

export interface HoldRequest<T> {
  agentId: string;
  parentAgentId?: string | null;
  /** the same key from the same agent while a card is open reuses that card */
  key: string;
  action: HoldAction;
  thumbnail?: string | null;
  run: () => Promise<T>;
  /** the message sent when the outcome arrives after the call already returned */
  lateText: (outcome: HoldOutcome<T>) => string | undefined;
}

type Verdict = "approved" | "approved-app" | "rejected" | "expired";

interface Pending {
  agentId: string;
  agentIds: Set<string>;
  key: string;
  settle(verdict: Verdict): void;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Calls that wait for the user. The first decision wins; an undecided call answers as pending within
 * REPLY_WITHIN_MS and reports its outcome later; nothing undecided runs after TIMEOUT_MS.
 */
export class Holds {
  private readonly pending = new Map<string, Pending>();
  private readonly grants = new Map<string, number>();

  constructor(
    private readonly deps: HoldDeps,
    private readonly limits = { timeoutMs: TIMEOUT_MS, replyWithinMs: REPLY_WITHIN_MS, grantMs: GRANT_MS },
  ) {}

  pendingCount(): number {
    return this.pending.size;
  }

  granted(agentId: string, app: string): boolean {
    const key = `${agentId}\u0000${app}`;
    const until = this.grants.get(key);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.grants.delete(key);
    return false;
  }

  revoke(agentId?: string): void {
    for (const key of [...this.grants.keys()]) if (agentId === undefined || key.startsWith(`${agentId}\u0000`)) this.grants.delete(key);
  }

  decide(agentId: string, id: string, decision: Decision): { status: "accepted" | "expired" } {
    const entry = this.pending.get(id);
    // another agent's id answers like an unknown one, so it cannot be probed or decided
    if (entry === undefined || !entry.agentIds.has(agentId)) return { status: "expired" };
    entry.settle(decision === "reject" ? "rejected" : decision === "approve-app" ? "approved-app" : "approved");
    return { status: "accepted" };
  }

  expireAll(): void {
    for (const entry of [...this.pending.values()]) entry.settle("expired");
  }

  expireFor(agentId: string): void {
    for (const entry of [...this.pending.values()]) if (entry.agentId === agentId) entry.settle("expired");
  }

  async request<T>({ agentId, parentAgentId = null, key, action, thumbnail = null, run, lateText }: HoldRequest<T>): Promise<HoldResult<T>> {
    const dedupeKey = `${agentId}\u0000${key}`;
    const open = [...this.pending.entries()].find(([, entry]) => entry.key === dedupeKey);
    if (open !== undefined) return { status: "pending", id: open[0] };

    const id = randomUUID();
    const card: HoldCard = {
      id,
      ...action,
      thumbnail,
      state: "pending",
      error: null,
      expiresAt: new Date(Date.now() + this.limits.timeoutMs).toISOString(),
      grantUntil: null,
    };
    const agentIds = new Set([agentId]);
    const show = (target: string) => this.deps.show(target, target === agentId ? card : { ...card, requestedBy: agentId });
    // once the user has decided, a lost card update must not undo or repeat the call
    const update = async (state: HoldState, error: string | null = null) => {
      card.state = state;
      card.error = error;
      await Promise.all(
        [...agentIds].map((target) => show(target).catch((cause: unknown) => console.error(`[computer-use] hold ${id} card update for ${target} failed: ${message(cause)}`))),
      );
    };

    let resolve!: (verdict: Verdict) => void;
    const decision = new Promise<Verdict>((done) => (resolve = done));
    // removing the entry first is what makes a late or repeated click a no-op
    const settle = (verdict: Verdict) => {
      if (!this.pending.delete(id)) return;
      clearTimeout(timer);
      resolve(verdict);
    };
    const timer = setTimeout(() => settle("expired"), this.limits.timeoutMs);
    this.pending.set(id, { agentId, agentIds, key: dedupeKey, settle });

    try {
      await show(agentId);
    } catch (error) {
      settle("expired");
      throw new Error(`Could not ask the user for approval in Paseo, so nothing ran: ${message(error)}`);
    }
    if (parentAgentId !== null && parentAgentId !== agentId) {
      agentIds.add(parentAgentId);
      await show(parentAgentId).catch((error: unknown) => {
        agentIds.delete(parentAgentId);
        console.error(`[computer-use] hold ${id} parent card failed: ${message(error)}`);
      });
    }
    void this.deps.notify(agentId, card).catch((error: unknown) => console.error(`[computer-use] hold ${id} notification failed: ${message(error)}`));

    const outcome = (async (): Promise<HoldOutcome<T>> => {
      const verdict = await decision;
      if (verdict === "rejected" || verdict === "expired") {
        await update(verdict);
        return { status: verdict };
      }
      if (verdict === "approved-app" && action.grantable && action.app !== null) {
        const until = Date.now() + this.limits.grantMs;
        this.grants.set(`${agentId}\u0000${action.app}`, until);
        card.grantUntil = new Date(until).toISOString();
      }
      await update("running");
      try {
        const value = await run();
        await update("approved");
        return { status: "approved", value };
      } catch (error) {
        await update("failed", message(error));
        return { status: "failed", error: message(error) };
      }
    })();

    const LATER = Symbol("later");
    let reply!: ReturnType<typeof setTimeout>;
    const later = new Promise<typeof LATER>((done) => (reply = setTimeout(() => done(LATER), this.limits.replyWithinMs)));
    const first = await Promise.race([outcome, later]);
    clearTimeout(reply);
    if (first !== LATER) return first;

    void outcome.then(async (result) => {
      const text = lateText(result);
      if (text === undefined) return;
      await this.deps.send(agentId, text).catch((error: unknown) => console.error(`[computer-use] hold ${id} late message failed: ${message(error)}`));
    });
    return { status: "pending", id };
  }
}
