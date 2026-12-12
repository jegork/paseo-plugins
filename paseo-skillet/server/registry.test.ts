import { describe, expect, test } from "vitest";
import { exec, ExecError, type ExecOptions } from "./exec";
import { parseFind, Registry } from "./registry";

describe("parseFind", () => {
  test("reads colored output, CRLF and a hit without a link", () => {
    const out =
      "\n\x1b[38;5;102mInstall with\x1b[0m npx skills add <owner/repo@skill>\n\n" +
      "\x1b[38;5;145mjuliusbrussee/caveman@caveman-commit\x1b[0m \x1b[36m331.7K installs\x1b[0m\r\n" +
      "\x1b[38;5;102m└ https://skills.sh/juliusbrussee/caveman/caveman-commit\x1b[0m\r\n\ndiodeinc/pcb@git-hunk 106 installs\n";
    expect(parseFind(out)).toEqual([
      { source: "juliusbrussee/caveman", name: "caveman-commit", installs: "331.7K", url: "https://skills.sh/juliusbrussee/caveman/caveman-commit" },
      { source: "diodeinc/pcb", name: "git-hunk", installs: "106", url: null },
    ]);
  });

  test.each(["", "\nInstall with npx skills add <owner/repo@skill>\n", "some-skill 12 installs\n", "a/b@c installs\n", "a/b@c@d 12 installs\n"])("skips %j", (out) => {
    expect(parseFind(out)).toEqual([]);
  });
});

describe("Registry", () => {
  function recorder() {
    const calls: { line: string; options: ExecOptions }[] = [];
    const registry = new Registry("/tmp/home", async (command, args, options) => {
      calls.push({ line: [command, ...args].join(" "), options });
      return "";
    });
    return { calls, registry };
  }

  test("runs the skills cli against the given home", async () => {
    const { calls, registry } = recorder();
    await registry.add("acme/skills", "alpha");
    await registry.update("alpha");
    await registry.update(null);
    await registry.remove("alpha");
    expect(calls.map((c) => c.line)).toEqual([
      "pnpx skills add acme/skills --skill alpha -a universal -g -y",
      "pnpx skills update alpha -g -y",
      "pnpx skills update -g -y",
      "pnpx skills remove -s alpha -g -y",
    ]);
    expect(calls.every((c) => c.options.cwd === "/tmp/home" && c.options.env?.HOME === "/tmp/home")).toBe(true);
  });

  test("never passes an option that came from the outside", async () => {
    const { calls, registry } = recorder();
    await expect(registry.add("--global", "x")).rejects.toThrow("repo");
    await expect(registry.add("acme/skills", "*")).rejects.toThrow("skill name");
    await expect(registry.remove("--all")).rejects.toThrow("skill name");
    await registry.find("  --help commit ");
    expect(await registry.find(" -- ")).toEqual([]);
    expect(calls.map((c) => c.line)).toEqual(["pnpx skills find help commit"]);
  });
});

test.each([
  ["\x1b[?25h│\n■  [SKILLS_NO_MATCHING_SKILLS] No matching skills found for: nope\n│  ╰▶ fix: Available skills:\n│    - writing\n", "No matching skills found for: nope"],
  ["■  Failed to clone repository\n│\n│  [SKILLS_GIT_AUTH_FAILED] Authentication failed for https://x.git.\n└  Installation failed\n\x1b[1G\x1b[J■  Canceled\n", "Authentication failed for https://x.git."],
  ["■  Something new\n└  Installation failed\n", "Something new"],
  ["", "exit 1"],
])("a failed skills call gives the reason, not the last line of its decoration", async (output, why) => {
  const registry = new Registry("/tmp/home", () => Promise.reject(new ExecError("exit 1", output, false)));
  await expect(registry.update("x")).rejects.toMatchObject({ message: why });
});

describe("exec", () => {
  test("says why a program failed", async () => {
    await expect(exec("skillet-not-there", [], { timeoutMs: 1_000 })).rejects.toThrow("skillet-not-there is not installed");
    await expect(exec("sh", ["-c", "echo working; echo boom >&2; exit 3"], { timeoutMs: 1_000 })).rejects.toThrow("boom");
    await expect(exec("sh", ["-c", "sleep 5"], { timeoutMs: 100 })).rejects.toThrow("timed out");
  });

  test("a program that asks a question gets no answer instead of hanging", async () => {
    expect(await exec("sh", ["-c", "read x; echo done"], { timeoutMs: 2_000 })).toBe("done\n");
  });
});
