import { useCallback, useMemo, useRef, useState } from "react";
import { action, approveGate, recallGate, planWrite, requestGate, requestGateChanges, restoreVoided, unscaffold, voidRecord } from "@/lib/api";
import { isStaleClaim } from "@/lib/claim";
import { isActiveGate } from "@/lib/derived-queued";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { configuredStatusOrder, statusCategory, statusLabel } from "@/lib/settings";
import { ISSUE_STATUSES, type IssueDetail } from "@/lib/types";
import { readPersonName, rememberPersonName } from "./parts/person";
import { createActionController, type Names } from "./action-controller";
import { statusChoices, type ActionContext, type UnreachableBlocker, type WriteCall } from "./plain-actions";

// ─────────────────────────────────────────────────────────────── context

/**
 * The working name (who is on it; may be an agent) lives at `staple:actor`. The person's own
 * name goes through parts/person.ts, which shares it with the My tasks filter.
 */
const WORKER_KEY = "staple:actor";

function readName(which: keyof Names): string | null {
  if (which === "person") return readPersonName();
  try {
    return window.localStorage.getItem(WORKER_KEY) || null;
  } catch {
    return null;
  }
}

function saveName(which: keyof Names, name: string): void {
  if (which === "person") return rememberPersonName(name);
  try {
    window.localStorage.setItem(WORKER_KEY, name);
  } catch {
    /* private mode: the name lasts for this page load */
  }
}

/** A cross-workspace blocker, with the fields the detail payload may add to it. */
type CrossBlockerRow = IssueDetail["crossBlockers"][number] & { missing?: "workspace" | "task" | null };

/**
 * Blockers this computer cannot see. The server says which kind when it knows (`missing`);
 * without it, a workspace this page lists means the task is missing there, and one it does
 * not list means the workspace is not on this computer.
 */
export function unreachableBlockers(detail: Pick<IssueDetail, "crossBlockers">, workspaces: readonly string[]): UnreachableBlocker[] {
  return (detail.crossBlockers as CrossBlockerRow[])
    .filter((b) => b.unresolvable || b.missing)
    .map((b) => ({
      identifier: b.identifier,
      workspace: b.workspace,
      missing: b.missing ?? (workspaces.includes(b.workspace) ? "task" : "workspace"),
    }));
}

/** Blockers that are not finished, here and in other workspaces (unreachable ones included). */
export function openBlockerCount(detail: Pick<IssueDetail, "blockedBy" | "crossBlockers">): number {
  const open = (status: string | null) => !status || !["done", "cancelled"].includes(statusCategory(status));
  // A foreign status belongs to its producer's vocabulary. Only the resolver can classify it.
  return detail.blockedBy.filter((ref) => open(ref.status)).length + detail.crossBlockers.filter((b) => b.unresolvable || !b.resolved).length;
}

/**
 * The sources a ticket is behind, by name (I-STA-9 §4.6): its Behind notice cards, and any Uses
 * row whose pill says behind. A source that moved never reopens a ticket.
 */
export function behindSources(detail: Pick<IssueDetail, "coordination" | "uses">): string[] {
  const names = [
    ...(detail.coordination?.notices ?? []).flatMap((notice) => (notice.kind === "behind" || notice.kind === "behind_in_progress") && notice.source ? [notice.source.name] : []),
    ...(detail.uses ?? []).filter((use) => use.state === "behind").map((use) => use.source),
  ];
  return [...new Set(names)];
}

/** What the page knows beyond the detail payload: the strict queue's head and the workspaces. */
export interface ContextExtras {
  queueAhead?: { identifier: string; title: string } | null;
  workspaces?: readonly string[];
}

/** The facts the action decisions read, from the detail payload and this browser's names. */
export function actionContextOf(detail: IssueDetail, names: Names, extras: ContextExtras = {}): ActionContext {
  return {
    ws: detail.workspace,
    issue: detail.issue,
    claim: detail.claim ?? null,
    gate: detail.gate ?? null,
    queuedBy: detail.queuedBy ?? null,
    parked: isActiveGate(detail.gate),
    stale: isStaleClaim(detail.claim),
    childCount: detail.children.length,
    openBlockers: openBlockerCount(detail),
    contractHold: detail.contractHolds?.[0]?.reason,
    behindSource: behindSources(detail),
    unreachable: unreachableBlockers(detail, extras.workspaces ?? []),
    queueAhead: extras.queueAhead ?? null,
    worker: names.worker,
    person: names.person,
    order: statusChoices(configuredStatusOrder(), ISSUE_STATUSES, detail.issue.status),
    categoryOf: statusCategory,
    labelOf: statusLabel,
  };
}

// ──────────────────────────────────────────────────────────── controller

/** What the panel shows after a write that did not go through. */
export type Feedback = { kind: "refused"; refusal: Refusal } | { kind: "notice"; message: string };

