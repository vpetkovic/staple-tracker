/**
 * A draft begun from a version since replaced. Saved as it is it would take back what the newer version
 * changed, so it is not published until that is taken in: the draft's own changes go on top of it, and what
 * both changed is listed to be looked at.
 */
import { useMemo, useState } from "react";
import type { FlowDetail } from "../../../../../../core/flow-actions";
import { readFlow } from "@/components/flows/flow-words";
import { TAP } from "@/components/flows/ticket-words";
import { Button } from "@/components/ui/button";
import { getFlowVersion, type AuthError } from "@/lib/api";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { ChangeList, changesBetween } from "../ChangeList";
import type { FlowEditor } from "./use-flow-editor";

const STRIP = "shrink-0 border-b border-[var(--plain-tight-border)] bg-[var(--plain-tight-bg)] px-page py-2 text-label";
const VERB = cn(TAP, "h-7 shrink-0 bg-card");

export function OlderStrip({ editor, detail, workspace, onAuthError }: { editor: FlowEditor; detail: FlowDetail; workspace: string; onAuthError: (error: AuthError) => void }) {
  const { olderThan, clashes, flow } = editor;
  const base = olderThan?.base ?? null;
  const read = useResource((signal) => getFlowVersion(workspace, detail.id, base!, signal), [workspace, detail.id, base], onAuthError, base ?? "", base === null, { stable: true });
  const [open, setOpen] = useState(false);
  const changes = useMemo(() => (olderThan && detail.stored && (base === null || read.data) ? changesBetween(read.data?.stored ?? null, detail.stored) : null), [olderThan, base, read.data, detail.stored]);
  const now = `v${detail.published?.number}`;
  if (olderThan) {
    return (
      <div role="status" className={STRIP} data-older-draft="">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="m-0 min-w-0 flex-1 basis-64 text-text-secondary">
            <span className="font-medium text-foreground">This draft starts from {base === null ? "before the first version" : read.data ? `v${read.data.number}` : "an older version"}; {now} was published since.</span> It is published once it takes {now} in.
            {read.error ? <span className="text-[var(--plain-risk-fg)]"> {read.error.message}</span> : null}
          </p>
          <Button type="button" variant="outline" size="sm" className={VERB} aria-expanded={open} disabled={!changes} onClick={() => setOpen(!open)}>{open ? "Hide" : `What ${now} changed`}</Button>
          <Button type="button" variant="outline" size="sm" className={VERB} disabled={editor.busy} onClick={editor.askDiscard}>Discard</Button>
          <Button type="button" size="sm" className={cn(TAP, "h-7 shrink-0")} disabled={!changes || editor.busy} onClick={() => editor.update(readFlow(read.data?.stored))}>Update the draft</Button>
        </div>
        {open && changes ? <div className="mt-2 max-h-48 overflow-y-auto rounded-lg bg-card"><ChangeList changes={changes} label={`What ${now} changed`} /></div> : null}
      </div>
    );
  }
  if (!clashes.length) return null;
  return (
    <div role="status" className={STRIP} data-draft-clashes={clashes.length}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="m-0 min-w-0 flex-1 basis-64 text-text-secondary"><span className="font-medium text-foreground">The draft is on {now} now.</span> {clashes.length === 1 ? "One thing was" : `${clashes.length} things were`} changed in both. Look at {clashes.length === 1 ? "it" : "each"} before you publish.</p>
        <Button type="button" variant="outline" size="sm" className={VERB} onClick={editor.settle}>Looks right</Button>
      </div>
      <ul role="list" className="m-0 mt-1.5 flex max-h-32 list-none flex-col gap-1 overflow-y-auto p-0">
        {clashes.map(({ stage, message }, index) => {
          const name = flow.stages.find(({ id }) => id === stage)?.name;
          return (
            <li key={index} className="wrap-anywhere">
              {name === undefined ? <span>{message}</span> : <><button type="button" onClick={() => editor.select({ stage: stage!, outcome: null })} className={cn(TAP, "focus-ring rounded-sm font-medium underline decoration-border-strong underline-offset-4")}>{name}</button>: {message}</>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
