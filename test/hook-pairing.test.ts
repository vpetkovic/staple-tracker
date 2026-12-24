import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberInstall } from "../src/core/hook-installation.js";
import { assistStop, pairHook, recentSessions, taskSession } from "../src/core/hook-pairing.js";
import { bindBudgetSource, setBudgetCapture } from "../src/core/telemetry/budget-config.js";
import { HOOK_PROVIDERS } from "../src/core/run-hook-providers.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { assertHandoffWorklog, holderWorklog } from "../src/core/worklog-standing.js";
import { initWorkspace } from "../src/core/workspace.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";

const installation = "a".repeat(32);
const actor = "builder";
const session = "raw-private-session";
const complete = "## Done\nImplemented.\n## Next\nReview.\n## Files touched\nexample.ts";
let store: WorkspaceStore;
let root: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  root = tempDir("pairing");
  vi.stubEnv("STAPLE_HOME", join(root, "home"));
  vi.stubEnv("STAPLE_RUN_TICKET", "");
  // Hook settings are read from the user's own home as well.
  vi.stubEnv("HOME", join(root, "user"));
  store = initWorkspace({ dir: root }).store;
});
afterEach(() => {
  store.db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  removeDir(root);
});

describe.each(["claude", "codex", "antigravity"])("%s assistance", (name) => {
  const provider = HOOK_PROVIDERS[name]!;
  const stop = () =>
    assistStop(
      provider,
      installation,
      {
        session,
        cwd: root,
        continuing: false,
        subagent: false,
      },
      { maxBlocks: 5, maxRepeats: 2 },
      "fixture-model",
    );
  const pair = (ref: string, remind = true) => pairHook(provider, { session }, { store, actor, ref, remind });

  beforeEach(() => rememberInstall(provider, installation, "assist", "fixture", {}));

  it.each(["missing", "incomplete", "behind", "current"])("checks a %s worklog before handoff and never writes it", (state) => {
    const issue = store.createIssue({ title: "Work" });
    const ref = issue.identifier;
    store.checkoutIssue(ref, actor);
    if (state !== "missing") store.putDocument(ref, "worklog", state === "incomplete" ? "## Done\nOne step." : complete, { author: actor });
    if (state === "behind") {
      vi.setSystemTime(Date.now() + 61 * 60_000);
      store.addComment(ref, "More work", actor);
    }
    const before = holderWorklog(store, ref, actor);
    expect(before?.state).toBe(state);
    expect(stop().action).toBe("allow");
    pair(ref, false);
    expect(stop().action).toBe("allow");
    pair(ref);
    const answer = stop();
    expect(holderWorklog(store, ref, actor)).toEqual(before);
    const summary = taskSession(store, issue.id);
    expect(summary).toMatchObject({ checkpoint: state, state: "connected", model: "fixture-model", usage: null });
    expect(JSON.stringify(summary)).not.toContain(root);
    expect(readFileSync(join(root, "home", "hook-pairings.json"), "utf8")).not.toContain(session);
    if (state === "current") expect(answer.action).toBe("allow");
    else {
      expect(answer).toMatchObject({ action: "block", reason: expect.stringContaining("staple checkpoint") });
      // The scripted worker responds. Only it can supply the missing evidence.
      store.putDocument(ref, "worklog", complete, { author: actor });
    }
    expect(stop().action).toBe("allow");
    expect(() => assertHandoffWorklog(store, ref, actor, "release")).not.toThrow();
    expect(store.attemptSummary(ref).count).toBe(1);
  });

  it.skipIf(name === "antigravity")("uses only a consented binding from the Stop environment, even when the pairing shell differs", () => {
    const home = join(root, "home");
    const variable = name === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    setBudgetCapture(home, true);
    for (const account of ["work", "personal"]) {
      const dir = join(root, account);
      mkdirSync(dir);
      bindBudgetSource(home, name === "claude"
        ? { source: "claude_code_statusline", account, configDir: dir }
        : { source: "codex_rollout", account, codexHome: dir });
    }
    const task = store.createIssue({ title: "Account" });
    store.checkoutIssue(task.id, actor);
    vi.stubEnv(variable, join(root, "work"));
    stop();
    vi.stubEnv(variable, join(root, "personal"));
    pair(task.identifier);
    expect(store.attemptSummary(task.id).current?.providerBinding?.accountRef).toBe("work");
  });

  it("keeps missing model unknown on a new session after an explicit unpair", () => {
    const task = store.createIssue({ title: "Change session" });
    store.checkoutIssue(task.id, actor);
    stop();
    pair(task.identifier);
    pairHook(provider, { session });
    const next = "unidentified";
    assistStop(provider, installation, { session: next, cwd: root, continuing: false, subagent: false }, { maxBlocks: 5, maxRepeats: 2 });
    pairHook(provider, { session: next }, { store, actor, ref: task.identifier, remind: true });
    expect(taskSession(store, task.id)?.model).toBeNull();
  });

  it("preserves the pairing through a paused attempt", () => {
    const task = store.createIssue({ title: "Pause" });
    store.checkoutIssue(task.id, actor);
    stop();
    pair(task.identifier);
    store.recordAttemptEvent(task.id, "pause", actor, { reason: "operator" });
    expect(stop().action).toBe("allow");
    store.recordAttemptEvent(task.id, "resume", actor);
    expect(stop().action).toBe("block");
  });

  it("unpairs a session reported through more than one scope", () => {
    const task = store.createIssue({ title: "Multiple scopes" });
    store.checkoutIssue(task.id, actor);
    stop();
    const { code } = pair(task.identifier);
    const other = "b".repeat(32);
    rememberInstall(provider, other, "assist", "fixture2", {});
    assistStop(provider, other, { session, cwd: root, continuing: false, subagent: false }, { maxBlocks: 5, maxRepeats: 2 });
    expect(pairHook(provider, { code }).paired).toBe(false);
    expect(recentSessions(other)).toEqual([]);
    expect(stop().action).toBe("allow");
  });

  it.each([session, "home/private/path"])("discards an unsafe model at the hook boundary (%s)", (model) => {
    const task = store.createIssue({ title: "Protect session" });
    store.checkoutIssue(task.id, actor);
    assistStop(provider, installation, { session, cwd: root, continuing: false, subagent: false }, { maxBlocks: 5, maxRepeats: 2 }, model);
    pair(task.identifier);
    expect(taskSession(store, task.id)?.model).toBeNull();
    expect(JSON.stringify(store.getAttempt(store.hookTarget(task.id, actor).attemptId))).not.toContain(model);
  });

  it("declines an active session in a different registered workspace", () => {
    const dir = join(root, "second");
    mkdirSync(dir);
    const second = initWorkspace({ dir, slug: "second" }).store;
    try {
      const task = store.createIssue({ title: "Target" });
      store.checkoutIssue(task.id, actor);
      const first = second.createIssue({ title: "Other workspace" });
      second.checkoutIssue(first.id, "other", undefined, { attempt: { harness: provider.harness, harnessSession: session } });
      stop();
      expect(() => pair(task.identifier)).toThrow(/another active worker/);
      second.releaseIssue(first.id);
      expect(pair(task.identifier).attached).toBe(true);
    } finally {
      second.db.close();
    }
  });

  it("defers pairing when an indexed worker cannot be verified", () => {
    const dir = join(root, "offline");
    mkdirSync(dir);
    const second = initWorkspace({ dir, slug: "offline" }).store;
    try {
      const first = second.createIssue({ title: "Unavailable workspace" });
      second.checkoutIssue(first.id, "other", undefined, { attempt: { harness: provider.harness, harnessSession: session } });
    } finally {
      second.db.close();
    }
    const task = store.createIssue({ title: "Target" });
    store.checkoutIssue(task.id, actor);
    stop();
    renameSync(dir, dir + "-away");
    expect(() => pair(task.identifier)).toThrow(/another active worker/);
    expect(store.attemptSummary(task.id).current?.harness).toBeNull();
  });

  it("does not show a replacement worker on the old run", () => {
    const scope = store.createIssue({ title: "Scope", kind: "epic" }).identifier;
    const task = store.createIssue({ title: "First", parent: scope });
    const run = store.runs().start({ actor, scope });
    store.runs().continue({ run: run.id });
    store.releaseIssue(task.id);
    vi.setSystemTime(Date.now() + 2000);
    store.checkoutIssue(task.id, "other");
    stop();
    pairHook(provider, { session }, { store, actor: "other", ref: task.identifier, remind: true });
    expect(taskSession(store, task.id, run.id)).toBeUndefined();
  });

  it("connects a session that checked out to its ticket on the first stop, without a pairing and without blocking", () => {
    const task = store.createIssue({ title: "One turn" });
    store.checkoutIssue(task.id, actor, undefined, { attempt: { harness: provider.harness, harnessSession: session } });
    expect(taskSession(store, task.id)).toMatchObject({ state: "identified", provider: provider.label, code: expect.stringMatching(/^[a-f0-9]{8}$/), seen: null });
    // The worklog is missing: only a pairing made with --remind would ask for it.
    expect(stop()).toEqual({ action: "allow", why: "unbound", message: null });
    expect(taskSession(store, task.id)).toMatchObject({ state: "connected", model: "fixture-model", checkpoint: "missing", reminders: false, seen: expect.any(String) });
    expect(recentSessions(installation)).toEqual([expect.objectContaining({ connected: true, paired: false })]);
    // A turn far longer than the pairing window is still the same connected session.
    vi.setSystemTime(Date.now() + 26 * 3600_000);
    expect(taskSession(store, task.id)?.state).toBe("connected");
    store.recordAttemptEvent(task.id, "pause", actor, { reason: "operator" });
    expect(taskSession(store, task.id)?.state).toBe("paused");
    store.recordAttemptEvent(task.id, "resume", actor);
    store.releaseIssue(task.id);
    expect(taskSession(store, task.id)?.state).toBe("ended");
    stop();
    expect(recentSessions(installation)).toEqual([expect.objectContaining({ connected: false })]);
  });

  it("connects one session's tickets across workspaces, and only the open ones", () => {
    const dir = join(root, "second");
    mkdirSync(dir);
    const second = initWorkspace({ dir, slug: "second" }).store;
    try {
      const attempt = { harness: provider.harness, harnessSession: session };
      const here = store.createIssue({ title: "Here" });
      const there = second.createIssue({ title: "There" });
      const other = second.createIssue({ title: "Another session" });
      store.checkoutIssue(here.id, actor, undefined, { attempt });
      second.checkoutIssue(there.id, "other", undefined, { attempt });
      second.checkoutIssue(other.id, "third", undefined, { attempt: { ...attempt, harnessSession: "someone-else" } });
      stop();
      expect(taskSession(store, here.id)?.state).toBe("connected");
      expect(taskSession(second, there.id)?.state).toBe("connected");
      expect(taskSession(second, other.id)?.state).toBe("identified");
    } finally {
      second.db.close();
    }
  });

  it("keeps a pairing's reminders a choice on a connected session, and unpair returns to the plain connection", () => {
    const task = store.createIssue({ title: "Override" });
    store.checkoutIssue(task.id, actor, undefined, { attempt: { harness: provider.harness, harnessSession: session } });
    stop();
    pair(task.identifier);
    expect(taskSession(store, task.id)?.reminders).toBe(true);
    expect(stop().action).toBe("block");
    pairHook(provider, { session });
    expect(stop().action).toBe("allow");
    expect(taskSession(store, task.id)).toMatchObject({ state: "connected", reminders: false });
  });

  it("says when nobody reported a session, and when the installed hook only observes", () => {
    const human = store.createIssue({ title: "By hand" });
    store.checkoutIssue(human.id, actor);
    expect(taskSession(store, human.id)).toMatchObject({ state: "unreported", provider: null, code: null });

    const path = provider.settingsPath("project", root, process.env)!;
    const id = "c".repeat(32);
    const entry = provider.entry(`staple run hook ${provider.command} --observe ${id}`);
    rememberInstall(provider, id, "observe", path, entry);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify(provider.eventPath.reduceRight<unknown>((inner, key) => ({ [key]: inner }), [entry])));
    const task = store.createIssue({ title: "Observed" });
    store.checkoutIssue(task.id, actor, undefined, { attempt: { harness: provider.harness, harnessSession: session } });
    expect(taskSession(store, task.id)).toMatchObject({ state: "observe_only", provider: provider.label });
  });

  it("refuses stale observations, expires live pairings and ignores late events", () => {
    const ref = store.createIssue({ title: "Work" }).identifier;
    store.checkoutIssue(ref, actor);
    stop();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect(() => pair(ref)).toThrow(/verified session/);
    stop();
    pair(ref);
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    expect(recentSessions(installation)).toEqual([]);
    expect(stop().action).toBe("allow");
    expect(store.getIssue(ref).checkoutAgent).toBe(actor);
  });

  it("honours a human pause and stop without advancing the run", () => {
    const scope = store.createIssue({ title: "Scope", kind: "epic" }).identifier;
    const task = store.createIssue({ title: "First", parent: scope });
    const next = store.createIssue({ title: "Next", parent: scope });
    const runs = store.runs();
    const run = runs.start({ actor, scope });
    runs.continue({ run: run.id });
    stop();
    pair(task.identifier);
    runs.setState(run.id, "paused", "person");
    expect(taskSession(store, task.id, run.id)?.state).toBe("paused");
    expect(stop().action).toBe("allow");
    runs.setState(run.id, "active", "person");
    expect(stop().action).toBe("block");
    runs.stop(run.id, "person");
    expect(stop().action).toBe("allow");
    expect(store.getIssue(next.id).checkoutAgent).toBeNull();
    expect(runs.get(run.id).tickets).toHaveLength(1);
  });
});
