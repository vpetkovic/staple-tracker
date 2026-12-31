/**
 * The lifecycle controls on an issue: the status pill (the one status control), the one
 * primary action, the ⋯ menu for everything else, the refusal, and the approval surface.
 *
 * NONE OF THESE DECIDE WHAT A WRITE IS. plain-actions.ts turns the detail into items
 * (label, reason it cannot run, and the `WriteCall`), mirroring the store's transition rules
 * so nothing offered is a guaranteed refusal; this file renders the items and hands the
 * chosen call to `execute`, which resolves the actor and sends `toRequest(call, actor)`.
 * Keeping the write in data is what lets the tests pin "the menu sends the status you chose",
 * "every write carries its workspace" and "Stop working sends a release" without a DOM.
 *
 * The pieces sit in different places per layout (header or phone dock), so
 * they share one controller from `useIssueActions`: one busy latch and one refusal.
 */
import { sessionUsageText, sessionWords } from "@/lib/agent-session";
import { labEnabled } from "@/lib/labs";
import { openRelate } from "@/lib/shell-events";
import { Bot, Check, ChevronDown, CircleAlert, Copy, Ellipsis, GitFork, GitMerge, Hand, Hourglass, Info, Loader2, LogOut, MessageSquare, Radio, RotateCcw, ShieldCheck, UserRoundCheck, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { autopilotSentence } from "@/components/autopilot/AutopilotBadge";
import { StatusIcon } from "@/components/task-list";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mergedWords } from "@/integrations/MergedPullRequestNotice";
import { useOptionalSession, type StapleSession } from "@/lib/session";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { isActiveGate } from "@/lib/derived-queued";
import { blockingDescriptor } from "@/lib/derived-blocked";
import { useAutopilotMark, type AutopilotMark } from "@/lib/runs";
import { isResolvedStatus, kindLabel, statusCategory, statusLabel } from "@/lib/settings";
import type { IssueDetail } from "@/lib/types";
import { idsOf } from "@/lib/write-ref";
import { GateReview, type GateOutcome } from "./GateReview";
import { OpenPlanAction, opensPlan } from "./MilestoneParts";
import { PlanOverflow, PlanPrimary } from "./PlanActions";
import { isIdeaDetail, planRecordOf } from "./plan-record";
import { noticesFor, type DetailNotice as SlotNotice } from "./notices";
import { DetailNotice, actorLabel } from "./parts";
import { cn } from "./parts/cn";
import { SourceCard } from "./SourceCard";
import { openActivityComment, openDetailTab } from "./tabs/open-tab";
import { gateHandlers, overflowEntries, primaryEntry, statusEntries } from "./action-controller";
import {
  ACTION_WORDS,
  MILESTONE_KIND,
  displacedDone,
  overflowItems,
  plainRefusal,
  primaryItem,
  statusItems,
  type ActionId,
  type WriteCall,
} from "./plain-actions";
import { UnscaffoldMenuItem } from "./UndoScaffold";
import { VoidMenuItem, VoidedNotice, voidOffered } from "./VoidRecord";
import { contextOf, type Feedback, type IssueActionsController } from "./use-issue-actions";

export {
  actionContextOf,
  behindRefusal,
  behindSources,
  contextOf,
  openBlockerCount,
  unreachableBlockers,
  useIssueActions,
  type ContextExtras,
  type Feedback,
  type IssueActionsController,
} from "./use-issue-actions";

/**
 * `Mark done while behind its source?` (I-STA-9 §4.6): a small confirmation with a required
 * reason, recorded with the status write as `behindReason`. The ticket is not reopened later by
 * the source moving; the reason is what the record keeps.
 */
