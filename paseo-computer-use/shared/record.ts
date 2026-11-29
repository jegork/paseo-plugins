import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { classifyTool, cuaToolName, describeAction, shorten } from "./actions";
import type { ActionItem } from "./contracts";

type ToolCall = Extract<AgentTimelineItem, { type: "tool_call" }>;

/** claude and codex replace each image block with this text and post the image as its own message */
const IMAGE_MARKER = "[image]";

function hasScreenshot(output: unknown): boolean {
  if (Array.isArray(output)) return output.some(hasScreenshot);
  if (typeof output !== "object" || output === null) return false;
  const fields = output as Record<string, unknown>;
  if (fields.type === "text" && fields.text === IMAGE_MARKER) return true;
  if (fields.type === "image") return true;
  if (typeof fields.screenshot_file_path === "string") return true;
  return Object.values(fields).some((value) => typeof value === "object" && hasScreenshot(value));
}

function errorText(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  if (typeof error === "string") return shorten(error, 160);
  const message = (error as { message?: unknown }).message;
  return shorten(typeof message === "string" ? message : JSON.stringify(error), 160);
}

/** the compact record row for a cua-driver tool call, or null for any other tool */
export function toActionItem(item: ToolCall): ActionItem | null {
  const tool = cuaToolName(item.name);
  if (tool === null) return null;
  const unknown = item.detail.type === "unknown" ? item.detail : null;
  return {
    tool,
    kind: classifyTool(tool),
    ...describeAction(tool, unknown?.input, {}),
    status: item.status,
    error: item.status === "failed" ? errorText(item.error) : null,
    screenshot: unknown !== null && hasScreenshot(unknown.output),
  };
}
