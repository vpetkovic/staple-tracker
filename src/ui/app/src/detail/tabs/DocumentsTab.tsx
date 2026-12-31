/**
 * Documents: the written output of the work (context, plan, spec, worklog), read as documents,
 * not as attachments. Screenshots, video, PDFs and logs are the Files tab. This tab stays on the
 * strip when nothing has been written yet.
 *
 * A picker with each document's revision, then a title row (author, when, which revision) with
 * Read or History and Copy at the right, then the body with no frame, in the drawer's own
 * reading column (STA-810 §5).
 *
 *   Read     the rendered markdown of any revision, with a restore affordance when what you
 *            are looking at is not the current one.
 *   History  the revisions as rows with Restore, then the difference between two of them, the
 *            words that changed marked inside the changed lines.
 *
 * Restore never rewrites history: it writes the old body forward as revision n+1, with
 * `baseRevision` set to what this page believed was current. If an agent wrote to the document
 * while you were reading it, the store answers revision_conflict and this tab says so instead of
 * quietly overwriting the agent.
 *
 * While the `retraction` experiment is on, Restore becomes Revert, which asks why, and a document
 * can be retracted: ./DocumentRetraction.tsx, which also lists the retracted ones under the rest.
 *
 * A document an agent wrote as base64 evidence reads as the file it holds, or as a flag when the
 * bytes do not match what it claims: ./EvidenceDocument.tsx.
 *
 * Diffing lives in ../diff.ts (pure) and ../DocumentDiff.tsx (presentation); selection, fetches
 * and writes in ./use-documents-tab.ts. This file is markup.
 */
import { Check, Copy, FileText, FileX2, History, RotateCcw, ScrollText } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/lib/markdown";
import type { DocumentRevision } from "@/lib/types";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { DocumentDiff } from "../DocumentDiff";
import { DetailEmptyState, DetailNotice, PersonChip, RelativeTime, cn } from "../parts";
import { contentLocked, hasNoNumber, planRecordOf } from "../plan-record";
import { RetractedDocuments, TakeBackDialog, useCanTakeBack, type TakeBack } from "./DocumentRetraction";
import { documentName, personKind } from "./document-names";
import { Dot } from "./Dot";
import { EvidenceDocument, evidencePartnerKey } from "./EvidenceDocument";
import { LinkedPageView, PagesPicker, PromoteDocument } from "./LinkedPages";
import type { TabProps } from "./registry";
import { useDocument, useDocumentsTab } from "./use-documents-tab";
import "./tabs.css";
import "./documents-plan.css";

/** Under a finger a small control is reached at 44px by an invisible area; it is drawn at desk size. */
const REACH = "relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2 pointer-coarse:before:content-['']";

/** Read or History, drawn as one segmented control. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 gap-0.5 rounded-lg bg-surface-sunken p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "focus-ring inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-label transition-colors duration-150",
            REACH,
            value === option.value
              ? "bg-card font-medium text-foreground shadow-[0_1px_2px_var(--elevation-weak),0_0_0_1px_var(--border)]"
              : "text-text-secondary hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Copies the body as written, Markdown and all; a check says it landed. */
export function CopyButton({ text }: { text: string | undefined }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : "Copy the document"}
      title="Copy the document"
      disabled={text === undefined}
      onClick={() => {
        if (text === undefined) return;
        void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined);
      }}
      className={cn(
        "focus-ring inline-flex size-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground disabled:opacity-40",
        REACH,
      )}
      data-document-copy=""
    >
      {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
    </button>
  );
}

/**
 * One document in the picker: its name, then its revision in the quietest register. The name is
 * the button; the revision sits beside it inside the same chip, and the button's hit area covers
 * the whole chip.
 */
