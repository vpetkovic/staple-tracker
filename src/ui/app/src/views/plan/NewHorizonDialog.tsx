/**
 * NEW HORIZON (Features, unified workflow): a name and an optional date. A name an archived
 * horizon still holds is offered two ways out instead of a refusal: rename the archived one to
 * "<Name> · <Mon YYYY>" (the month it finished) and create the new one, or restore the archived
 * one to the Roadmap instead.
 */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { HorizonData, PlanData } from "@/lib/plan-types";
import { useFieldText } from "@/lib/unified-workflow";
import type { Write } from "./plan-board";
import { DateField } from "./plan-parts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The archived horizon holding a name, case aside; null when none does. */
export function archivedNamed(plan: Pick<PlanData, "horizons">, name: string): HorizonData | null {
  const wanted = name.trim().toLowerCase();
  if (wanted === "") return null;
  return plan.horizons.find((horizon) => horizon.archived && horizon.name.trim().toLowerCase() === wanted) ?? null;
}

/** "Q3 · Sep 2026": the name the archived horizon takes, from the month it finished (else its date, else today). */
export function archivedRename(horizon: Pick<HorizonData, "name" | "shippedAt" | "date">, today: string): string {
  const day = horizon.shippedAt ?? horizon.date ?? today;
  return `${horizon.name} · ${MONTHS[Number(day.slice(5, 7)) - 1] ?? ""} ${day.slice(0, 4)}`;
}

export function NewHorizonDialog({ plan, write, open, onOpenChange }: { plan: Pick<PlanData, "horizons" | "today">; write: Write; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useFieldText("text-body");
  const clash = archivedNamed(plan, name);
  const close = () => {
    onOpenChange(false);
    setName("");
    setDate("");
  };
  const run = async (steps: Array<() => Promise<boolean>>) => {
    setBusy(true);
    for (const step of steps) {
      if (!(await step())) {
        setBusy(false);
        return;
      }
    }
    setBusy(false);
    close();
  };
  const create = () => write("horizon-create", { name: name.trim(), date: date || null });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy || clash) return;
    void run([create]);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="max-w-md" data-plan-new-horizon="">
        <DialogTitle>New horizon</DialogTitle>
        <DialogDescription>A horizon groups the features you mean to ship together.</DialogDescription>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input value={name} autoFocus onChange={(event) => setName(event.target.value)} placeholder="Name, e.g. Q2" aria-label="New horizon name" className={`h-9 min-w-0 flex-1 ${field}`} data-plan-new-horizon-name="" />
            <DateField value={date} onChange={(event) => setDate(event.target.value)} aria-label="New horizon date (optional)" className="h-9 rounded-md border bg-field px-2" />
          </div>
          {clash ? (
            <div className="flex flex-col gap-2 rounded-md border bg-surface-sunken p-3 text-label text-text-secondary" data-plan-new-horizon-clash={clash.identifier}>
              <p className="m-0">An archived horizon is called {clash.name}.</p>
              <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 justify-start py-1.5 text-left whitespace-normal" disabled={busy} onClick={() => void run([() => write("horizon-update", { ref: clash.id, name: archivedRename(clash, plan.today) }), create])} data-plan-new-horizon-rename="">
                Rename the archived one to {archivedRename(clash, plan.today)} and create
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-8 justify-start" disabled={busy} onClick={() => void run([() => write("horizon-unarchive", { ref: clash.id })])} data-plan-new-horizon-restore="">
                Restore it instead
              </Button>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || busy || clash !== null} data-plan-new-horizon-create="">
              Create
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
