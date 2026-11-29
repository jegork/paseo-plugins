/**
 * the MCP server name the plugin gives agents: the approval proxy, named apart from `cua-driver`
 * so calls through it can never be confused with a cua-driver the user configured directly
 */
export const SERVER_NAME = "cua";

export type ToolClass = "read" | "act";

/**
 * tools cua-driver 0.68 annotates with readOnlyHint, minus clipboard_read, whose text can hold
 * secrets; anything else, including tools added later, needs an OK
 */
const READ_TOOLS = new Set([
  "check_for_update",
  "get_accessibility_tree",
  "get_agent_cursor_state",
  "get_browser_state",
  "get_config",
  "get_cursor_position",
  "get_desktop_state",
  "get_guide",
  "get_recording_state",
  "get_screen_size",
  "get_session",
  "get_window_state",
  "health_report",
  "list_apps",
  "list_sessions",
  "list_windows",
  "parse_visual_regions",
  "verify_state",
  "zoom",
]);

// claude: mcp__server__tool, codex: server.tool, opencode: server_tool, omp: mcp_server__tool_<hash>
// live and "server / tool" in history
const TOOL_NAME = /^(?:mcp(?:__|[_.:]))?(cua[-_]driver|cua)(?:\s*\/\s*|__|[./:_])([a-z][a-z0-9_]*?)(?:_[0-9a-f]{12})?$/i;

/** which server a provider's tool name belongs to: the plugin's proxy or a directly configured cua-driver */
export function parseToolName(name: string): { server: "proxy" | "direct"; tool: string } | null {
  const match = TOOL_NAME.exec(name);
  if (match === null) return null;
  return { server: match[1]!.toLowerCase() === SERVER_NAME ? "proxy" : "direct", tool: match[2]!.toLowerCase() };
}

/** the cua-driver tool a provider's tool name refers to, through the proxy or not; null for other tools */
export function cuaToolName(name: string): string | null {
  return parseToolName(name)?.tool ?? null;
}

export function classifyTool(tool: string): ToolClass {
  return READ_TOOLS.has(tool) ? "read" : "act";
}

export interface ActionDescription {
  action: string;
  /** the app or window it touches, when the input names one */
  app: string | null;
  detail: string | null;
}

const LABELS: Record<string, string> = {
  click: "Click",
  double_click: "Double-click",
  right_click: "Right-click",
  drag: "Drag",
  scroll: "Scroll",
  move_cursor: "Move cursor",
  type_text: "Type",
  set_value: "Set value",
  press_key: "Press key",
  hotkey: "Hotkey",
  launch_app: "Launch app",
  kill_app: "Quit app (force)",
  bring_to_front: "Bring to front",
  set_window_frame: "Move window",
  invoke_menu: "Menu",
  run_script: "Run script",
  clipboard_read: "Read clipboard",
  clipboard_write: "Write clipboard",
  get_window_state: "Read window",
  get_desktop_state: "Screenshot desktop",
  zoom: "Zoom",
  list_windows: "List windows",
  list_apps: "List apps",
  check_permissions: "Check permissions",
  browser_navigate: "Open URL",
  browser_click: "Click in browser",
  browser_type: "Type in browser",
};

type Input = Record<string, unknown>;

