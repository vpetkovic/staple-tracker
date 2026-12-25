/**
 * Every version of a flow and its draft: who published what, when and why. Two of them compare, in words
 * and then line by line. An older one comes back as a draft, so taking it back changes nothing agents
 * follow until it is published.
 */
import { History, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useState } from "react";
import type { FlowDetail, FlowVersionInfo } from "../../../../../core/flow-actions";
import { TAP } from "@/components/flows/ticket-words";
import { EmptyStateAction, LoadingState, ProblemState } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { compareFlow, getFlowVersions, restoreFlowVersion, type AuthError } from "@/lib/api";
import { useBackToClose } from "@/lib/back-to-close";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { changesWords } from "./edit/use-flow-editor";
import { ChangeList, changesBetween, StoredDiff } from "./ChangeList";
import { dayWords, flowName } from "./flows-model";

const DRAFT = "draft";
const CHIP = "inline-flex h-[18px] items-center rounded-[5px] border px-1.5 text-[11px] leading-none";

interface Row {
  readonly key: string;
  readonly number: number;
  readonly version: FlowVersionInfo | null;
}

/** The newest first. The draft is over them, and would be the next. */
export const versionRows = (versions: readonly FlowVersionInfo[], draft: boolean): Row[] => [
  ...(draft ? [{ key: DRAFT, number: versions.length + 1, version: null }] : []),
  ...[...versions].sort((a, b) => b.number - a.number).map((version) => ({ key: String(version.number), number: version.number, version })),
];

/** Two are compared, so a third takes the place of the one ticked first. */
export const ticked = (chosen: readonly string[], key: string): string[] => (chosen.includes(key) ? chosen.filter((each) => each !== key) : [...chosen, key].slice(-2));

