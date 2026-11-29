import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { HoldCard } from "../shared/contracts";
import { GRANT_MS, Holds, type HoldAction, type HoldOutcome, REPLY_WITHIN_MS, TIMEOUT_MS } from "./holds";

interface Shown {
  agentId: string;
  card: HoldCard;
}

function harness(options: { failShow?: (agentId: string) => boolean } = {}) {
  const shown: Shown[] = [];
  const notified: { agentId: string; card: HoldCard }[] = [];
  const sent: { agentId: string; text: string }[] = [];
  const holds = new Holds({
    async show(agentId, card) {
      if (options.failShow?.(agentId)) throw new Error("timeline unavailable");
      shown.push({ agentId, card: structuredClone(card) });
    },
    async notify(agentId, card) {
      notified.push({ agentId, card });
    },
    async send(agentId, text) {
      sent.push({ agentId, text });
    },
  });
  const last = (agentId: string) => shown.filter((entry) => entry.agentId === agentId).at(-1)?.card;
  return { holds, shown, notified, sent, last };
}

const click: HoldAction = { tool: "click", action: "Click", app: "Mail", detail: "element s00000001:2", text: null, grantable: true };

function late(outcome: HoldOutcome<string>): string {
  return `late ${outcome.status}${outcome.status === "approved" ? ` ${outcome.value}` : ""}`;
}

/** lets queued promise callbacks run under fake timers */
async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Holds", () => {
  test("nothing runs until the user approves, and the call gets the result", async () => {
    const t = harness();
    const run = vi.fn(async () => "clicked");
    const result = t.holds.request({ agentId: "a1", key: "k", action: click, run, lateText: late });
    await flush();
    expect(run).not.toHaveBeenCalled();
    const card = t.last("a1")!;
    expect(card).toMatchObject({ state: "pending", tool: "click", app: "Mail", grantable: true, grantUntil: null });
    expect(t.notified).toHaveLength(1);
    expect(t.holds.decide("a1", card.id, "approve")).toEqual({ status: "accepted" });
    expect(await result).toEqual({ status: "approved", value: "clicked" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(t.last("a1")?.state).toBe("approved");
  });

  test("a reject never runs the call", async () => {
    const t = harness();
    const run = vi.fn(async () => "x");
    const result = t.holds.request({ agentId: "a1", key: "k", action: click, run, lateText: late });
    await flush();
    t.holds.decide("a1", t.last("a1")!.id, "reject");
    expect(await result).toEqual({ status: "rejected" });
    expect(run).not.toHaveBeenCalled();
    expect(t.last("a1")?.state).toBe("rejected");
  });

  test("the first decision wins; a second click finds nothing", async () => {
    const t = harness();
    const run = vi.fn(async () => "x");
    const result = t.holds.request({ agentId: "a1", key: "k", action: click, run, lateText: late });
    await flush();
    const id = t.last("a1")!.id;
    expect(t.holds.decide("a1", id, "reject")).toEqual({ status: "accepted" });
    expect(t.holds.decide("a1", id, "approve")).toEqual({ status: "expired" });
    expect(await result).toEqual({ status: "rejected" });
    expect(run).not.toHaveBeenCalled();
  });

  test("another agent cannot decide the hold", async () => {
    const t = harness();
    void t.holds.request({ agentId: "a1", key: "k", action: click, run: async () => "x", lateText: late });
    await flush();
    expect(t.holds.decide("intruder", t.last("a1")!.id, "approve")).toEqual({ status: "expired" });
    expect(t.holds.pendingCount()).toBe(1);
  });

  test("an undecided hold answers the call as pending in time, then reports the late result as a message", async () => {
    const t = harness();
    const run = vi.fn(async () => "typed");
    const result = t.holds.request({ agentId: "a1", key: "k", action: click, run, lateText: late });
    await flush();
    await vi.advanceTimersByTimeAsync(REPLY_WITHIN_MS);
    const answer = await result;
    expect(answer).toMatchObject({ status: "pending" });
    expect(run).not.toHaveBeenCalled();
    t.holds.decide("a1", t.last("a1")!.id, "approve");
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(t.sent).toEqual([{ agentId: "a1", text: "late approved typed" }]);
  });

  test("an approved call that runs past the reply window is also reported later", async () => {
    const t = harness();
    let finish!: (value: string) => void;
    const run = () => new Promise<string>((resolve) => (finish = resolve));
    const result = t.holds.request({ agentId: "a1", key: "k", action: click, run, lateText: late });
    await flush();
    t.holds.decide("a1", t.last("a1")!.id, "approve");
    await vi.advanceTimersByTimeAsync(REPLY_WITHIN_MS);
    expect(await result).toMatchObject({ status: "pending" });
    finish("done");
    await flush();
    expect(t.sent.at(-1)?.text).toBe("late approved done");
  });

  test("a hold nobody decides expires, never runs, and tells the agent", async () => {
    const t = harness();
    const run = vi.fn(async () => "x");
    const result = t.holds.request({ agentId: "a1", key: "k", action: click, run, lateText: late });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(await result).toMatchObject({ status: "pending" });
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(t.last("a1")?.state).toBe("expired");
    expect(t.sent).toEqual([{ agentId: "a1", text: "late expired" }]);
    expect(t.holds.pendingCount()).toBe(0);
  });

  test("the same call asked again while it waits reuses the card", async () => {
    const t = harness();
    const run = vi.fn(async () => "x");
    void t.holds.request({ agentId: "a1", key: "same", action: click, run, lateText: late });
    await flush();
    const again = await t.holds.request({ agentId: "a1", key: "same", action: click, run, lateText: late });
    expect(again).toEqual({ status: "pending", id: t.last("a1")!.id });
    expect(t.shown.filter((entry) => entry.card.state === "pending")).toHaveLength(1);
    expect(t.notified).toHaveLength(1);
  });

  test("the same call from another agent gets its own card", async () => {
    const t = harness();
    void t.holds.request({ agentId: "a1", key: "same", action: click, run: async () => "x", lateText: late });
    void t.holds.request({ agentId: "a2", key: "same", action: click, run: async () => "x", lateText: late });
    await flush();
    expect(t.holds.pendingCount()).toBe(2);
  });

  test("a subagent's hold shows in the parent's timeline too, and either card decides it", async () => {
    const t = harness();
    const result = t.holds.request({ agentId: "child", parentAgentId: "parent", key: "k", action: click, run: async () => "x", lateText: late });
    await flush();
    expect(t.last("parent")).toMatchObject({ state: "pending", requestedBy: "child" });
    expect(t.last("child")?.requestedBy).toBeUndefined();
    expect(t.holds.decide("parent", t.last("parent")!.id, "approve")).toEqual({ status: "accepted" });
    expect(await result).toMatchObject({ status: "approved" });
    expect(t.last("child")?.state).toBe("approved");
    expect(t.last("parent")?.state).toBe("approved");
  });

  test("when the card cannot be shown nothing runs and the call fails", async () => {
    const t = harness({ failShow: () => true });
    const run = vi.fn(async () => "x");
    await expect(t.holds.request({ agentId: "a1", key: "k", action: click, run, lateText: late })).rejects.toThrow(/could not ask/i);
    expect(run).not.toHaveBeenCalled();
    expect(t.holds.pendingCount()).toBe(0);
  });

  test("a parent card that fails still leaves the child's card to decide", async () => {
    const t = harness({ failShow: (agentId) => agentId === "parent" });
    const result = t.holds.request({ agentId: "child", parentAgentId: "parent", key: "k", action: click, run: async () => "x", lateText: late });
    await flush();
    t.holds.decide("child", t.last("child")!.id, "approve");
    expect(await result).toMatchObject({ status: "approved" });
  });

  test("a call that fails after approval reports the failure on the card", async () => {
    const t = harness();
    const result = t.holds.request({
      agentId: "a1",
      key: "k",
      action: click,
      run: async () => {
        throw new Error("cua-driver stopped (exit code 3)");
      },
      lateText: late,
    });
    await flush();
    t.holds.decide("a1", t.last("a1")!.id, "approve");
    expect(await result).toEqual({ status: "failed", error: "cua-driver stopped (exit code 3)" });
    expect(t.last("a1")).toMatchObject({ state: "failed", error: "cua-driver stopped (exit code 3)" });
  });

  test("expireAll settles every hold without running it", async () => {
    const t = harness();
    const run = vi.fn(async () => "x");
    const first = t.holds.request({ agentId: "a1", key: "1", action: click, run, lateText: late });
    const second = t.holds.request({ agentId: "a2", key: "2", action: click, run, lateText: late });
    await flush();
    t.holds.expireAll();
    expect(await first).toEqual({ status: "expired" });
    expect(await second).toEqual({ status: "expired" });
    expect(run).not.toHaveBeenCalled();
  });

  test("expireFor settles only that agent's holds", async () => {
    const t = harness();
    const mine = t.holds.request({ agentId: "a1", key: "1", action: click, run: async () => "x", lateText: late });
    void t.holds.request({ agentId: "a2", key: "2", action: click, run: async () => "x", lateText: late });
    await flush();
    t.holds.expireFor("a1");
    expect(await mine).toEqual({ status: "expired" });
    expect(t.holds.pendingCount()).toBe(1);
  });
});

