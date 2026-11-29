import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Message = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };
type Handler = (agentId: string, message: Message) => Promise<unknown | null>;

const MAX_BODY_BYTES = 4 * 1024 * 1024;

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

/**
 * The agent-facing side of the proxy: an MCP streamable-HTTP endpoint on loopback, one url per agent
 * with a secret token in the path, answering each POST with a single JSON body.
 */
export class ProxyServer {
  private server: Server | null = null;
  private port = 0;
  private readonly tokens = new Map<string, string>();

  constructor(private readonly handle: Handler) {}

  async start(): Promise<void> {
    const server = createServer((request, response) => {
      void this.serve(request, response);
    });
    // a held call keeps its request open for up to the reply window
    server.requestTimeout = 0;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    this.server = server;
    this.port = (server.address() as AddressInfo).port;
  }

  urlFor(agentId: string): string {
    let token = this.tokens.get(agentId);
    if (token === undefined) {
      token = randomBytes(16).toString("hex");
      this.tokens.set(agentId, token);
    }
    return `http://127.0.0.1:${this.port}/mcp/${encodeURIComponent(agentId)}/${token}`;
  }

  forget(agentId: string): void {
    this.tokens.delete(agentId);
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server === null) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private agentFor(url: string | undefined): string | null {
    const match = /^\/mcp\/([^/]+)\/([0-9a-f]{32})$/.exec((url ?? "").split("?")[0]!);
    if (match === null) return null;
    const agentId = decodeURIComponent(match[1]!);
    return this.tokens.get(agentId) === match[2] ? agentId : null;
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const agentId = this.agentFor(request.url);
    if (agentId === null) {
      response.writeHead(404).end();
      return;
    }
    if (request.method === "DELETE") {
      response.writeHead(204).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { allow: "POST, DELETE" }).end();
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(await readBody(request));
    } catch {
      json(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const messages = (Array.isArray(body) ? body : [body]) as Message[];
    const replies = await Promise.all(
      messages.map((message) =>
        this.handle(agentId, message).catch((error: unknown) =>
          message.id === undefined ? null : { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } },
        ),
      ),
    );
    const answered = replies.filter((reply) => reply !== null);
    if (answered.length === 0) {
      response.writeHead(202).end();
      return;
    }
    json(response, 200, Array.isArray(body) ? answered : answered[0]);
  }
}
