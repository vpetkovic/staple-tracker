/**
 * THE UPDATE, in one dialog of three steps: What's new, Review, Progress. The left side is the
 * release, the right side is this computer.
 *
 * Its top edge is fixed and its height follows the content, so the header never moves between steps
 * and the primary button does: a double press on "Review & update" cannot land on "Update now". On a
 * phone it is a full-screen sheet with the buttons pinned under it. Closing it never stops an update.
 *
 * `UpdateDialogFrame` draws a step from what it is given; `UpdateDialog` holds the page's state, the
 * review and its ticket, and does what the buttons say.
 */
import { Settings2, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { PHONE_SHEET_CLASS } from "@/components/CreateIssueDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ApiError, cancelUpdate, previewUpdate, restartForUpdate, skipUpdate, snoozeUpdate } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { openSettings, type UpdateStep } from "@/lib/shell-events";
import { andReload, startUpdate, useUpdateState, type UpdateView } from "@/lib/update";
import { canCancel, isUnmanaged, versionText } from "@/lib/update-text";
import type { SkillPlanItem } from "@/lib/update-types";
import { cn } from "@/lib/utils";
import { Notice } from "@/settings/page/blocks";
import { BUTTON, SkillDiffDialog, TEXT_BUTTON } from "./parts";
import { ProgressStep, progressKind, progressTitle } from "./ProgressStep";
import { ReviewStep, reviewFootnote, useSkillChoices, type ReviewState } from "./ReviewStep";
import { noticeFor, settleNotice } from "./UpdateNotice";
import { WhatsNewStep, showsOffered, whatsNewLine } from "./WhatsNewStep";

const SETTLE_MS = 600;

export type DialogStep = Exclude<UpdateStep, "consent">;

/** The dialog's inside for one step: header, scrolling body, footer. Pure. */
export function UpdateDialogFrame({
  step,
  eyebrow,
  title,
  line,
  host,
  footnote,
  problem,
  aside,
  actions,
  children,
  headingRef,
  TitleTag = "h2",
  LineTag = "p",
  close,
}: {
  step: DialogStep;
  eyebrow?: string;
  title: string;
  line: string;
  /** The computer the update lands on, said when the page may be open somewhere else. */
  host?: ReactNode;
  footnote?: ReactNode;
  problem?: string | null;
  /** At the footer's other end: a way out of the dialog, not an answer to it. */
  aside?: ReactNode;
  actions: ReactNode;
  children: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  /** Radix's own title and description in the dialog; plain elements where there is none. */
  TitleTag?: typeof DialogTitle | "h2";
  LineTag?: typeof DialogDescription | "p";
  close?: ReactNode;
}) {
  return (
    <>
      <header className="flex shrink-0 items-start gap-3 border-b px-6 py-4 max-md:px-4 max-md:pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="min-w-0 flex-1">
          {eyebrow ? <p className="m-0 text-label font-medium text-text-tertiary">{eyebrow}</p> : null}
          <TitleTag ref={headingRef} tabIndex={-1} data-update-heading="" className="m-0 text-heading font-semibold tabular-nums outline-none">
            {title}
          </TitleTag>
          <LineTag className="m-0 text-body text-text-secondary tabular-nums">{line}</LineTag>
          {host}
        </div>
        {close}
      </header>
      <div key={step} data-update-body="" className="staple-update-enter staple-momentum min-h-0 flex-1 overflow-y-auto px-6 py-5 max-md:px-4">
        {problem ? <Notice tone="danger" className="mb-4">{problem}</Notice> : null}
        {children}
      </div>
      <footer data-update-actions="" className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-2.5 border-t px-6 py-3 max-md:px-4 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {footnote ? <p className="m-0 min-w-56 flex-1 text-label text-text-secondary tabular-nums">{footnote}</p> : null}
        {aside}
        {/* On a phone the actions fill the row the aside starts, instead of leaving it on one of its own. */}
        <div className={cn("ml-auto flex flex-wrap items-center justify-end gap-2", aside && "max-md:contents")}>{actions}</div>
      </footer>
    </>
  );
}

const hostLine = (hostName: string, remote: boolean): ReactNode => (
  // A phone always says it: the page it shows is another computer's.
  <p data-update-host="" className={cn("m-0 text-label text-text-tertiary", !remote && "md:hidden")}>
    Installs on {hostName}, the computer this page is served from.
  </p>
);

/** Whether What's new only tells: the update is already here, or this copy cannot install one. */
export const isReadOnly = ({ state, status }: Pick<UpdateView, "state" | "status">): boolean => state === "updated" || !status?.available || isUnmanaged({ state, status });

export function UpdateDialog({
  step,
  onStep,
  onClose,
  host,
  address,
}: {
  step: DialogStep;
  onStep: (step: DialogStep) => void;
  onClose: () => void;
  /** The computer this page is served from, and whether the page is open on another one. */
  host: { name: string; remote: boolean } | null;
  address: string;
}) {
  const view = useUpdateState();
  const { status, progress } = view;
  const [review, setReview] = useState<ReviewState>({ kind: "loading" });
  const { replace, choose } = useSkillChoices();
  const [diff, setDiff] = useState<SkillPlanItem | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // A phone pins every step's buttons to one place, so the second tap of a double tap on "Review &
  // update" would land on "Update now". It answers a moment after the review is on screen.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (review.kind !== "ready") return;
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [review.kind]);
  const heading = useRef<HTMLHeadingElement>(null);
  const asked = useRef(0);

  const makeReview = useCallback(async (remade = false) => {
    const ask = ++asked.current;
    setReview({ kind: "loading" });
    const next = await previewUpdate().then(
      (answer): ReviewState => ({ kind: "ready", ...answer, remade }),
      (error: unknown): ReviewState => ({ kind: "problem", message: describeRefusal(error).message }),
    );
    if (ask === asked.current) setReview(next);
  }, []);

  useEffect(() => {
    setProblem(null);
    if (step === "review") void makeReview();
    // Each step starts at its heading, so nothing that acts is under the first press of Enter.
    heading.current?.focus({ preventScroll: true });
    return () => {
      asked.current += 1;
    };
  }, [step, makeReview]);

  // Reading What's new is what the corner notice asked for, so it does not ask again.
  const read = step === "whats-new" && status !== null;
  useEffect(() => {
    if (!read) return;
    const notice = noticeFor(view, Date.now());
    if (notice) void andReload(settleNotice(notice, status?.snoozedUntil != null)).catch(() => {});
    // Once per opening of the step: what arrives while it is open is a notice of its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read]);

  const kind = progressKind(view);
  const ticking = step === "progress" && kind === "running";
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);

  /** One press at a time; a refusal is shown in the step it happened in. */
  const press = (act: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    act()
      .catch((error: unknown) => setProblem(describeRefusal(error).message))
      .finally(() => setBusy(false));
  };

  const install = (when: "now" | "idle") => {
    if (review.kind !== "ready") return;
    const { plan, ticket } = review;
    const modified = plan.skillPlan?.items.filter((item) => item.classification === "modified" && replace.has(item.path)).map((item) => item.path) ?? [];
    press(async () => {
      try {
        await startUpdate({ ticket, when, ...(modified.length > 0 ? { skillChoices: { replaceModified: modified } } : {}) });
        onStep("progress");
      } catch (error) {
        // The ticket is spent either way. A plan that moved is made again and has to be read again.
        if (error instanceof ApiError && error.code === "conflict") await makeReview(true);
        else {
          await makeReview();
          throw error;
        }
      }
    });
  };

  const close = (
    <DialogClose asChild>
      <Button variant="ghost" size="icon" aria-label="Close" className={cn(BUTTON, "-mr-2 w-8 shrink-0 text-text-tertiary hover:text-foreground")}>
        <XIcon aria-hidden />
      </Button>
    </DialogClose>
  );
  /** The channel, automatic installs, versions and skills. Settings opens once this has closed. */
  const toSettings = () => {
    onClose();
    openSettings({ section: "updates" });
  };
  const frame = { step, problem, close, headingRef: heading, TitleTag: DialogTitle, LineTag: DialogDescription };
  const hostName = status?.hostName ?? host?.name ?? "this computer";
  const remote = host?.remote === true;

  let content: ReactNode;
  if (!status) {
    content = <UpdateDialogFrame {...frame} title="Update" line="Reading this computer's versions…" actions={null}>{null}</UpdateDialogFrame>;
  } else if (step === "whats-new") {
    const readOnly = isReadOnly(view);
    const target = status.latest?.version ?? "";
    content = (
      <UpdateDialogFrame
        {...frame}
        eyebrow={!readOnly ? "Update available" : showsOffered(status, readOnly) ? "Newer than yours" : "Installed"}
        title="What's new in Staple"
        line={whatsNewLine(status, readOnly)}
        host={readOnly ? null : hostLine(hostName, remote)}
        aside={
          <Button variant="ghost" className={cn(BUTTON, "mr-auto -ml-2 text-text-secondary")} data-update-settings="" onClick={toSettings}>
            <Settings2 aria-hidden />
            Update settings
          </Button>
        }
        actions={
          readOnly ? (
            <Button className={BUTTON} onClick={onClose}>Done</Button>
          ) : (
            <>
              {view.state === "skipped" ? null : (
                <Button variant="ghost" className={BUTTON} disabled={busy} data-update-skip="" onClick={() => press(() => andReload(skipUpdate(target)).then(onClose))}>
                  Skip {versionText(target)}
                </Button>
              )}
              <Button variant="outline" className={BUTTON} disabled={busy} data-update-remind="" onClick={() => press(() => andReload(snoozeUpdate(24)).then(onClose))}>
                Remind me tomorrow
              </Button>
              <Button className={BUTTON} data-update-review="" onClick={() => onStep("review")}>
                Review &amp; update
              </Button>
            </>
          )
        }
      >
        <WhatsNewStep status={status} readOnly={readOnly} />
      </UpdateDialogFrame>
    );
  } else if (step === "review") {
    const plan = review.kind === "ready" ? review.plan : null;
    const target = plan?.targetVersion ?? status.latest?.version;
    const downloaded = !!target && status.downloadedRelease?.version === target;
    const primary = downloaded ? "Restart to update" : "Update now";
    const blocked = (plan?.blockers.length ?? 0) > 0;
    content = (
      <UpdateDialogFrame
        {...frame}
        title={target ? `Review the update to ${versionText(target)}` : "Review the update"}
        line={downloaded ? "Downloaded and verified; nothing is installed until you choose Restart to update." : "Nothing is downloaded or changed until you choose Update now."}
        host={hostLine(hostName, remote)}
        footnote={
          <>
            {plan ? `${reviewFootnote(plan, primary)} ` : null}
            <button type="button" className={TEXT_BUTTON} data-update-settings="" onClick={toSettings}>Update settings</button>
          </>
        }
        actions={
          review.kind === "problem" || blocked ? (
            <Button className={BUTTON} data-update-recheck="" onClick={() => void makeReview()}>Look again</Button>
          ) : (
            <>
              <Button variant="outline" className={BUTTON} disabled={!settled || busy} data-update-idle="" onClick={() => install("idle")}>
                Install when idle
              </Button>
              <Button className={BUTTON} disabled={!settled || busy} data-update-now="" onClick={() => install("now")}>
                {busy ? "Starting…" : primary}
              </Button>
            </>
          )
        }
      >
        <ReviewStep review={review} replace={replace} downloaded={downloaded} address={address} onReplace={choose} onDiff={setDiff} />
      </UpdateDialogFrame>
    );
  } else {
    const { title, line } = progressTitle(kind, view);
    const swapped = status.externalSwap?.selected;
    content = (
      <UpdateDialogFrame
        {...frame}
        title={title}
        line={line}
        host={hostLine(hostName, remote)}
        footnote={kind === "running" ? "Runs in the background if you close this." : kind === "restart" && remote ? `Restart Staple on ${hostName} to load it. A page open on another device cannot restart it.` : undefined}
        actions={
          <>
            {kind === "running" ? (
              <Button variant="outline" className={BUTTON} disabled={!canCancel(progress) || busy} data-update-cancel="" onClick={() => press(() => andReload(cancelUpdate()))}>
                {busy ? "Cancelling…" : "Cancel update"}
              </Button>
            ) : null}
            <Button variant={kind === "running" || kind === "installed" || kind === "none" ? "default" : "outline"} className={BUTTON} onClick={onClose}>
              Close
            </Button>
            {kind === "failed" || kind === "rolled_back" || kind === "cancelled" ? (
              <Button className={BUTTON} data-update-again="" onClick={() => onStep("review")}>
                {kind === "rolled_back" ? "Retry update" : "Try again"}
              </Button>
            ) : null}
            {kind === "downloaded" ? <Button className={BUTTON} data-update-ready="" onClick={() => onStep("review")}>Restart to update</Button> : null}
            {kind === "restart" && swapped && !remote ? (
              <Button
                className={BUTTON}
                disabled={busy}
                data-update-restart=""
                onClick={() =>
                  press(async () => {
                    const { restarting } = await restartForUpdate({ targetVersion: swapped.version, targetCommit: swapped.commit ?? null });
                    if (!restarting) setProblem("This server cannot restart itself. Stop Staple and start it again to load the new version.");
                  })
                }
              >
                Restart now
              </Button>
            ) : null}
          </>
        }
      >
        <ProgressStep view={view} now={now} watching={kind === "running" && view.startedHere !== progress?.id} address={address} />
      </UpdateDialogFrame>
    );
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        data-update-dialog={step}
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          heading.current?.focus({ preventScroll: true });
        }}
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0 [--update-top:clamp(2rem,10.9dvh,6.125rem)] sm:max-w-[57.5rem]",
          // Anchored by its top edge, not its middle: the height is the content's.
          "md:top-(--update-top) md:max-h-[calc(100dvh-var(--update-top)-2rem)] md:translate-y-0",
          PHONE_SHEET_CLASS,
          "max-md:overflow-hidden max-md:pt-0 max-md:pb-0",
        )}
      >
        {content}
        {diff && review.kind === "ready" ? <SkillDiffDialog skill={diff} version={review.plan.current.version} onClose={() => setDiff(null)} /> : null}
      </DialogContent>
    </Dialog>
  );
}
