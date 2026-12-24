/**
 * THE SOURCE REVIEW (DESIGN-SPEC §4.10, board 9-05; phone §4.14, board 9-08): one dialog for
 * "what changed" and for answering it. The head names the source and the range, the left column
 * lists the tickets that use it (Behind, then Current), the main column shows the change narrowed
 * to what the chosen tickets watch, and the foot answers it: Verify at r2, File follow-up or Not
 * affected. Nothing reopens a done ticket.
 *
 * The address names it (`?review=fds:FDS-41&to=r2&for=exe:EXE-418`, lib/session-url.ts), so a
 * link opens it over any page; SourceReviewMount owns that. This component reads the change,
 * keeps the selection and each ticket's half-typed answer, and re-reads after every answer.
 */
import { ArrowLeft, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Rev, SourceKindIcon } from "@/components/coordination/standing";
import { StatusIcon } from "@/components/task-list";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { getSourceChange } from "@/lib/api";
import { isTyping } from "@/lib/keyboard";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import type { ReviewRequest } from "@/lib/session-url";
import { statusCategory } from "@/lib/settings";
import type { SourceChange, SourceDefinition, StatusCategory } from "@/lib/types";
import { useIsDesk } from "@/lib/use-media";
import { cn } from "@/lib/utils";
import { emptyDraft, ReviewAnswer, type AnswerDraft, type AnswerKind } from "./ReviewAnswer";
import { ReviewFiles } from "./ReviewFiles";
import {
  asksForAnswer,
  canTickWith,
  consumerGroups,
  consumerKey,
  headFacts,
  initialSelection,
  nextReleaseOf,
  rangeText,
  separateBaseWords,
  standingWords,
  toggleSelection,
  type Consumer,
} from "./review-model";
import "./source-review.css";

/** The review remembers per browser whether "Show all files" was on (§6). */
const SHOW_ALL_KEY = "staple:review:show-all";
function readShowAll(): boolean {
  try {
    return localStorage.getItem(SHOW_ALL_KEY) === "1";
  } catch {
    return false;
  }
}
function writeShowAll(on: boolean) {
  try {
    if (on) localStorage.setItem(SHOW_ALL_KEY, "1");
    else localStorage.removeItem(SHOW_ALL_KEY);
  } catch {
    // private mode: the switch still works for this review
  }
}

/** The workspace part of `<workspace>:<ref>`, or null for a bare reference. */
const workspaceOf = (ref: string) => (ref.includes(":") ? ref.slice(0, ref.indexOf(":")) : null);

