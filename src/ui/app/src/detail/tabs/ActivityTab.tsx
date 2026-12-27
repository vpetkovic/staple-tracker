/**
 * Activity — the whole history of one issue in one column (STA-810 §5).
 *
 * Comments were always here. The other half — status transitions, claims and releases,
 * blocker wakes, subtree completions, document revisions, files — lived in the event log and
 * the revision table, where nobody looked. Merging them is the point: "the plan was
 * rewritten" and "and then it went back to todo" only mean something next to each other.
 *
 * The merge, the day grouping and the folding of runs live in ../timeline.ts; the data,
 * filter, order and comment draft in ./use-activity-tab.ts. This file is markup.
 *
 * ── How it reads ─────────────────────────────────────────────────────────────────────
 *
 *   filters      All, Comments, Status, Documents and files, with counts; the order at the
 *                right. Desk-sized chips, reached at 44px under a finger.
 *   comment box  directly under the filters (decision 4: newest first, box on top). A
 *                multi-line field; Enter sends, Shift+Enter breaks the line.
 *   timeline     cut into days. A comment is a filled bubble with the person and the time.
 *                Everything else is one quiet grey line on the rail. A run of the same kind
 *                by the same person folds into one line ("saved 3 checkpoints · 4:11, 4:16
 *                and 4:25 PM"); attached files show as a row of thumbnails.
 *
 * Times are relative inside today ("12 min ago") and a clock time on older days, where
 * the day heading already says the date. The exact instant is always in the tooltip.
 */
import { memo, useCallback, useRef, useState, type ChangeEventHandler, type KeyboardEvent, type KeyboardEventHandler, type ReactNode, type Ref } from "react";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  CirclePlus,
  CircleStop,
  Clock,
  Diamond,
  File as FileIcon,
  FileText,
  Link2,
  ListChecks,
  ListOrdered,
  MessageSquare,
  MonitorSmartphone,
  Paperclip,
  Play,
  ShieldCheck,
  Sparkles,
  Timer,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { Markdown } from "@/lib/markdown";
import { statusLabel } from "@/lib/settings";
import type { IssueAttachment } from "@/lib/types";
import { LoadingState } from "@/views/ViewChrome";
import { DetailEmptyState, DetailNotice, MemberChip, PersonDisc, RelativeTime, actorLabel, cn, formatExact, isWebAppActor } from "../parts";
import type { TimelineEntry, TimelineRun } from "../timeline";
import { useFileBytes } from "./file-bytes";
import { fileGroupId } from "./files";
import { openDetailTab } from "./open-tab";
import { ActorName, RetractActorContext, RetractActorDialog, type AskedActor } from "./RetractActorDialog";
import { RetractCommentDialog } from "./RetractCommentDialog";
import { ACTIVITY_FILTERS, useActivityTab, useCommentComposer, type ActivityProps, type ComposerProps } from "./use-activity-tab";
import "./tabs.css";

/**
 * Under a finger a small control is reached at 44px by an invisible area; it is drawn at desk
 * size (the touch ruling, §6). Shared with the Files tab's chips and shortcuts.
 */
export const REACH =
  "relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2 pointer-coarse:before:content-['']";

/**
 * A filter chip: 28px, a hairline, its count in the quietest grey. The pressed one fills.
 * `data-*` passes through so each tab keeps its own hook (`data-file-filter`, …).
 */
export function FilterChip({
  label,
  count,
  pressed,
  onClick,
  countProps,
  ...data
}: {
  label: string;
  count: number;
  pressed: boolean;
  onClick: () => void;
  countProps?: { [key: `data-${string}`]: string };
} & { [key: `data-${string}`]: string | undefined }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-label whitespace-nowrap motion-safe:transition-colors motion-safe:duration-150",
        REACH,
        pressed
          ? "border-border-strong bg-surface-sunken font-medium text-foreground"
          : "border-border text-text-secondary hover:bg-surface-hover hover:text-foreground",
      )}
      {...data}
    >
      {label}
      <span className="font-normal text-text-tertiary tabular-nums" {...countProps}>
        {count}
      </span>
    </button>
  );
}