export function VersionsSheet({ workspace, detail, version, unsaved, onClose, onOpenDraft, onRestored, onAuthError }: {
  workspace: string;
  detail: FlowDetail;
  /** The page's, so a version published elsewhere is listed. */
  version: number;
  /** Changes to the draft nobody saved: a version brought back takes their place, so it is said first. */
  unsaved: number;
  onClose: () => void;
  onOpenDraft: () => void;
  onRestored: () => void;
  onAuthError: (error: AuthError) => void;
}) {
  useBackToClose(true, onClose);
  const list = useResource((signal) => getFlowVersions(workspace, detail.id, signal), [workspace, detail.id, version], onAuthError, detail.id, false, { stable: true });
  const rows = versionRows(list.data?.versions ?? [], detail.draft !== null);
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  const current = rows.findIndex((row) => row.version?.current);
  // The version in effect and what it came after, or the draft and what it would replace.
  const start = detail.draft ? [DRAFT, rows[current]?.key] : [rows[current]?.key, rows[current + 1]?.key];
  const chosen = (picked ?? start.filter((key): key is string => key !== undefined)).filter((key) => rows.some((row) => row.key === key));
  const [older, newer] = rows.filter((row) => chosen.includes(row.key)).sort((a, b) => a.number - b.number || (a.key === DRAFT ? 1 : -1));
  const pair = older && newer ? [older.key, newer.key] as const : null;
  const compared = useResource((signal) => compareFlow(workspace, detail.id, pair![0], pair![1], signal), [workspace, detail.id, pair?.join(), detail.revision], onAuthError, `${detail.id} ${pair?.join()}`, !pair, { stable: true });

  const [restoring, setRestoring] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const restore = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      await restoreFlowVersion({ ws: workspace, flow: detail.id, version: restoring!.key, baseRevision: detail.revision, ...(detail.draft ? { replace: true } : {}) });
      onRestored();
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };
  const words = (row: Row) => (row.key === DRAFT ? "the draft" : `v${row.number}`);

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content data-versions-sheet="" className="staple-side-sheet fixed inset-y-0 right-0 z-50 flex w-[520px] max-w-full flex-col border-l bg-surface-overlay shadow-xl outline-none max-md:w-full max-md:border-l-0">
          <div className="flex h-14 shrink-0 items-center gap-2 border-b pr-3 pl-5 max-md:h-auto max-md:min-h-14 max-md:pt-[env(safe-area-inset-top)]">
            <DialogPrimitive.Title className="m-0 min-w-0 flex-1 truncate text-title font-semibold">Versions of {flowName(detail)}</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild><Button variant="ghost" size="icon-sm" aria-label="Close" className={TAP}><X aria-hidden /></Button></DialogPrimitive.Close>
          </div>
          <DialogPrimitive.Description className="sr-only">Tick two to compare them.</DialogPrimitive.Description>
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
            {list.error && !list.data ? <ProblemState title="The versions could not be loaded" message={list.error.message} action={<EmptyStateAction onClick={list.reload}>Try again</EmptyStateAction>} /> : !list.data ? <LoadingState rows={3} label="Loading the versions" /> : (
              <ul role="list" className="m-0 flex list-none flex-col divide-y rounded-lg border p-0">
                {rows.map((row) => {
                  const { key, number, version: held } = row;
                  const [author, at, note] = held ? [held.author, held.publishedAt, held.note] : [detail.draft!.author, detail.draft!.savedAt, null];
                  return (
                    <li key={key} data-version-row={key} className="flex items-start gap-2 pr-3 pl-3">
                      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 py-2.5">
                        <input type="checkbox" checked={chosen.includes(key)} onChange={() => setPicked(ticked(chosen, key))} aria-label={`Compare ${words(row)}`} className="mt-0.5 size-4 shrink-0 accent-foreground" />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body"><span className="font-medium">v{number}</span>{held ? null : <span className={cn(CHIP, "text-text-secondary")}>Draft</span>}{held?.current ? <span className={cn(CHIP, "border-[var(--plain-ok-border)] bg-[var(--plain-ok-bg)] text-[var(--plain-ok-fg)]")}>Current</span> : null}<span className="text-label text-text-tertiary">{author}{at ? ` · ${held ? "" : "saved "}${dayWords(at)}` : ""}</span></span>
                          <span className="mt-0.5 block text-label wrap-anywhere text-text-secondary">{held ? note : draftWords(detail)}</span>
                        </span>
                      </label>
                      {held === null ? <Button variant="ghost" size="xs" className={cn(TAP, "mt-2")} onClick={onOpenDraft}>Open</Button>
                        : held.current || detail.protected ? null : <Button variant="ghost" size="xs" className={cn(TAP, "mt-2 text-text-secondary")} aria-label={`Restore v${number} as a draft`} onClick={() => { setRestoring(row); setRefusal(null); }}>Restore</Button>}
                    </li>
                  );
                })}
              </ul>
            )}
            {pair ? (
              <section className="flex min-w-0 flex-col gap-2.5" data-compared={pair.join(" ")}>
                <h3 className="m-0 text-label font-medium text-text-tertiary">{words(older!)} → {words(newer!)}</h3>
                {compared.data ? (
                  <>
                    <ChangeList changes={compared.data.from.versionId === compared.data.to.versionId ? ["They say the same."] : changesBetween(compared.data.from.text, compared.data.to.text)} label="Changes" />
                    <StoredDiff key={pair.join()} open from={compared.data.from.text} to={compared.data.to.text} fromLabel={compared.data.from.label} toLabel={compared.data.to.label} />
                  </>
                ) : compared.error ? <p role="alert" className="m-0 text-label text-[var(--plain-risk-fg)]">{compared.error.message}</p> : <LoadingState rows={3} label="Comparing" />}
              </section>
            ) : rows.length > 1 ? <p className="m-0 text-label text-text-tertiary">Tick two to see what changed between them.</p> : null}
          </div>
          {restoring ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]" data-restoring={restoring.key}>
              <p role={refusal ? "alert" : undefined} className={cn("m-0 min-w-0 flex-1 basis-56 text-label", refusal ? "text-[var(--plain-risk-fg)]" : "text-muted-foreground")}>
                {refusal ?? `Restoring makes a draft. ${detail.published ? `Agents keep following v${detail.published.number} until you publish.` : ""}${detail.draft ? ` This replaces the draft saved ${dayWords(detail.draft.savedAt)}.` : ""}${unsaved ? ` Your ${changesWords(unsaved)} nobody saved ${unsaved === 1 ? "goes" : "go"} too.` : ""}`}
              </p>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRestoring(null)}>Cancel</Button>
              <Button variant={unsaved ? "destructive" : "outline"} size="sm" autoFocus={!unsaved} disabled={busy} onClick={() => void restore()}><History aria-hidden />{unsaved ? "Discard my changes and restore" : "Restore"} v{restoring.number}{unsaved ? "" : " as a draft"}</Button>
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}

function draftWords(detail: FlowDetail): string {
  const count = changesBetween(detail.stored, detail.draft!.stored).length;
  return detail.published ? `${count} ${count === 1 ? "change" : "changes"} since v${detail.published.number}` : "Never published";
}
