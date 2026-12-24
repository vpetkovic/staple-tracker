/**
 * THE CLIPROXYAPI HUBS, WITHOUT REACT: the words a hub row is said in, and the state and
 * handlers behind `ProxySourcesGroup` (the same split as `hook-manager.ts`).
 *
 * A hub pools subscriptions (Claude, Codex, Antigravity, Gemini) behind one address. Rows come
 * from `GET /api/budget/proxies`; every write is one of the four `/api/budget/proxies/*` routes.
 *
 * The management key is typed into the form, sent once with Save or Test, and dropped from the
 * state as soon as the answer arrives. Nothing the server sends back ever holds it: a row only
 * knows `hasKey`.
 */
import { describeRefusal } from "@/lib/refusal";
import type { ProxyAccountStatus, ProxyRun, ProxySaveInput, ProxySourceStatus, ProxySourcesResponse, ProxyTestInput, ProxyTestResult } from "@/lib/telemetry-types";
import type { Tone } from "./page/blocks";
import { agoText } from "./telemetry-settings";

// ---------------------------------------------------------------- words

const PROVIDER_NAME: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", gemini: "Gemini" };

/** "Claude" for `claude`; a provider staple cannot read keeps the hub's own word. */
export const proxyProviderName = (provider: string): string => PROVIDER_NAME[provider] ?? provider;

/** A sign-in that is another's subscription signed in again (`duplicateOf`): its allowance is that one's, so it is not counted twice. */
const isDuplicate = (account: Pick<ProxyAccountStatus, "duplicateOf">): boolean => account.duplicateOf != null;

/** The subscriptions whose limits staple can read, each once: what "subs" counts. */
export const readableAccounts = (source: Pick<ProxySourceStatus, "accounts">): ProxyAccountStatus[] =>
  source.accounts.filter((account) => account.status !== "unsupported" && !isDuplicate(account));

const subsWord = (count: number): string => `${count} ${count === 1 ? "sub" : "subs"}`;

/** A hub's state in a few words: Disabled, Error, or Connected with how many subscriptions it pools. */
export function hubChip(source: ProxySourceStatus): { label: string; tone: Tone } {
  if (!source.enabled) return { label: "Disabled", tone: "neutral" };
  if (!source.hasKey) return { label: "No key", tone: "warn" };
  if (source.lastError !== null) return { label: "Error", tone: "danger" };
  if (source.lastCheckedAt === null) return { label: "Not checked yet", tone: "neutral" };
  const readable = readableAccounts(source);
  return { label: `Connected · ${subsWord(readable.length)}`, tone: readable.some((account) => account.status === "error") ? "warn" : "ok" };
}

export interface ProviderPill {
  provider: string;
  name: string;
  count: number;
  /** Accounts of this provider whose last check failed. */
  failed: number;
  supported: boolean;
}

/** The pooled subscriptions by provider, each once, in the server's order: "Claude · 2", "Codex · 1". */
export function providerPills(accounts: ReadonlyArray<Pick<ProxyAccountStatus, "provider" | "status" | "duplicateOf">>): ProviderPill[] {
  const pills = new Map<string, ProviderPill>();
  for (const account of accounts) {
    if (isDuplicate(account)) continue;
    const pill = pills.get(account.provider) ?? { provider: account.provider, name: proxyProviderName(account.provider), count: 0, failed: 0, supported: account.status !== "unsupported" };
    pill.count += 1;
    if (account.status === "error") pill.failed += 1;
    pills.set(account.provider, pill);
  }
  return [...pills.values()];
}

/** "checked 4 min ago", or that it has not been. */
export function checkedText(source: Pick<ProxySourceStatus, "lastCheckedAt">, now: number): string {
  if (source.lastCheckedAt === null) return "not checked yet";
  return `checked ${agoText(Math.max(0, Math.round((now - Date.parse(source.lastCheckedAt)) / 1000)))}`;
}

/** One pooled account's last check in a few words. */
export function accountText(account: ProxyAccountStatus): string {
  switch (account.status) {
    case "ok":
      return `${account.limitsCount} ${account.limitsCount === 1 ? "limit" : "limits"}${account.unavailable ? " · resting on the hub" : ""}`;
    case "idle":
      return "nothing used since the last reset";
    case "error":
      return account.error ?? "the last check failed";
    case "unsupported":
      return "limits not readable by staple";
    case "pending":
      return "not checked yet";
  }
}

/** What a connection test found, in one sentence. */
export function testText(result: ProxyTestResult): string {
  if (!result.ok) return result.error ?? "The hub could not be reached.";
  if (result.providers.length === 0) return "Connected. The hub pools no sign-ins yet.";
  return `Connected. Found ${result.providers.map((entry) => `${entry.name} · ${entry.count}`).join(", ")}.`;
}