/** `authorType` on a comment, or a guess from the handle for an event actor. */
function personKind(entry: TimelineEntry): "agent" | "human" {
  if (entry.authorType) return entry.authorType === "agent" ? "agent" : "human";
  return entry.actor && /[-_]/.test(entry.actor) ? "agent" : "human";
}

/** 3:04 PM, in the viewer's zone. */
const CLOCK = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const clock = (iso: string) => CLOCK.format(new Date(iso));
// "4:11, 4:16 and 4:25 PM": the list as the rest of the app writes it, no serial comma.
const LIST = new Intl.ListFormat("en-GB", { type: "conjunction" });
const MERIDIEM = /\s?[AP]M$/;

/**
 * The times of a folded run, earliest first: "4:11, 4:16 and 4:25 PM". The AM/PM is said once
 * when every time shares it. More than three reads as a span, "9:02 AM – 4:25 PM".
 */
export function clockList(isos: readonly string[]): string {
  const times = [...new Set([...isos].sort().map(clock))];
  if (times.length > 3) return `${times[0]} – ${times.at(-1)}`;
  const suffix = (time: string) => time.match(MERIDIEM)?.[0].trim() ?? "";
  const shared = times.every((time) => suffix(time) === suffix(times[0]!));
  return LIST.format(shared ? times.map((time, i) => (i < times.length - 1 ? time.replace(MERIDIEM, "") : time)) : times);
}

function When({ iso, today, now }: { iso: string; today: boolean; now: Date }) {
  // Mid-line, after "moved this to Backlog": "just now", not "Just now".
  if (today) return <RelativeTime iso={iso} now={now} inSentence className="text-label whitespace-nowrap text-text-tertiary" />;
  return (
    <time dateTime={iso} title={formatExact(iso) ?? undefined} className="text-label whitespace-nowrap text-text-tertiary">
      {clock(iso)}
    </time>
  );
}

/** When a run happened: one time when every entry shares it, else the list. */
function RunWhen({ entries, today, now }: { entries: readonly TimelineEntry[]; today: boolean; now: Date }) {
  const isos = entries.map((entry) => entry.at);
  const times = new Set(isos.map(clock));
  if (times.size === 1) return <When iso={entries[0]!.at} today={today} now={now} />;
  const sorted = [...isos].sort();
  return (
    <span
      title={`${formatExact(sorted[0]!) ?? ""} – ${formatExact(sorted.at(-1)!) ?? ""}`}
      className="text-label text-text-tertiary"
    >
      <span aria-hidden>· </span>
      {clockList(isos)}
    </span>
  );
}

const EVENT_ICON: Record<string, LucideIcon> = {
  "created this task": CirclePlus,
  "captured this idea": CirclePlus,
  "started working on it": Play,
  "stopped working on it": CircleStop,
};

/** The small glyph an event sits on. Status rows borrow the status glyph the list uses. */
function RailIcon({ entry }: { entry: TimelineEntry }) {
  if (entry.kind === "status" && entry.status) {
    return <StatusIcon status={entry.status} className="size-3.5" />;
  }
  const Icon =
    entry.kind === "checkpoint"
      ? Diamond
      : entry.kind === "revision"
        ? FileText
        : entry.eventKind === "file_attached" || entry.eventKind === "file_removed"
          ? Paperclip
          : entry.kind === "blocker"
            ? entry.summary.startsWith("all sub-tasks")
              ? ListChecks
              : Link2
            : (EVENT_ICON[entry.summary] ??
              (entry.summary.includes("estimate")
                ? Clock
                : entry.summary.includes("work session")
                  ? Timer
                  : entry.summary.includes("review")
                    ? ShieldCheck
                    : entry.summary.includes("queue")
                      ? ListOrdered
                      : entry.summary.includes("comment")
                        ? MessageSquare
                        : entry.eventKind === "evidence_recorded"
                          ? ListChecks
                          : Sparkles));
  return <Icon aria-hidden className={cn("size-3.5", entry.kind === "checkpoint" ? "text-foreground" : "text-text-tertiary")} />;
}

