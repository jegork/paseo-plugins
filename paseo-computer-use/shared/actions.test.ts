import { describe, expect, test } from "vitest";
import { classifyTool, cuaToolName, describeAction, enteredText, grantableApp, parseToolName } from "./actions";

describe("cuaToolName", () => {
  test.each([
    ["mcp__cua-driver__click", "click"],
    ["mcp__cua_driver__get_window_state", "get_window_state"],
    ["cua-driver__type_text", "type_text"],
    ["cua-driver.list_windows", "list_windows"],
    ["cua-driver/hotkey", "hotkey"],
    ["mcp:cua-driver/zoom", "zoom"],
    ["mcp.cua-driver.run_steps", "run_steps"],
    ["MCP__CUA-DRIVER__CLICK", "click"],
    // opencode joins server and tool with one underscore
    ["cua-driver_get_window_state", "get_window_state"],
    // omp's bridge adds a 12 hex hash, and its history spells it "server / tool"
    ["mcp_cua-driver__click_0123456789ab", "click"],
    ["mcp_cua-driver__get_window_state_a1b2c3d4e5f6", "get_window_state"],
    ["cua-driver / list_windows", "list_windows"],
  ])("%s is the cua-driver tool %s", (name, tool) => {
    expect(cuaToolName(name)).toBe(tool);
  });

  test.each([
    "click",
    "Bash",
    "mcp__codegraph__codegraph_explore",
    "mcp__not-cua-driver__click",
    "mcp__cua-driver-extra__click",
    "mcp__cua-driver__",
    "cua-driver",
    "cua-driverclick",
    "",
  ])("%s is not a cua-driver tool", (name) => {
    expect(cuaToolName(name)).toBeNull();
  });
});

describe("parseToolName", () => {
  test.each([
    ["mcp__cua__click", "click"],
    ["cua.list_windows", "list_windows"],
    ["cua_get_window_state", "get_window_state"],
    ["mcp_cua__zoom_0123456789ab", "zoom"],
    ["cua / hotkey", "hotkey"],
  ])("%s goes through the proxy", (name, tool) => {
    expect(parseToolName(name)).toEqual({ server: "proxy", tool });
  });

  test.each(["mcp__cua-driver__click", "cua-driver.click", "cua_driver_click"])("%s is a directly configured driver", (name) => {
    expect(parseToolName(name)?.server).toBe("direct");
  });

  test.each(["mcp__cuattro__click", "mcp__acua__click", "cua"])("%s is neither", (name) => {
    expect(parseToolName(name)).toBeNull();
  });
});

describe("classifyTool", () => {
  test.each(["get_window_state", "get_desktop_state", "list_windows", "list_apps", "zoom", "get_screen_size", "get_browser_state", "get_accessibility_tree", "verify_state"])(
    "%s is a read",
    (tool) => {
      expect(classifyTool(tool)).toBe("read");
    },
  );

  test.each([
    "click",
    "double_click",
    "right_click",
    "drag",
    "scroll",
    "type_text",
    "press_key",
    "hotkey",
    "set_value",
    "launch_app",
    "kill_app",
    "bring_to_front",
    "invoke_menu",
    "run_steps",
    "run_script",
    "browser_navigate",
    "browser_click",
    "clipboard_write",
    // clipboard text can hold secrets, so reading it needs an OK too
    "clipboard_read",
    // set_config can change the driver's own permission mode
    "set_config",
    "move_cursor",
    // the driver does not mark these readOnlyHint, so they are not let through either
    "page",
    "check_permissions",
    "debug_window_info",
  ])("%s needs approval", (tool) => {
    expect(classifyTool(tool)).toBe("act");
  });

  test("a tool this version does not know needs approval", () => {
    expect(classifyTool("teleport_window")).toBe("act");
  });
});

