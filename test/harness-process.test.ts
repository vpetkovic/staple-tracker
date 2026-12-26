/**
 * The agent program a process runs under (`core/harness-process.ts`): found by walking its parents,
 * on Linux from /proc and elsewhere from `ps`. The walk through real processes is in
 * `flow-evidence-surfaces.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { commandNames, harnessAbove, parsePs, processRef, type ProcessInfo } from "../src/core/harness-process.js";

const tree = (rows: Record<number, [number, string[]]>) => (pid: number): ProcessInfo | null =>
  rows[pid] ? { ppid: rows[pid][0], started: `s${pid}`, names: rows[pid][1] } : null;

describe("the nearest agent", () => {
  it("is the closest one above, when one agent runs inside another", () => {
    const read = tree({ 40: [30, ["bash"]], 30: [20, ["codex"]], 20: [10, ["bash"]], 10: [2, ["claude"]], 2: [1, ["t3"]] });
    expect(harnessAbove(40, read)).toEqual({ pid: 30, started: "s30" });
    expect(harnessAbove(20, read)).toEqual({ pid: 10, started: "s10" });
  });

  it("is none in a person's terminal, past a parent that cannot be read, and in a loop", () => {
    expect(harnessAbove(3, tree({ 3: [2, ["zsh"]], 2: [1, ["tmux"]] }))).toBeNull();
    expect(harnessAbove(4, tree({ 4: [3, ["bash"]] }))).toBeNull();
    expect(harnessAbove(4, tree({ 4: [3, ["bash"]], 3: [4, ["bash"]] }))).toBeNull();
  });

  it("is not a helper with a longer name", () => {
    expect(harnessAbove(3, tree({ 3: [2, ["codex-code-mode-host"]], 2: [1, ["codex"]] }))).toEqual({ pid: 2, started: "s2" });
  });
});

it.each([
  [["claude", "--resume"], "claude"],
  [["/opt/x/bin/codex", "app-server"], "codex"],
  [["node", "--max-old-space-size=8192", "/usr/bin/gemini"], "gemini"],
  [["/usr/bin/node", "/x/node_modules/@anthropic-ai/claude-agent-sdk/cli.js"], "claude-agent-sdk"],
  [["bun", "/x/bin/codex.js"], "codex"],
  [["/usr/bin/node"], ""],
  // An agent named in an argument is not the program.
  [["bash", "-c", "claude"], "bash"],
])("names %j as %s", (argv, name) => {
  expect(commandNames(argv).at(-1)).toBe(name);
});

it("reads ps, whatever its columns are padded to", () => {
  const read = parsePs([
    "    1     0 Thu Dec 24 09:00:00 2026 /sbin/launchd",
    "  612     1 Thu Dec  3 21:17:22 2026 claude --output-format stream-json",
    "12345   612 Thu Dec 24 21:18:00 2026 /bin/zsh -c staple flow",
  ].join("\n"));
  expect(harnessAbove(12345, read)).toEqual({ pid: 612, started: "Thu Dec 3 21:17:22 2026" });
});

it("tells machines, processes and a pid used again apart, and shows none of them", () => {
  const agent = { pid: 4242, started: "9000" };
  const ref = processRef("host", agent);
  expect(ref).toMatch(/^[0-9a-f]{16}$/);
  expect(processRef("host", { ...agent })).toBe(ref);
  expect(new Set([ref, processRef("other", agent), processRef("host", { ...agent, pid: 4243 }), processRef("host", { ...agent, started: "9001" })]).size).toBe(4);
});