/** A document key or an identifier, set in a quiet filled tag inside the sentence. */
function Ref({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-[18px] items-center rounded-[5px] bg-surface-sunken px-1.5 align-[1px] text-label text-foreground">
      {children}
    </span>
  );
}

/** Words joined as a sentence would join them, each part a node: "plan and worklog". */
function joined(parts: ReactNode[]): ReactNode[] {
  return parts.flatMap((part, i) => {
    if (i === 0) return [part];
    return [i === parts.length - 1 ? " and " : ", ", part];
  });
}

/** What one event did, in words. A status row names the workspace's own label. */
function Sentence({ entry }: { entry: TimelineEntry }) {
  if (entry.kind === "status" && entry.status) {
    return (
      <span title={entry.from ? `from ${statusLabel(entry.from)}` : undefined}>
        moved this to <span className="font-medium text-foreground">{statusLabel(entry.status)}</span>
      </span>
    );
  }
  if (entry.kind === "checkpoint") return <span>saved a checkpoint</span>;
  if (entry.kind === "revision" && entry.document) {
    return (
      <span>
        updated <Ref>{entry.document.key}</Ref>
      </span>
    );
  }
  if (entry.kind === "blocker" && entry.chips?.length) {
    return (
      <span>
        {entry.summary} {joined(entry.chips.map((chip) => <Ref key={chip}>{chip}</Ref>))}
      </span>
    );
  }
  return <span>{entry.summary}</span>;
}

/** What a folded run did: "saved 3 checkpoints", "updated plan and worklog · 2 revisions". */
function RunSentence({ run }: { run: TimelineRun }) {
  const first = run.entries[0]!;
  if (first.kind === "revision") {
    const keys = [...new Set(run.entries.flatMap((entry) => (entry.document ? [entry.document.key] : [])))];
    return (
      <span>
        updated {joined(keys.map((key) => <Ref key={key}>{key}</Ref>))}{" "}
        <span className="text-text-tertiary">· {run.entries.length} revisions</span>
      </span>
    );
  }
  return <span>{run.summary}</span>;
}

/** The person behind an event, by name in the text colour. No disc: the rail holds the icon. */
function Actor({ entry }: { entry: TimelineEntry }) {
  return (
    <>
      {/* The member behind the change, from the device the server stamped on it, beside the
          agent string that is only ever free text. Absent outside a shared workspace. */}
      {entry.member ? (
        <>
          <MemberChip member={entry.member} />{" "}
        </>
      ) : null}
      {entry.actor ? (
        <ActorName
          actor={entry.actor}
          at={entry.at}
          data-person={entry.actor}
          data-person-kind={isWebAppActor(entry.actor) ? "web-app" : personKind(entry)}
          className="font-medium text-foreground"
        />
      ) : (
        <span className="font-medium text-foreground">Staple</span>
      )}
    </>
  );
}

/** One line on the rail: the icon, then a sentence that wraps like a sentence. */
function RailLine({ entry, kind, children, below }: { entry: TimelineEntry; kind: string; children: ReactNode; below?: ReactNode }) {
  return (
    <li data-timeline-kind={kind} className="relative flex items-start gap-2.5 py-1">
      <span className="relative z-[1] inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-card">
        <RailIcon entry={entry} />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        {/* Inline text with real spaces, so the line is one sentence when copied or read
            aloud ("vp moved this to Backlog just now"), not "vpmoved this to Backlog". */}
        <p className="m-0 text-body text-text-secondary [overflow-wrap:anywhere]">{children}</p>
        {below}
      </div>
    </li>
  );
}

/**
 * The files a run attached, as a row of thumbnails: four at most, then a `+N` tile. Each opens
 * the Files tab. A file removed since has nothing to show and is only counted.
 */
