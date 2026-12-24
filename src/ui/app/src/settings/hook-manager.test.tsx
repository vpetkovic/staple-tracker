/**
 * The agent hook manager: the words a row is said in, and the plan → confirm → apply flow,
 * driven through the real controller against a scripted API (no server, no DOM).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { HookHealth, HookPlanResponse, ManagedHookRow } from "@/lib/telemetry-types";
import { HookManagerPanel } from "./HookHealthGroup";
import { createHookController, hookChip, installMode, toManagedRow, type HookApi, type HookController } from "./hook-manager";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");

function row(patch: Partial<ManagedHookRow> & Pick<ManagedHookRow, "provider" | "label">): ManagedHookRow {
  return {
    scope: "user",
    event: "Stop",
    detected: true,
    settingsPath: `/home/me/.${patch.provider}/settings.json`,
    configured: true,
    managed: true,
    state: "ready",
    mode: "observe",
    availableModes: ["observe", "autopilot"],
    pairing: false,
    sessionCount: 0,
    lastDelivery: null,
    lastError: null,
    probe: null,
    requirements: [],
    next: "Installed and verified locally. Waiting for the first live turn.",
    ...patch,
  };
}

const CLAUDE = row({ provider: "claude", label: "Claude Code", state: "active", mode: "assist", pairing: true, availableModes: ["observe", "assist", "autopilot"], lastDelivery: "2026-12-23T11:48:00.000Z", probe: { ok: true, at: "2026-12-23T11:57:00.000Z" }, sessionCount: 2 });
const CODEX = row({
  provider: "codex",
  label: "Codex CLI",
  state: "needs_trust",
  mode: "assist",
  pairing: true,
  availableModes: ["observe", "assist", "autopilot"],
  requirements: [{ id: "codex_trust", text: "Open Codex → /hooks and trust the Staple hook", satisfied: false }],
  next: "Installed and verified locally. Waiting for provider trust and first live turn.",
});
const GEMINI = row({ provider: "gemini", label: "Gemini CLI", state: "manual", mode: "manual", managed: false, next: "Manually configured Staple hook. Adopt it to manage modes and verify from Staple." });
const QWEN = row({ provider: "qwen", label: "Qwen Code", detected: false, configured: false, managed: false, state: "absent", mode: null, next: "Install a managed observe hook for Qwen Code." });
const CURSOR = row({ provider: "cursor", label: "Cursor", detected: false, configured: false, managed: false, state: "absent", mode: null });

const PLAN: HookPlanResponse = {
  plan: {
    provider: "codex",
    label: "Codex CLI",
    host: "workstation",
    action: "mode",
    mode: "observe",
    path: "/home/me/.codex/hooks.json",
    backupPath: "/home/me/.staple/backups/hooks/<timestamp>-codex-user-hooks.json",
    before: { hooks: { Stop: [{ command: "staple run hook codex --assist" }] } },
    after: { hooks: { Stop: [{ command: "staple run hook codex --observe" }] } },
    summary: "Switch Codex CLI hook from assist to observe in /home/me/.codex/hooks.json on workstation.",
    warnings: ["Existing Assist session pairings for this installation will be cleared."],
  },
  consent: { id: "ticket-1", digest: "abc", expiresAt: "2026-12-23T12:05:00.000Z" },
};

function scripted(patch: Partial<HookApi> = {}): HookApi {
  return {
    list: vi.fn(async () => ({ host: "workstation", hooks: [CLAUDE, CODEX, GEMINI, QWEN, CURSOR] })),
    plan: vi.fn(async () => PLAN),
    apply: vi.fn(async () => ({ applied: "mode" as const, backup: "/b", probe: { ok: true, at: "2026-12-23T12:00:01.000Z" }, row: { ...CODEX, mode: "observe" as const, state: "ready" as const, requirements: [] } })),
    verify: vi.fn(async () => ({ probe: { ok: true, at: "2026-12-23T12:00:02.000Z" }, row: CLAUDE })),
    ...patch,
  };
}

const html = (controller: HookController): string => renderToStaticMarkup(<HookManagerPanel state={controller.get()} on={controller.handlers} now={NOW} />);
const text = (markup: string): string => markup.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ");
/** One hook row's markup, by provider. */
const rowOf = (markup: string, provider: string): string => markup.slice(markup.indexOf(`data-hook="${provider}"`)).split(/<li[^>]*data-hook="/)[0]!;
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

async function loaded(api: HookApi = scripted()): Promise<HookController> {
  const controller = createHookController(api);
  await controller.reload();
  return controller;
}

describe("how a hook row reads", () => {
  it("says each state in honest words, with no Unverified or Stale", async () => {
    expect(hookChip("active")).toEqual({ label: "Active", tone: "ok" });
    expect(hookChip("ready")).toEqual({ label: "Ready", tone: "ok" });
    expect(hookChip("bound")).toEqual({ label: "Paired", tone: "ok" });
    expect(hookChip("needs_trust")).toEqual({ label: "Needs trust", tone: "warn" });
    expect(hookChip("ambiguous")).toEqual({ label: "Choose session", tone: "warn" });
    expect(hookChip("failing")).toEqual({ label: "Failing", tone: "danger" });
    expect(hookChip("changed")).toEqual({ label: "Changed outside Staple", tone: "warn" });
    expect(hookChip("invalid")).toEqual({ label: "Invalid settings", tone: "danger" });
    expect(hookChip("manual")).toEqual({ label: "Manual", tone: "neutral" });
    expect(hookChip("absent")).toEqual({ label: "Not installed", tone: "neutral" });
    const shown = text(html(await loaded()));
    expect(shown).not.toMatch(/Unverified|Stale/);
    expect(shown).toContain("User settings on workstation");
  });

  it("lists the agents on this machine first and folds the rest behind a count", async () => {
    const markup = html(await loaded());
    const [top, rest] = markup.split("Other supported agents (2)") as [string, string];
    expect(rest).toBeDefined();
    for (const label of ["Claude Code", "Codex CLI", "Gemini CLI"]) expect(text(top)).toContain(label);
    expect(text(top)).not.toContain("Qwen Code");
    expect(text(rest)).toContain("Qwen Code");
    // Still installable from inside the disclosure.
    expect(rowOf(markup, "qwen")).toContain('data-action="hook-install"');
  });

  it("says the delivery and the local test, and a hook with no turn yet is waiting, not wrong", async () => {
    const markup = html(await loaded());
    expect(text(rowOf(markup, "claude"))).toContain("Stop · Last turn 12 min ago · Verified 3 min ago");
    expect(text(rowOf(markup, "codex"))).toContain("Stop · Waiting for first turn");
    expect(text(rowOf(markup, "qwen"))).toContain("No delivery yet");
  });

  it("says a requirement once", async () => {
    const codex = rowOf(html(await loaded()), "codex");
    expect(count(text(codex), "Open Codex → /hooks and trust the Staple hook")).toBe(1);
    expect(count(text(codex), "/hooks")).toBe(1);
    expect(codex).toContain('data-hook-requirement="codex_trust"');
  });

  it("offers the controls a row can use", async () => {
    const markup = html(await loaded());
    const modes = (provider: string) => [...rowOf(markup, provider).matchAll(/data-hook-mode="([a-z]+)"/g)].map((match) => match[1]);
    expect(modes("claude")).toEqual(["off", "observe", "assist", "autopilot"]);
    expect(rowOf(markup, "claude")).toMatch(/aria-checked="true"[^>]*data-hook-mode="assist"/);
    expect(rowOf(markup, "claude")).toContain('data-action="hook-test"');
    // No Assist for an agent that cannot pair; a manual hook is adopted, not switched.
    expect(modes("gemini")).toEqual([]);
    expect(rowOf(markup, "gemini")).toContain('data-action="hook-adopt"');
    expect(rowOf(markup, "gemini")).toContain('data-action="hook-test"');
    expect(rowOf(markup, "qwen")).not.toContain('data-action="hook-test"');
    const observeOnly = createHookController(scripted(), [row({ provider: "opencode", label: "OpenCode" })]);
    expect([...html(observeOnly).matchAll(/data-hook-mode="([a-z]+)"/g)].map((match) => match[1])).toEqual(["off", "observe", "autopilot"]);
    // The pairing command sits behind the disclosure, for an Assist hook only.
    expect(text(rowOf(markup, "claude"))).toContain("staple run hook pair <ticket> --provider claude --code <code>");
    expect(text(rowOf(markup, "gemini"))).not.toContain("staple run hook pair");
  });
});

describe("rows from the collection status, before /api/hooks answers", () => {
  const legacy = (patch: Partial<HookHealth>): HookHealth => ({ provider: "codex", label: "Codex CLI", event: "Stop", mode: null, state: "absent", pairing: true, sessionCount: 0, lastDelivery: null, lastError: null, next: "next", ...patch });

  it("brings the old states to the manager's", () => {
    expect(toManagedRow(legacy({})).state).toBe("absent");
    expect(toManagedRow(legacy({ state: "unverified", mode: "observe" }))).toMatchObject({ state: "ready", configured: true, managed: true });
    expect(toManagedRow(legacy({ state: "stale", mode: "assist" })).state).toBe("active");
    expect(toManagedRow(legacy({ state: "observed", mode: "observe" })).state).toBe("active");
    expect(toManagedRow(legacy({ state: "error", mode: "observe" })).state).toBe("failing");
    expect(toManagedRow(legacy({})).availableModes).toEqual(["observe", "assist", "autopilot"]);
    expect(toManagedRow(legacy({ pairing: false })).availableModes).toEqual(["observe", "autopilot"]);
    expect(toManagedRow(CLAUDE)).toBe(CLAUDE);
  });

  it("shows them until the live read lands, and keeps them when it fails", async () => {
    const down = createHookController(scripted({ list: async () => Promise.reject(new Error("down")) }), [legacy({})]);
    expect(text(html(down))).toContain("User settings on this computer");
    await down.reload();
    expect(down.get().rows.map((entry) => entry.provider)).toEqual(["codex"]);
    const up = createHookController(scripted(), [legacy({})]);
    await up.reload();
    expect(up.get().rows).toHaveLength(5);
    // A later status re-read does not put the old rows back.
    up.seed([legacy({})]);
    expect(up.get().rows).toHaveLength(5);
  });

  it("draws nothing when there is no row at all", () => {
    expect(html(createHookController(scripted()))).toBe("");
  });
});

describe("changing a hook", () => {
  it("plans on the press, shows what would be written, and writes only on Confirm", async () => {
    const api = scripted();
    const page = await loaded(api);
    await page.handlers.onChange("codex", "mode", "observe");
    expect(api.plan).toHaveBeenCalledWith({ provider: "codex", action: "mode", mode: "observe" });
    expect(api.apply).not.toHaveBeenCalled();

    const markup = html(page);
    const strip = rowOf(markup, "codex");
    expect(strip).toContain('data-hook-plan="mode"');
    expect(text(strip)).toContain("Switch Codex CLI hook from assist to observe in /home/me/.codex/hooks.json on workstation.");
    expect(text(strip)).toContain("Writes /home/me/.codex/hooks.json on workstation. The current file is backed up first.");
    expect(text(strip)).toContain("Existing Assist session pairings for this installation will be cleared.");
    expect(strip).toMatch(/data-diff="remove"[^>]*>− +&quot;command&quot;: &quot;staple run hook codex --assist&quot;/);
    expect(strip).toMatch(/data-diff="add"[^>]*>\+ +&quot;command&quot;: &quot;staple run hook codex --observe&quot;/);
    expect(strip).toContain('data-action="hook-confirm"');
    expect(strip).toContain('data-action="hook-cancel"');
    // Nothing else can be started while a change waits for its answer.
    expect(rowOf(markup, "claude")).toMatch(/<button[^>]*disabled=""[^>]*data-action="hook-test"/);

    await page.handlers.onConfirm();
    expect(api.apply).toHaveBeenCalledWith(PLAN.consent);
    expect(page.get().pending).toBeNull();
    expect(page.get().rows.find((entry) => entry.provider === "codex")).toMatchObject({ mode: "observe", state: "ready" });
    expect(page.get().feedback["codex"]).toEqual({ tone: "ok", text: "Mode changed." });
    expect(text(rowOf(html(page), "codex"))).toContain("Mode changed.");
  });

  it("Off plans a removal, Install the agent's default mode, and Cancel writes nothing", async () => {
    const api = scripted();
    const page = await loaded(api);
    // What `staple install` picks: Assist where a session can be paired, Observe elsewhere.
    expect(installMode(CODEX)).toBe("assist");
    expect(installMode(QWEN)).toBe("observe");
    await page.handlers.onChange("claude", "remove");
    expect(api.plan).toHaveBeenLastCalledWith({ provider: "claude", action: "remove" });
    page.handlers.onCancel();
    expect(page.get().pending).toBeNull();
    expect(api.apply).not.toHaveBeenCalled();
    expect(html(page)).not.toContain("data-hook-plan");
  });

  it("a new file has no backup to promise", async () => {
    const page = await loaded(scripted({ plan: async () => ({ ...PLAN, plan: { ...PLAN.plan, action: "install", backupPath: null, before: null, warnings: [] } }) }));
    await page.handlers.onChange("codex", "install", "assist");
    const strip = rowOf(html(page), "codex");
    expect(text(strip)).toContain("The file does not exist yet, so there is nothing to back up.");
    expect(strip).not.toContain("data-hook-plan-warnings");
  });

  it("says the server's reason when a plan or an apply is refused", async () => {
    const refused = new ApiError(400, { code: "validation", message: 'Gemini CLI does not support "assist" mode (use: observe, autopilot).' });
    const page = await loaded(scripted({ plan: async () => Promise.reject(refused) }));
    await page.handlers.onChange("gemini", "mode", "assist");
    expect(page.get().pending).toBeNull();
    expect(text(rowOf(html(page), "gemini"))).toContain('Gemini CLI does not support "assist" mode (use: observe, autopilot).');

    const stale = await loaded(scripted({ apply: async () => Promise.reject(new ApiError(409, { code: "conflict", message: "The settings file changed since the plan was made." })) }));
    await stale.handlers.onChange("codex", "mode", "observe");
    await stale.handlers.onConfirm();
    expect(stale.get().pending).toBeNull();
    expect(stale.get().feedback["codex"]).toEqual({ tone: "danger", text: "The settings file changed since the plan was made." });
  });
});

describe("testing a hook", () => {
  it("says the pass, and a failure in the probe's own words", async () => {
    const api = scripted();
    const page = await loaded(api);
    await page.handlers.onTest("claude");
    expect(api.verify).toHaveBeenCalledWith("claude");
    expect(rowOf(html(page), "claude")).toContain('data-hook-feedback="ok"');
    expect(text(rowOf(html(page), "claude"))).toContain("Test passed.");

    const failing = { ...CLAUDE, state: "failing" as const, probe: { ok: false, at: "2026-12-23T12:00:00.000Z", message: "staple was not found on PATH." }, next: "staple was not found on PATH." };
    const broken = await loaded(scripted({ verify: async () => ({ probe: failing.probe, row: failing }) }));
    await broken.handlers.onTest("claude");
    const shown = rowOf(html(broken), "claude");
    expect(shown).toContain('data-hook-feedback="danger"');
    expect(shown).toContain('data-hook-state="failing"');
    expect(text(shown)).toContain("Failing");
    expect(text(shown)).not.toContain("Verified");
    // The probe's sentence is the row's next step too: said once.
    expect(text(shown).split("staple was not found on PATH.")).toHaveLength(2);
  });
});