describe("describeAction", () => {
  test("a click on an element token names the pid's app once it is resolved", () => {
    expect(describeAction("click", { pid: 812, window_id: 33, element_token: "s0000002a:11" }, { 812: "Mail" })).toEqual({
      action: "Click",
      app: "Mail",
      detail: "element s0000002a:11",
    });
  });

  test("a pixel click without a known app falls back to the pid", () => {
    expect(describeAction("click", { pid: 812, x: 10, y: 20 }, {})).toEqual({ action: "Click", app: "pid 812", detail: "at 10, 20" });
  });

  test("the per-call target object names the pid", () => {
    expect(describeAction("double_click", { target: { kind: "window", pid: 7, window_id: 2 }, x: 1, y: 2 }, { 7: "Finder" }).app).toBe("Finder");
  });

  test("typing shows the text, cut short", () => {
    const text = "x".repeat(200);
    const described = describeAction("type_text", { pid: 1, text }, {});
    expect(described.action).toBe("Type");
    expect(described.detail?.length).toBeLessThan(90);
    expect(described.detail?.startsWith('"xxx')).toBe(true);
  });

  test("a hotkey joins its keys", () => {
    expect(describeAction("hotkey", { pid: 1, keys: ["cmd", "shift", "4"] }, {}).detail).toBe("cmd+shift+4");
  });

  test("desktop scope with no pid targets the frontmost app", () => {
    expect(describeAction("press_key", { key: "return", scope: "desktop" }, {})).toEqual({ action: "Press key", app: "frontmost app", detail: "return" });
  });

  test("launch_app names the app it launches", () => {
    expect(describeAction("launch_app", { bundle_id: "com.apple.calculator" }, {})).toEqual({ action: "Launch app", app: "com.apple.calculator", detail: null });
    expect(describeAction("launch_app", { name: "Calculator" }, {}).app).toBe("Calculator");
  });

  test("run_steps lists its step tools and the batch app", () => {
    const described = describeAction(
      "run_steps",
      { app: "Safari", steps: [{ tool: "click", args: {} }, { set_value: { value: "a" } }, { type_text: {} }, { expect: [] }] },
      {},
    );
    expect(described).toEqual({ action: "Run 3 steps", app: "Safari", detail: "click, set_value, type_text" });
  });

  test("run_steps takes the app from its first step when the batch names none", () => {
    expect(describeAction("run_steps", { steps: [{ click: { app: "Notes", role: "button" } }] }, {}).app).toBe("Notes");
  });

  test("a read of a window names its app", () => {
    expect(describeAction("get_window_state", { pid: 3, window_id: 9 }, { 3: "Xcode" })).toEqual({ action: "Read window", app: "Xcode", detail: null });
  });

  test("list_windows filtered by app", () => {
    expect(describeAction("list_windows", { app: "Calculator" }, {})).toEqual({ action: "List windows", app: "Calculator", detail: null });
  });

  test("input that is not an object still describes the tool", () => {
    expect(describeAction("get_desktop_state", null, {})).toEqual({ action: "Screenshot desktop", app: null, detail: null });
    expect(describeAction("mystery_tool", "junk", {})).toEqual({ action: "mystery tool", app: null, detail: null });
  });
});

describe("grantableApp", () => {
  test("a click on one named app can be granted", () => {
    expect(grantableApp("click", { pid: 4 }, { 4: "Mail" })).toBe("Mail");
    expect(grantableApp("type_text", { app: "Notes", text: "x" }, {})).toBe("Notes");
  });

  test("an unresolved pid or the frontmost app cannot be granted", () => {
    expect(grantableApp("click", { pid: 4 }, {})).toBeNull();
    expect(grantableApp("press_key", { key: "a", scope: "desktop" }, {})).toBeNull();
    expect(grantableApp("click", {}, {})).toBeNull();
  });

  test("a window title is not an app, so it cannot be granted", () => {
    expect(grantableApp("click", { window: "Inbox" }, {})).toBeNull();
  });

  test.each(["launch_app", "kill_app", "run_script", "set_config", "clipboard_write", "clipboard_read", "browser_navigate", "teleport_window"])(
    "%s is never covered by a grant",
    (tool) => {
      expect(grantableApp(tool, { pid: 4, app: "Mail", bundle_id: "com.apple.mail" }, { 4: "Mail" })).toBeNull();
    },
  );

  test("run_steps is grantable only when every step stays in the one app", () => {
    expect(grantableApp("run_steps", { app: "Mail", steps: [{ click: { role: "button" } }, { tool: "type_text", args: { text: "x" } }] }, {})).toBe("Mail");
    expect(grantableApp("run_steps", { app: "Mail", steps: [{ click: {} }, { click: { app: "Terminal" } }] }, {})).toBeNull();
    expect(grantableApp("run_steps", { steps: [{ click: { pid: 4 } }, { click: { pid: 5 } }] }, { 4: "Mail", 5: "Mail" })).toBe("Mail");
    expect(grantableApp("run_steps", { steps: [{ click: {} }] }, {})).toBeNull();
    expect(grantableApp("run_steps", { app: "Mail", steps: [] }, {})).toBeNull();
  });

  test("a step tool that is never grantable spoils the batch", () => {
    expect(grantableApp("run_steps", { app: "Mail", steps: [{ tool: "launch_app", args: {} }] }, {})).toBeNull();
  });
});

describe("enteredText", () => {
  test("the full text of typing calls, and nothing for others", () => {
    expect(enteredText("type_text", { text: "hello world" })).toBe("hello world");
    expect(enteredText("set_value", { value: "v" })).toBe("v");
    expect(enteredText("click", { text: "label" })).toBeNull();
  });

  test("text inside run_steps is collected", () => {
    expect(enteredText("run_steps", { steps: [{ type_text: { text: "a" } }, { click: {} }, { tool: "set_value", args: { value: "b" } }] })).toBe("a\nb");
  });

  test("very long text is cut", () => {
    expect(enteredText("type_text", { text: "x".repeat(5_000) })!.length).toBeLessThanOrEqual(2_000);
  });
});