function AttachedFiles({ ids, workspace, attachments }: { ids: readonly string[]; workspace: string; attachments: readonly IssueAttachment[] }) {
  const byId = new Map(attachments.map((file) => [file.id, file]));
  const present = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  if (present.length === 0) return null;
  const shown = present.slice(0, 4);
  const more = ids.length - shown.length;
  return (
    <div data-activity-files="" className="mt-1.5 flex flex-wrap gap-1.5">
      {shown.map((file) => (
        <FileThumb key={file.id} file={file} workspace={workspace} />
      ))}
      {more > 0 ? (
        <button
          type="button"
          onClick={() => openDetailTab("files")}
          aria-label={`${more} more ${more === 1 ? "file" : "files"}. Open Files`}
          className="focus-ring inline-flex h-[46px] w-[72px] items-center justify-center rounded-md border border-border bg-surface-sunken text-label text-text-secondary hover:text-foreground"
        >
          +{more}
        </button>
      ) : null}
    </div>
  );
}

const THUMB =
  "focus-ring relative inline-flex h-[46px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-sunken text-text-tertiary";

/** Only a picture is fetched, lazily; any other file is a glyph and costs nothing. */
function FileThumb({ file, workspace }: { file: IssueAttachment; workspace: string }) {
  if (fileGroupId(file.mediaType) === "images") return <ImageThumb file={file} workspace={workspace} />;
  return (
    <button type="button" onClick={() => openDetailTab("files")} aria-label={`${file.filename}. Open Files`} title={file.caption || file.filename} className={THUMB}>
      <FileIcon aria-hidden className="size-4" />
    </button>
  );
}

function ImageThumb({ file, workspace }: { file: IssueAttachment; workspace: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const { loaded, error } = useFileBytes(workspace, file.id, { lazy: true, ref });
  return (
    <button ref={ref} type="button" onClick={() => openDetailTab("files")} aria-label={`${file.filename}. Open Files`} title={file.caption || file.filename} className={THUMB}>
      {loaded ? (
        <img src={loaded.url} alt="" className="absolute inset-0 size-full object-cover object-top" />
      ) : error ? (
        <FileIcon aria-hidden className="size-4" />
      ) : (
        <span aria-hidden className="absolute inset-0 bg-surface-sunken motion-safe:animate-pulse" />
      )}
    </button>
  );
}

/** A system event: one quiet line on the rail. */
export const EventRow = memo(function EventRow({
  entry,
  today,
  now,
  workspace,
  attachments,
}: {
  entry: TimelineEntry;
  today: boolean;
  now: Date;
  workspace?: string;
  attachments?: readonly IssueAttachment[];
}) {
  // A checkpoint or revision carries the author's own words about the change. The line says
  // "updated plan"; the words go underneath, quiet and clamped, the whole of them on hover.
  const note =
    (entry.kind === "revision" || entry.kind === "checkpoint") && entry.document
      ? entry.summary.replace(/^checkpoint · /, "")
      : null;
  const noteIsFallback = note !== null && entry.document && note === `wrote ${entry.document.key}`;
  return (
    <RailLine
      entry={entry}
      kind={entry.kind}
      below={
        note && !noteIsFallback ? (
          <p title={note} className="m-0 mt-0.5 line-clamp-2 text-label text-text-secondary [overflow-wrap:anywhere]">
            {note}
          </p>
        ) : entry.attachmentId && workspace && attachments ? (
          <AttachedFiles ids={[entry.attachmentId]} workspace={workspace} attachments={attachments} />
        ) : null
      }
    >
      <Actor entry={entry} /> <Sentence entry={entry} /> <When iso={entry.at} today={today} now={now} />
    </RailLine>
  );
});

/** A run folded into one line: "codex saved 3 checkpoints · 4:11, 4:16 and 4:25 PM". */
export function RunRow({
  run,
  today,
  now,
  workspace,
  attachments,
}: {
  run: TimelineRun;
  today: boolean;
  now: Date;
  workspace: string;
  attachments: readonly IssueAttachment[];
}) {
  const first = run.entries[0]!;
  const files = first.eventKind === "file_attached" ? run.entries.flatMap((entry) => (entry.attachmentId ? [entry.attachmentId] : [])) : [];
  return (
    <RailLine
      entry={first}
      kind={first.kind}
      below={files.length ? <AttachedFiles ids={files} workspace={workspace} attachments={attachments} /> : null}
    >
      <Actor entry={first} /> <RunSentence run={run} /> <RunWhen entries={run.entries} today={today} now={now} />
    </RailLine>
  );
}

/** Retract or Restore on a comment: quiet words at the bubble's top right, reached at 44px under a finger. */
function CommentAction({ label, onClick, disabled, ...data }: { label: string; onClick: () => void; disabled?: boolean } & { [key: `data-${string}`]: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn("focus-ring ml-auto shrink-0 rounded-[4px] text-label text-text-tertiary hover:text-foreground disabled:opacity-50", REACH)}
      {...data}
    >
      {label}
    </button>
  );
}