function DocumentChip({ name, revision, instructions, selected, onSelect }: { name: string; revision: number; instructions: boolean; selected: boolean; onSelect: () => void }) {
  const revId = useId();
  return (
    <span
      className={cn(
        "relative inline-flex h-[30px] max-w-full min-w-0 items-center gap-1.5 rounded-lg border px-2.5 text-body transition-colors duration-150",
        selected
          ? "border-foreground font-medium text-foreground shadow-[inset_0_0_0_0.5px_var(--foreground)]"
          : "border-border text-text-secondary hover:bg-surface-hover hover:text-foreground",
      )}
      data-document-chip=""
    >
      {instructions ? <ScrollText aria-hidden className="size-3.5 shrink-0" /> : <FileText aria-hidden className="size-3.5 shrink-0" />}
      <button
        type="button"
        aria-pressed={selected}
        aria-describedby={revId}
        onClick={onSelect}
        className="min-h-0 min-w-0 truncate text-inherit outline-none after:absolute after:-inset-px after:rounded-lg after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring pointer-coarse:after:-inset-y-2"
      >
        {name}
        {instructions ? <span className="sr-only"> (instructions)</span> : null}
      </button>
      <span id={revId} className="shrink-0 text-caption font-normal text-text-tertiary tabular-nums">
        rev {revision}
      </span>
    </span>
  );
}

export function DocumentsTab(props: TabProps) {
  const { detail, workspace, refresh } = props;
  const canTakeBack = useCanTakeBack(workspace) && !contentLocked(detail);
  const [restoring, setRestoring] = useState<TakeBack | null>(null);
  return (
    <>
      <StandingDocuments {...props} canTakeBack={canTakeBack} />
      <RetractedDocuments documents={detail.retracted?.documents ?? []} canRestore={canTakeBack} onRestore={setRestoring} />
      {restoring ? (
        <TakeBackDialog
          take={restoring}
          workspace={workspace}
          issueId={detail.issue.id}
          onClose={() => setRestoring(null)}
          onDone={() => {
            setRestoring(null);
            refresh();
          }}
        />
      ) : null}
    </>
  );
}

function StandingDocuments({ canTakeBack, ...props }: TabProps & { canTakeBack: boolean }) {
  const view = useDocumentsTab(props);
  const { detail } = props;
  const select = (key: string) => {
    if (view.key === key) return;
    props.holdScroll?.();
    view.selectKey(key);
  };
  const chips = detail.documents.length ? detail.documents.map(doc => (
    <DocumentChip key={doc.key} name={documentName(doc.key, doc.title)} revision={doc.currentRevision}
      instructions={doc.instructions} selected={doc.key === view.key} onSelect={() => select(doc.key)} />
  )) : null;
  const picker = detail.pages ? <PagesPicker tab={props} selected={view.page} select={select}>{chips}</PagesPicker>
    : detail.documents.length > 1 ? <div role="group" aria-label="Documents" className="mb-[18px] flex flex-wrap gap-1.5">{chips}</div> : null;
  if (!view.key) {
    const cliRef = hasNoNumber(props.detail.issue)
      ? (planRecordOf(props.detail)?.idea.number ?? props.detail.issue.ideaNumber ?? null)
      : props.detail.issue.identifier;
    return (
      <DetailEmptyState
        action={picker ?? undefined}
        form="block"
        icon={<FileText />}
        title="No documents yet"
        command={cliRef ? `staple doc ${cliRef} plan --put plan.md` : undefined}
        data-empty-size="pane"
      >
        The context, plan, spec and worklog live here, each with its revisions. Agents write them as they work. Screenshots and other files are under Files.
      </DetailEmptyState>
    );
  }

  return (
    <div className="@container/docs w-full min-w-0" data-documents-tab="">
      {picker}
      {view.page ? <LinkedPageView key={view.page.pageId} tab={props} page={view.page} />
        : <DocumentView key={`${props.workspace}:${detail.issue.id}:${view.key}`} tab={props} docKey={view.key} view={view} canTakeBack={canTakeBack} />}
    </div>
  );
}