function record(value: unknown): Input {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Input) : {};
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function shorten(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** the pid an input targets, from `pid` or the per-call `target` object */
export function targetPid(input: unknown): number | null {
  const args = record(input);
  return num(args.pid) ?? num(record(args.target).pid);
}

function appOf(args: Input, apps: Record<number, string>, tool?: string): string | null {
  // `name` is the app only for launch_app; elsewhere it is an element label
  const named = str(args.app) ?? str(args.bundle_id) ?? (tool === "launch_app" ? str(args.name) : null) ?? str(args.window);
  if (named !== null) return named;
  const pid = targetPid(args);
  if (pid !== null) return apps[pid] ?? `pid ${pid}`;
  if (args.scope === "desktop") return "frontmost app";
  return null;
}

/** a step is {tool, args}, {tool, ...args} or {<tool>: args} */
function stepTool(step: unknown): { tool: string; args: Input } | null {
  const entry = record(step);
  const tool = str(entry.tool);
  if (tool !== null) return { tool, args: Object.keys(record(entry.args)).length > 0 ? record(entry.args) : entry };
  const key = Object.keys(entry).find((name) => !["wait_for", "expect", "timeout_ms"].includes(name));
  return key === undefined ? null : { tool: key, args: record(entry[key]) };
}

function detailOf(tool: string, args: Input): string | null {
  const text = str(args.text) ?? str(args.value);
  if ((tool === "type_text" || tool === "set_value" || tool === "browser_type" || tool === "clipboard_write") && text !== null) {
    return `"${shorten(text)}"`;
  }
  if (tool === "hotkey" && Array.isArray(args.keys)) return args.keys.filter((key) => typeof key === "string").join("+");
  if (tool === "press_key") return str(args.key);
  if (tool === "browser_navigate") return str(args.url);
  if (tool === "invoke_menu" && Array.isArray(args.path)) return args.path.filter((part) => typeof part === "string").join(" > ");
  if (tool === "run_script") {
    const script = str(args.script) ?? str(args.code);
    return script === null ? null : shorten(script);
  }
  const token = str(args.element_token);
  if (token !== null) return `element ${token}`;
  const label = str(args.name) ?? str(args.role);
  if (label !== null && tool !== "launch_app") return label;
  const x = num(args.x);
  const y = num(args.y);
  if (x !== null && y !== null) return `at ${x}, ${y}`;
  return null;
}

/** what a cua-driver call does and to which app, for approvals and the timeline record */
export function describeAction(tool: string, input: unknown, apps: Record<number, string>): ActionDescription {
  const args = record(input);
  if (tool === "run_steps") {
    const steps = (Array.isArray(args.steps) ? args.steps : []).map(stepTool).filter((step) => step !== null);
    const app = appOf(args, apps) ?? steps.map((step) => appOf(step.args, apps)).find((name) => name !== null) ?? null;
    return { action: `Run ${steps.length} step${steps.length === 1 ? "" : "s"}`, app, detail: steps.map((step) => step.tool).join(", ") || null };
  }
  return { action: LABELS[tool] ?? tool.replace(/_/g, " "), app: appOf(args, apps, tool), detail: detailOf(tool, args) };
}

/** actions a 10-minute app grant may cover: input to one app's windows, nothing that starts, quits or scripts */
const GRANTABLE = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "scroll",
  "move_cursor",
  "type_text",
  "set_value",
  "press_key",
  "hotkey",
  "invoke_menu",
  "bring_to_front",
  "set_window_frame",
]);

/** an app named by `app`, `bundle_id` or a resolved pid; a window title or the frontmost app is not one */
function namedApp(args: Input, apps: Record<number, string>): string | null {
  const named = str(args.app) ?? str(args.bundle_id);
  if (named !== null) return named;
  const pid = targetPid(args);
  return pid === null ? null : (apps[pid] ?? null);
}

/** the one app a call is confined to, when a grant for that app may cover it */
export function grantableApp(tool: string, input: unknown, apps: Record<number, string>): string | null {
  const args = record(input);
  if (tool !== "run_steps") return GRANTABLE.has(tool) ? namedApp(args, apps) : null;
  const steps = (Array.isArray(args.steps) ? args.steps : []).map(stepTool);
  if (steps.length === 0) return null;
  const batchApp = namedApp(args, apps);
  const stepApps = new Set<string | null>();
  for (const step of steps) {
    if (step === null || !GRANTABLE.has(step.tool)) return null;
    stepApps.add(namedApp(step.args, apps) ?? batchApp);
  }
  const [only] = [...stepApps];
  return stepApps.size === 1 && only !== undefined ? only : null;
}

const TEXT_TOOLS = new Set(["type_text", "set_value", "browser_type", "clipboard_write"]);

/** everything a call would type or set, for the approval card */
export function enteredText(tool: string, input: unknown): string | null {
  const args = record(input);
  const texts =
    tool === "run_steps"
      ? (Array.isArray(args.steps) ? args.steps : [])
          .map(stepTool)
          .filter((step) => step !== null && TEXT_TOOLS.has(step.tool))
          .map((step) => str(step!.args.text) ?? str(step!.args.value))
      : TEXT_TOOLS.has(tool)
        ? [str(args.text) ?? str(args.value)]
        : [];
  const joined = texts.filter((text) => text !== null).join("\n");
  return joined.length === 0 ? null : joined.slice(0, 2_000);
}