/**
 * A comment: a filled bubble with the person and the time on top, the words at reading size.
 * A retracted one is outlined instead of filled, its words struck through, and says under them
 * who retracted it, when and why.
 */
export const CommentRow = memo(function CommentRow({
  entry,
  today,
  now,
  action,
  disabled,
}: {
  entry: TimelineEntry;
  today: boolean;
  now: Date;
  /** Retract on a comment that stands, Restore on a retracted one. Absent while the experiment is off. */
  action?: (entry: TimelineEntry) => void;
  disabled?: boolean;
}) {
  const kind = personKind(entry);
  const { retraction } = entry;
  return (
    <li data-timeline-kind="comment" data-retracted={retraction ? "" : undefined} className="relative flex items-start gap-2.5 py-2">
      <span className="relative z-[1] flex size-6 shrink-0 rounded-full bg-card shadow-[0_0_0_3px_var(--card)]">
        {isWebAppActor(entry.actor) ? (
          // The web app's own actor is not a person with initials: the same device mark
          // the person chip uses, not a "UI" disc beside "Someone in the web app".
          <span
            aria-hidden
            data-person-disc="web-app"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-sunken text-text-secondary"
          >
            <MonitorSmartphone className="size-3.5" />
          </span>
        ) : (
          <PersonDisc name={entry.actor ?? "?"} kind={kind} size="md" />
        )}
      </span>
      <article className={cn("min-w-0 flex-1 rounded-[10px] px-3.5 py-2.5", retraction ? "border border-dashed border-border-strong" : "bg-surface-sunken")}>
        <header className="mb-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-label text-text-secondary">
          {entry.member ? <MemberChip member={entry.member} /> : null}
          {entry.actor ? (
            <ActorName actor={entry.actor} at={entry.at} className="min-w-0 truncate text-body font-semibold text-foreground" />
          ) : (
            <span className="min-w-0 truncate text-body font-semibold text-foreground">{actorLabel(entry.actor)}</span>
          )}{" "}
          {kind === "agent" ? (
            <>
              <span className="inline-flex h-4 items-center rounded-[4px] border border-border bg-card px-1.5 text-caption text-text-secondary">
                agent
              </span>{" "}
            </>
          ) : null}
          <span className="sr-only">commented </span>
          <When iso={entry.at} today={today} now={now} />
          {retraction ? (
            <span className="inline-flex h-4 items-center rounded-[4px] border border-border bg-card px-1.5 text-caption text-text-secondary">retracted</span>
          ) : null}
          {action ? (
            retraction ? (
              <CommentAction label="Restore" data-comment-restore="" onClick={() => action(entry)} disabled={disabled} />
            ) : (
              <CommentAction label="Retract" data-comment-retract="" onClick={() => action(entry)} disabled={disabled} />
            )
          ) : null}
        </header>
        {entry.body ? (
          <Markdown
            text={entry.body}
            className={cn(
              "activity-comment-body max-w-readable text-reading text-pretty [overflow-wrap:anywhere]",
              retraction ? "text-text-tertiary line-through" : "text-foreground",
            )}
          />
        ) : null}
        {retraction ? (
          <p className="m-0 mt-2 border-t border-border pt-2 text-label text-text-secondary [overflow-wrap:anywhere]">
            Retracted by <span className="font-medium text-foreground">{actorLabel(retraction.by)}</span>{" "}
            <RelativeTime iso={retraction.at} now={now} inSentence />
            {retraction.reason ? `: ${retraction.reason}` : ""}
          </p>
        ) : null}
      </article>
    </li>
  );
});

