/**
 * Voiding a record that should never have existed, and restoring it (src/core/void-store.ts).
 *
 * Void is offered in ⋯, on a ticket, an epic and an idea alike, only while the workspace's
 * `retraction` experiment is on. The dialog reads what the void would take before it asks: the
 * records under it, what leaves the rest of the workspace, or every reason it cannot be voided. The
 * confirmation carries that reading's fingerprint, so anything filed or moved meanwhile is read
 * again instead of voided unseen.
 *
 * A voided record opened by its link says who voided it, when and why, and offers Restore. It says
 * so whatever the experiment reads: turning it off hides the actions, never the mark.
 */
import { Ban, Loader2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { previewVoid } from "@/lib/api";
import { labEnabled } from "@/lib/labs";
import { describeRefusal } from "@/lib/refusal";
import { useOptionalSession, type StapleSession } from "@/lib/session";
import type { IssueDetail, VoidPreview } from "@/lib/types";
import { DetailNotice, RelativeTime } from "./parts";
import { MILESTONE_KIND } from "./plain-actions";
import type { IssueActionsController } from "./use-issue-actions";

export const RETRACTION_LAB = "retraction";

export const retractionOn = (session: Pick<StapleSession, "labs"> | null, detail: Pick<IssueDetail, "workspace">): boolean =>
  session !== null && labEnabled(session.labs, RETRACTION_LAB, detail.workspace);

/** Whether ⋯ offers Void: the experiment is on, and the record is one that can be voided at all. */
export function voidOffered(session: Pick<StapleSession, "labs"> | null, detail: Pick<IssueDetail, "workspace" | "issue">): boolean {
  return retractionOn(session, detail) && detail.issue.kind !== MILESTONE_KIND && !detail.issue.voided;
}

/** Void in a ⋯ menu; nothing where it is not offered. */
export function VoidMenuItem({ detail, controller, className }: { detail: IssueDetail; controller: IssueActionsController; className?: string }) {
  const session = useOptionalSession();
  if (!voidOffered(session, detail)) return null;
  return (
    <DropdownMenuItem data-action="void" className={className} disabled={controller.busy} onSelect={controller.askVoid}>
      <Ban aria-hidden />
      Void…
    </DropdownMenuItem>
  );
}

/** Rows listed before the rest is counted: a mistaken scaffold can hold dozens. */
const LISTED = 8;

export function Listed({ rows, of }: { rows: string[]; of: string }) {
  if (rows.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-label text-text-secondary" data-void-list={of}>
      {rows.slice(0, LISTED).map((row) => (
        <li key={row} className="wrap-anywhere">{row}</li>
      ))}
      {rows.length > LISTED ? <li className="text-text-tertiary">and {rows.length - LISTED} more</li> : null}
    </ul>
  );
}

const records = (n: number) => (n === 1 ? "1 record" : `${n} records`);

export function VoidDialog({ detail, controller }: { detail: IssueDetail; controller: IssueActionsController }) {
  const open = controller.voiding;
  const { issue, workspace } = detail;
  const [preview, setPreview] = useState<VoidPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const id = useId();

  const read = useCallback(async () => {
    try {
      setPreview(await previewVoid({ ws: workspace, ref: issue.id }));
    } catch (error) {
      setProblem(describeRefusal(error).message);
    }
  }, [workspace, issue.id]);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setProblem(null);
    setReason("");
    void read();
  }, [open, read]);

  if (!open) return null;
  const refused = preview !== null && preview.blockers.length > 0;
  const taken = preview?.records.length ?? 1;
  const confirm = async () => {
    if (!preview || !reason.trim()) return;
    setProblem(null);
    const refusal = await controller.applyVoid({ ws: workspace, ref: issue.id, reason: reason.trim(), expect: preview.fingerprint });
    if (refusal === null) return;
    // What it would take changed since it was read: show it as it is now, and ask again.
    if (refusal.code === "revision_conflict") {
      setProblem("This changed while you were reading it. Here it is as it stands now.");
      await read();
    } else setProblem(refusal.message);
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !controller.busy) controller.closeDialog(); }}>
      <DialogContent data-void-dialog={refused ? "refused" : "confirm"} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{refused ? `${issue.identifier} can't be voided` : `Void ${issue.identifier}?`}</DialogTitle>
          <DialogDescription>
            {refused
              ? "Someone may have started on it. Cancel it instead, or settle these first."
              : "For something that should never have existed. It leaves what agents read and can be restored. To drop real work, cancel it instead."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          {preview === null && problem === null ? (
            <p className="m-0 flex items-center gap-2 text-label text-text-secondary" role="status">
              <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" />
              Reading what this would take…
            </p>
          ) : null}
          {refused ? <Listed of="blockers" rows={preview.blockers.map((entry) => `${entry.identifier} ${entry.title} ${entry.problems.join(", ")}`)} /> : null}
          {preview !== null && !refused ? (
            <>
              {preview.records.length > 1 ? (
                <section className="grid gap-1.5" aria-label="What is voided">
                  <h3 className="m-0 text-label font-medium text-foreground">{records(preview.records.length)}, with everything under it</h3>
                  <Listed of="records" rows={preview.records.map((row) => `${row.identifier} ${row.title}`)} />
                </section>
              ) : null}
              {preview.removes.length > 0 ? (
                <section className="grid gap-1.5" aria-label="What changes elsewhere">
                  <h3 className="m-0 text-label font-medium text-foreground">Until it is restored</h3>
                  <Listed of="removes" rows={preview.removes} />
                </section>
              ) : null}
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-reason`}>Reason</Label>
                <Textarea
                  id={`${id}-reason`}
                  autoFocus
                  required
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  className="text-base md:text-body"
                  placeholder="Why it should not exist"
                  data-void-reason=""
                />
              </div>
            </>
          ) : null}
          {problem ? <p className="m-0 text-label text-destructive wrap-anywhere" role="alert" data-void-problem="">{problem}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={controller.busy} onClick={controller.closeDialog}>{refused ? "Close" : "Cancel"}</Button>
            {refused ? null : (
              <Button type="submit" variant="destructive" disabled={preview === null || !reason.trim() || controller.busy} data-void-confirm="">
                {taken > 1 ? `Void ${records(taken)}` : "Void"}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Who voided it, when and why, with Restore. Nothing on a record that is not voided. */
export function VoidedNotice({ detail, controller, className }: { detail: IssueDetail; controller: IssueActionsController; className?: string }) {
  const session = useOptionalSession();
  const { voided } = detail.issue;
  if (!voided) return null;
  const root = detail.voidedWith ?? null;
  const target = root?.identifier ?? detail.issue.identifier;
  return (
    <DetailNotice
      tone="blocked"
      icon={<Ban />}
      data-voided=""
      className={className}
      title={
        <>
          <strong className="font-medium">Voided</strong> by {voided.by ?? "somebody"} <RelativeTime iso={voided.at} inSentence />
          {root ? (
            <>
              {" with "}
              <button type="button" className="focus-ring rounded underline underline-offset-2 hover:text-foreground pointer-coarse:min-h-0" onClick={() => session?.open(detail.workspace, root.identifier)}>
                {root.identifier}
              </button>
            </>
          ) : null}
        </>
      }
      detail={voided.reason ?? "No reason recorded."}
      actions={
        retractionOn(session, detail) && !detail.scaffoldUndone ? (
          <Button variant="outline" size="sm" disabled={controller.busy} data-action="restore" onClick={() => void controller.restore({ ws: detail.workspace, ref: voided.root })}>
            {root ? `Restore ${target}` : "Restore"}
          </Button>
        ) : undefined
      }
    >
      {detail.scaffoldUndone ? (
        <p className="m-0 mt-0.5 text-label text-text-secondary">Its scaffold was undone. Scaffold {detail.scaffoldUndone} again to make this task afresh.</p>
      ) : retractionOn(session, detail) ? null : (
        <p className="m-0 mt-0.5 text-label text-text-secondary">To restore it, turn on Retract mistaken output in Settings → Labs.</p>
      )}
    </DetailNotice>
  );
}
