/**
 * Activity — the whole history of one issue in one column.
 *
 * Comments were always here. The other half — status transitions, claims and releases,
 * blocker wakes, subtree completions, document revisions — lived in the event log and
 * the revision table, where nobody looked. Merging them is the point: "the plan was
 * rewritten" and "and then it went back to todo" only mean something next to each
 * other, in order.
 *
 * The merge and day grouping live in ../timeline.ts. The tab hook owns the data and controls.
 *
 * ── How it reads ─────────────────────────────────────────────────────────────────────
 *
 * A timeline, cut into days (Today / Yesterday / a date). Two kinds of row, and they are
 * meant to look different at a glance:
 *
 *   comment   a card: the person, when, and the words at reading size.
 *   event     one quiet line on the rail: an icon, the person, what happened in plain
 *             words ("moved to In progress"), and when.
 *
 * Times are relative inside today ("12 min ago") and a clock time on older days, where
 * the day heading already says the date. The exact instant is always in the tooltip.
 */
import { memo } from "react";
import {
  CirclePlus,
  CircleStop,
  Clock,
  ListOrdered,
  ShieldCheck,
  Timer,
  Diamond,
  FileText,
  Link2,
  ListChecks,
  MessageSquare,
  MonitorSmartphone,
  Play,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { Markdown } from "@/lib/markdown";
import { statusLabel } from "@/lib/settings";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { EmptyState } from "@/components/plain/States";
import { MemberChip, PersonChip, PersonDisc, RelativeTime, actorLabel, cn, formatExact, isWebAppActor } from "../parts";
import { Dot } from "./Dot";
import type { TimelineEntry } from "../timeline";
import { ACTIVITY_FILTERS, useActivityTab, useCommentComposer, type ActivityProps, type ComposerProps } from "./use-activity-tab";
import "./tabs.css";

/** `authorType` on a comment, or a guess from the handle for an event actor. */
function personKind(entry: TimelineEntry): "agent" | "human" {
  if (entry.authorType) return entry.authorType === "agent" ? "agent" : "human";
  return entry.actor && /[-_]/.test(entry.actor) ? "agent" : "human";
}

/** 3:04 PM, in the viewer's zone. */
const CLOCK = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const clock = (iso: string) => CLOCK.format(new Date(iso));

function When({ iso, today, now }: { iso: string; today: boolean; now: Date }) {
  // Mid-line, after "moved to Backlog ·": "just now", not "Just now".
  if (today) return <RelativeTime iso={iso} now={now} inSentence className="text-text-tertiary" />;
  return (
    <time dateTime={iso} title={formatExact(iso) ?? undefined} className="whitespace-nowrap text-text-tertiary">
      {clock(iso)}
    </time>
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
                    : Sparkles));
  return <Icon aria-hidden className={cn("size-3.5", entry.kind === "checkpoint" ? "text-foreground" : "text-text-tertiary")} />;
}

/** What happened, in words. A status row names the workspace's own label for the status. */
function Sentence({ entry }: { entry: TimelineEntry }) {
  if (entry.kind === "status" && entry.status) {
    return (
      <span title={entry.from ? `from ${statusLabel(entry.from)}` : undefined}>
        moved to <span className="font-medium text-foreground">{statusLabel(entry.status)}</span>
      </span>
    );
  }
  if (entry.kind === "checkpoint") {
    return <span className="text-foreground">saved a checkpoint</span>;
  }
  if (entry.kind === "revision" && entry.document) {
    return (
      <span>
        updated <span className="text-foreground">{entry.document.key}</span>
      </span>
    );
  }
  return <span>{entry.summary}</span>;
}

/** A system event: one quiet line on the rail. */
export const EventRow = memo(function EventRow({ entry, today, now }: { entry: TimelineEntry; today: boolean; now: Date }) {
  // Revision and checkpoint rows carry the author's own words about the change; the
  // sentence above already says "updated plan", so the words go underneath, quoted.
  const note =
    (entry.kind === "revision" || entry.kind === "checkpoint") && entry.document
      ? entry.summary.replace(/^checkpoint · /, "")
      : null;
  const noteIsFallback = note !== null && entry.document && note === `wrote ${entry.document.key}`;
  return (
    <li data-timeline-kind={entry.kind} className="activity-item relative flex gap-3 py-1.5">
      <span className="activity-node" data-status={entry.status}>
        <RailIcon entry={entry} />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        {/* Inline text, not a flex row: a long sentence wraps like a sentence, under the
            name, instead of dropping to a line of its own. */}
        <p className="text-body text-text-secondary [overflow-wrap:anywhere]">
          {/* The member behind the change, from the device the server stamped on it, beside
              the agent string that is only ever free text. Absent outside a shared workspace. */}
          {entry.member ? (
            <>
              <MemberChip member={entry.member} />{" "}
            </>
          ) : null}
          {entry.actor ? (
            <PersonChip name={entry.actor} kind={personKind(entry)} className="max-w-full" />
          ) : (
            <span className="font-medium text-foreground">Staple</span>
          )}{" "}
          {/* Real spaces between the parts, so the line is one sentence when copied or read
              aloud ("vp moved to Backlog · just now"), not "vpmoved to Backlog". */}
          <Sentence entry={entry} />
          {entry.chips?.length && entry.kind === "blocker"
            ? entry.chips.flatMap((chip) => [
                " ",
                <span key={chip} className="inline-block rounded-md bg-surface-sunken px-1.5 text-label text-text-secondary">
                  {chip}
                </span>,
              ])
            : null}
          <Dot />
          <When iso={entry.at} today={today} now={now} />
        </p>
        {note && !noteIsFallback ? (
          <p
            className={cn(
              "mt-1 text-body text-pretty [overflow-wrap:anywhere]",
              entry.kind === "checkpoint"
                ? "rounded-lg border-l-2 border-foreground/40 bg-surface-sunken px-3 py-1.5 text-foreground"
                : "text-text-secondary",
            )}
          >
            {note}
          </p>
        ) : null}
      </div>
    </li>
  );
});

