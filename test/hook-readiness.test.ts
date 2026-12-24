/**
 * Hook readiness as the Usage page and Settings read it (`managedHookRow`): where Antigravity's
 * user hooks file is found, and what several recent Assist sessions mean for a working hook.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hookHealth, hookReadiness, recordDelivery } from "../src/core/hook-health.js";
import { applyHookPlan, managedHookRow, planHookChange, probeHook } from "../src/core/hook-manager.js";
import { HOOK_PROVIDERS } from "../src/core/run-hook-providers.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

let root: string;
let userHome: string;
let home: string;

beforeEach(() => {
  root = tempDir("hook-readiness");
  userHome = join(root, "user");
  home = join(userHome, ".staple");
  mkdirSync(home, { recursive: true });
  vi.stubEnv("HOME", userHome);
  vi.stubEnv("STAPLE_HOME", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
  vi.stubEnv("ANTIGRAVITY_GEMINI_DIR", "");
  vi.stubEnv("GEMINI_DIR", "");
  vi.stubEnv("GEMINI_HOME", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  removeDir(root);
});

const antigravityPath = (env: NodeJS.ProcessEnv = { HOME: userHome }) => HOOK_PROVIDERS.antigravity!.settingsPath("user", "", env);
const t3Dir = (id = "ac0a3dfd") => join(userHome, ".t3", "userdata", "providers", "antigravity", id);

describe("Antigravity's user hooks file", () => {
  it("is T3 Code's when the hook lives there, even after a profile creates ~/.gemini/config", () => {
    // The machine this was found on: a shared profile wrote ~/.gemini/config/{skills,agents}
    // after the hook was installed into T3 Code's provider directory.
    mkdirSync(join(userHome, ".gemini", "config", "skills"), { recursive: true });
    mkdirSync(join(t3Dir(), "config"), { recursive: true });
    mkdirSync(join(t3Dir(), "antigravity-acp"), { recursive: true });
    writeFileSync(join(t3Dir(), "config", "hooks.json"), "{}\n");

    expect(antigravityPath()).toBe(join(t3Dir(), "config", "hooks.json"));
  });

  it("is T3 Code's before any hook exists when only T3 Code runs Antigravity", () => {
    mkdirSync(join(userHome, ".gemini", "config", "agents"), { recursive: true });
    mkdirSync(join(t3Dir(), "config"), { recursive: true });
    mkdirSync(join(t3Dir(), "antigravity-acp"), { recursive: true });

    expect(antigravityPath()).toBe(join(t3Dir(), "config", "hooks.json"));
  });

  it("is ~/.gemini's when the Antigravity app or CLI runs from there", () => {
    mkdirSync(join(userHome, ".gemini", "antigravity"), { recursive: true });
    mkdirSync(join(t3Dir(), "antigravity-acp"), { recursive: true });

    expect(antigravityPath()).toBe(join(userHome, ".gemini", "config", "hooks.json"));
  });

  it("follows GEMINI_HOME, which T3 Code sets for the Antigravity it starts", () => {
    mkdirSync(join(userHome, ".gemini", "config"), { recursive: true });
    writeFileSync(join(userHome, ".gemini", "config", "hooks.json"), "{}\n");

    expect(antigravityPath({ HOME: userHome, GEMINI_HOME: t3Dir("other") })).toBe(join(t3Dir("other"), "config", "hooks.json"));
  });

  it("falls back to ~/.gemini/config with nothing on disk", () => {
    expect(antigravityPath()).toBe(join(userHome, ".gemini", "config", "hooks.json"));
  });

  it("reads an installed T3 Code hook as installed, not absent", () => {
    mkdirSync(join(userHome, ".gemini", "config", "skills"), { recursive: true });
    mkdirSync(join(t3Dir(), "config"), { recursive: true });
    mkdirSync(join(t3Dir(), "antigravity-acp"), { recursive: true });
    const env = { ...process.env, HOME: userHome };
    const plan = planHookChange({ provider: "antigravity", action: "install", mode: "observe", home, env, staple: "staple" });
    expect(plan.path).toBe(join(t3Dir(), "config", "hooks.json"));
    applyHookPlan(plan, { home, env, staple: "staple", runProbe: false });

    const row = managedHookRow(HOOK_PROVIDERS.antigravity!, { home, env });
    expect(row).toMatchObject({ configured: true, managed: true, mode: "observe", state: "ready", settingsPath: join(t3Dir(), "config", "hooks.json") });
  });
});

describe("several recent Assist sessions", () => {
  function installClaudeAssist(): string {
    mkdirSync(join(userHome, ".claude"), { recursive: true });
    const env = { ...process.env, HOME: userHome };
    applyHookPlan(planHookChange({ provider: "claude", action: "install", mode: "assist", home, env, staple: "staple" }), { home, env, staple: "staple", runProbe: false });
    const settings = readFileSync(join(userHome, ".claude", "settings.json"), "utf8");
    return /--assist ([a-f0-9]{32})/.exec(settings)![1]!;
  }

  function seeSessions(id: string, count: number, paired = false): void {
    const now = Date.now();
    const rows = Array.from({ length: count }, (_, n) => ({
      provider: "claude",
      installation: id,
      ref: `${n}`.padStart(16, "a"),
      seen: now - n * 1000,
      pair: paired && n === 0 ? { db: "x", issueId: "i", actor: "a", attemptId: "t", runId: null, expires: now + 60_000, reminders: false, repeats: 0 } : null,
    }));
    writeFileSync(join(home, "hook-pairings.json"), JSON.stringify(rows));
  }

  it("read as active, with the session count and how to pair one in `next`", () => {
    const id = installClaudeAssist();
    recordDelivery(HOOK_PROVIDERS.claude!, id, undefined, home);
    seeSessions(id, 3);

    const row = managedHookRow(HOOK_PROVIDERS.claude!, { home, env: { ...process.env, HOME: userHome } });
    expect(row.state).toBe("active");
    expect(row.sessionCount).toBe(3);
    expect(row.next).toContain("3 recent sessions");
    expect(row.next).toContain("--code");
    // `staple run hook status` answers from the same reading.
    expect(hookHealth(HOOK_PROVIDERS.claude!, "user", root)).toMatchObject({ state: "active", next: row.next });
  });

  it("still read as bound when one of them is paired", () => {
    const id = installClaudeAssist();
    recordDelivery(HOOK_PROVIDERS.claude!, id, undefined, home);
    seeSessions(id, 3, true);

    expect(managedHookRow(HOOK_PROVIDERS.claude!, { home, env: { ...process.env, HOME: userHome } }).state).toBe("bound");
  });
});

describe("the session list", () => {
  const claude = HOOK_PROVIDERS.claude!;
  const install = (into: string) => {
    const env = { ...process.env, HOME: userHome };
    applyHookPlan(planHookChange({ provider: "claude", action: "install", mode: "assist", home: into, env, staple: "staple" }), { home: into, env, staple: "staple", runProbe: false });
    const path = claude.settingsPath("user", "", env)!;
    return { path, id: /--assist ([a-f0-9]{32})/.exec(readFileSync(path, "utf8"))![1]! };
  };
  const rows = (id: string) => JSON.stringify([{ provider: "claude", installation: id, ref: "a".repeat(16), seen: Date.now(), pair: null }]);

  it.each(["{not json", '[{"provider":"claude"}]'])("that cannot be read is a fault of a hook that delivers (%s)", (broken) => {
    const { path, id } = install(home);
    recordDelivery(claude, id, undefined, home);
    expect(hookReadiness(claude, path, home).state).toBe("active");
    writeFileSync(join(home, "hook-pairings.json"), broken);
    const read = hookReadiness(claude, path, home);
    expect(read).toMatchObject({ configured: true, managed: true, mode: "assist", state: "invalid", sessions: [] });
    expect(read.next).toContain("hook-pairings.json");
    expect(read.next).not.toContain("Settings file");
    expect(managedHookRow(claude, { home, env: { ...process.env, HOME: userHome } })).toMatchObject({ state: "invalid", next: read.next });
  });

  it("is the one in the Staple home asked about", () => {
    const other = join(root, "other-home");
    mkdirSync(other);
    const { path, id } = install(other);
    writeFileSync(join(other, "hook-pairings.json"), rows(id));
    writeFileSync(join(home, "hook-pairings.json"), "{not json");
    expect(hookReadiness(claude, path, other)).toMatchObject({ state: "ready", sessions: [expect.objectContaining({ code: "aaaaaaaa" })] });
  });
});

describe("whether an agent is on this machine", () => {
  it("takes more than ~/.gemini for Gemini CLI, which Antigravity and shared profiles create too", () => {
    mkdirSync(join(userHome, ".gemini", "config"), { recursive: true });
    const tools = join(root, "tools");
    mkdirSync(tools);
    const detected = (name: string) => managedHookRow(HOOK_PROVIDERS[name]!, { home, env: { HOME: userHome, PATH: tools } }).detected;
    expect(detected("gemini")).toBe(false);
    expect(detected("antigravity")).toBe(true);
    writeFileSync(join(tools, "gemini"), "#!/bin/sh\n", { mode: 0o755 });
    expect(detected("gemini")).toBe(true);
  });
});

describe("the local probe", () => {
  it.each(["claude", "gemini", "antigravity", "copilot"])("runs the command %s's settings entry holds, not another of its strings", (name) => {
    const env = { ...process.env, HOME: userHome };
    const staple = join(root, "staple");
    writeFileSync(staple, `#!/bin/sh\nexec '${process.execPath}' ${cliNodeArgs([]).map((arg) => `'${arg}'`).join(" ")} "$@"\n`, { mode: 0o755 });
    applyHookPlan(planHookChange({ provider: name, action: "install", mode: "observe", home, env, staple }), { home, env, staple, runProbe: false });

    expect(probeHook({ provider: name, home, env })).toMatchObject({ ok: true, message: null });
    expect(managedHookRow(HOOK_PROVIDERS[name]!, { home, env })).toMatchObject({ state: "ready", next: "Installed and verified locally. Waiting for the first live turn." });
  });
});
