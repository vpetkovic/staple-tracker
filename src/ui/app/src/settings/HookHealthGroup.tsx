/**
 * AGENT HOOKS: every supported agent's hook on this machine, and the controls that install it,
 * change its mode, remove it, adopt a hand-written one and test it.
 *
 * `HookManagerPanel` is a pure function of the manager's state and handlers (`hook-manager.ts`),
 * so a test renders it to a string. `HookHealthGroup` owns the controller: it starts from the
 * rows the collection status carried and reads `/api/hooks` once mounted.
 *
 * Agents found on this machine come first; the rest sit behind "Other supported agents" and can
 * still be installed from there. A change is planned on the press and written only on Confirm,
 * with the file, the machine and the exact before and after on screen.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { AlertTriangle, CircleCheck, FlaskConical, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { collapse, diffBodies, isSkip } from "@/detail/diff";
import { applyHookPlan, getHooks, planHookChange, verifyHook } from "@/lib/api";
import type { HookChangePlan, HookHealth, HookManagedMode, ManagedHookRow } from "@/lib/telemetry-types";
import { cn } from "@/lib/utils";
import {
  MODE_HELP,
  MODE_LABEL,
  createHookController,
  deliveryText,
  hookChip,
  installMode,
  needsAStep,
  probeText,
  splitRows,
  type HookApi,
  type HookFeedback,
  type HookHandlers,
  type HookManagerState,
} from "./hook-manager";
import { Details, Facts, PageGroup, ROW_BUTTON, Row, Rows, StateChip } from "./page/blocks";

const MODES: readonly HookManagedMode[] = ["observe", "assist", "autopilot"];

function Spinner({ on }: { on: boolean }) {
  return on ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null;
}

/** Off, then the modes this agent supports. Pressing one plans the change; nothing is written yet. */
function ModeSelector({ row, locked, on }: { row: ManagedHookRow; locked: boolean; on: HookHandlers }) {
  const choices: Array<{ id: "off" | HookManagedMode; label: string; help: string }> = [
    { id: "off", label: "Off", help: "Removes the hook Staple installed." },
    ...MODES.filter((mode) => row.availableModes.includes(mode)).map((mode) => ({ id: mode, label: MODE_LABEL[mode], help: MODE_HELP[mode] })),
  ];
  return (
    <div role="radiogroup" aria-label={`${row.label} hook mode`} className={SEGMENT_TRACK} data-hook-modes={row.provider}>
      {choices.map((choice) => {
        const current = choice.id === row.mode;
        return (
          <button
            key={choice.id}
            type="button"
            role="radio"
            aria-checked={current}
            title={choice.help}
            disabled={locked}
            data-action="hook-mode"
            data-hook-mode={choice.id}
            className={cn(SEGMENT, current ? SEGMENT_PRESSED : SEGMENT_IDLE, "disabled:pointer-events-none disabled:opacity-60")}
            onClick={() => {
              if (current) return;
              void (choice.id === "off" ? on.onChange(row.provider, "remove") : on.onChange(row.provider, "mode", choice.id));
            }}
          >
            {choice.label}
          </button>
        );
      })}
    </div>
  );
}

const pretty = (value: unknown): string => (value === null || value === undefined ? "" : JSON.stringify(value, null, 2));

/** The settings file before and after, as one unified diff with the unchanged runs folded. */
function FileChanges({ plan }: { plan: HookChangePlan }) {
  const diff = diffBodies(pretty(plan.before), pretty(plan.after));
  if (diff.identical) return <p className="text-label text-text-tertiary">The file's contents do not change.</p>;
  return (
    <pre data-hook-diff className="m-0 max-h-72 overflow-auto rounded-md border bg-background px-2 py-1.5 font-mono text-[11px] leading-relaxed">
      {collapse(diff.unified).map((line, index) =>
        isSkip(line) ? (
          <span key={index} className="block text-text-tertiary">
            {`  … ${line.count} unchanged ${line.count === 1 ? "line" : "lines"}`}
          </span>
        ) : (
          <span
            key={index}
            data-diff={line.kind}
            className={cn("block whitespace-pre-wrap wrap-anywhere", line.kind === "add" && "text-[var(--plain-ok-fg)]", line.kind === "remove" && "text-[var(--plain-risk-fg)]", line.kind === "same" && "text-text-tertiary")}
          >
            {`${line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "} ${line.text}`}
          </span>
        ),
      )}
    </pre>
  );
}

