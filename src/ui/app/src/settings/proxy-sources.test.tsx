/**
 * The CLIProxyAPI hubs group: the words a hub row is said in, and add, test, refresh, edit,
 * enable/disable and remove driven through the real controller against a scripted API (no
 * server, no DOM). The server's side of the same routes is `test/cliproxy-usage.test.ts`.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { ProxyAccountStatus, ProxyRun, ProxySourceStatus } from "@/lib/telemetry-types";
import { ProxySourcesPanel } from "./ProxySourcesGroup";
import { createProxyController, hubChip, providerPills, refreshText, testText, type ProxyApi, type ProxyController } from "./proxy-sources";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const KEY = "MGMT-SECRET-key";

const account = (patch: Partial<ProxyAccountStatus> & Pick<ProxyAccountStatus, "accountRef" | "label" | "provider">): ProxyAccountStatus => ({
  status: "ok",
  limitsCount: 2,
  idle: [],
  error: null,
  errorCode: null,
  unavailable: false,
  lastAttemptAt: "2026-12-23T11:56:00.000Z",
  lastSuccessAt: "2026-12-23T11:56:00.000Z",
  retryAt: null,
  ...patch,
});

const ACCOUNTS: ProxyAccountStatus[] = [
  account({ accountRef: "cliproxy-nas-claude-11111111", label: "NAS · Claude #1", provider: "claude" }),
  account({ accountRef: "cliproxy-nas-claude-22222222", label: "NAS · Claude #2", provider: "claude" }),
  account({ accountRef: "cliproxy-nas-codex-33333333", label: "NAS · Codex #1", provider: "codex", status: "error", error: "Codex turned down the hub's sign-in for NAS · Codex #1. Sign that account in again on the hub.", errorCode: "rejected", limitsCount: 0 }),
  account({ accountRef: "cliproxy-nas-antigravity-44444444", label: "NAS · Team Ultra", provider: "antigravity", status: "idle", limitsCount: 1, idle: ["antigravity.gemini-flash"] }),
  account({ accountRef: "cliproxy-nas-qwen-55555555", label: "NAS · qwen #1", provider: "qwen", status: "unsupported", limitsCount: 0, lastAttemptAt: null, lastSuccessAt: null }),
];

const hub = (patch: Partial<ProxySourceStatus> = {}): ProxySourceStatus => ({
  id: "cliproxy-nas",
  kind: "cliproxy",
  label: "NAS",
  url: "http://100.64.0.10:8317",
  enabled: true,
  hasKey: true,
  lastCheckedAt: "2026-12-23T11:56:00.000Z",
  lastSuccessAt: "2026-12-23T11:56:00.000Z",
  lastError: null,
  lastErrorCode: null,
  accounts: ACCOUNTS,
  ...patch,
});

const run = (source: ProxySourceStatus, patch: Partial<ProxyRun["outcomes"][number]> = {}): ProxyRun => ({
  at: "2026-12-23T12:00:00.000Z",
  enabled: true,
  skippedReason: null,
  outcomes: [{ id: source.id, label: source.label, outcome: "polled", accounts: 4, accountsFailed: 1, readingsAdded: 5, message: null, ...patch }],
  sources: [source],
  refreshedCount: 1,
  readingsAdded: 5,
});

function scripted(patch: Partial<ProxyApi> = {}, sources: ProxySourceStatus[] = [hub()]): ProxyApi {
  return {
    list: vi.fn(async () => ({ sources })),
    save: vi.fn(async (input) => hub({ id: input.id ?? "cliproxy-lab", label: input.label ?? "NAS", url: input.url ?? "http://100.64.0.10:8317", enabled: input.enabled ?? true, lastCheckedAt: null, lastSuccessAt: null, accounts: [] })),
    remove: vi.fn(async () => ({ removed: true, sources: [] })),
    test: vi.fn(async () => ({ ok: true, error: null, errorCode: null, providers: [{ provider: "claude", name: "Claude", count: 2, supported: true }, { provider: "codex", name: "Codex", count: 1, supported: true }], accounts: [] })),
    refresh: vi.fn(async (id) => run(hub({ id: id ?? "cliproxy-nas", lastCheckedAt: "2026-12-23T12:00:00.000Z" }))),
    ...patch,
  };
}

async function loaded(api: ProxyApi = scripted()): Promise<ProxyController> {
  const controller = createProxyController(api);
  await controller.reload();
  return controller;
}

const html = (controller: ProxyController): string => renderToStaticMarkup(<ProxySourcesPanel state={controller.get()} on={controller.handlers} now={NOW} />);
const text = (markup: string): string => markup.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const rowOf = (markup: string, id: string): string => markup.slice(markup.indexOf(`data-proxy="${id}"`)).split(/<li[^>]*data-proxy="/)[0]!;

describe("how a hub reads", () => {
  it("says its state in a chip: connected with its subscriptions, disabled, error, no key, not checked", () => {
    expect(hubChip(hub({ accounts: ACCOUNTS.filter((entry) => entry.status !== "error") }))).toEqual({ label: "Connected · 3 subs", tone: "ok" });
    // One subscription could not be read: still connected, and the chip says to look.
    expect(hubChip(hub())).toEqual({ label: "Connected · 4 subs", tone: "warn" });
    expect(hubChip(hub({ accounts: [ACCOUNTS[0]!] }))).toEqual({ label: "Connected · 1 sub", tone: "ok" });
    expect(hubChip(hub({ enabled: false, lastError: "x" }))).toEqual({ label: "Disabled", tone: "neutral" });
    expect(hubChip(hub({ lastError: "The NAS hub turned down the management key." }))).toEqual({ label: "Error", tone: "danger" });
    expect(hubChip(hub({ hasKey: false }))).toEqual({ label: "No key", tone: "warn" });
    expect(hubChip(hub({ lastCheckedAt: null, accounts: [] }))).toEqual({ label: "Not checked yet", tone: "neutral" });
  });

  it("counts the pooled subscriptions by provider, in the server's order", () => {
    expect(providerPills(ACCOUNTS).map((pill) => [pill.name, pill.count, pill.failed, pill.supported])).toEqual([
      ["Claude", 2, 0, true],
      ["Codex", 1, 1, true],
      ["Antigravity", 1, 0, true],
      ["qwen", 1, 0, false],
    ]);
  });

  it("counts a subscription signed in twice on the hub once, in the chip and the pills", () => {
    const twice = { ...ACCOUNTS[0]!, accountRef: `${ACCOUNTS[0]!.accountRef}-again`, duplicateOf: ACCOUNTS[0]!.accountRef };
    const ok = ACCOUNTS.filter((entry) => entry.status !== "error");
    expect(hubChip(hub({ accounts: [...ok, twice] }))).toEqual({ label: "Connected · 3 subs", tone: "ok" });
    expect(providerPills([...ACCOUNTS, twice]).find((pill) => pill.provider === ACCOUNTS[0]!.provider)!.count).toBe(providerPills(ACCOUNTS).find((pill) => pill.provider === ACCOUNTS[0]!.provider)!.count);
  });

  it("lists a hub with its address, key state, chip, last check, pills and every action", async () => {
    const markup = html(await loaded());
    const row = rowOf(markup, "cliproxy-nas");
    const shown = text(row);
    expect(text(markup)).toContain("CLIProxyAPI hubs 1 hub");
    expect(shown).toContain("NAS http://100.64.0.10:8317");
    expect(shown).toContain("Key saved · checked 4 min ago");
    expect(shown).toContain("Connected · 4 subs");
    expect(row).toContain('data-proxy-key="saved"');
    for (const pill of ["Claude · 2", "Codex · 1", "Antigravity · 1", "qwen · 1 (not read)"]) expect(shown).toContain(pill);
    for (const action of ["proxy-test", "proxy-refresh", "proxy-edit", "proxy-disable", "proxy-remove"]) expect(row).toContain(`data-action="${action}"`);
    // Each subscription's own state, behind a disclosure.
    expect(shown).toContain("Subscriptions (5)");
    // Named without the hub, which the row already says; never by its ref.
    expect(shown).toContain("Claude #1 2 limits");
    expect(shown).not.toContain("NAS · Claude #1");
    expect(shown).toContain("Codex #1 Codex turned down the hub's sign-in");
    expect(shown).toContain("Team Ultra nothing used since the last reset");
    expect(shown).not.toContain("cliproxy-nas-claude-11111111");
    expect(row).toContain('data-proxy-account-state="unsupported"');
    expect(markup).toContain('data-action="proxy-add"');
  });

  it("says a hub's own error on its row, and a disabled or keyless hub cannot be refreshed", async () => {
    const failing = hub({ lastError: "The NAS hub turned down the management key, or doesn't allow remote management.", lastErrorCode: "rejected" });
    const off = hub({ id: "cliproxy-lab", label: "Lab", enabled: false, hasKey: false, accounts: [], lastCheckedAt: null });
    const markup = html(await loaded(scripted({}, [failing, off])));
    expect(rowOf(markup, "cliproxy-nas")).toContain("data-proxy-error");
    expect(text(rowOf(markup, "cliproxy-nas"))).toContain("turned down the management key");
    const lab = rowOf(markup, "cliproxy-lab");
    expect(text(lab)).toContain("No key saved · not checked yet");
    expect(text(lab)).toContain("Disabled");
    expect(lab).toMatch(/<button[^>]*disabled=""[^>]*data-action="proxy-refresh"/);
    expect(lab).toMatch(/<button[^>]*disabled=""[^>]*data-action="proxy-test"/);
    expect(lab).toContain('data-action="proxy-enable"');
  });

  it("with no hub, is one row that adds one", async () => {
    const markup = html(await loaded(scripted({}, [])));
    expect(text(markup)).toContain("Add CLIProxyAPI hub No hub yet");
    expect(markup).not.toContain("data-proxy=");
  });

  it("words a test and a refresh in one sentence", () => {
    expect(testText({ ok: true, error: null, errorCode: null, providers: [{ provider: "claude", name: "Claude", count: 2, supported: true }], accounts: [] })).toBe("Connected. Found Claude · 2.");
    expect(testText({ ok: true, error: null, errorCode: null, providers: [], accounts: [] })).toBe("Connected. The hub pools no sign-ins yet.");
    expect(testText({ ok: false, error: "We couldn't reach the NAS hub.", errorCode: "network", providers: [], accounts: [] })).toBe("We couldn't reach the NAS hub.");
    expect(refreshText(run(hub()), "cliproxy-nas")).toEqual({ tone: "ok", text: "Checked 4 subs; 5 new readings. 1 could not be read." });
    expect(refreshText(run(hub(), { outcome: "failed", message: "The NAS hub didn't answer within 15 seconds." }), "cliproxy-nas")).toEqual({ tone: "danger", text: "The NAS hub didn't answer within 15 seconds." });
    expect(refreshText(run(hub(), { outcome: "fresh" }), "cliproxy-nas").text).toContain("less than a minute ago");
  });
});

describe("adding a hub", () => {
  it("opens an inline form with a password field for the key, and tests what is typed before saving", async () => {
    const api = scripted({}, []);
    const controller = await loaded(api);
    controller.handlers.onOpen(null);
    let markup = html(controller);
    expect(markup).toContain('data-proxy-form="add"');
    expect(markup).toMatch(/<input[^>]*type="password"[^>]*placeholder="Management key"/);
    expect(markup).toMatch(/<input[^>]*type="url"[^>]*placeholder="http:\/\/100\.64\.0\.10:8317"/);
    expect(markup).toContain('data-switch-state="on"');
    for (const action of ["proxy-test-draft", "proxy-save", "proxy-cancel"]) expect(markup).toContain(`data-action="${action}"`);
    // A field's text is 16px on a phone, so focusing it never zooms the page.
    expect(markup).toMatch(/<input[^>]*class="[^"]*text-base[^"]*md:text-body/);

    controller.handlers.onDraft({ label: "NAS", url: "http://100.64.0.10:8317", managementKey: KEY, enabled: true });
    await controller.handlers.onTestDraft();
    expect(api.test).toHaveBeenCalledWith({ label: "NAS", url: "http://100.64.0.10:8317", managementKey: KEY });
    markup = html(controller);
    expect(markup).toContain('data-proxy-feedback="ok"');
    expect(text(markup)).toContain("Connected. Found Claude · 2, Codex · 1.");
    // Still typed: Save comes next and needs it.
    expect(controller.get().editor?.draft.managementKey).toBe(KEY);
  });

  it("saves it, drops the key from the page, and asks the new hub at once", async () => {
    const api = scripted({}, []);
    const controller = await loaded(api);
    controller.handlers.onOpen(null);
    controller.handlers.onDraft({ label: "Lab", url: "http://10.0.0.5:8317", managementKey: KEY, enabled: true });
    await controller.handlers.onSave();
    expect(api.save).toHaveBeenCalledWith({ label: "Lab", url: "http://10.0.0.5:8317", enabled: true, managementKey: KEY });
    expect(api.refresh).toHaveBeenCalledWith("cliproxy-lab");
    const state = controller.get();
    expect(state.editor).toBeNull();
    expect(state.sources.map((source) => source.id)).toEqual(["cliproxy-lab"]);
    expect(JSON.stringify(state)).not.toContain(KEY);
    expect(html(controller)).not.toContain(KEY);
    expect(text(html(controller))).toContain("Checked 4 subs; 5 new readings. 1 could not be read.");
  });

  it("a hub saved disabled is not asked", async () => {
    const api = scripted({}, []);
    const controller = await loaded(api);
    controller.handlers.onOpen(null);
    controller.handlers.onDraft({ label: "Lab", url: "http://10.0.0.5:8317", managementKey: KEY, enabled: false });
    await controller.handlers.onSave();
    expect(api.refresh).not.toHaveBeenCalled();
    expect(text(html(controller))).toContain("Saved.");
  });

  it("keeps the form and says why when the server refuses", async () => {
    const api = scripted({ save: vi.fn(async () => Promise.reject(new ApiError(409, { message: "The address must be the hub's http or https URL.", code: "validation", detail: { reason: "invalid_url", field: "url" } }))) }, []);
    const controller = await loaded(api);
    controller.handlers.onOpen(null);
    controller.handlers.onDraft({ label: "Lab", url: "ftp://nope", managementKey: KEY, enabled: true });
    await controller.handlers.onSave();
    const markup = html(controller);
    expect(markup).toContain('data-proxy-form="add"');
    expect(markup).toContain('data-proxy-feedback="danger"');
    expect(text(markup)).toContain("The address must be the hub's http or https URL.");
    expect(controller.get().sources).toEqual([]);
    expect(api.refresh).not.toHaveBeenCalled();
  });
});

describe("a saved hub's actions", () => {
  it("Edit opens the form with the address and never the key; saving with the key empty keeps the saved one", async () => {
    const api = scripted();
    const controller = await loaded(api);
    controller.handlers.onOpen("cliproxy-nas");
    const markup = html(controller);
    expect(markup).toContain('data-proxy-form="edit"');
    expect(markup).toMatch(/<input[^>]*type="password"[^>]*placeholder="Leave empty to keep saved key"[^>]*value=""/);
    expect(markup).toContain('value="http://100.64.0.10:8317"');
    controller.handlers.onDraft({ ...controller.get().editor!.draft, label: "Home NAS" });
    await controller.handlers.onSave();
    expect(api.save).toHaveBeenCalledWith({ id: "cliproxy-nas", label: "Home NAS", url: "http://100.64.0.10:8317", enabled: true });
    expect(controller.get().sources[0]!.label).toBe("NAS");
  });

  it("an edit tests with the saved key unless a new one is typed", async () => {
    const api = scripted();
    const controller = await loaded(api);
    controller.handlers.onOpen("cliproxy-nas");
    await controller.handlers.onTestDraft();
    expect(api.test).toHaveBeenLastCalledWith({ id: "cliproxy-nas", label: "NAS", url: "http://100.64.0.10:8317" });
    controller.handlers.onDraft({ ...controller.get().editor!.draft, managementKey: KEY });
    await controller.handlers.onTestDraft();
    expect(api.test).toHaveBeenLastCalledWith({ id: "cliproxy-nas", label: "NAS", url: "http://100.64.0.10:8317", managementKey: KEY });
  });

  it("Test says what the hub pools; a failed test says why on the row", async () => {
    const api = scripted();
    const controller = await loaded(api);
    await controller.handlers.onTest("cliproxy-nas");
    expect(api.test).toHaveBeenCalledWith({ id: "cliproxy-nas" });
    expect(text(rowOf(html(controller), "cliproxy-nas"))).toContain("Connected. Found Claude · 2, Codex · 1.");

    const failing = await loaded(scripted({ test: vi.fn(async () => ({ ok: false, error: "The NAS hub turned down the management key.", errorCode: "rejected" as const, providers: [], accounts: [] })) }));
    await failing.handlers.onTest("cliproxy-nas");
    const row = rowOf(html(failing), "cliproxy-nas");
    expect(row).toContain('data-proxy-feedback="danger"');
    expect(text(row)).toContain("The NAS hub turned down the management key.");
  });

  it("Refresh asks that hub and shows its new state", async () => {
    const api = scripted();
    const controller = await loaded(api);
    await controller.handlers.onRefresh("cliproxy-nas");
    expect(api.refresh).toHaveBeenCalledWith("cliproxy-nas");
    expect(controller.get().sources[0]!.lastCheckedAt).toBe("2026-12-23T12:00:00.000Z");
    const shown = text(rowOf(html(controller), "cliproxy-nas"));
    expect(shown).not.toContain("checked 4 min ago");
    expect(shown).toContain("checked 1 min ago");
    expect(shown).toContain("Checked 4 subs; 5 new readings. 1 could not be read.");
  });

  it("Disable and Enable save only the switch, never a key", async () => {
    const api = scripted();
    const controller = await loaded(api);
    await controller.handlers.onToggle("cliproxy-nas");
    expect(api.save).toHaveBeenCalledWith({ id: "cliproxy-nas", enabled: false });
    expect(controller.get().sources[0]!.enabled).toBe(false);
    const row = rowOf(html(controller), "cliproxy-nas");
    expect(text(row)).toContain("Disabled");
    expect(text(row)).toContain("Turned off. Readings already saved are kept.");
    expect(row).toContain('data-action="proxy-enable"');
  });

  it("Remove asks first, in the row, and removes only on the yes", async () => {
    const api = scripted();
    const controller = await loaded(api);
    controller.handlers.onRemoveAsk("cliproxy-nas");
    const asking = rowOf(html(controller), "cliproxy-nas");
    expect(asking).toContain("data-destructive-confirm");
    expect(text(asking)).toContain("Remove NAS? Its saved key is deleted. Readings already saved are kept; new ones stop.");
    expect(api.remove).not.toHaveBeenCalled();
    controller.handlers.onRemoveCancel();
    expect(html(controller)).not.toContain("data-destructive-confirm");

    controller.handlers.onRemoveAsk("cliproxy-nas");
    await controller.handlers.onRemoveConfirm();
    expect(api.remove).toHaveBeenCalledWith("cliproxy-nas");
    expect(controller.get().sources).toEqual([]);
    expect(html(controller)).not.toContain('data-proxy="cliproxy-nas"');
  });

  it("does one thing at a time", async () => {
    let release!: () => void;
    const api = scripted({ refresh: vi.fn(() => new Promise<ProxyRun>((resolve) => (release = () => resolve(run(hub()))))) });
    const controller = await loaded(api);
    const pending = controller.handlers.onRefresh("cliproxy-nas");
    await controller.handlers.onTest("cliproxy-nas");
    await controller.handlers.onToggle("cliproxy-nas");
    controller.handlers.onOpen(null);
    expect(api.test).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
    expect(controller.get().editor).toBeNull();
    expect(html(controller)).toMatch(/<button[^>]*disabled=""[^>]*data-action="proxy-add"/);
    release();
    await pending;
    expect(controller.get().busy).toBeNull();
  });
});
