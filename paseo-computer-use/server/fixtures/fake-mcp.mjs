// a stand-in for `cua-driver mcp`: newline-delimited JSON-RPC on stdio
import { appendFileSync } from "node:fs";

const log = process.env.FAKE_MCP_LOG;
let buffer = "";
let initialized = false;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

const TOOLS = [
  { name: "list_windows", description: "List windows", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "get_window_state", description: "Snapshot a window", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "click", description: "Click", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
];

function handle(message) {
  if (log) appendFileSync(log, `${JSON.stringify(message)}\n`);
  if (message.id === undefined) {
    if (message.method === "notifications/initialized") initialized = true;
    return;
  }
  if (message.method === undefined) return; // a reply to our own request
  switch (message.method) {
    case "initialize":
      reply(message.id, { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "cua-driver", version: "0.0.0-fake" }, instructions: "fake driver" });
      return;
    case "tools/list":
      reply(message.id, { tools: TOOLS });
      return;
    case "tools/call": {
      const { name, arguments: args = {} } = message.params;
      if (!initialized) return reply(message.id, { content: [{ type: "text", text: "not initialized" }], isError: true });
      if (name === "die") process.exit(3);
      if (name === "ask_client") {
        send({ jsonrpc: "2.0", id: "srv-1", method: "roots/list" });
        send({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "hi" } });
      }
      const result = { content: [{ type: "text", text: JSON.stringify({ tool: name, args, pid: process.pid }) }] };
      if (name === "get_window_state") result.content.push({ type: "image", mimeType: "image/jpeg", data: "AAAA" });
      setTimeout(() => reply(message.id, result), Number(args.delayMs ?? 0));
      return;
    }
    default:
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no ${message.method}` } });
  }
}

process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
