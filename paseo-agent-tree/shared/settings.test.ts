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

test("settings saved before rename suggestions existed still keep them off", () => {
  expect(treeSettingsSchema.parse({ textSize: "large" }).suggestAgentRenames).toBe(false);
});

describe("Clef API URL", () => {
  test("keeps the existing endpoint for saved settings without a URL", () => {
    expect(treeSettingsSchema.parse({ suggestAgentRenames: true }).clefApiUrl)
      .toBe("http://127.0.0.1:11235/v1/systemone");
  });

  test.each(["http://localhost:8093/v1/systemone", "http://[::1]:8093/v1/systemone", "https://models.example.com/clef/v1/systemone"])(
    "accepts a custom endpoint: %s",
    (url) => expect(treeSettingsSchema.parse({ clefApiUrl: ` ${url} ` }).clefApiUrl).toBe(url),
  );

  test.each(["http://models.example.com/v1/systemone", "https://user:pass@models.example.com/v1/systemone", "https://models.example.com/v1/systemone?token=x", "file:///v1/systemone"])(
    "rejects an unsafe endpoint: %s",
    (url) => expect(treeSettingsSchema.safeParse({ clefApiUrl: url }).success).toBe(false),
  );
});
