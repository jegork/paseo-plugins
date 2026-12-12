import { expect, test } from "vitest";
import { Jobs } from "./jobs";

function deferred() {
  let resolve!: (message: string) => void;
  const promise = new Promise<string>((r) => (resolve = r));
  return { promise, resolve };
}

test("slow work answers running first and its result later, to everyone who asks", async () => {
  const jobs = new Jobs(5);
  const work = deferred();
  const started = await jobs.start("installing x", () => work.promise);
  if (started.state !== "running") throw new Error("expected a running job");
  expect(await jobs.start("removing y", async () => "never")).toEqual({ state: "failed", message: "Wait for this to finish first: installing x" });
  work.resolve("Installed x");
  expect(await Promise.all([jobs.wait(started.id), jobs.wait(started.id)])).toEqual(Array(2).fill({ state: "done", message: "Installed x" }));
  expect(await jobs.start("removing y", async () => "Removed y")).toEqual({ state: "done", message: "Removed y" });
});

test("a failure reports its reason and lets the next change run", async () => {
  const jobs = new Jobs();
  expect(await jobs.start("a", () => Promise.reject(new Error("boom")))).toEqual({ state: "failed", message: "boom" });
  expect((await jobs.start("b", async () => "ok")).state).toBe("done");
  expect(await jobs.wait("unknown")).toMatchObject({ state: "failed" });
});
