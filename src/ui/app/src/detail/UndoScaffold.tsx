/**
 * Undoing a scaffold made by mistake (src/core/unscaffold.ts): Undo scaffold… in the ⋯ of an epic
 * Scaffold made, while the workspace's `retraction` experiment is on.
 *
 * The dialog reads what it would take before it asks: the tasks it voids, what else goes and what
 * stays, or every reason it cannot be undone. The confirmation carries that reading's fingerprint,
 * so work filed or started meanwhile is read again instead of undone unseen. Afterwards the record
 * is the idea it was, at the same address.
 */
import { Loader2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { previewUnscaffold } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { useOptionalSession, type StapleSession } from "@/lib/session";
import type { IssueDetail, UnscaffoldPreview } from "@/lib/types";
import { planRecordOf } from "./plan-record";
import type { IssueActionsController } from "./use-issue-actions";
import { Listed, retractionOn } from "./VoidRecord";

/** Whether ⋯ offers Undo scaffold: the experiment is on, and Scaffold made this epic or tasks under it. */
export function unscaffoldOffered(session: Pick<StapleSession, "labs"> | null, detail: IssueDetail): boolean {
  return retractionOn(session, detail) && planRecordOf(detail)?.idea.scaffolded === true && !detail.issue.voided;
}

/** Undo scaffold in a ⋯ menu; nothing where it is not offered. */
export function UnscaffoldMenuItem({ detail, controller, className }: { detail: IssueDetail; controller: IssueActionsController; className?: string }) {
  const session = useOptionalSession();
  if (!unscaffoldOffered(session, detail)) return null;
  return (
    <DropdownMenuItem data-action="unscaffold" className={className} disabled={controller.busy} onSelect={controller.askUnscaffold}>
      <Undo2 aria-hidden />
      Undo scaffold…
    </DropdownMenuItem>
  );
}

const tasks = (n: number) => (n === 1 ? "1 task" : `${n} tasks`);

/** `APP-5 Checkout is the idea I-APP-3 again`, for each epic that goes back to being one. */
const becomes = (preview: UnscaffoldPreview): string[] =>
  [preview.root, ...preview.subIdeas].filter((record) => record.becomesIdea).map((record) => `${record.identifier ?? ""} ${record.title} is the idea ${record.number ?? ""} again`);

function Section({ title, of, rows }: { title: string; of: string; rows: string[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="grid gap-1.5" aria-label={title}>
      <h3 className="m-0 text-label font-medium text-foreground">{title}</h3>
      <Listed of={of} rows={rows} />
    </section>
  );
}

export function UnscaffoldDialog({ detail, controller }: { detail: IssueDetail; controller: IssueActionsController }) {
  const open = controller.undoingScaffold;
  const { issue, workspace } = detail;
  const [preview, setPreview] = useState<UnscaffoldPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const id = useId();

  const read = useCallback(async () => {
    try {
      setPreview(await previewUnscaffold({ ws: workspace, ref: issue.id }));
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
  const confirm = async () => {
    if (!preview || !reason.trim()) return;
    setProblem(null);
    const refusal = await controller.applyUnscaffold({ ws: workspace, ref: issue.id, reason: reason.trim(), expect: preview.fingerprint });
    if (refusal === null) return;
    // What it would take changed since it was read: show it as it is now, and ask again.
    if (refusal.code === "revision_conflict") {
      setProblem("This changed while you were reading it. Here it is as it stands now.");
      await read();
    } else setProblem(refusal.message);
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !controller.busy) controller.closeDialog(); }}>
      <DialogContent data-unscaffold-dialog={refused ? "refused" : "confirm"} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{refused ? `${issue.identifier}'s scaffold can't be undone` : `Undo the scaffold of ${issue.identifier}?`}</DialogTitle>
          <DialogDescription>
            {refused
              ? "Someone may have started on it, or added work of their own. Settle these first."
              : "For a scaffold that was a mistake. The plan stays, so you can correct it and scaffold again into fresh tickets. The voided ones do not come back."}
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
              <Section title={`Voids ${tasks(preview.records.length)}`} of="records" rows={preview.records.map((row) => `${row.identifier} ${row.title}`)} />
              <Section title="Also" of="removes" rows={[...becomes(preview), ...preview.removes]} />
              <Section title="Stays" of="keeps" rows={preview.keeps} />
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-reason`}>Reason</Label>
                <Textarea
                  id={`${id}-reason`}
                  autoFocus
                  required
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  className="text-base md:text-body"
                  placeholder="What was wrong with it"
                  data-unscaffold-reason=""
                />
              </div>
            </>
          ) : null}
          {problem ? <p className="m-0 text-label text-destructive wrap-anywhere" role="alert" data-unscaffold-problem="">{problem}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={controller.busy} onClick={controller.closeDialog}>{refused ? "Close" : "Cancel"}</Button>
            {refused ? null : (
              <Button type="submit" variant="destructive" disabled={preview === null || !reason.trim() || controller.busy} data-unscaffold-confirm="">
                Undo scaffold
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
