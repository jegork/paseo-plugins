import { classifyTool, describeAction, enteredText, grantableApp, shorten } from "../shared/actions";
import { McpError } from "./child";
import type { HoldOutcome, Holds } from "./holds";
import { inputPids } from "./approvals";

export interface Child {
  request(method: string, params: unknown): Promise<unknown>;
  serverInfo(): { instructions?: string } | null;
}

export interface ProxyDeps {
  child(agentId: string): Child;
  holds: Holds;
  appNames(pids: number[]): Promise<Record<number, string>>;
  parentOf(agentId: string): Promise<string | null>;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

type JsonRpcResponse = { jsonrpc: "2.0"; id: string | number | null; result: unknown } | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string; data?: unknown } };

interface ToolResult {
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
  isError?: boolean;
  structuredContent?: unknown;
}

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const HELD_NOTE = "[Paseo holds this for the user's approval] ";
const INSTRUCTIONS =
  "Paseo sits between you and cua-driver. Read-only tools run at once. Every other call waits for the user to approve it in Paseo; if they have not decided within about 40 seconds the call returns as waiting, and you get a message with the outcome later. Do not repeat a waiting call. After a late approval, read the window again before acting, because element tokens may be stale.";

function text(value: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) };
}

function where(app: string | null): string {
  return app === null ? "" : ` in ${app}`;
}

/** text parts of a driver result for a message; images cannot travel in a message */
function summary(result: unknown): string {
  const content = (result as ToolResult | null)?.content ?? [];
  const parts = content.map((part) => (part.type === "text" ? (part.text ?? "") : part.type === "image" ? "(a screenshot came back; call get_window_state to see it)" : ""));
  return shorten(parts.filter(Boolean).join("\n"), 4_000);
}

const THUMBNAIL_MS = 3_000;
// timeline items have a size budget, and a data URI over it is dropped whole
const THUMBNAIL_MAX_CHARS = 40_000;

/** a small picture of the target window for the card, when the call names one; never required */
export async function thumbnail(child: Child, args: Record<string, unknown>): Promise<string | null> {
  const target = (typeof args.target === "object" && args.target !== null ? args.target : args) as Record<string, unknown>;
  if (typeof target.pid !== "number" || typeof target.window_id !== "number") return null;
  const read = child
    .request("tools/call", {
      name: "get_window_state",
      // display_only leaves the agent's snapshot and element tokens untouched
      arguments: { pid: target.pid, window_id: target.window_id, include_accessibility_tree: false, display_only: true, max_dimension: 320, screenshot_format: "jpeg", screenshot_quality: 60 },
    })
    .then((result) => {
      const image = (result as ToolResult).content?.find((part) => part.type === "image" && typeof part.data === "string");
      if (image?.data === undefined) return null;
      const uri = `data:${image.mimeType ?? "image/png"};base64,${image.data}`;
      return uri.length <= THUMBNAIL_MAX_CHARS ? uri : null;
    })
    .catch(() => null);
  let timer!: ReturnType<typeof setTimeout>;
  const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), THUMBNAIL_MS)));
  const picture = await Promise.race([read, late]);
  clearTimeout(timer);
  return picture;
}

export async function callTool(deps: ProxyDeps, agentId: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const child = deps.child(agentId);
  const forward = async () => (await child.request("tools/call", { name, arguments: args })) as ToolResult;
  if (classifyTool(name) === "read") return forward();

  const apps = await deps.appNames(inputPids(args));
  const described = describeAction(name, args, apps);
  const grantApp = grantableApp(name, args, apps);
  if (grantApp !== null && deps.holds.granted(agentId, grantApp)) {
    const result = await forward();
    return { ...result, content: [{ type: "text", text: `Allowed by the user's 10-minute approval for ${grantApp}.` }, ...(result.content ?? [])] };
  }

  const subject = `${described.action}${where(described.app)}`;
  const outcome = await deps.holds.request({
    thumbnail: await thumbnail(child, args),
    agentId,
    parentAgentId: await deps.parentOf(agentId).catch(() => null),
    key: `${name}\u0000${JSON.stringify(args)}`,
    action: { tool: name, action: described.action, app: grantApp ?? described.app, detail: described.detail, text: enteredText(name, args), grantable: grantApp !== null },
    run: forward,
    lateText: (late: HoldOutcome<ToolResult>) => {
      if (late.status === "approved") return `Computer use: the user approved "${subject}" and it ran.\n${summary(late.value)}`;
      if (late.status === "rejected") return `Computer use: the user rejected "${subject}". Nothing was done. Do not try it again unless they ask.`;
      if (late.status === "expired") return `Computer use: nobody approved "${subject}" in time, so nothing was done.`;
      return `Computer use: "${subject}" was approved but failed: ${late.error}`;
    },
  });
  switch (outcome.status) {
    case "approved":
      return outcome.value;
    case "rejected":
      return text(`The user rejected "${subject}". Nothing was done. Do not try it again unless they ask.`, true);
    case "expired":
      return text(`Nobody approved "${subject}" in time, so nothing was done.`, true);
    case "failed":
      return text(`"${subject}" was approved but failed: ${outcome.error}`, true);
    case "pending":
      return text(
        `"${subject}" is waiting for the user's approval in Paseo (request ${outcome.id}). Nothing has run yet. You get a message with the outcome when they decide; do not call it again.`,
      );
  }
}

function errorResponse(id: string | number | null, error: unknown): JsonRpcResponse {
  if (error instanceof McpError) return { jsonrpc: "2.0", id, error: { code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) } };
  return { jsonrpc: "2.0", id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } };
}

/** answers one JSON-RPC message from the agent; null for a notification */
export async function handleMessage(deps: ProxyDeps, agentId: string, message: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  if (message.id === undefined || message.id === null) return null;
  const id = message.id;
  const params = message.params ?? {};
  try {
    switch (message.method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSIONS[1]!;
        const child = deps.child(agentId);
        // starting the driver here makes its own instructions available to the agent
        await child.request("tools/list", {}).catch(() => undefined);
        const driverInstructions = child.serverInfo()?.instructions;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[1],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "cua-driver", version: "paseo-approvals" },
            instructions: driverInstructions ? `${INSTRUCTIONS}\n\n${driverInstructions}` : INSTRUCTIONS,
          },
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list": {
        const result = (await deps.child(agentId).request("tools/list", params)) as { tools?: { name: string; description?: string }[] };
        const tools = (result.tools ?? []).map((tool) => (classifyTool(tool.name) === "read" ? tool : { ...tool, description: `${HELD_NOTE}${tool.description ?? ""}` }));
        return { jsonrpc: "2.0", id, result: { ...result, tools } };
      }
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        if (name === "") return { jsonrpc: "2.0", id, error: { code: -32602, message: "tools/call needs a tool name" } };
        const args = typeof params.arguments === "object" && params.arguments !== null ? (params.arguments as Record<string, unknown>) : {};
        try {
          return { jsonrpc: "2.0", id, result: await callTool(deps, agentId, name, args) };
        } catch (error) {
          if (error instanceof McpError) throw error;
          // a dead driver or a card that could not be shown is the tool's failure, not the protocol's
          return { jsonrpc: "2.0", id, result: text(error instanceof Error ? error.message : String(error), true) };
        }
      }
      default:
        return { jsonrpc: "2.0", id, result: await deps.child(agentId).request(message.method, params) };
    }
  } catch (error) {
    return errorResponse(id, error);
  }
}
