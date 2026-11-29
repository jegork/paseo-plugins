import { type ChildProcess, spawn } from "node:child_process";

export class McpError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

interface Waiter {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface Running {
  process: ChildProcess;
  ready: Promise<void>;
  waiters: Map<number, Waiter>;
  exited: Promise<void>;
}

export interface InitializeResult {
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  serverInfo?: { name: string; version: string };
  instructions?: string;
}

const PROTOCOL_VERSION = "2025-06-18";

/**
 * One `cua-driver mcp` process spoken to over newline-delimited JSON-RPC on stdio. It starts on the
 * first request and again after it exits, so a crash fails the calls in flight and nothing else.
 */
export class McpChild {
  private running: Running | null = null;
  private nextId = 1;
  private initialize: InitializeResult | null = null;

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly options: { requestTimeoutMs?: number; env?: Record<string, string> } = {},
  ) {}

  serverInfo(): InitializeResult | null {
    return this.initialize;
  }

  async request(method: string, params: unknown): Promise<unknown> {
    const running = this.start();
    await running.ready;
    return this.send(running, method, params);
  }

  /** stops the process; a later request starts a new one */
  async close(): Promise<void> {
    const running = this.running;
    if (running === null) return;
    this.running = null;
    running.process.kill("SIGTERM");
    await running.exited;
  }

  private start(): Running {
    if (this.running !== null) return this.running;
    const child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...this.options.env } });
    const waiters = new Map<number, Waiter>();
    let resolveExit!: () => void;
    const exited = new Promise<void>((done) => (resolveExit = done));
    const running: Running = { process: child, waiters, exited, ready: Promise.resolve() };
    this.running = running;

    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2_000);
    });
    const fail = (reason: string) => {
      if (this.running === running) this.running = null;
      const error = new Error(`cua-driver stopped (${reason})${stderr.trim() ? `: ${stderr.trim().split("\n").at(-1)}` : ""}`);
      for (const waiter of waiters.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      waiters.clear();
    };
    child.on("error", (error) => {
      fail(error.message);
      resolveExit();
    });
    child.on("exit", (code, signal) => {
      fail(signal ?? `exit code ${code}`);
      resolveExit();
    });
    child.stdin?.on("error", () => {});

    let buffer = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) this.receive(running, line);
      }
    });

    running.ready = (async () => {
      const result = (await this.send(running, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "paseo-computer-use", version: "1" },
      })) as InitializeResult;
      this.initialize = result;
      this.write(running, { jsonrpc: "2.0", method: "notifications/initialized" });
    })();
    // a failed start is reported by the request that awaits it
    running.ready.catch(() => {});
    return running;
  }

  private receive(running: Running, line: string): void {
    let message: { id?: number | string; method?: string; result?: unknown; error?: { code: number; message: string; data?: unknown } };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method !== undefined) {
      // the driver may ask the client for roots or sampling; this proxy offers neither
      if (message.id !== undefined) this.write(running, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `${message.method} is not supported` } });
      return;
    }
    if (typeof message.id !== "number") return;
    const waiter = running.waiters.get(message.id);
    if (waiter === undefined) return;
    running.waiters.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new McpError(message.error.code, message.error.message, message.error.data));
    else waiter.resolve(message.result);
  }

  private send(running: Running, method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    const timeoutMs = this.options.requestTimeoutMs ?? 120_000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        running.waiters.delete(id);
        reject(new Error(`cua-driver did not answer ${method} within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      running.waiters.set(id, { resolve, reject, timer });
      if (this.running !== running) {
        running.waiters.delete(id);
        clearTimeout(timer);
        reject(new Error("cua-driver stopped before the call was sent"));
        return;
      }
      this.write(running, { jsonrpc: "2.0", id, method, params });
    });
  }

  private write(running: Running, message: unknown): void {
    running.process.stdin?.write(`${JSON.stringify(message)}\n`);
  }
}