describe("app grant", () => {
  test("approve-app approves this call and lets the agent act in that app for 10 minutes", async () => {
    const t = harness();
    const result = t.holds.request({ agentId: "a1", key: "k", action: click, run: async () => "x", lateText: late });
    await flush();
    t.holds.decide("a1", t.last("a1")!.id, "approve-app");
    expect(await result).toMatchObject({ status: "approved" });
    expect(t.last("a1")?.grantUntil).not.toBeNull();
    expect(t.holds.granted("a1", "Mail")).toBe(true);
    expect(t.holds.granted("a1", "Notes")).toBe(false);
    expect(t.holds.granted("a2", "Mail")).toBe(false);
    vi.advanceTimersByTime(GRANT_MS);
    expect(t.holds.granted("a1", "Mail")).toBe(false);
  });

  test("approve-app on a card that offers no grant only approves the call", async () => {
    const t = harness();
    const result = t.holds.request({ agentId: "a1", key: "k", action: { ...click, grantable: false }, run: async () => "x", lateText: late });
    await flush();
    t.holds.decide("a1", t.last("a1")!.id, "approve-app");
    expect(await result).toMatchObject({ status: "approved" });
    expect(t.holds.granted("a1", "Mail")).toBe(false);
  });

  test("revoke drops an agent's grants", async () => {
    const t = harness();
    const result = t.holds.request({ agentId: "a1", key: "k", action: click, run: async () => "x", lateText: late });
    await flush();
    t.holds.decide("a1", t.last("a1")!.id, "approve-app");
    await result;
    t.holds.revoke("a1");
    expect(t.holds.granted("a1", "Mail")).toBe(false);
  });
});