/** What a refresh did for one hub, in one sentence. */
export function refreshText(run: ProxyRun, id: string): { tone: "ok" | "danger"; text: string } {
  const outcome = run.outcomes.find((entry) => entry.id === id);
  if (outcome === undefined) return { tone: "danger", text: "The hub is turned off, so it was not asked." };
  switch (outcome.outcome) {
    case "polled": {
      const read = outcome.accounts - outcome.accountsFailed;
      const failed = outcome.accountsFailed > 0 ? ` ${outcome.accountsFailed} could not be read.` : "";
      return { tone: outcome.accountsFailed > 0 && read === 0 ? "danger" : "ok", text: `Checked ${subsWord(outcome.accounts)}; ${outcome.readingsAdded} new ${outcome.readingsAdded === 1 ? "reading" : "readings"}.${failed}` };
    }
    case "failed":
      return { tone: "danger", text: outcome.message ?? "The hub could not be asked." };
    case "fresh":
      return { tone: "ok", text: "Checked less than a minute ago, so it was not asked again yet." };
    case "busy":
      return { tone: "ok", text: "Another check is running right now." };
  }
}

// ---------------------------------------------------------------- the controller

export interface ProxyApi {
  list(): Promise<ProxySourcesResponse>;
  save(input: ProxySaveInput): Promise<ProxySourceStatus>;
  remove(id: string): Promise<{ removed: boolean; sources: ProxySourceStatus[] }>;
  test(input: ProxyTestInput): Promise<ProxyTestResult>;
  refresh(id?: string): Promise<ProxyRun>;
}

export interface ProxyFeedback {
  tone: "ok" | "danger";
  text: string;
  /** The server's own sentence when `text` is not it. */
  detail?: string;
}

export interface ProxyDraft {
  label: string;
  url: string;
  /** Typed, sent once, never kept after the answer. */
  managementKey: string;
  enabled: boolean;
}

export interface ProxyEditor {
  /** The hub being edited; null for a new one. */
  id: string | null;
  draft: ProxyDraft;
  feedback: ProxyFeedback | null;
}

export type ProxyBusyKind = "save" | "test" | "refresh" | "toggle" | "remove";

export interface ProxyManagerState {
  /** False until `/api/budget/proxies` has answered once. */
  loaded: boolean;
  sources: readonly ProxySourceStatus[];
  /** `id` null: the form for a new hub. */
  busy: { id: string | null; kind: ProxyBusyKind } | null;
  editor: ProxyEditor | null;
  /** The hub whose removal is waiting for a yes. */
  removing: string | null;
  feedback: Readonly<Record<string, ProxyFeedback>>;
}

export interface ProxyHandlers {
  /** Open the form: for a new hub (`null`) or to edit one. */
  onOpen(id: string | null): void;
  onDraft(draft: ProxyDraft): void;
  onCancel(): void;
  onSave(): Promise<void>;
  /** Test what is typed in the form (an edit with no key typed tests with the saved one). */
  onTestDraft(): Promise<void>;
  onTest(id: string): Promise<void>;
  onRefresh(id: string): Promise<void>;
  onToggle(id: string): Promise<void>;
  onRemoveAsk(id: string): void;
  onRemoveCancel(): void;
  onRemoveConfirm(): Promise<void>;
}

export interface ProxyController {
  get(): ProxyManagerState;
  subscribe(listener: () => void): () => void;
  /** Reads `/api/budget/proxies`. A failed read keeps the rows already shown. */
  reload(): Promise<void>;
  handlers: ProxyHandlers;
}

const EMPTY_DRAFT: ProxyDraft = { label: "", url: "", managementKey: "", enabled: true };

function refusal(error: unknown): ProxyFeedback {
  const described = describeRefusal(error);
  return { tone: "danger", text: described.message, ...(described.serverMessage ? { detail: described.serverMessage } : {}) };
}