function DocumentView({ tab, docKey: key, view, canTakeBack }: { tab: TabProps; docKey: string; view: ReturnType<typeof useDocumentsTab>; canTakeBack: boolean }) {
  const { detail, workspace, holdScroll } = tab;
  const { mode } = view;
  // A switch of mode or document may make the tab shorter: hold the reader's place first.
  const setMode = (next: "read" | "history") => {
    if (next !== mode) holdScroll?.();
    view.setMode(next);
  };
  const {
    ref, locked, reading, setReading, range, setRange, arming, busy, writeError, meta, currentRevision,
    revisions, body, from, to, diff, openDiff, restore, readRevision, defaultFrom, reread,
  } = useDocument(tab, key, setMode);
  const [taking, setTaking] = useState<TakeBack | null>(null);

  const name = meta ? documentName(meta.key, meta.title) : documentName(key);
  const latestAuthor = revisions.data?.find((rev) => rev.revision === currentRevision)?.author ?? null;
  const author = mode === "read" && body.data ? body.data.author : latestAuthor;
  const keys = detail.documents.map((doc) => doc.key);
  const partnerKey = evidencePartnerKey(key, keys);
  const partnerMeta = partnerKey ? detail.documents.find((doc) => doc.key === partnerKey) : undefined;
  const revert = (revision: number) => setTaking({ verb: "revert", key, name, base: currentRevision, revision });
  const readRow = reading === null ? undefined : revisions.data?.find((rev) => rev.revision === reading);

  return (
    <>
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2.5 border-b border-border pb-3" data-document-head="">
        <div className="min-w-0 flex-1 @max-[30rem]/docs:basis-full">
          <h3 className="m-0 truncate text-title font-semibold text-foreground">{name}</h3>
          {meta ? (
            <p className="m-0 mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-label text-text-secondary">
              {author ? (
                <>
                  <PersonChip name={author} kind={personKind(author)} />
                  <Dot />
                </>
              ) : null}
              <span>
                Updated <RelativeTime iso={meta.updatedAt} inSentence />
                <Dot />
                revision {meta.currentRevision}
              </span>
              {mode === "history" && range ? (
                <>
                  <Dot />
                  <span>
                    comparing revision {range.from} with {range.to}
                  </span>
                </>
              ) : null}
              {meta.instructions ? (
                <>
                  <Dot />
                  <span
                    data-document-instructions=""
                    title="Handed to every ticket beneath this one"
                    className="inline-flex h-5 items-center rounded-full bg-surface-sunken px-2 text-caption text-text-secondary"
                  >
                    Instructions
                    <span className="sr-only">: handed to every ticket beneath this one</span>
                  </span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        {detail.pages && mode === "read" && reading === null && body.data && !body.data.evidence
          ? <PromoteDocument tab={tab} docKey={key} title={name} /> : null}
        <div className="flex shrink-0 items-center gap-1.5 @max-[30rem]/docs:basis-full @max-[30rem]/docs:justify-between">
          <Segmented
            label="Document view"
            value={mode}
            onChange={setMode}
            options={[
              { value: "read", label: "Read" },
              {
                value: "history",
                label: (
                  <>
                    History
                    {revisions.data ? <span className="font-normal text-text-tertiary tabular-nums">{revisions.data.length}</span> : null}
                  </>
                ),
              },
            ]}
          />
          <span className="inline-flex shrink-0 items-center">
            <CopyButton text={body.data?.body} />
            {canTakeBack && meta ? (
              <button
                type="button"
                aria-label={`Retract ${name}`}
                title="Retract the document"
                onClick={() => setTaking({ verb: "retract", key, name, base: currentRevision, instructions: meta.instructions })}
                className={cn("focus-ring inline-flex size-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground", REACH)}
                data-document-retract=""
              >
                <FileX2 aria-hidden className="size-4" />
              </button>
            ) : null}
          </span>
        </div>
      </header>

      {taking ? (
        <TakeBackDialog
          take={taking}
          workspace={workspace}
          issueId={detail.issue.id}
          onClose={() => setTaking(null)}
          onDone={() => {
            setTaking(null);
            reread();
          }}
        />
      ) : null}

      {writeError ? <DetailNotice tone="blocked" role="alert" title={writeError} className="mt-4" /> : null}

      {mode === "read" ? (
        <div className="pt-4" data-document-read="">
          {reading !== null && reading !== currentRevision ? (
            <DetailNotice
              tone="review"
              icon={<History />}
              className="mb-4"
              title={`You are reading revision ${reading}. The latest is revision ${currentRevision}.`}
              actions={
                <>
                  <Button size="sm" variant="ghost" onClick={() => setReading(null)}>
                    Back to latest
                  </Button>
                  {locked || readRow?.retracted ? null : canTakeBack ? (
                    <Button size="sm" variant="outline" onClick={() => revert(reading)}>
                      <RotateCcw aria-hidden className="size-3.5" />
                      Revert to this revision
                    </Button>
                  ) : (
                    <Button size="sm" variant={arming === reading ? "default" : "outline"} disabled={busy} onClick={() => void restore(reading)}>
                      <RotateCcw aria-hidden className="size-3.5" />
                      {arming === reading ? "Confirm restore" : "Restore this version"}
                    </Button>
                  )}
                </>
              }
            />
          ) : null}

          {body.error ? <ErrorState error={body.error} /> : null}
          {!body.data && body.loading ? <LoadingState rows={3} /> : null}
          {body.data ? (
            // No frame: the document is the drawer's reading column, not a box inside it.
            <article className="min-w-0" data-document-body="">
              {body.data.evidence ? (
                <EvidenceDocument
                  workspace={workspace}
                  issueRef={ref}
                  docKey={body.data.key}
                  revision={body.data.revision}
                  evidence={body.data.evidence}
                  name={name}
                  body={body.data.body}
                  partner={partnerKey ? { key: partnerKey, name: documentName(partnerKey, partnerMeta?.title) } : null}
                />
              ) : body.data.body.trim() ? (
                <Markdown text={body.data.body} className="staple-detail-prose staple-document-prose max-w-readable" />
              ) : (
                <p className="m-0 max-w-readable text-reading text-text-secondary">
                  {readRow?.retracted ? "This revision retracted the document." : "This revision is empty."}
                </p>
              )}
            </article>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3.5 pt-3.5" data-document-history="">
          {revisions.error ? <ErrorState error={revisions.error} /> : null}
          {!revisions.data && revisions.loading ? <LoadingState rows={2} /> : null}

          {revisions.data ? (
            revisions.data.length === 0 ? (
              <DetailEmptyState form="inline" icon={<History />}>
                No revisions yet.
              </DetailEmptyState>
            ) : (
              <ul aria-label="Revisions" className="list-none overflow-hidden rounded-[10px] border border-border p-0" data-document-revisions="">
                {revisions.data.map((rev) => (
                  <RevisionRow
                    key={rev.revision}
                    rev={rev}
                    current={rev.revision === currentRevision}
                    compared={range !== null && (rev.revision === range.from || rev.revision === range.to)}
                    restoring={arming === rev.revision}
                    busy={busy}
                    onRead={() => {
                      holdScroll?.();
                      readRevision(rev.revision);
                    }}
                    onDiff={() => openDiff(rev.revision)}
                    onRestore={() => (canTakeBack ? revert(rev.revision) : void restore(rev.revision))}
                    canRestore={!locked}
                    reverts={canTakeBack}
                  />
                ))}
              </ul>
            )
          ) : null}

          {revisions.data && revisions.data.length > 1 ? (
            <section aria-label="Compare revisions" className="min-w-0">
              {from.error ? <ErrorState error={from.error} /> : null}
              {to.error ? <ErrorState error={to.error} /> : null}
              {range === null ? (
                <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-surface-sunken px-3 py-2 text-label text-text-secondary">
                  <span className="min-w-0 flex-1">
                    See what changed between revision {defaultFrom} and {currentRevision}, or choose any two.
                  </span>
                  <Button size="sm" variant="outline" className="bg-card" onClick={() => setRange({ from: defaultFrom, to: currentRevision })}>
                    Show changes
                  </Button>
                </div>
              ) : diff ? (
                // Keyed by the range: other revisions start from one column with the unchanged lines folded.
                <DocumentDiff
                  key={`${range.from}:${range.to}`}
                  diff={diff}
                  fromLabel={`Revision ${range.from}`}
                  toLabel={`Revision ${range.to}`}
                  title={
                    <ComparePickers
                      revisions={revisions.data}
                      from={range.from}
                      to={range.to}
                      onChange={(next) => setRange(next)}
                      onClose={() => {
                        holdScroll?.();
                        setRange(null);
                      }}
                    />
                  }
                />
              ) : from.loading || to.loading ? (
                <LoadingState rows={2} />
              ) : null}
            </section>
          ) : null}
        </div>
      )}
    </>
  );
}

/** "Revision [2] → [3]": the two pickers that choose what the diff compares, and Close. */
export function ComparePickers({
  revisions,
  from,
  to,
  onChange,
  onClose,
}: {
  revisions: DocumentRevision[];
  from: number;
  to: number;
  onChange: (range: { from: number; to: number }) => void;
  onClose: () => void;
}) {
  const picker = (label: string, value: number, set: (value: number) => void) => (
    <span className="relative inline-flex h-6 items-center rounded-md border border-border bg-card pr-1 pl-1.5 has-[select:focus-visible]:ring-2 has-[select:focus-visible]:ring-ring">
      <select
        aria-label={label}
        value={value}
        onChange={(event) => set(Number(event.currentTarget.value))}
        className="h-full min-h-0 cursor-pointer appearance-none bg-transparent pr-3.5 font-sans text-label max-md:text-[16px] text-foreground tabular-nums outline-none"
      >
        {revisions.map((rev) => (
          <option key={rev.revision} value={rev.revision}>
            {rev.revision}
          </option>
        ))}
      </select>
      <svg aria-hidden viewBox="0 0 24 24" className="pointer-events-none absolute right-1 size-3 text-text-tertiary" fill="none" stroke="currentColor" strokeWidth={2}>
        <path d="m6 9 6 6 6-6" />
      </svg>
    </span>
  );
  return (
    <>
      <span>Revision</span>
      {picker("Diff from revision", from, (value) => onChange({ from: value, to }))}
      <span aria-hidden>→</span>
      {picker("Diff to revision", to, (value) => onChange({ from, to: value }))}
      <button
        type="button"
        onClick={onClose}
        className={cn("focus-ring h-6 rounded-md px-1.5 text-label text-text-secondary hover:bg-surface-hover hover:text-foreground", REACH)}
      >
        Close
      </button>
    </>
  );
}

/**
 * One revision: a mark when it is one of the two compared, its number (which reads it), who wrote
 * it and when, what it changed, then Compare with the one before and Restore. One that retracted
 * the document says so, and holds no text to go back to.
 */
export function RevisionRow({
  rev,
  current,
  compared,
  onRead,
  onDiff,
  onRestore,
  restoring,
  busy,
  canRestore,
  reverts = false,
  extra,
}: {
  rev: DocumentRevision;
  current: boolean;
  compared: boolean;
  onRead: () => void;
  onDiff: () => void;
  onRestore?: () => void;
  restoring?: boolean;
  busy?: boolean;
  canRestore?: boolean;
  /** Going back asks for a reason: the button says Revert. */
  reverts?: boolean;
  extra?: ReactNode;
}) {
  return (
    <li
      aria-current={current ? "true" : undefined}
      className={cn("border-t border-border px-3 py-2 first:border-t-0", current && "bg-surface-sunken")}
      data-document-revision={rev.revision}
    >
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <span
          aria-hidden
          className={cn("size-3.5 shrink-0 rounded-full", compared ? "border-4 border-foreground" : "border-[1.5px] border-border-strong")}
          data-document-compared={compared ? "" : undefined}
        />
        <button
          type="button"
          onClick={onRead}
          className={cn("focus-ring rounded-sm text-body text-foreground underline-offset-2 hover:underline", current && "font-semibold", REACH)}
        >
          Revision {rev.revision}
        </button>
        {current ? <span className="text-body text-text-secondary">current</span> : null}
        {rev.retracted ? <span className="inline-flex h-5 items-center rounded-full bg-surface-sunken px-2 text-caption text-text-secondary">Retracted</span> : null}
        <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2.5 gap-y-1">
          <span className="flex min-w-0 items-center gap-2 text-label text-text-secondary @max-[30rem]/docs:hidden">
            {rev.author ? <PersonChip name={rev.author} kind={personKind(rev.author)} /> : <span>Unknown author</span>}
            <span className="whitespace-nowrap text-text-tertiary">
              <RelativeTime iso={rev.createdAt} inSentence />
            </span>
          </span>
          {rev.revision > 1 ? (
            <Button size="sm" variant="ghost" className="h-7 px-2 text-label text-text-secondary" onClick={onDiff}>
              Compare with previous
            </Button>
          ) : null}
          {current || !canRestore || !onRestore || rev.retracted ? null : (
            <Button
              size="sm"
              variant={restoring ? "default" : "ghost"}
              disabled={busy}
              className={cn("h-7 px-2 text-label", !restoring && "text-foreground")}
              onClick={onRestore}
            >
              {reverts ? "Revert" : restoring ? "Confirm restore" : "Restore"}
            </Button>
          )}
        </span>
      </div>
      {/* In a narrow column who and when drop under the number. */}
      <p className="m-0 mt-0.5 hidden pl-6 text-label text-text-secondary @max-[30rem]/docs:block">
        {rev.author ?? "Unknown author"}
        <Dot />
        <RelativeTime iso={rev.createdAt} inSentence />
      </p>
      {rev.changeSummary ? <p className="m-0 mt-0.5 pl-6 text-label text-pretty text-text-secondary">{rev.changeSummary}</p> : null}
      {extra}
    </li>
  );
}
