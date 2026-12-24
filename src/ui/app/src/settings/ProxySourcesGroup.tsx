/**
 * CLIPROXYAPI HUBS: the hubs whose pooled subscriptions staple reads plan limits from, and
 * the controls that add one, test it, refresh it, edit it, turn it off and remove it.
 *
 * `ProxySourcesPanel` is a pure function of the manager's state and handlers
 * (`proxy-sources.ts`), so a test renders it to a string. `ProxySourcesGroup` owns the
 * controller and reads `/api/budget/proxies` once mounted.
 *
 * The management key is a password field that is never filled from the server: a saved hub
 * shows only that a key is saved, and an edit that leaves the field empty keeps it.
 */
import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { AlertTriangle, CircleCheck, FlaskConical, Loader2, Pencil, Plus, Power, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { deleteProxySource, getProxySources, refreshProxySources, saveProxySource, testProxySource } from "@/lib/api";
import type { ProxyAccountState, ProxyAccountStatus, ProxySourceStatus } from "@/lib/telemetry-types";
import { cn } from "@/lib/utils";
import { DestructiveConfirm } from "./form/primitives";
import { Details, PageGroup, ROW_BUTTON, Row, Rows, StateChip, Switch, TAP } from "./page/blocks";
import {
  accountText,
  checkedText,
  createProxyController,
  hubChip,
  providerPills,
  type ProxyApi,
  type ProxyBusyKind,
  type ProxyEditor,
  type ProxyFeedback,
  type ProxyHandlers,
  type ProxyManagerState,
} from "./proxy-sources";

/** A field's height is the desk's at every width; its text is 16px on a phone so focusing never zooms. */
const FIELD = "h-8 min-h-0 text-base md:text-body";
const FIELD_TAP = cn(TAP, "pointer-coarse:before:-inset-y-2 block [&>input]:relative [&>input]:z-[1]");

function Spinner({ on }: { on: boolean }) {
  return on ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null;
}

function Feedback({ feedback }: { feedback: ProxyFeedback }) {
  const Icon = feedback.tone === "ok" ? CircleCheck : AlertTriangle;
  return (
    <div role={feedback.tone === "danger" ? "alert" : "status"} data-proxy-feedback={feedback.tone} className="text-label">
      <p className={cn("flex items-start gap-1.5", feedback.tone === "ok" ? "text-[var(--plain-ok-fg)]" : "text-[var(--plain-risk-fg)]")}>
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{feedback.text}</span>
      </p>
      {feedback.detail ? <p className="pl-5 font-mono text-[11px] wrap-anywhere text-text-tertiary">{feedback.detail}</p> : null}
    </div>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-[12px] font-medium">
        {label}
      </label>
      <label className={FIELD_TAP}>{children}</label>
      {hint ? (
        <p id={`${id}-hint`} className="text-[11px] leading-snug text-text-tertiary">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Add a hub, or edit one. Nothing is saved until Save; Test connection stores nothing. */
function HubForm({ editor, busy, on }: { editor: ProxyEditor; busy: ProxyBusyKind | null; on: ProxyHandlers }) {
  const prefix = useId();
  const { draft } = editor;
  const editing = editor.id !== null;
  const locked = busy !== null;
  return (
    <form
      data-proxy-form={editing ? "edit" : "add"}
      className="space-y-3 rounded-md bg-surface-sunken px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        void on.onSave();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${prefix}-label`} label="Label" hint="What to call this hub, e.g. NAS">
          <Input
            id={`${prefix}-label`}
            value={draft.label}
            placeholder="NAS"
            maxLength={40}
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={`${prefix}-label-hint`}
            onChange={(event) => on.onDraft({ ...draft, label: event.target.value })}
            className={FIELD}
            data-proxy-field="label"
          />
        </Field>
        <Field id={`${prefix}-url`} label="URL" hint="The hub's address, e.g. http://100.64.0.10:8317">
          <Input
            id={`${prefix}-url`}
            type="url"
            inputMode="url"
            value={draft.url}
            placeholder="http://100.64.0.10:8317"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={`${prefix}-url-hint`}
            onChange={(event) => on.onDraft({ ...draft, url: event.target.value })}
            className={cn(FIELD, "font-mono")}
            data-proxy-field="url"
          />
        </Field>
      </div>
      <Field
        id={`${prefix}-key`}
        label="Management key"
        hint={editing ? "Stored on this computer only, never shown again. A new address needs the key again." : "The hub's remote-management key. Stored on this computer only, and never shown again."}
      >
        <Input
          id={`${prefix}-key`}
          type="password"
          value={draft.managementKey}
          placeholder={editing ? "Leave empty to keep saved key" : "Management key"}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={`${prefix}-key-hint`}
          onChange={(event) => on.onDraft({ ...draft, managementKey: event.target.value })}
          className={cn(FIELD, "font-mono")}
          data-proxy-field="managementKey"
        />
      </Field>
      <div className="flex min-h-8 items-center gap-2.5">
        <Switch id={`${prefix}-enabled`} checked={draft.enabled} onCheckedChange={(enabled) => on.onDraft({ ...draft, enabled })} disabled={locked} data-proxy-field="enabled" aria-labelledby={`${prefix}-enabled-label`} />
        <span id={`${prefix}-enabled-label`} className="text-body">
          Enabled
        </span>
        <span className="text-label text-text-tertiary">{draft.enabled ? "Asked on every refresh and collect." : "Saved, but not asked."}</span>
      </div>
      {editor.feedback ? <Feedback feedback={editor.feedback} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" className={ROW_BUTTON} disabled={locked} onClick={() => void on.onTestDraft()} data-action="proxy-test-draft">
          {busy === "test" ? <Spinner on /> : <FlaskConical aria-hidden className="size-3.5" />}
          Test connection
        </Button>
        <Button type="submit" size="sm" className={ROW_BUTTON} disabled={locked} data-action="proxy-save">
          <Spinner on={busy === "save"} />
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={locked} onClick={on.onCancel} data-action="proxy-cancel">
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Pill({ children, warn = false, ...rest }: { children: ReactNode; warn?: boolean } & Record<`data-${string}`, string | undefined>) {
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center rounded-full border bg-surface-sunken px-2 text-label whitespace-nowrap", warn ? "text-[var(--plain-tight-fg)]" : "text-text-secondary")} {...rest}>
      {children}
    </span>
  );
}

/** How a pooled account's last check went, as the dot before its name. */
const ACCOUNT_DOT: Record<ProxyAccountState, string> = {
  ok: "bg-[var(--plain-ok-fg)]",
  error: "bg-[var(--plain-tight-fg)]",
  idle: "bg-text-tertiary",
  unsupported: "bg-text-tertiary",
  pending: "bg-text-tertiary",
};

/** An account's name under its hub's row: the hub is already said there, so "NAS · Claude #1" is "Claude #1". */
function accountName(account: ProxyAccountStatus, source: ProxySourceStatus): string {
  if (account.name) return account.name;
  const prefix = `${source.label} · `;
  return account.label.startsWith(prefix) ? account.label.slice(prefix.length) : account.label;
}

/** The sign-in this one repeats (one subscription signed in twice on the hub), by name; null when it is its own. */
function sameAs(account: ProxyAccountStatus, source: ProxySourceStatus): string | null {
  const first = account.duplicateOf ? source.accounts.find((entry) => entry.accountRef === account.duplicateOf) : undefined;
  return first === undefined ? null : accountName(first, source);
}

function HubRow({ source, state, on, now }: { source: ProxySourceStatus; state: ProxyManagerState; on: ProxyHandlers; now: number }) {
  const chip = hubChip(source);
  const busy = state.busy?.id === source.id ? state.busy.kind : null;
  // One action at a time across the group.
  const locked = state.busy !== null;
  const editing = state.editor?.id === source.id ? state.editor : null;
  const removing = state.removing === source.id;
  const feedback = state.feedback[source.id];
  const pills = providerPills(source.accounts);
  return (
    <Row
      data-proxy={source.id}
      data-proxy-state={chip.tone}
      title={source.label}
      secondary={
        <>
          {/* Under the label, never beside it: a long address must not truncate the hub's name. */}
          <span className="font-mono text-[11px] wrap-anywhere" data-proxy-url title={source.url}>
            {source.url}
          </span>
          {" · "}
          <span data-proxy-key={source.hasKey ? "saved" : "missing"}>{source.hasKey ? "Key saved" : "No key saved"}</span>
          {" · "}
          <span data-proxy-checked title={source.lastCheckedAt === null ? undefined : new Date(source.lastCheckedAt).toLocaleString()}>
            {checkedText(source, now)}
          </span>
        </>
      }
      trailing={<StateChip tone={chip.tone}>{chip.label}</StateChip>}
      below={
        <div className="space-y-2">
          {pills.length > 0 ? (
            <ul aria-label={`Subscriptions pooled in ${source.label}`} className="m-0 flex list-none flex-wrap gap-1.5 p-0" data-proxy-pills>
              {pills.map((pill) => (
                <li key={pill.provider}>
                  <Pill warn={pill.failed > 0} data-proxy-pill={pill.provider}>
                    {pill.name} · {pill.count}
                    {pill.supported ? null : <span className="text-text-tertiary">&nbsp;(not read)</span>}
                  </Pill>
                </li>
              ))}
            </ul>
          ) : null}
          {source.lastError !== null ? (
            <p data-proxy-error className="flex items-start gap-1.5 text-label text-[var(--plain-risk-fg)]">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 wrap-anywhere">{source.lastError}</span>
            </p>
          ) : null}
          {editing ? (
            <HubForm editor={editing} busy={busy} on={on} />
          ) : removing ? (
            <DestructiveConfirm
              message={`Remove ${source.label}? Its saved key is deleted. Readings already saved are kept; new ones stop.`}
              confirmLabel="Remove hub"
              disabled={locked}
              onConfirm={() => void on.onRemoveConfirm()}
              onCancel={on.onRemoveCancel}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-1.5" data-proxy-actions>
              <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={locked || !source.hasKey} aria-label={`Test the ${source.label} hub`} onClick={() => void on.onTest(source.id)} data-action="proxy-test">
                {busy === "test" ? <Spinner on /> : <FlaskConical aria-hidden className="size-3.5" />}
                <span className="max-sm:sr-only">Test</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className={ROW_BUTTON}
                disabled={locked || !source.enabled || !source.hasKey}
                aria-label={`Refresh the ${source.label} hub`}
                onClick={() => void on.onRefresh(source.id)}
                data-action="proxy-refresh"
              >
                <RefreshCw aria-hidden className={cn("size-3.5", busy === "refresh" && "animate-spin")} />
                <span className="max-sm:sr-only">Refresh</span>
              </Button>
              <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={locked} aria-label={`Edit the ${source.label} hub`} onClick={() => on.onOpen(source.id)} data-action="proxy-edit">
                <Pencil aria-hidden className="size-3.5" />
                <span className="max-sm:sr-only">Edit</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className={ROW_BUTTON}
                disabled={locked}
                aria-label={`${source.enabled ? "Disable" : "Enable"} the ${source.label} hub`}
                onClick={() => void on.onToggle(source.id)}
                data-action={source.enabled ? "proxy-disable" : "proxy-enable"}
              >
                {busy === "toggle" ? <Spinner on /> : <Power aria-hidden className="size-3.5" />}
                <span className="max-sm:sr-only">{source.enabled ? "Disable" : "Enable"}</span>
              </Button>
              <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={locked} aria-label={`Remove the ${source.label} hub`} onClick={() => on.onRemoveAsk(source.id)} data-action="proxy-remove">
                {busy === "remove" ? <Spinner on /> : <Trash2 aria-hidden className="size-3.5" />}
                <span className="max-sm:sr-only">Remove</span>
              </Button>
            </div>
          )}
          {feedback ? <Feedback feedback={feedback} /> : null}
          {source.accounts.length > 0 ? (
            <Details summary={`Subscriptions (${source.accounts.length})`}>
              <ul className="m-0 list-none space-y-1 p-0" data-proxy-accounts>
                {source.accounts.map((account) => (
                  <li key={account.accountRef} data-proxy-account={account.accountRef} data-proxy-account-state={account.status} className="flex flex-wrap items-baseline gap-x-2 text-label">
                    <span className="text-text-secondary">
                      <span aria-hidden className={cn("mr-1.5 inline-block size-1.5 rounded-full align-middle", ACCOUNT_DOT[account.status])} />
                      {accountName(account, source)}
                    </span>
                    <span className={cn("min-w-0 wrap-anywhere", account.status === "error" ? "text-[var(--plain-tight-fg)]" : "text-text-tertiary")}>{accountText(account)}</span>
                    {sameAs(account, source) !== null ? (
                      <span className="text-text-tertiary" data-proxy-account-duplicate>
                        · same subscription as {sameAs(account, source)}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Details>
          ) : null}
        </div>
      }
    />
  );
}

export function ProxySourcesPanel({ state, on, now = Date.now() }: { state: ProxyManagerState; on: ProxyHandlers; now?: number }) {
  const adding = state.editor !== null && state.editor.id === null ? state.editor : null;
  const count = state.sources.length;
  return (
    <PageGroup
      title="CLIProxyAPI hubs"
      hint={count === 0 ? "Read every subscription pooled in a hub" : count === 1 ? "1 hub" : `${count} hubs`}
      className="scroll-mt-3"
      data-testid="telemetry-proxies"
    >
      <p className="mb-2 max-w-readable px-0.5 text-label text-text-secondary">
        A CLIProxyAPI hub pools Claude, Codex, Antigravity and Gemini subscriptions behind one address. With its management key, staple asks the hub for each one's limits. No folder on this computer
        needs linking, and the key never leaves this computer except to that hub.
      </p>
      <Rows>
        {state.sources.map((source) => (
          <HubRow key={source.id} source={source} state={state} on={on} now={now} />
        ))}
        {adding ? (
          <li className="px-3 py-2.5">
            <HubForm editor={adding} busy={state.busy?.id === null ? state.busy.kind : null} on={on} />
          </li>
        ) : (
          <li>
            <button
              type="button"
              disabled={state.busy !== null || state.editor !== null}
              onClick={() => on.onOpen(null)}
              data-action="proxy-add"
              className="flex h-9 min-h-0 w-full items-center gap-2.5 px-3 text-left text-body text-text-secondary hover:bg-surface-hover hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-60"
            >
              <Plus aria-hidden className="size-4 shrink-0 text-text-tertiary" />
              <span className="shrink-0">Add CLIProxyAPI hub</span>
              {count === 0 ? <span className="min-w-0 truncate text-label text-text-tertiary">No hub yet</span> : null}
            </button>
          </li>
        )}
      </Rows>
    </PageGroup>
  );
}

/** The page's API: `lib/api.ts`, nothing else. */
export const PAGE_PROXY_API: ProxyApi = { list: getProxySources, save: saveProxySource, remove: deleteProxySource, test: testProxySource, refresh: refreshProxySources };

export function ProxySourcesGroup() {
  const [controller] = useState(() => createProxyController(PAGE_PROXY_API));
  const state = useSyncExternalStore(controller.subscribe, controller.get, controller.get);
  useEffect(() => {
    void controller.reload();
  }, [controller]);
  return <ProxySourcesPanel state={state} on={controller.handlers} />;
}
