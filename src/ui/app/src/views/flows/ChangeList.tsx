/** What one version changes of another: in words, and as the lines of the stored form. */
import { Minus, PencilLine, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { flowChanges } from "../../../../../core/flow-changes";
import { indentedJson } from "../../../../../core/flows/json-source";
import { readFlow } from "@/components/flows/flow-words";
import { TAP } from "@/components/flows/ticket-words";
import { diffBodies } from "@/detail/diff";
import { DocumentDiff } from "@/detail/DocumentDiff";
import { cn } from "@/lib/utils";

export function ChangeList({ changes, label }: { changes: readonly string[]; label: string }) {
  return (
    <ul role="list" aria-label={label} className="m-0 flex list-none flex-col divide-y rounded-lg border p-0" data-flow-changes="">
      {changes.map((change, index) => {
        const Icon = change.startsWith("Stage added") ? Plus : change.startsWith("Stage removed") ? Minus : PencilLine;
        return <li key={index} className="flex gap-2.5 px-3 py-2 text-body wrap-anywhere"><Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", Icon === Plus ? "text-[var(--plain-ok-fg)]" : Icon === Minus ? "text-[var(--plain-risk-fg)]" : "text-text-tertiary")} /><span>{change}</span></li>;
      })}
    </ul>
  );
}

/** In words from one text to another; null where there was none before. */
export const changesBetween = (from: string | null | undefined, to: string): readonly string[] => flowChanges(from ? readFlow(from) ?? "unread" : null, readFlow(to)).changes;

export function StoredDiff({ from, to, fromLabel, toLabel, open = false }: { from: string | null | undefined; to: string; fromLabel: string; toLabel: string; open?: boolean }) {
  const [shown, setShown] = useState(open);
  const diff = useMemo(() => (shown ? diffBodies(from ? `${indentedJson(from.trim())}\n` : "", `${indentedJson(to.trim())}\n`) : null), [shown, from, to]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {open ? null : <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)} className={cn(TAP, "focus-ring self-start rounded-sm text-label text-text-secondary underline decoration-border-strong underline-offset-4 hover:text-foreground")}>{shown ? "Hide the stored form" : "Show the stored form"}</button>}
      {diff ? <DocumentDiff key={`${fromLabel} ${toLabel}`} diff={diff} fromLabel={fromLabel} toLabel={toLabel} /> : null}
    </div>
  );
}
