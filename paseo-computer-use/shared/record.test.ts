import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { describe, expect, test } from "vitest";
import { toActionItem } from "./record";

type ToolCall = Extract<AgentTimelineItem, { type: "tool_call" }>;

function call(name: string, input: unknown, output: unknown, overrides: Partial<ToolCall> = {}): ToolCall {
  return { type: "tool_call", callId: "c1", name, status: "completed", error: null, detail: { type: "unknown", input, output }, ...overrides } as ToolCall;
}

describe("toActionItem", () => {
  test("a claude click becomes a compact action row", () => {
    expect(toActionItem(call("mcp__cua-driver__click", { pid: 5, element_token: "s00000001:2" }, [{ type: "text", text: "ok" }]))).toEqual({
      tool: "click",
      kind: "act",
      action: "Click",
      app: "pid 5",
      detail: "element s00000001:2",
      status: "completed",
      error: null,
      screenshot: false,
    });
  });

  test("an image Paseo split out of the result is flagged as a screenshot", () => {
    const item = toActionItem(call("cua-driver.get_window_state", { pid: 5, window_id: 2 }, { content: [{ type: "text", text: "tree" }, { type: "text", text: "[image]" }] }));
    expect(item).toMatchObject({ kind: "read", action: "Read window", screenshot: true });
  });

  test("a screenshot written to a file is flagged too", () => {
    expect(toActionItem(call("mcp__cua-driver__zoom", { pid: 1 }, { screenshot_file_path: "/tmp/z.jpg" }))?.screenshot).toBe(true);
  });

  test("an output string that only mentions images is not a screenshot", () => {
    expect(toActionItem(call("mcp__cua-driver__get_guide", {}, "images are returned as [image] markers in text"))?.screenshot).toBe(false);
  });

  test("a running call has no output yet", () => {
    expect(toActionItem(call("mcp__cua-driver__type_text", { pid: 1, text: "hi" }, undefined, { status: "running" }))).toMatchObject({ status: "running", detail: '"hi"' });
  });

  test("a failed call carries a short error", () => {
    const item = toActionItem(call("mcp__cua-driver__click", {}, null, { status: "failed", error: { message: "window_id_not_found: ".concat("x".repeat(300)) } }));
    expect(item?.status).toBe("failed");
    expect(item?.error?.startsWith("window_id_not_found")).toBe(true);
    expect(item?.error?.length).toBeLessThanOrEqual(160);
  });

  test("a string error is kept as it is", () => {
    expect(toActionItem(call("mcp__cua-driver__click", {}, null, { status: "failed", error: "denied by user" }))?.error).toBe("denied by user");
  });

  test("a detail that is not unknown still names the tool", () => {
    const item = toActionItem({ type: "tool_call", callId: "c", name: "cua-driver_list_apps", status: "completed", error: null, detail: { type: "plain_text", text: "Finder" } } as ToolCall);
    expect(item).toMatchObject({ tool: "list_apps", action: "List apps", app: null });
  });

  test("other tools are not touched", () => {
    expect(toActionItem(call("Bash", { command: "ls" }, ""))).toBeNull();
    expect(toActionItem(call("mcp__codegraph__codegraph_explore", {}, ""))).toBeNull();
  });
});