/** The change waiting for a yes: what it does, the file and machine it writes, and the exact edit. */
function ConsentStrip({ plan, applying, locked, on }: { plan: HookChangePlan; applying: boolean; locked: boolean; on: HookHandlers }) {
  return (
    <div role="group" aria-label={`Confirm the ${plan.label} hook change`} data-hook-plan={plan.action} className="space-y-2 rounded-md bg-surface-sunken px-3 py-2.5 text-label leading-relaxed text-text-secondary">
      <p className="max-w-readable text-body text-foreground" data-hook-plan-summary>
        {plan.summary}
      </p>
      <p data-hook-plan-target>
        Writes <code className="font-mono wrap-anywhere text-foreground">{plan.path}</code> on {plan.host}.{" "}
        {plan.backupPath !== null ? "The current file is backed up first." : "The file does not exist yet, so there is nothing to back up."}
      </p>
      {plan.warnings.length > 0 ? (
        <ul className="m-0 list-none space-y-1 p-0" data-hook-plan-warnings>
          {plan.warnings.map((warning, index) => (
            <li key={index} className="flex items-start gap-1.5 text-[var(--plain-tight-fg)]">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <Details summary="Show file changes">
        <div className="space-y-1.5">
          <FileChanges plan={plan} />
          {plan.backupPath !== null ? <p className="font-mono text-[11px] wrap-anywhere text-text-tertiary">Backup: {plan.backupPath}</p> : null}
        </div>
      </Details>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant={plan.action === "remove" ? "destructive" : "default"} className={ROW_BUTTON} disabled={locked} onClick={() => void on.onConfirm()} data-action="hook-confirm">
          <Spinner on={applying} />
          Confirm
        </Button>
        <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={locked} onClick={on.onCancel} data-action="hook-cancel">
          Cancel
        </Button>
      </div>
    </div>
  );
}

function Feedback({ feedback }: { feedback: HookFeedback }) {
  const Icon = feedback.tone === "ok" ? CircleCheck : AlertTriangle;
  return (
    <div role={feedback.tone === "danger" ? "alert" : "status"} data-hook-feedback={feedback.tone} className="text-label">
      <p className={cn("flex items-start gap-1.5", feedback.tone === "ok" ? "text-[var(--plain-ok-fg)]" : "text-[var(--plain-risk-fg)]")}>
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{feedback.text}</span>
      </p>
      {feedback.detail ? <p className="pl-5 font-mono text-[11px] wrap-anywhere text-text-tertiary">{feedback.detail}</p> : null}
    </div>
  );
}

/** What the command line does for this row, and how pairing works: for the reader who wants it. */
function SetupDetails({ row }: { row: ManagedHookRow }) {
  const met = row.requirements.filter((requirement) => requirement.satisfied);
  return (
    <Details summary={row.pairing ? "Setup and pairing" : "Setup and recovery"}>
      <div className="max-w-readable space-y-1.5 text-label leading-relaxed text-text-secondary wrap-anywhere">
        {needsAStep(row) ? null : <p>{row.next}</p>}
        {met.map((requirement) => (
          <p key={requirement.id} className="flex items-start gap-1.5">
            <CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-[var(--plain-ok-fg)]" />
            {requirement.text}
          </p>
        ))}
        {row.lastError ? (
          <p>
            Last error {new Date(row.lastError).toLocaleString()}
            {row.errorKind ? ` (${row.errorKind})` : ""}
          </p>
        ) : null}
        {row.state === "absent" ? (
          <p>
            From a terminal, preview with <code>staple run hook install {row.provider} --user --observe --print</code>; remove <code>--print</code> to install.
            {row.pairing ? (
              <>
                {" "}
                Use <code>--assist</code> instead of <code>--observe</code> to connect sessions to tickets.
              </>
            ) : null}
          </p>
        ) : null}
        {row.mode === "assist" ? (
          <p>
            {row.sessionCount} recent or connected. A session connects to the ticket it checked out. Pair another with <code>staple run hook pair &lt;ticket&gt; --provider {row.provider} --code &lt;code&gt;</code>; the codes are in{" "}
            <code>staple run hook status {row.provider}</code>. Add <code>--remind</code> for checkpoint prompts.
          </p>
        ) : row.pairing && row.managed ? (
          <p>Connecting a session to its ticket needs Assist mode.</p>
        ) : null}
        {row.managed ? (
          <p>
            From a terminal, preview removal with <code>staple run hook remove {row.provider} --user</code>.
          </p>
        ) : null}
        {row.settingsPath ? <Facts items={[{ label: "Settings file", value: row.settingsPath, mono: true }]} /> : null}
      </div>
    </Details>
  );
}

function HookRow({ row, state, on, now }: { row: ManagedHookRow; state: HookManagerState; on: HookHandlers; now: number }) {
  const chip = hookChip(row.state);
  const busy = state.busy?.provider === row.provider ? state.busy.kind : null;
  const plan = state.pending?.plan.provider === row.provider ? state.pending.plan : null;
  // One action at a time, and nothing new while a change waits for its answer.
  const locked = state.busy !== null || state.pending !== null;
  const feedback = state.feedback[row.provider];
  const verified = probeText(row, now);
  const unmet = row.requirements.filter((requirement) => !requirement.satisfied);
  return (
    <Row
      data-hook={row.provider}
      data-hook-state={row.state}
      title={row.label}
      secondary={
        <>
          {row.event} · <span data-hook-delivery>{deliveryText(row, now)}</span>
          {verified ? (
            <span data-hook-verified title={new Date(row.probe!.at).toLocaleString()}>
              {" "}
              · {verified}
            </span>
          ) : null}
        </>
      }
      trailing={
        <>
          <StateChip tone={chip.tone}>{chip.label}</StateChip>
          {row.state === "absent" ? (
            <Button type="button" size="sm" variant="outline" className={ROW_BUTTON} disabled={locked} aria-label={`Install the ${row.label} hook`} onClick={() => void on.onChange(row.provider, "install", installMode(row))} data-action="hook-install">
              <Spinner on={busy === "plan"} />
              Install
            </Button>
          ) : null}
        </>
      }
      below={
        <div className="space-y-2">
          {row.configured ? (
            <div className="flex flex-wrap items-center gap-2">
              {row.managed ? <ModeSelector row={row} locked={locked} on={on} /> : null}
              {row.state === "manual" ? (
                <Button type="button" size="sm" variant="outline" className={ROW_BUTTON} disabled={locked} aria-label={`Adopt the ${row.label} hook`} onClick={() => void on.onChange(row.provider, "adopt")} data-action="hook-adopt">
                  Adopt
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={locked} aria-label={`Test the ${row.label} hook`} onClick={() => void on.onTest(row.provider)} data-action="hook-test">
                {busy === "verify" ? <Spinner on /> : <FlaskConical aria-hidden className="size-3.5" />}
                Test
              </Button>
              <Spinner on={busy === "plan"} />
            </div>
          ) : null}
          {plan ? <ConsentStrip plan={plan} applying={busy === "apply"} locked={state.busy !== null} on={on} /> : null}
          {feedback ? <Feedback feedback={feedback} /> : null}
          {unmet.map((requirement) => (
            <p key={requirement.id} data-hook-requirement={requirement.id} className="flex items-start gap-1.5 text-label text-[var(--plain-tight-fg)]">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{requirement.text}</span>
            </p>
          ))}
          {needsAStep(row) && !feedback?.text.includes(row.next) ? (
            <p data-hook-next className="max-w-readable text-label text-text-secondary">
              {row.next}
            </p>
          ) : null}
          <SetupDetails row={row} />
        </div>
      }
    />
  );
}

export function HookManagerPanel({ state, on, now = Date.now() }: { state: HookManagerState; on: HookHandlers; now?: number }) {
  if (state.rows.length === 0) return null;
  const { detected, other } = splitRows(state.rows);
  const rows = (list: readonly ManagedHookRow[]) => (
    <Rows>
      {list.map((row) => (
        <HookRow key={row.provider} row={row} state={state} on={on} now={now} />
      ))}
    </Rows>
  );
  return (
    <PageGroup title="Agent hooks" hint={`User settings on ${state.host ?? "this computer"}`} className="scroll-mt-3" data-testid="telemetry-hooks">
      <p className="mb-2 max-w-readable px-0.5 text-label text-text-secondary">
        A hook tells Staple when an agent ends a turn. Every change shows the file it writes before anything is written. Check project settings with{" "}
        <code>staple run hook status --project</code>.
      </p>
      {detected.length > 0 ? rows(detected) : <p className="px-0.5 text-label text-text-tertiary">No supported agent was found on this computer.</p>}
      {other.length > 0 ? (
        <Details summary={`Other supported agents (${other.length})`} className="mt-2 px-0.5" defaultOpen={detected.length === 0}>
          {rows(other)}
        </Details>
      ) : null}
    </PageGroup>
  );
}

/** The page's API: `lib/api.ts`, nothing else. */
export const PAGE_HOOK_API: HookApi = { list: getHooks, plan: planHookChange, apply: applyHookPlan, verify: verifyHook };

export function HookHealthGroup({ hooks }: { hooks: ReadonlyArray<HookHealth | ManagedHookRow> }) {
  const [controller] = useState(() => createHookController(PAGE_HOOK_API, hooks));
  const state = useSyncExternalStore(controller.subscribe, controller.get, controller.get);
  // On mount, and again each time the section re-reads its status (Check again, any action).
  useEffect(() => {
    controller.seed(hooks);
    void controller.reload();
  }, [controller, hooks]);
  return <HookManagerPanel state={state} on={controller.handlers} />;
}