/**
 * The hook types its field as an input; the box is a textarea, which shares every member the
 * hook touches (value, focus, closest). Shift+Enter (and Alt+Enter) stays a line break; plain
 * Enter goes to the hook, which sends.
 */
function textareaProps(inputProps: ReturnType<typeof useCommentComposer>["inputProps"]) {
  const send = inputProps.onKeyDown as unknown as KeyboardEventHandler<HTMLTextAreaElement>;
  return {
    ref: inputProps.ref as unknown as Ref<HTMLTextAreaElement>,
    value: inputProps.value,
    onChange: inputProps.onChange as unknown as ChangeEventHandler<HTMLTextAreaElement>,
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === "Enter" && (event.shiftKey || event.altKey)) return;
      send(event);
    },
  };
}

function CommentComposer(props: ComposerProps) {
  const { composer, inputProps, buttonProps, error } = useCommentComposer(props);
  return (
    <div className="@container">
      <div
        ref={composer}
        data-activity-composer=""
        className="flex scroll-mb-3 flex-col gap-2 rounded-[10px] border border-border bg-card px-3 py-2.5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/25 motion-safe:transition-[border-color,box-shadow] motion-safe:duration-150"
      >
        <textarea
          {...textareaProps(inputProps)}
          rows={1}
          placeholder="Write a comment…"
          aria-label="Add a comment"
          aria-describedby={error ? "activity-composer-error" : undefined}
          className="field-sizing-content max-h-72 min-h-[22px] w-full resize-none border-0 bg-transparent p-0 text-[16px] leading-[22px] text-foreground outline-none placeholder:text-text-tertiary md:text-[14px]"
        />
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-label text-text-tertiary">Markdown</span>
          <span className="ml-auto hidden text-label text-text-tertiary @md:inline">Enter sends · Shift+Enter for a new line</span>
          <Button size="sm" className={cn("ml-auto h-7 px-2.5 @md:ml-1.5", REACH)} {...buttonProps}>
            Comment
          </Button>
        </div>
      </div>
      {error ? (
        <p id="activity-composer-error" role="alert" className="m-0 mt-1.5 text-body text-[var(--status-task-blocked)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const FILTER_WORDS: Record<string, string> = { comments: "comments", status: "status changes", docs: "document or file changes" };

export function ActivityTab(props: ActivityProps) {
  const { detail, workspace } = props;
  const { now, days, filter, setFilter, order, setOrder, counts, loading, empty, eventsError, revisionsError, retraction, composerProps } =
    useActivityTab(props);
  const attachments = detail.attachments ?? [];
  // Stable while the experiment stays on, so a keystroke or a poll redraws no comment.
  const latest = useRef(retraction);
  latest.current = retraction;
  const act = useCallback((entry: TimelineEntry) => {
    if (!entry.retraction) latest.current.ask(entry);
    else if (entry.commentId) void latest.current.restore(entry.commentId);
  }, []);
  const onComment = retraction.enabled ? act : undefined;
  const [askedActor, setAskedActor] = useState<AskedActor | null>(null);
  const OrderIcon = order === "newest" ? ArrowDownWideNarrow : ArrowUpNarrowWide;

  return (
    <div className="activity-tab w-full min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <div role="group" aria-label="Activity filters" className="flex min-w-0 flex-wrap items-center gap-1.5">
          {ACTIVITY_FILTERS.map(({ id, label }) => (
            <FilterChip key={id} data-activity-filter={id} label={label} count={counts[id]} pressed={filter === id} onClick={() => setFilter(id)} />
          ))}
          {retraction.count > 0 ? (
            <FilterChip data-activity-retracted="" label="Show retracted" count={retraction.count} pressed={retraction.shown} onClick={retraction.toggle} />
          ) : null}
        </div>
        <button
          type="button"
          data-activity-order={order}
          title={order === "newest" ? "Show the oldest first" : "Show the newest first"}
          onClick={() => setOrder(order === "newest" ? "oldest" : "newest")}
          className={cn(
            "focus-ring ml-auto inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-body text-text-secondary hover:bg-surface-hover hover:text-foreground",
            REACH,
          )}
        >
          <OrderIcon aria-hidden className="size-3.5" />
          {order === "newest" ? "Newest first" : "Oldest first"}
        </button>
      </div>

      <div className="mt-3.5">
        <CommentComposer key={detail.issue.id} {...composerProps} />
      </div>

      {/* A failed side-source degrades the thread, it does not replace it: the comments are
          already in hand, so keep rendering them and say what is missing. */}
      {eventsError || revisionsError ? (
        <div className="mt-4 flex flex-col gap-2">
          {eventsError ? (
            <DetailNotice role="alert" tone="blocked" title="The status and file history did not load." detail={eventsError.message} />
          ) : null}
          {revisionsError ? (
            <DetailNotice role="alert" tone="blocked" title="The document history did not load." detail={revisionsError.message} />
          ) : null}
        </div>
      ) : null}

      {/* A failed Restore has no dialog to show in; a failed Retract shows in its own. */}
      {retraction.error && !retraction.pending ? (
        <div className="mt-4">
          <DetailNotice role="alert" tone="blocked" title="The comment was not restored." detail={retraction.error} />
        </div>
      ) : null}
      {retraction.pending ? <RetractCommentDialog entry={retraction.pending} retraction={retraction} /> : null}
      {askedActor ? <RetractActorDialog asked={askedActor} workspace={workspace} onClose={() => setAskedActor(null)} onDone={composerProps.onSent} /> : null}

      {loading ? (
        <div className="mt-4">
          <LoadingState rows={3} />
        </div>
      ) : null}

      {empty ? (
        filter === "all" ? (
          <DetailEmptyState form="block" icon={<MessageSquare />} title="Nothing has happened yet" data-empty-size="pane">
            Comments, status changes, documents and files land here as one timeline, newest first.
          </DetailEmptyState>
        ) : (
          <DetailEmptyState className="mt-4">No {FILTER_WORDS[filter] ?? "activity"} yet.</DetailEmptyState>
        )
      ) : null}

      <RetractActorContext.Provider value={retraction.enabled ? setAskedActor : null}>
      {days.map((day) => (
        <section key={day.key} aria-label={day.label}>
          <h3 className="mt-[22px] mb-2 flex items-center gap-2.5 text-label font-medium text-text-secondary">
            <span>{day.label}</span>
            <span aria-hidden className="h-px flex-1 bg-border" />
          </h3>
          <ol className="activity-rail">
            {day.runs.map((run) => {
              const first = run.entries[0]!;
              if (first.kind === "comment") {
                return <CommentRow key={first.id} entry={first} today={day.today} now={now} action={onComment} disabled={retraction.busy} />;
              }
              if (run.entries.length === 1) {
                return <EventRow key={first.id} entry={first} today={day.today} now={now} workspace={workspace} attachments={attachments} />;
              }
              return <RunRow key={first.id} run={run} today={day.today} now={now} workspace={workspace} attachments={attachments} />;
            })}
          </ol>
        </section>
      ))}
      </RetractActorContext.Provider>

      {/* The drawer loads the latest page of comments. Say so where the reader runs out. */}
      {detail.commentPage && !empty ? (
        <p data-activity-older="" className="m-0 mt-4 flex items-center gap-2.5 text-label text-text-tertiary">
          <span aria-hidden className="h-px flex-1 bg-border" />
          Showing the latest {detail.comments.length} of {detail.commentPage.total} comments
          <span aria-hidden className="h-px flex-1 bg-border" />
        </p>
      ) : null}
    </div>
  );
}