/** A comment: a readable card with the person and the time on top. */
export const CommentRow = memo(function CommentRow({ entry, today, now }: { entry: TimelineEntry; today: boolean; now: Date }) {
  const kind = personKind(entry);
  return (
    <li data-timeline-kind="comment" className="activity-item relative flex gap-3 py-2">
      <span className="activity-node activity-node--person">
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
      <article className="min-w-0 flex-1 rounded-xl border border-border bg-surface-raised">
        <header className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 px-3.5 pt-2.5 text-body">
          {entry.member ? <MemberChip member={entry.member} /> : null}
          <span className="min-w-0 truncate font-medium text-foreground">{actorLabel(entry.actor)}</span>{" "}
          {kind === "agent" ? (
            <>
              <span className="rounded-md bg-surface-sunken px-1.5 text-caption text-text-secondary">agent</span>{" "}
            </>
          ) : null}
          <span className="text-text-tertiary">commented</span>
          <Dot />
          <When iso={entry.at} today={today} now={now} />
        </header>
        {entry.body ? (
          <Markdown text={entry.body} className="activity-comment-body max-w-readable px-3.5 pt-1 pb-3 text-reading [overflow-wrap:anywhere]" />
        ) : null}
      </article>
    </li>
  );
});

function CommentComposer(props: ComposerProps) {
  const { composer, inputProps, buttonProps, error } = useCommentComposer(props);
  return (
    <>
      <div
        ref={composer}
        data-activity-composer=""
        className="flex scroll-mb-3 items-center gap-2 rounded-xl border border-border bg-surface-raised p-1.5 pl-3 focus-within:border-ring/60"
      >
        <Input
          {...inputProps}
          placeholder="Write a comment…"
          aria-label="Add a comment"
          className="h-9 border-0 bg-transparent px-0 text-[14px] shadow-none focus-visible:ring-0 max-sm:h-10 dark:bg-transparent"
        />
        <Button className="shrink-0 max-sm:h-10" {...buttonProps}>
          Comment
        </Button>
      </div>
      {error ? <p className="text-body text-[var(--status-task-blocked)]">{error}</p> : null}
    </>
  );
}

export function ActivityTab(props: ActivityProps) {
  const { detail } = props;
  const { now, days, filter, setFilter, order, setOrder, counts, loading, empty, eventsError, revisionsError, composerProps } =
    useActivityTab(props);

  return (
    <div className="activity-tab w-full min-w-0 space-y-4">
      <div role="group" aria-label="Activity filters" className="flex flex-wrap items-center gap-1">
        {ACTIVITY_FILTERS.map(({ id, label }) => (
          <Button key={id} size="sm" variant={filter === id ? "secondary" : "ghost"}
            aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label} {counts[id]}
          </Button>
        ))}
        <Button className="ml-auto" size="sm" variant="ghost" onClick={() => setOrder(order === "newest" ? "oldest" : "newest")}>
          {order === "newest" ? "Newest first" : "Oldest first"}
        </Button>
      </div>
      {/* A failed side-source degrades the thread, it does not replace it: the comments
          are already in hand, so keep rendering them and say what is missing. */}
      {eventsError ? <ErrorState error={eventsError} /> : null}
      {revisionsError ? <ErrorState error={revisionsError} /> : null}

      {detail.commentPage ? (
        <p className="text-body text-text-secondary">
          Showing the latest {detail.comments.length} of {detail.commentPage.total} comments.
        </p>
      ) : null}
      {loading ? <LoadingState rows={3} /> : null}

      {empty ? (
        <EmptyState size="pane" icon={MessageSquare} title={filter === "all" ? "Nothing has happened here yet" : "No matching activity"}>
          Comments and changes show up as they come in.
        </EmptyState>
      ) : null}

      {days.map((day) => (
        <section key={day.key} aria-label={day.label} className="space-y-1">
          <h3 className="flex items-center gap-3 text-label font-medium text-text-secondary">
            <span>{day.label}</span>
            <span aria-hidden className="h-px flex-1 bg-border" />
          </h3>
          <ol className="activity-rail">
            {day.entries.map((entry) =>
              entry.kind === "comment" ? (
                <CommentRow key={entry.id} entry={entry} today={day.today} now={now} />
              ) : (
                <EventRow key={entry.id} entry={entry} today={day.today} now={now} />
              ),
            )}
          </ol>
        </section>
      ))}

      <CommentComposer key={detail.issue.id} {...composerProps} />
    </div>
  );
}
