import { describe, expect, test } from "vitest";
import { DEFAULT_TREE_SETTINGS, scaledSize, treeSettingsSchema } from "./settings";

describe("text size", () => {
  test("defaults to medium, which keeps the base sizes", () => {
    expect(DEFAULT_TREE_SETTINGS.textSize).toBe("medium");
    expect(treeSettingsSchema.parse({}).textSize).toBe("medium");
    expect(scaledSize(15, "medium")).toBe(15);
  });

  test("settings saved before the option existed still parse", () => {
    expect(treeSettingsSchema.parse({ density: "compact", hideClosed: true }).textSize).toBe("medium");
  });

  test("scales and rounds to whole pixels", () => {
    expect(scaledSize(15, "small")).toBe(14);
    expect(scaledSize(15, "large")).toBe(17);
    expect(scaledSize(12, "large")).toBe(14);
  });

  test("never shrinks text below 10px", () => {
    expect(scaledSize(10, "small")).toBe(10);
  });
});