export function SourceReview({ request, onRequest, close }: { request: ReviewRequest; onRequest: (next: ReviewRequest) => void; close: () => void }) {
  const session = useSession();
  const desk = useIsDesk();
  // The write and the read go through a workspace this page serves: the first chosen ticket's, else the source's.
  const apiWs = workspaceOf(request.for?.[0] ?? "") ?? workspaceOf(request.source) ?? (session.ws || undefined);
  const [showAll, setShowAll] = useState(readShowAll);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [read, setRead] = useState<{ change?: SourceChange; error?: unknown; loading: boolean }>({ loading: true });
  const [nonce, setNonce] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>({});
  const [focusFile, setFocusFile] = useState(0);
  /** After an answer, the change keeps the range it was reviewed from until another ticket is chosen. */
  const [heldFrom, setHeldFrom] = useState<string | null>(null);
  const filesRef = useRef<HTMLDivElement>(null);
  const selectionKey = (selected ?? request.for ?? []).join(",");

  useEffect(() => {
    const controller = new AbortController();
    setRead((held) => ({ ...held, loading: true, error: undefined }));
    getSourceChange(
      {
        ws: apiWs, source: request.source, ...(heldFrom ? { from: heldFrom } : {}), ...(request.to ? { to: request.to } : {}),
        ...(selectionKey ? { for: selectionKey.split(",") } : {}), all: showAll,
      },
      controller.signal,
    )
      .then((change) => {
        if (controller.signal.aborted) return;
        setRead({ change, loading: false });
        setSelected((current) => current ?? initialSelection(change, request.for));
      })
      .catch((error) => {
        if (!controller.signal.aborted) setRead((held) => ({ ...held, error, loading: false }));
      });
    return () => controller.abort();
  }, [apiWs, request.source, request.to, selectionKey, showAll, nonce, heldFrom]);

  const change = read.change;
  // In the order the left column draws them: those asking for an answer first.
  const consumers = change ? consumerGroups(change).flatMap((group) => group.consumers) : [];
  const chosen = consumers.filter((consumer) => (selected ?? []).includes(consumerKey(consumer)));
  const draftKey = chosen.map(consumerKey).join(",");
  const draft = drafts[draftKey] ?? emptyDraft();
  const setDraft = useCallback((next: AnswerDraft) => setDrafts((all) => ({ ...all, [draftKey]: next })), [draftKey]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const choose = useCallback((keys: string[]) => {
    setSelected(keys);
    setHeldFrom(null);
    setFocusFile(0);
    onRequest({ source: request.source, ...(request.to ? { to: request.to } : {}), for: keys });
  }, [onRequest, request.source, request.to]);

  /** After an answer: re-read, keeping the range on screen. */
  const answered = useCallback(() => {
    if (read.change?.fromLabel && read.change.fromLabel !== read.change.toLabel) setHeldFrom(read.change.fromLabel);
    reload();
    session.refresh();
  }, [reload, session, read.change]);

  const toggleAll = () => {
    const next = !showAll;
    setShowAll(next);
    writeShowAll(next);
  };

  const stepTicket = (delta: number) => {
    if (!consumers.length) return;
    const at = consumers.findIndex((consumer) => consumerKey(consumer) === (selected ?? [])[0]);
    const next = consumers[(at + delta + consumers.length) % consumers.length]!;
    choose([consumerKey(next)]);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    const key = event.key;
    if (key === "j" || key === "k") {
      event.preventDefault();
      const heads = filesRef.current?.querySelectorAll<HTMLElement>("[data-review-file-head]") ?? [];
      if (!heads.length) return;
      const next = Math.max(0, Math.min(heads.length - 1, focusFile + (key === "j" ? 1 : -1)));
      setFocusFile(next);
      heads[next]?.focus();
      heads[next]?.scrollIntoView({ block: "nearest" });
    } else if (key === "[" || key === "]") {
      event.preventDefault();
      stepTicket(key === "]" ? 1 : -1);
    } else if (key === "a" || key === "A") {
      event.preventDefault();
      toggleAll();
    } else if (key === "v" || key === "f" || key === "n") {
      const kind: AnswerKind = key === "v" ? "verify" : key === "f" ? "follow_up" : "not_affected";
      event.preventDefault();
      setDraft({ ...draft, open: kind });
    }
  };

  const title = change?.source.name ?? "What changed";
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent
        showCloseButton={false}
        data-source-review=""
        data-review-layout={desk ? "desk" : "phone"}
        aria-describedby={undefined}
        className="sr-dialog flex flex-col gap-0 overflow-hidden p-0 max-md:top-0 max-md:max-h-dvh max-md:rounded-none"
        onKeyDown={onKeyDown}
        onEscapeKeyDown={(event) => {
          // Escape closes the form first, then the review.
          if (draft.open) {
            event.preventDefault();
            setDraft({ ...draft, open: null });
          }
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">What changed in {title}, and each ticket's answer to it.</DialogDescription>
        <ReviewHead change={change} request={request} desk={desk} close={close} />
        {change?.draft ? (
          <p className="m-0 flex items-center gap-2 border-b px-4 py-2 text-label text-text-secondary" data-review-draft="">
            <span aria-hidden className="verdict-dot" data-tone="hollow" />
            Unreleased. This can still change. Nothing is behind until {nextReleaseOf(change)} is tagged.
          </p>
        ) : null}
        {!desk && change && chosen.length ? (
          <PhoneChooser consumers={consumers} chosen={chosen[0]!} choose={(key) => choose([key])} toLabel={change.toLabel} />
        ) : null}
        <div className="sr-body">
          {desk ? (
            <aside className="sr-left" aria-label="Tickets that use it" data-review-consumers="">
              <p className="m-0 px-3 pt-3 pb-1 text-caption text-text-tertiary">Tickets that use it</p>
              {change ? (
                <ConsumerList change={change} selected={selected ?? []} choose={choose} />
              ) : read.error ? null : (
                <div className="flex flex-col gap-2 p-3" aria-hidden>
                  <Skeleton className="h-9" />
                  <Skeleton className="h-9" />
                </div>
              )}
            </aside>
          ) : null}
          <section className="sr-main" aria-label="What changed">
            {read.error && !change ? (
              <div className="flex flex-1 flex-col items-start gap-3 p-6 text-label" data-review-error="">
                <p role="alert" className="m-0 text-destructive">{describeRefusal(read.error).message}</p>
                <Button variant="outline" size="sm" onClick={close}>Close</Button>
              </div>
            ) : change && !consumers.length ? (
              <div className="flex flex-1 flex-col items-start gap-3 p-6 text-label" data-review-empty="">
                <p className="m-0 text-text-secondary">Nothing uses this source any more</p>
                <Button variant="outline" size="sm" onClick={close}>Close</Button>
              </div>
            ) : (
              <>
                <div className="sr-files" ref={filesRef}>
                  <ReviewFiles change={change} chosen={chosen} showAll={showAll} toggleAll={toggleAll} loading={read.loading} desk={desk} />
                </div>
                {change && chosen.length ? (
                  <ReviewAnswer
                    key={`${change.toLabel}:${draftKey}`}
                    change={change}
                    chosen={chosen}
                    ws={chosen[0]!.workspace ?? apiWs}
                    draft={draft}
                    setDraft={setDraft}
                    desk={desk}
                    onAnswered={answered}
                    onMoved={(to) => {
                      setDrafts({});
                      setHeldFrom(null);
                      onRequest({ source: request.source, to, for: chosen.map(consumerKey) });
                    }}
                    close={close}
                  />
                ) : null}
              </>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Line 1: icon, name, range pill, revoked; the source's ticket and the close button. Line 2: the facts. */
export function ReviewHead({ change, request, desk, close }: { change?: SourceChange; request: ReviewRequest; desk: boolean; close: () => void }) {
  const session = useSession();
  const kind = (change?.source.definition as SourceDefinition | undefined)?.kind ?? null;
  const source = change?.source;
  return (
    <header className="flex min-h-16 shrink-0 flex-col justify-center gap-0.5 border-b px-4 py-2" data-review-head="">
      <div className="flex min-w-0 items-center gap-2">
        {!desk ? (
          <Button variant="ghost" size="icon" className="-ml-2 size-8 min-h-0" aria-label="Back" onClick={close}>
            <ArrowLeft aria-hidden />
          </Button>
        ) : null}
        <SourceKindIcon kind={kind} className="size-4" />
        <strong className="min-w-0 truncate text-[15px] font-semibold" data-review-source-name="">{source?.name ?? request.source}</strong>
        {change ? (
          <Rev pill={{ state: change.draft ? "may_be_behind" : change.fromLabel && change.fromLabel !== change.toLabel ? "behind" : "current", text: rangeText(change) }} />
        ) : null}
        {change?.revoked ? (
          <span className="shrink-0 rounded-full border border-[var(--plain-tight-border)] px-2 text-caption text-[var(--plain-tight-fg)]" data-review-revoked="">Revoked</span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {source && desk ? (
            <span className="flex items-center gap-1.5 text-caption text-text-tertiary">
              from
              <button
                type="button"
                className="focus-ring rounded-full border px-2 py-0.5 font-mono text-caption text-text-secondary hover:bg-surface-hover"
                disabled={!source.workspace}
                onClick={() => source.workspace && session.open(source.workspace, source.identifier)}
                data-review-source-ticket={source.identifier}
              >
                {source.identifier}
              </button>
            </span>
          ) : null}
          {desk ? (
            <Button variant="ghost" size="icon" className="size-8 min-h-0" aria-label="Close" title="Close (Esc)" onClick={close} data-review-close="">
              <X aria-hidden />
            </Button>
          ) : null}
        </span>
      </div>
      {change ? <p className="m-0 truncate pl-6 font-mono text-caption text-text-tertiary max-md:pl-0" data-review-facts="">{headFacts(change)}</p> : null}
    </header>
  );
}

/** The left column: Behind (with checkboxes), then Current with each ticket's answer in place of its count. */
export function ConsumerList({ change, selected, choose }: { change: SourceChange; selected: string[]; choose: (keys: string[]) => void }) {
  const chosen = change.consumers.filter((consumer) => selected.includes(consumerKey(consumer)) && asksForAnswer(consumer));
  return (
    <div className="flex flex-col pb-3">
      {consumerGroups(change).map((group) => (
        <div key={group.key} role="group" aria-label={`${group.label} ${group.consumers.length}`} data-review-group={group.key}>
          <p className="m-0 px-3 pt-2 pb-1 text-caption font-medium tracking-wide text-text-tertiary uppercase">
            {group.label} {group.consumers.length}
          </p>
          {group.consumers.map((consumer) => {
            const key = consumerKey(consumer);
            const isSelected = selected.includes(key);
            const asks = asksForAnswer(consumer);
            const tickable = asks && (isSelected || canTickWith(consumer, chosen));
            return (
              <div
                key={key}
                className={cn("relative flex min-h-12 items-start gap-2 px-3 py-1.5", isSelected ? "bg-surface-hover" : "hover:bg-surface-hover/60")}
                data-review-consumer={consumer.identifier}
                data-state={consumer.state}
                data-selected={isSelected ? "" : undefined}
              >
                {isSelected ? <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-foreground" /> : null}
                {asks ? (
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0 accent-primary"
                    aria-label={`Choose ${consumer.identifier}`}
                    checked={isSelected && selected.length > 0}
                    disabled={!tickable}
                    onChange={() => choose(toggleSelection(selected, change.consumers, key))}
                    data-review-tick={consumer.identifier}
                  />
                ) : (
                  <span aria-hidden className="w-4 shrink-0" />
                )}
                <button
                  type="button"
                  className="focus-ring-inset min-w-0 flex-1 rounded-sm text-left"
                  onClick={() => choose([key])}
                  aria-pressed={isSelected}
                  aria-label={`${consumer.identifier} ${consumer.title ?? ""}`}
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-label">
                    <ConsumerStatus consumer={consumer} />
                    <span className="shrink-0 font-mono text-caption text-text-tertiary">{consumer.identifier}</span>
                    <span className="min-w-0 truncate">{consumer.title}</span>
                  </span>
                  <span className="block truncate pl-5 text-caption text-text-tertiary" data-review-standing="">
                    {asks && !tickable ? separateBaseWords(consumer) : standingWords(consumer, change.toLabel)}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      ))}
      {change.sparedCount > 0 ? (
        <p className="m-0 px-3 pt-3 text-caption text-text-tertiary" data-review-spared="">
          {change.sparedCount === 1 ? "1 ticket was not asked." : `${change.sparedCount} tickets were not asked.`} What {change.sparedCount === 1 ? "it watches" : "they watch"} did not change.
        </p>
      ) : null}
    </div>
  );
}

/** On a phone, the ticket in a compact chooser above the files: `EXE-418 · 1 of 2`, with previous and next. */
export function PhoneChooser({ consumers, chosen, choose, toLabel }: { consumers: Consumer[]; chosen: Consumer; choose: (key: string) => void; toLabel: string | null }) {
  const at = consumers.findIndex((consumer) => consumerKey(consumer) === consumerKey(chosen));
  const step = (delta: number) => choose(consumerKey(consumers[(at + delta + consumers.length) % consumers.length]!));
  return (
    <div className="flex min-h-12 items-center gap-2 border-b px-3 py-1.5" data-review-chooser="">
      <ConsumerStatus consumer={chosen} />
      <label className="relative min-w-0 flex-1">
        <span className="sr-only">Ticket</span>
        <select
          className="focus-ring w-full appearance-none truncate rounded-md bg-transparent py-1 pr-2 text-base md:text-body"
          value={consumerKey(chosen)}
          onChange={(event) => choose(event.target.value)}
          data-review-chooser-select=""
        >
          {consumers.map((consumer) => (
            <option key={consumerKey(consumer)} value={consumerKey(consumer)}>
              {consumer.identifier} {consumer.title ?? ""} · {standingWords(consumer, toLabel)}
            </option>
          ))}
        </select>
      </label>
      {consumers.length > 1 ? (
        <>
          <span className="shrink-0 text-caption text-text-tertiary tabular-nums">{at + 1} of {consumers.length}</span>
          <Button variant="ghost" size="icon" className="size-8 min-h-0" aria-label="Previous ticket" onClick={() => step(-1)}><ChevronLeft aria-hidden /></Button>
          <Button variant="ghost" size="icon" className="size-8 min-h-0" aria-label="Next ticket" onClick={() => step(1)}><ChevronRight aria-hidden /></Button>
        </>
      ) : null}
    </div>
  );
}

/** A ticket's status icon, from its category when the server sent one. */
function ConsumerStatus({ consumer }: { consumer: Consumer }) {
  const status = consumer.status ?? "todo";
  return <StatusIcon status={status} category={(consumer.category as StatusCategory | null) ?? statusCategory(status)} className="shrink-0" />;
}