export function createProxyController(api: ProxyApi, initial: readonly ProxySourceStatus[] = []): ProxyController {
  let state: ProxyManagerState = { loaded: false, sources: initial, busy: null, editor: null, removing: null, feedback: {} };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ProxyManagerState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const withSource = (source: ProxySourceStatus): ProxySourceStatus[] =>
    state.sources.some((existing) => existing.id === source.id) ? state.sources.map((existing) => (existing.id === source.id ? source : existing)) : [...state.sources, source];
  const say = (id: string, feedback: ProxyFeedback | null): Record<string, ProxyFeedback> => {
    const { [id]: _previous, ...rest } = state.feedback;
    return feedback === null ? rest : { ...rest, [id]: feedback };
  };
  /** The form's key is dropped the moment a request that carried it has answered. */
  const editorWith = (feedback: ProxyFeedback | null, keepKey: boolean): ProxyEditor | null =>
    state.editor === null ? null : { ...state.editor, draft: keepKey ? state.editor.draft : { ...state.editor.draft, managementKey: "" }, feedback };

  async function refresh(id: string): Promise<void> {
    set({ busy: { id, kind: "refresh" }, feedback: say(id, null) });
    try {
      const run = await api.refresh(id);
      set({ busy: null, sources: run.sources, feedback: say(id, refreshText(run, id)) });
    } catch (error) {
      set({ busy: null, feedback: say(id, refusal(error)) });
    }
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async reload() {
      try {
        set({ loaded: true, sources: (await api.list()).sources });
      } catch {
        // The rows already shown stay; a press says why if the server still cannot be reached.
      }
    },
    handlers: {
      onOpen(id) {
        if (state.busy !== null) return;
        const source = id === null ? null : state.sources.find((entry) => entry.id === id);
        if (id !== null && source === undefined) return;
        set({ editor: { id, draft: source ? { label: source.label, url: source.url, managementKey: "", enabled: source.enabled } : EMPTY_DRAFT, feedback: null }, removing: null });
      },
      onDraft(draft) {
        if (state.editor !== null) set({ editor: { ...state.editor, draft } });
      },
      onCancel() {
        if (state.busy === null) set({ editor: null });
      },
      async onSave() {
        const editor = state.editor;
        if (editor === null || state.busy !== null) return;
        const { draft } = editor;
        set({ busy: { id: editor.id, kind: "save" }, editor: { ...editor, feedback: null } });
        let saved: ProxySourceStatus;
        try {
          saved = await api.save({
            ...(editor.id === null ? {} : { id: editor.id }),
            label: draft.label,
            url: draft.url,
            enabled: draft.enabled,
            ...(draft.managementKey.trim() === "" ? {} : { managementKey: draft.managementKey }),
          });
        } catch (error) {
          set({ busy: null, editor: editorWith(refusal(error), true) });
          return;
        }
        set({ busy: null, editor: null, sources: withSource(saved), feedback: say(saved.id, { tone: "ok", text: "Saved." }) });
        // A saved, enabled hub with a key is asked at once, so its subscriptions show without a second press.
        if (saved.enabled && saved.hasKey) await refresh(saved.id);
      },
      async onTestDraft() {
        const editor = state.editor;
        if (editor === null || state.busy !== null) return;
        const { draft } = editor;
        set({ busy: { id: editor.id, kind: "test" }, editor: { ...editor, feedback: null } });
        try {
          const result = await api.test({
            ...(editor.id === null ? {} : { id: editor.id }),
            label: draft.label,
            url: draft.url,
            ...(draft.managementKey.trim() === "" ? {} : { managementKey: draft.managementKey }),
          });
          // The key stays typed: Save comes next and needs it.
          set({ busy: null, editor: editorWith({ tone: result.ok ? "ok" : "danger", text: testText(result) }, true) });
        } catch (error) {
          set({ busy: null, editor: editorWith(refusal(error), true) });
        }
      },
      async onTest(id) {
        if (state.busy !== null) return;
        set({ busy: { id, kind: "test" }, feedback: say(id, null) });
        try {
          const result = await api.test({ id });
          set({ busy: null, feedback: say(id, { tone: result.ok ? "ok" : "danger", text: testText(result) }) });
        } catch (error) {
          set({ busy: null, feedback: say(id, refusal(error)) });
        }
      },
      async onRefresh(id) {
        if (state.busy !== null) return;
        await refresh(id);
      },
      async onToggle(id) {
        const source = state.sources.find((entry) => entry.id === id);
        if (source === undefined || state.busy !== null) return;
        set({ busy: { id, kind: "toggle" }, feedback: say(id, null) });
        try {
          const saved = await api.save({ id, enabled: !source.enabled });
          set({ busy: null, sources: withSource(saved), feedback: say(id, { tone: "ok", text: saved.enabled ? "Turned on." : "Turned off. Readings already saved are kept." }) });
        } catch (error) {
          set({ busy: null, feedback: say(id, refusal(error)) });
        }
      },
      onRemoveAsk(id) {
        if (state.busy === null) set({ removing: id, editor: null });
      },
      onRemoveCancel() {
        if (state.busy === null) set({ removing: null });
      },
      async onRemoveConfirm() {
        const id = state.removing;
        if (id === null || state.busy !== null) return;
        set({ busy: { id, kind: "remove" } });
        try {
          const answer = await api.remove(id);
          set({ busy: null, removing: null, sources: answer.sources, feedback: say(id, null) });
        } catch (error) {
          set({ busy: null, removing: null, feedback: say(id, refusal(error)) });
        }
      },
    },
  };
}