export function CloseBehindDialog({ controller }: { controller: IssueActionsController }) {
  const call = controller.closingBehind;
  const [reason, setReason] = useState("");
  const id = useId();
  if (!call || call.route !== "action") return null;
  const sources = call.confirmBehind ?? [];
  const close = () => {
    setReason("");
    controller.cancelClosingBehind();
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !controller.busy) close(); }}>
      <DialogContent data-close-behind="" className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Mark done while behind its source?</DialogTitle>
          <DialogDescription>
            {sources.length === 1 ? `It is behind ${sources[0]}.` : `It is behind ${sources.join(", ")}.`} The reason is recorded with the change.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!reason.trim() || call.route !== "action" || call.payload.type !== "status") return;
            const sent: WriteCall = { ...call, confirmBehind: undefined, payload: { ...call.payload, behindReason: reason.trim() } };
            controller.cancelClosingBehind();
            setReason("");
            void controller.run(sent);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-reason`}>Reason</Label>
            <Textarea id={`${id}-reason`} autoFocus required value={reason} onChange={(event) => setReason(event.target.value)} className="text-base md:text-body" placeholder="Why it is done although its source moved" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>Cancel</Button>
            <Button type="submit" disabled={!reason.trim() || controller.busy} data-close-behind-confirm="">Mark done</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Touch-sized rows for every menu the detail renders. */
const MENU_ITEM = "pointer-coarse:min-h-11";

// ───────────────────────────────────────────────────────────────── status

/**
 * The status pill, which is also the only status control. Tinted by category through the
 * shared `.status-chip` recipe, with the category's icon so it never relies on colour. The
 * menu opens on the current status, explains each one in a line, and holds back the ones the
 * store would refuse, saying why.
 */
export function StatusMenu({
  detail,
  controller,
  onRequestApproval,
  className,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  onRequestApproval: () => void;
  className?: string;
}) {
  const { issue } = detail;
  const ctx = contextOf(detail, controller);
  const entries = statusEntries(statusItems(ctx), controller.run);
  const askable = overflowItems(ctx).some((item) => item.id === "request-approval");
  const currentRef = useRef<HTMLDivElement>(null);

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        // Open on the status the task has now, so the arrow keys start from where it is.
        if (open) requestAnimationFrame(() => currentRef.current?.focus());
      }}
    >
      <DropdownMenuTrigger asChild disabled={controller.busy}>
        <button
          type="button"
          aria-label={`Status: ${statusLabel(issue.status)}. Change status`}
          data-status-menu=""
          data-status-category={statusCategory(issue.status)}
          className={cn(
            "status-chip focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border pr-2 pl-2 text-label font-medium whitespace-nowrap transition-[filter] duration-150 hover:brightness-[0.97] disabled:opacity-60 dark:hover:brightness-110 pointer-coarse:h-9 pointer-coarse:px-3",
            className,
          )}
        >
          <StatusIcon status={issue.status} className="size-3.5" />
          {statusLabel(issue.status)}
          <ChevronDown aria-hidden className="size-3.5 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-1.5">
        {entries.map((item) => (
          <DropdownMenuItem
            key={item.status}
            ref={item.current ? currentRef : undefined}
            data-status-choice={item.status}
            aria-current={item.current ? "true" : undefined}
            disabled={!item.current && (controller.busy || !item.call)}
            className={cn("items-start gap-2.5 rounded-lg px-2 py-2", MENU_ITEM)}
            onSelect={item.select}
          >
            <StatusIcon status={item.status} className="mt-0.5 size-4" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-body font-medium text-foreground">{item.label}</span>
              <span className="text-label text-text-secondary">{item.disabledReason ?? item.description}</span>
            </span>
            {item.current ? <Check aria-hidden className="mt-0.5 size-4 text-foreground" /> : null}
          </DropdownMenuItem>
        ))}
        {askable ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem data-status-choice="ask-approval" className={cn("items-start gap-2.5 rounded-lg px-2 py-2", MENU_ITEM)} onSelect={onRequestApproval}>
              <ShieldCheck aria-hidden className="mt-0.5 size-4" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-body font-medium text-foreground">{ACTION_WORDS.requestApproval}…</span>
                <span className="text-label text-text-secondary">Park it until a person approves. The tasks under it wait.</span>
              </span>
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ──────────────────────────────────────────────────────────────── primary

const ICON: Record<ActionId, typeof Check> = {
  review: ShieldCheck,
  reopen: RotateCcw,
  "take-over": Hand,
  done: Check,
  start: UserRoundCheck,
  release: LogOut,
  free: LogOut,
  "request-approval": ShieldCheck,
  "copy-id": Copy,
};

/** The one verb the state calls for. `onReview` takes the reader to the approval block. */
export function PrimaryAction({
  detail,
  controller,
  onReview,
  className,
  size = "sm",
  reopenLabel,
  reviewLabel,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  onReview: () => void;
  className?: string;
  size?: "sm" | "lg";
  /** What Reopen is called where the page has its own word for it (a dropped feature's Restore). */
  reopenLabel?: string;
  reviewLabel?: string;
}) {
  const chosen = primaryItem(contextOf(detail, controller));
  if (!chosen) return null;
  const item = primaryEntry(chosen, controller.run, onReview);
  const label = item.id === "review" ? reviewLabel : item.id === "reopen" ? reopenLabel : undefined;
  const Icon = ICON[item.id];
  // One round trip after a write (F7): the button holds still, spins, and cannot be pressed twice.
  const pending = controller.pending;
  return (
    <Button
      size={size === "lg" ? "lg" : "sm"}
      data-action="primary"
      data-primary={item.id}
      data-pending={pending ? "" : undefined}
      aria-busy={pending || undefined}
      disabled={controller.busy || pending || Boolean(item.disabledReason)}
      title={item.disabledReason}
      aria-description={item.disabledReason}
      onClick={item.click}
      className={cn("gap-1.5", className)}
    >
      {pending ? <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" /> : <Icon aria-hidden className="size-4" />}
      {label ?? item.label}
    </Button>
  );
}

const DOCK_PRIMARY = "h-9 min-w-0 flex-1 rounded-lg px-2 text-sm pointer-coarse:min-h-0";
const DOCK_ICON = "size-9 rounded-lg border border-border hover:border-border-strong pointer-coarse:min-h-0";

/** Keep the review decision in the checklist, including child selection and signer confirmation. */
export function SheetActions({
  detail,
  controller,
  onReview,
  onRequestApproval,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  onReview: () => void;
  onRequestApproval: () => void;
}) {
  const idea = isIdeaDetail(detail) ? planRecordOf(detail)!.idea : null;
  const unified = unifiedWorkflowOn(useOptionalSession()?.labs);
  const plan = opensPlan(detail, unified) && (unified || !isActiveGate(detail.gate));
  const reason = !idea && !plan ? primaryItem(contextOf(detail, controller))?.disabledReason ?? null : null;
  return (
    <div data-detail-actionbar="" className="staple-detail-actionbar flex shrink-0 flex-col gap-2 border-t bg-card px-4 pt-2.5">
      <ActionRefusal controller={controller} className="max-h-[40dvh] overflow-y-auto" />
      {reason ? (
        <p className="m-0 text-center text-label text-text-secondary wrap-anywhere" data-primary-reason="">
          {reason}
        </p>
      ) : null}
      <div className={cn("flex items-center justify-end gap-2", unified && detail.horizonPlan && "flex-wrap")} data-dock-controls="">
        {idea ? (
          <PlanPrimary workspace={detail.workspace} idea={idea} controller={controller} size="lg" className={DOCK_PRIMARY} />
        ) : plan ? (
          <OpenPlanAction detail={detail} size="lg" className={DOCK_PRIMARY} />
        ) : (
          <PrimaryAction
            detail={detail}
            controller={controller}
            onReview={onReview}
            reviewLabel={detail.gate?.state === "pending" ? "Approve…" : undefined}
            size="lg"
            className={DOCK_PRIMARY}
          />
        )}
        <Button variant="outline" size="icon" className={DOCK_ICON} aria-label="Write a comment" data-dock-comment="" onClick={openActivityComment}>
          <MessageSquare aria-hidden className="size-4" />
        </Button>
        {idea ? (
          <PlanOverflow detail={detail} idea={idea} controller={controller} triggerClassName={DOCK_ICON} />
        ) : (
          <OverflowMenu detail={detail} controller={controller} onRequestApproval={onRequestApproval} triggerClassName={DOCK_ICON} />
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── overflow

/**
 * Every other verb that applies right now, behind ⋯, from the same context as the primary,
 * so the primary is never repeated and nothing contradicts it. "Copy task ID" says "Copied"
 * before the menu closes.
 */
/**
 * Show on map in a ticket's ⋯ menu: Tasks › Graph with the ticket open and framed (unified
 * workflow only). A milestone is not a node on the map (its work is), so it has no Show on map.
 */
export function showOnMapFor(session: Pick<StapleSession, "labs" | "showOnMap"> | null, detail: Pick<IssueDetail, "issue">): StapleSession["showOnMap"] {
  if (!session || !unifiedWorkflowOn(session.labs) || detail.issue.kind === "milestone") return undefined;
  return session.showOnMap;
}

/** Relate to in a ticket's ⋯ menu. Nothing new may name a voided one. */
export function relateOffered(session: Pick<StapleSession, "labs"> | null, detail: Pick<IssueDetail, "workspace" | "issue">): boolean {
  return session !== null && unifiedWorkflowOn(session.labs) && labEnabled(session.labs, "coordination", detail.workspace) &&
    detail.issue.kind !== "milestone" && detail.issue.kind !== "idea" && !detail.issue.voided;
}

export function OverflowMenu({
  detail,
  controller,
  onRequestApproval,
  triggerClassName,
  align = "end",
  keepDone = false,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  /** Opens the "ask for approval" form, which takes the focus. */
  onRequestApproval: () => void;
  triggerClassName?: string;
  align?: "start" | "end";
  /** The page shows its own primary instead of Mark done (a started feature's Queue): list Mark done here. */
  keepDone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const handingFocus = useRef(false);
  // Tasks › Graph with this ticket open and framed (unified workflow only; lib/map-reveal.ts).
  const session = useOptionalSession();
  const showOnMap = showOnMapFor(session, detail);
  const handlers = {
    requestApproval: () => {
      handingFocus.current = true;
      onRequestApproval();
    },
  };
  // Roadmap milestones derive status from their work. Their plan actions handle closure.
  const roadmap = unifiedWorkflowOn(session?.labs) && !!detail.horizonPlan;
  const listed = roadmap ? [] : overflowEntries(overflowItems(contextOf(detail, controller)), controller.run, handlers);
  // The page shows Queue where Mark done would be: Mark done is listed here instead.
  const items = keepDone ? [...overflowEntries(displacedDone(contextOf(detail, controller)), controller.run, handlers), ...listed] : listed;

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => {
      setOpen(false);
      setCopied(false);
    }, 900);
    return () => window.clearTimeout(id);
  }, [copied]);


  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="More actions" title="More actions" data-overflow-menu="" className={cn("focus-ring", triggerClassName)}>
          <Ellipsis className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="min-w-[14rem] p-1.5"
        onCloseAutoFocus={(event) => {
          // The approval form takes the focus; giving it back to ⋯ would steal it.
          if (handingFocus.current) {
            handingFocus.current = false;
            event.preventDefault();
          }
        }}
      >
        {items.map((item) => {
          const Icon = ICON[item.id];
          return (
            <DropdownMenuItem
              key={item.id}
              data-action={item.id}
              disabled={controller.busy || Boolean(item.disabledReason)}
              reason={item.disabledReason}
              className={MENU_ITEM}
              onSelect={item.select}
            >
              <Icon aria-hidden />
              {item.label}
            </DropdownMenuItem>
          );
        })}
        <UnscaffoldMenuItem detail={detail} controller={controller} className={MENU_ITEM} />
        <VoidMenuItem detail={detail} controller={controller} className={MENU_ITEM} />
        {items.length > 0 || voidOffered(session, detail) ? <DropdownMenuSeparator /> : null}
        {relateOffered(session, detail) && (
          <DropdownMenuItem data-action="relate" className={MENU_ITEM} onSelect={() => {
            handingFocus.current = true;
            openRelate({ workspace: detail.workspace, ref: detail.issue.id });
          }}>Relate to</DropdownMenuItem>
        )}
        {showOnMap ? (
          <DropdownMenuItem data-action="show-on-map" className={MENU_ITEM} onSelect={() => showOnMap(detail.workspace, detail.issue.identifier)}>
            <GitFork aria-hidden />
            Show on map
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          data-action="copy-id"
          className={MENU_ITEM}
          onSelect={(event) => {
            event.preventDefault();
            void navigator.clipboard?.writeText(detail.issue.identifier).catch(() => {});
            setCopied(true);
          }}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span aria-live="polite">{copied ? "Copied" : ACTION_WORDS.copyId}</span>
          {copied ? null : <span className="ml-auto text-label text-text-tertiary">{detail.issue.identifier}</span>}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ─────────────────────────────────────────────────────────────── feedback

/**
 * A refusal, said plainly first, with the store's own words one tap away. `role="alert"`, so
 * it is announced wherever it renders; on the phone it renders in the action bar, next to
 * the thumb that caused it.
 */
export function ActionRefusal({ controller, className }: { controller: IssueActionsController; className?: string }) {
  if (!controller.feedback) return null;
  return <RefusalNotice feedback={controller.feedback} onDismiss={controller.dismiss} className={className} />;
}

/**
 * THE one refusal the detail shows, for actions and field editors alike: a plain sentence
 * first, the tracker's own words one tap away, and a dismiss. A notice (nothing was sent,
 * for example a cancelled name) uses the same shape in a neutral tone.
 */
export function RefusalNotice({ feedback, onDismiss, className }: { feedback: Feedback; onDismiss: () => void; className?: string }) {
  const refused = feedback.kind === "refused";
  const refusal = refused ? feedback.refusal : null;
  const plain = refusal ? (refusal.crossOrigin ? refusal.message : plainRefusal(refusal.message, refusal.code)) : (feedback as { message: string }).message;
  const said = refusal ? (refusal.crossOrigin ? refusal.serverMessage : refusal.message) : undefined;
  return (
    <DetailNotice
      tone={refused ? "blocked" : "neutral"}
      role={refused ? "alert" : "status"}
      icon={refused ? <CircleAlert /> : <Info />}
      data-action-refusal=""
      data-feedback={feedback.kind}
      className={className}
      title={<span data-refusal-plain="">{plain}</span>}
      actions={
        <Button variant="ghost" size="icon" aria-label="Dismiss" onClick={onDismiss} className="focus-ring -my-1 -mr-1.5 size-7 text-text-secondary pointer-coarse:size-10">
          <X className="size-4" />
        </Button>
      }
    >
      {said && said !== plain ? (
        <details className="group mt-1">
          <summary className="focus-ring inline-flex cursor-pointer list-none items-center gap-1 rounded text-label text-text-secondary select-none pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden">
            What the tracker said
            <ChevronDown aria-hidden className="size-3.5 group-open:rotate-180 motion-safe:transition-transform" />
          </summary>
          <p className="m-0 mt-1 text-label text-text-secondary wrap-anywhere">{said}</p>
        </details>
      ) : null}
    </DetailNotice>
  );
}

// ─────────────────────────────────────────────────────────────────── gate

/**
 * What approving this gate does when nothing is queued, read from the store's own inputs for
 * re-deriving the parent (`approveGate` → `derivationInputs`): the milestone's open TASKS by
 * its own rollup (`milestonePlan.progress`, the leaves that are not done or cancelled — the
 * same figure its progress bar shows); for any other parent, its direct children that are not
 * resolved, which is exactly what the store reads to decide whether it closes. They are
 * counted as "tasks" unless one of them holds work of its own (`childrenTiming`'s
 * `childCount`), then as "items".
 */
export function gateOutcomeOf(detail: Pick<IssueDetail, "issue" | "children" | "childrenTiming" | "milestonePlan">): GateOutcome {
  const { issue } = detail;
  const kind = issue.kind === MILESTONE_KIND ? "milestone" : kindLabel(issue.kind).toLowerCase();
  const plan = detail.milestonePlan;
  if (plan) {
    const { progress } = plan;
    return { open: Math.max(0, progress.countable - progress.counts.done), noun: "task", kind };
  }
  const open = detail.children.filter((child) => !isResolvedStatus(child.status));
  const container = open.some((child) => (detail.childrenTiming?.[child.identifier]?.childCount ?? 0) > 0);
  return { open: open.length, noun: container ? "item" : "task", kind };
}

/**
 * The approval surface: the reviewer's block while a gate is active, or the "ask for
 * approval" form once it has been opened. A different person's verbs from the ones above, so
 * they get their own card rather than joining the action row.
 */
export function GateSection({
  detail,
  controller,
  requestOpen,
  onCloseRequest,
  showState = false,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  requestOpen: boolean;
  onCloseRequest: () => void;
  /** Say who it waits for and since when. The detail's status line already does; a page without one asks for it here. */
  showState?: boolean;
}) {
  const { issue, gate, childrenQueued } = detail;
  const handlers = gateHandlers({ ws: detail.workspace, issue }, controller.run);
  const outcome = gateOutcomeOf(detail);
  if (isActiveGate(gate)) {
    return (
      <GateReview
        identifier={issue.identifier}
        gate={gate}
        // The detail's status line already says who it waits for and since when; say it once.
        showState={showState}
        // Straight through from `/api/issue`, unfiltered: eligibility lives in the store.
        queue={childrenQueued}
        releases={detail.gateReleases}
        onRecall={(id) => void handlers.recall([id], gate.requestedAt)}
        outcome={outcome}
        busy={controller.busy}
        onApproveAll={(comment) => void handlers.approveAll(comment)}
        // The ticked rows by id, never by number (`lib/write-ref.ts`).
        onApproveSelected={(refs) => void handlers.approveSelected(idsOf(childrenQueued, refs))}
        onRequestChanges={handlers.requestChanges}
      />
    );
  }
  if (requestOpen && detail.children.length > 0) {
    return (
      <RequestGatePanel
        busy={controller.busy}
        childCount={detail.children.length}
        onCancel={onCloseRequest}
        onRequest={(owner) => {
          void handlers.requestApproval(owner).then((ok) => {
            if (ok) onCloseRequest();
          });
        }}
      />
    );
  }
  return null;
}

/**
 * ASK FOR APPROVAL: park this parent behind a named person's review.
 *
 * The approver defaults to "VP" and is editable. It is a real, labelled text input rather
 * than a `window.prompt`, so the default is visible before deciding. It takes the focus when
 * it opens; Escape closes the form (not the panel) and gives the focus back to ⋯. Submit is
 * disabled on an empty name: the store refuses an owner-less gate.
 */
function RequestGatePanel({
  busy,
  childCount,
  onRequest,
  onCancel,
}: {
  busy: boolean;
  childCount: number;
  onRequest: (owner: string) => void;
  onCancel: () => void;
}) {
  const [owner, setOwner] = useState("VP");
  const panelId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const children = childCount === 1 ? "The 1 task under this one waits" : `The ${childCount} tasks under this one wait`;

  // After the menu that opened this has finished handing focus around.
  useEffect(() => {
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const cancel = () => {
    const panel = inputRef.current?.closest("[data-detail-overlay]");
    onCancel();
    requestAnimationFrame(() => panel?.querySelector<HTMLElement>("[data-overflow-menu]")?.focus());
  };

  return (
    <section id={panelId} aria-label="Ask for approval" data-request-gate="" className="staple-gate">
      <div className="staple-gate-head">
        <ShieldCheck aria-hidden className="staple-gate-icon" />
        <div className="min-w-0 flex-1">
          <h3 className="staple-gate-eyebrow m-0">Ask for approval</h3>
          <p className="staple-gate-state m-0">{children} until the approver says yes. Nobody can start them in the meantime.</p>
        </div>
      </div>
      <div className="staple-gate-foot flex flex-wrap items-center gap-2">
        <label htmlFor={`${panelId}-owner`} className="text-label text-text-secondary">
          Approver
        </label>
        <Input
          ref={inputRef}
          id={`${panelId}-owner`}
          data-approver-input=""
          className="h-8 w-[10rem] text-base md:text-[13px] pointer-coarse:h-10"
          value={owner}
          onChange={(event) => setOwner(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancel();
            }
            if (event.key === "Enter" && owner.trim()) onRequest(owner.trim());
          }}
        />
        <Button size="sm" className="pointer-coarse:h-10" disabled={busy || owner.trim().length === 0} onClick={() => onRequest(owner.trim())}>
          Ask for approval
        </Button>
        <Button size="sm" variant="ghost" className="pointer-coarse:h-10" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

// ──────────────────────────────────────────────────────────────── notices

/**
 * THE NOTICE SLOT (STA-810 §4): between the facts (or the open Properties panel) and the tabs,
 * every notice the ticket has, in the one order `noticesFor` decides: that it was voided, the review gate, a
 * refused action, a pickup hold or unblock note, a merged pull request, a live session or run,
 * a source behind. One shape (`DetailNotice`) in five tones; the gate is the only one with a
 * body. The producer's source card follows, as the last of the source notices.
 *
 * `gateRef` is where Review scrolls to, so it is always here and hidden while empty. A phone
 * shows a refusal next to the thumb that caused it (the action bar), so `refusal={false}` there.
 */
export function NoticeSlot({
  detail,
  controller,
  requestOpen,
  onCloseRequest,
  gateRef,
  refusal = true,
  className,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  requestOpen: boolean;
  onCloseRequest: () => void;
  gateRef?: RefObject<HTMLDivElement | null>;
  refusal?: boolean;
  className?: string;
}) {
  const autopilot = useAutopilotMark(detail.workspace, detail.issue.id);
  const notices = noticesFor(detail, { ...controller, requestOpen, autopilot });
  const gated = notices.some((notice) => notice.kind === "gate");
  return (
    <div data-detail-notices="" className={cn("flex min-w-0 flex-col gap-2 has-[>*:not(:empty)]:mt-3.5", className)}>
      <div ref={gateRef} tabIndex={-1} className="scroll-mt-4 outline-none empty:hidden" data-detail-gate="">
        {gated ? <GateSection detail={detail} controller={controller} requestOpen={requestOpen} onCloseRequest={onCloseRequest} /> : null}
      </div>
      {notices.map((notice) =>
        notice.kind === "gate" || (notice.kind === "refusal" && !refusal) ? null : (
          <SlotItem key={notice.kind} notice={notice} detail={detail} controller={controller} />
        ),
      )}
      <SourceCard detail={detail} className="mt-0" />
    </div>
  );
}

/** One notice of the slot, by kind. */
function SlotItem({ notice, detail, controller }: { notice: SlotNotice; detail: IssueDetail; controller: IssueActionsController }) {
  const session = useOptionalSession();
  switch (notice.kind) {
    case "gate":
      return null;
    case "refusal":
      return <RefusalNotice feedback={notice.feedback} onDismiss={controller.dismiss} />;
    case "voided":
      return <VoidedNotice detail={detail} controller={controller} />;
    case "hold":
      return (
        <DetailNotice tone="blocked" icon={<Hourglass />} data-pickup-hold="" title={<>Pickup on hold for <strong className="font-medium">{notice.hold.owner}</strong> · {notice.hold.action}</>} />
      );
    case "unblock":
      if (!notice.owner && !notice.action) return null;
      return (
        <DetailNotice
          tone="blocked"
          icon={<Hourglass />}
          data-unblock=""
          title={<>Waiting for <strong className="font-medium">{actorLabel(notice.owner)}</strong> to {notice.action ?? "unblock it"}.</>}
        />
      );
    case "derived-blocked":
      return (
        <DetailNotice tone="blocked" icon={<Hourglass />} data-derived-blocked="true" title="Blocked by the work under it.">
          <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
            {notice.children.map((child) => (
              <li key={child.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-label text-text-secondary">
                <span className="wrap-anywhere">{blockingDescriptor(child)}</span>
                <button
                  type="button"
                  onClick={() => session?.open(detail.workspace, child.identifier)}
                  className="focus-ring rounded text-label text-text-tertiary tabular-nums underline-offset-2 hover:text-foreground hover:underline pointer-coarse:min-h-10"
                >
                  {child.identifier}
                </button>
              </li>
            ))}
          </ul>
        </DetailNotice>
      );
    case "merged-pr":
      return <MergedNotice offer={notice.offer} detail={detail} controller={controller} />;
    case "live":
      return (
        <>
          {notice.autopilot ? <AutopilotLine mark={notice.autopilot} /> : null}
          {notice.agentSession ? <SessionLine session={notice.agentSession} /> : null}
        </>
      );
    case "source-behind":
      return <SourceBehind notice={notice} />;
  }
}

/** A merged pull request offers Mark done; the status never moves on its own. Quiet while the work goes on. */
function MergedNotice({ offer, detail, controller }: { offer: Extract<SlotNotice, { kind: "merged-pr" }>["offer"]; detail: IssueDetail; controller: IssueActionsController }) {
  const keys = offer.merged.map((link) => link.resource.key.slice(link.resource.key.lastIndexOf("#")));
  // When the primary already is Mark done, the line points at it instead of drawing a second one.
  const ctx = contextOf(detail, controller);
  const primaryIsDone = primaryItem(ctx)?.id === "done";
  const words = mergedWords(detail, ctx);
  return (
    <DetailNotice
      tone={words.working ? "neutral" : "ok"}
      icon={<GitMerge />}
      data-merged-offer=""
      title={keys.length === 1 ? `Pull request ${keys[0]} merged.` : `Pull requests ${keys.join(", ")} merged.`}
      detail={words.text}
      actions={
        primaryIsDone ? null : (
          <Button variant="outline" size="sm" data-merged-done="" disabled={controller.busy || controller.pending} onClick={() => void controller.run(offer.done.call!)}>
            {offer.done.label}
          </Button>
        )
      }
    />
  );
}

/** A live autopilot run holds or works through this ticket: which one, and the way to it. */
function AutopilotLine({ mark }: { mark: AutopilotMark }) {
  const session = useOptionalSession();
  const { run } = mark.entry;
  const workers = mark.kind === "scope" && mark.workers.length > 1 ? mark.workers : null;
  return (
    <DetailNotice
      tone="live"
      icon={<Radio />}
      data-autopilot-notice={run.id}
      title={autopilotSentence(mark).replace(/^Autopilot: /, "Autopilot · ")}
      actions={
        workers ? null : (
          <Button variant="outline" size="sm" onClick={() => session?.openRun(run.id)}>
            See the run
          </Button>
        )
      }
    >
      {workers ? (
        <div className="mt-1 flex flex-wrap gap-1.5">
          {workers.map((worker) => (
            <Button key={worker.run.id} variant="outline" size="xs" onClick={() => session?.openRun(worker.run.id)}>
              {worker.run.actor}
            </Button>
          ))}
        </div>
      ) : null}
    </DetailNotice>
  );
}

/** The agent session on this ticket: who, whether it is connected, and what its checkpoint still needs. */
export function SessionLine({ session }: { session: NonNullable<IssueDetail["agentSession"]> }) {
  const { provider, model, code, checkpoint, usage } = session;
  const { label, hint, live } = sessionWords(session);
  const needsCheckpoint = checkpoint && checkpoint !== "current";
  const lines = [
    needsCheckpoint ? `Checkpoint ${checkpoint}: capture Done, Next and Files touched for ${session.ref} (staple checkpoint --help).` : null,
    hint,
    usage ? sessionUsageText(usage) : null,
  ].filter(Boolean);
  return (
    <DetailNotice
      tone={live ? "live" : "neutral"}
      icon={<Bot />}
      data-agent-session=""
      title={
        <>
          <strong className="font-medium">{provider ?? "Agent"}</strong>
          {model ? ` · ${model}` : ""}
          {code ? <span className="text-text-secondary"> · …{code}</span> : null}
          <span className="text-text-secondary"> · {label}</span>
        </>
      }
      detail={lines.length ? lines.join(" ") : undefined}
    />
  );
}

/** Work in this milestone built against an older revision of a source it uses. */
function SourceBehind({ notice }: { notice: Extract<SlotNotice, { kind: "source-behind" }> }) {
  const names = [...new Set(notice.pins.map((pin) => pin.source.name))];
  const refs = [...new Set(notice.pins.map((pin) => pin.consumer.ref))];
  const tickets = refs.length === 1 ? "1 ticket" : `${refs.length} tickets`;
  const title = notice.tone === "review"
    ? `${tickets} built against an older revision of ${names.join(", ")}.`
    : `${tickets} may be behind ${names.join(", ")}: never verified against its revision.`;
  return (
    <DetailNotice
      tone={notice.tone}
      icon={<Info />}
      data-source-behind=""
      title={title}
      detail={refs.slice(0, 6).join(", ") + (refs.length > 6 ? ` and ${refs.length - 6} more` : "")}
      actions={
        <Button variant="ghost" size="sm" onClick={() => openDetailTab("relations")}>
          Connections
        </Button>
      }
    />
  );
}