/**
 * The page's side of `createActionController`: the real API functions, `window.prompt`, the
 * two remembered names, one busy latch and one feedback slot for every write on the panel.
 * `run` resolves to whether the write went through. Field editors report their refusals
 * here too (`report`), so a refusal has one look and one place.
 */
export function useIssueActions(refresh: () => void | Promise<void>, extras: ContextExtras = {}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [closingBehind, setClosingBehind] = useState<WriteCall | null>(null);
  const [names, setNames] = useState<Names>(() =>
    typeof window === "undefined" ? { worker: null, person: null } : { worker: readName("worker"), person: readName("person") },
  );
  const namesRef = useRef(names);
  namesRef.current = names;

  const controller = useMemo(
    () =>
      createActionController({
        // The gate helpers accept the actor in their body; passed as a value, the name rides
        // along without widening their declared shapes in lib/.
        post: { action, requestGate, approveGate, recallGate, requestGateChanges, planWrite },
        ask: (prompt, prefill) => window.prompt(prompt, prefill),
        names: () => namesRef.current,
        remember: (which, name) => {
          saveName(which, name);
          setNames((current) => ({ ...current, [which]: name }));
        },
      }),
    [],
  );

  const run = useCallback(
    async (call: WriteCall): Promise<boolean> => {
      if (inFlight.current) return false;
      if (call.route === "action" && call.confirmBehind?.length && call.payload.type === "status" && !call.payload.behindReason) {
        setClosingBehind(call);
        return false;
      }
      inFlight.current = true;
      setBusy(true);
      setFeedback(null);
      try {
        const outcome = await controller.run(call);
        if (outcome.kind === "sent") {
          await refresh();
          return true;
        }
        // The server knew of a source this page did not (a repository read since): ask the same question.
        const behind = outcome.kind === "refused" && call.route === "action" && call.payload.type === "status" && !call.payload.behindReason
          ? behindRefusal(outcome.error) : null;
        if (behind && call.route === "action") {
          setClosingBehind({ ...call, confirmBehind: behind });
          return false;
        }
        setFeedback(outcome.kind === "cancelled" ? { kind: "notice", message: outcome.message } : { kind: "refused", refusal: describeRefusal(outcome.error) });
        return false;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [controller, refresh],
  );

  /**
   * A void, its restore or an undone scaffold, on the same latch as every other write. A refusal of
   * what a dialog asked is answered to that dialog, which is still open; what could not be done as
   * asked is the panel's one notice.
   */
  const [dialog, setDialog] = useState<"void" | "unscaffold" | null>(null);
  const send = useCallback(
    async (write: (actor: { actor?: string }) => Promise<string[]>): Promise<Refusal | null> => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setBusy(true);
      setFeedback(null);
      try {
        const said = await write(namesRef.current.person ? { actor: namesRef.current.person } : {});
        setDialog(null);
        await refresh();
        if (said.length > 0) setFeedback({ kind: "notice", message: `${said.join(". ")}.` });
        return null;
      } catch (error) {
        return describeRefusal(error);
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [refresh],
  );
  const applyVoid = useCallback(
    (body: { ws: string; ref: string; reason: string; expect: string }) => send(async (actor) => (await voidRecord({ ...body, ...actor })).warnings),
    [send],
  );
  const applyUnscaffold = useCallback(
    (body: { ws: string; ref: string; reason: string; expect: string }) => send(async (actor) => (await unscaffold({ ...body, ...actor })).warnings),
    [send],
  );
  const restore = useCallback(
    async (body: { ws: string; ref: string }) => {
      const refusal = await send(async (actor) => (await restoreVoided({ ...body, ...actor })).notes);
      if (refusal) setFeedback({ kind: "refused", refusal });
    },
    [send],
  );

  const report = useCallback((refusal: Refusal | null) => setFeedback(refusal ? { kind: "refused", refusal } : null), []);

  return {
    busy, pending: busy, feedback, names, extras, run, report, dismiss: () => setFeedback(null),
    closingBehind, cancelClosingBehind: () => setClosingBehind(null),
    voiding: dialog === "void", askVoid: () => setDialog("void"), applyVoid, restore,
    undoingScaffold: dialog === "unscaffold", askUnscaffold: () => setDialog("unscaffold"), applyUnscaffold,
    closeDialog: () => setDialog(null),
  };
}

/** The store's refusal to close a ticket behind its source without a reason: the sources it names. */
export function behindRefusal(error: unknown): string[] | null {
  const message = describeRefusal(error).message;
  const match = /^Behind (.+)\. Supply a reason to mark done/.exec(message);
  return match ? match[1]!.split(", ") : null;
}

/** The context for a detail, as the controller's names and extras see it. */
export function contextOf(detail: IssueDetail, controller: Pick<IssueActionsController, "names" | "extras">): ActionContext {
  return actionContextOf(detail, controller.names, controller.extras);
}

export type IssueActionsController = ReturnType<typeof useIssueActions>;
