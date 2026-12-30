/**
 * The ticket card: one ticket as the `ui://staple/ticket` view draws it in an agent's thread.
 *
 * `ticketCard` reads everything the card shows in one place, and both halves of a
 * `show_ticket` answer come from it: `structuredContent.ticket` for a host that renders the
 * view, and `ticketCardText` for a host that does not. The card is a read: the buttons on it
 * (Approve, Request changes) call the ordinary gate tools through the host, which asks a
 * person first because those tools write.
 *
 * Two facts are read off what the tracker stores:
 *
 *   - the BRANCH is the ticket's branch field (`staple branch`), else the newest comment that
 *     follows the claim-time convention (`Branch pointer: branch feat/x, base 3f2a1bc.`,
 *     docs/working-a-ticket.md), or the shorter `working on branch feat/x (off main 3f2a1bc)`,
 *     read apart by `branchPointer` (core/ticket-branch.ts);
 *   - a criterion's MARK is the milestone goal check's verdict on a milestone; on any other
 *     ticket it is the check's verdict once a criterion was marked (`staple criteria --mark`),
 *     and until then "met" when the ticket is done and "open" before. The web UI's Done when
 *     list reads it the same way.
 *
 * The card's "Open in Staple" link is the web UI's deep link, `?ws=<slug>&issue=<REF>`, on
 * every destination this machine is told about (core/ui-destinations.ts): `STAPLE_UI_URL` when
 * it is set (`off` leaves the link out), else the port `staple ui` asks for first and the
 * optional tailnet address, with `openDestination` picking the one `url` carries. The links
 * reach the agent's context, so no credential, token, signed query or fragment rides along.
 */
import { readConfig } from "./config/file.js";
import { stapleHome } from "./config/home.js";
import { isIdeaNumber } from "./core/idea-numbers.js";
import { criteriaMarks } from "./core/criterion-marks.js";
import { MILESTONE_KIND } from "./core/milestones.js";
import { IDEA_KIND } from "./core/plan.js";
import type { RetractedDocument } from "./core/document-retraction.js";
import type { WorkspaceStore } from "./core/store.js";
import type { LinkedPullRequest } from "./core/integrations/link-store.js";
import { checksPhrase, type SubtreePullRequest, subtreePullRequests } from "./core/subtree-pull-requests.js";
import { branchPointer, ticketBranch } from "./core/ticket-branch.js";
import { nowIso, type GateDecision, type Issue, type IssueGate, type QueuedBy, type RetractedCommentNotes } from "./core/types.js";
import { configuredHumanName, DECISION_VIEWS } from "./mcp-view-actions.js";
import {
  destinationLines,
  destinationLinks,
  isLoopbackHost,
  preferredLink,
  preferredUiBase,
  resolveUiDestinations,
  sanitizeUiBase,
  type OpenDestinationLinks,
  type OpenDestinationPreference,
  type UiDestinations,
} from "./core/ui-destinations.js";

export { branchPointer };

export type CriterionMark = "met" | "unmet" | "open";

export interface TicketCard {
  /** The workspace slug, as the web UI's `ws` parameter names it. */
  workspace: string;
  identifier: string;
  title: string;
  status: { id: string; label: string; category: string };
  kind: { id: string; label: string };
  priority: string;
  assignee: string | null;
  criteria: Array<{ text: string; mark: CriterionMark }>;
  gate: IssueGate | null;
  /**
   * How the gate was decided, while it stands decided (approved or sent back): who, and the
   * view a person clicked in (`via`), null for an agent's approve_task. Null while pending.
   */
  decision: GateDecision | null;
  /** The pending gate above this ticket that keeps it out of the queue, if any. */
  queuedBy: QueuedBy | null;
  /** The open worker attempt, else the newest ended one; null before the first claim. */
  attempt: {
    ordinal: number;
    agent: string;
    state: string;
    current: boolean;
    startedAt: string;
    endedAt: string | null;
    outcome: string | null;
  } | null;
  branch: { name: string; base: string | null; author: string; at: string } | null;
  timing: { estimatedSeconds: number | null; elapsedSeconds: number | null };
  /** The web UI's deep link to this ticket on the preferred destination; null when the reader must choose or none is known. */
  url: string | null;
  /** This ticket's deep link on every destination Open in Staple may use, and which one `url` is. */
  destinations: OpenDestinationLinks;
  /**
   * What the card offers: the gate buttons show only while a gate is pending, and Restore on
   * each retracted comment only while the `retraction` experiment is on.
   */
  actions: { approve: boolean; requestChanges: boolean; restoreComments: boolean };
  /** The ticket's own linked pull requests, newest link last; [] when none. */
  pullRequests: LinkedPullRequest[];
  /** A parent's pull requests and every descendant's (core/subtree-pull-requests.ts); null on a ticket with no children. */
  subtreePullRequests: SubtreePullRequest[] | null;
  /** The ticket's description as stored (the edit form starts from it); null when it has none. */
  description: string | null;
  /** How many comments the ticket has, and the newest few, oldest first, each body capped. */
  comments: { total: number; latest: TicketCardComment[]; retracted: RetractedCommentNotes };
  /**
   * The person on this machine (config humanName) a click in a view is recorded under; null when
   * unset: a gate decision then falls to the gate's owner, and a comment or edit is refused.
   */
  person: string | null;
  /** Who voided it, when and why, and with which record; null on a record that is not voided. */
  voided: {
    by: string | null;
    at: string;
    reason: string | null;
    /** The record to restore: this one, or the one it was voided with. */
    root: string;
    /** The idea to scaffold again when the scaffold that made it was undone, and no restore brings it back; else null. */
    scaffoldUndone: string | null;
    /** Whether the card offers Restore: the retraction experiment is on, and a restore brings it back. */
    restorable: boolean;
  } | null;
  /** The documents retracted on the ticket, and whether the card offers Restore: never on a voided record. Absent unless asked for. */
  retracted?: { documents: RetractedDocument[]; restore: boolean };
  /** When this was read: the card's snapshot time, which its Refresh reads again. */
  asOf: string;
}

export interface TicketCardComment {
  id: string;
  author: string;
  authorType: string;
  body: string;
  /** The body was longer than the card carries; the whole comment is in the web UI and list_comments. */
  truncated: boolean;
  at: string;
}

/** How many of the newest comments, and of the newest retractions, the card carries, and how much of each body. */
export const CARD_COMMENTS = 5;
export const CARD_COMMENT_CHARS = 2000;

/** The newest comments, bounded: one count and one read of {@link CARD_COMMENTS} rows, and the same of what was retracted. */
function cardComments(store: WorkspaceStore, issueId: string): TicketCard["comments"] {
  const latest = store.latestComments(issueId, CARD_COMMENTS).map((comment) => ({
    id: comment.id,
    author: comment.author,
    authorType: comment.authorType,
    body: comment.body.length > CARD_COMMENT_CHARS ? comment.body.slice(0, CARD_COMMENT_CHARS) : comment.body,
    truncated: comment.body.length > CARD_COMMENT_CHARS,
    at: comment.createdAt,
  }));
  // Never a retracted comment's words: the card's answer reaches the agent, which must not read them.
  return { total: store.commentCount(issueId), latest, retracted: store.retractedCommentNotes(issueId, CARD_COMMENTS) };
}

/** The machine's humanName, or null when it is unset or config.json cannot be read (a read never fails on it). */
function cardPerson(): string | null {
  try {
    return configuredHumanName();
  } catch {
    return null;
  }
}

/**
 * Where Open in Staple may go, from `STAPLE_UI_URL` and this machine's config.json
 * (core/ui-destinations.ts). A config.json that cannot be read offers nothing.
 */
export function uiDestinations(env: NodeJS.ProcessEnv = process.env): UiDestinations {
  let config: { port: number; tailnetUrl: string; openDestination: OpenDestinationPreference } | null = null;
  if (!env.STAPLE_UI_URL?.trim()) {
    try {
      const loaded = readConfig(stapleHome()).config;
      config = { port: loaded.port, tailnetUrl: loaded.tailnetUrl, openDestination: loaded.openDestination };
    } catch {
      config = null;
    }
  }
  return resolveUiDestinations({ override: env.STAPLE_UI_URL, config });
}

/**
 * The web UI address the card links to without asking, without the ticket: the preferred
 * destination's base, or null when the link is off, unusable, or the reader must choose.
 */
export function stapleUiBase(env: NodeJS.ProcessEnv = process.env): string | null {
  return preferredUiBase(uiDestinations(env));
}

/** A caller's destinations: resolved, one base (a test's), or null for none. */
export function asUiDestinations(ui: UiDestinations | string | null): UiDestinations {
  if (ui === null) return { destinations: [], preferred: null, reason: "off" };
  if (typeof ui !== "string") return ui;
  const base = sanitizeUiBase(ui);
  return base === null
    ? { destinations: [], preferred: null, reason: "invalid" }
    : { destinations: [{ id: "configured", base, loopback: isLoopbackHost(new URL(base).hostname) }], preferred: "configured", reason: null };
}

/**
 * One ticket's links on every destination. An idea (`plan`) opens its Plan panel,
 * `<base>?ws=<slug>&issue=<REF>&view=plan`, where its planning lives.
 */
export function ticketDestinations(ui: UiDestinations | string | null, workspace: string, identifier: string, plan = false): OpenDestinationLinks {
  return destinationLinks(asUiDestinations(ui), (base) => {
    const url = new URL(ticketUrl(base, workspace, identifier));
    if (plan) url.searchParams.set("view", "plan");
    return url.href;
  });
}

/**
 * Whether Open in Staple takes this issue to the Plan rather than to its detail: an idea that
 * holds an idea number. A workspace where `idea` is an ordinary kind numbers its issues as
 * tickets, so they open as tickets.
 */
export function opensInPlan(issue: { kind: string; identifier: string }): boolean {
  return issue.kind === IDEA_KIND && isIdeaNumber(issue.identifier);
}

export { destinationLines };

/** `<base>?ws=<slug>&issue=<REF>`: the link form the web UI opens one ticket from. */
export function ticketUrl(base: string, workspace: string, identifier: string): string {
  const url = new URL(base);
  url.searchParams.set("ws", workspace);
  url.searchParams.set("issue", identifier);
  return url.href;
}

/** How many of a ticket's newest comments are searched for its branch pointer. */
const BRANCH_POINTER_WINDOW = 200;

/** The branch field when set (`staple branch`), else the newest branch-pointer comment as written. */
function cardBranch(store: WorkspaceStore, issueId: string): TicketCard["branch"] {
  const field = ticketBranch(store, issueId);
  if (field?.source === "field") return { name: field.name, base: field.base, author: field.setBy ?? "unknown", at: field.setAt ?? "" };
  return branchPointer(store.latestComments(issueId, BRANCH_POINTER_WINDOW));
}

/** Everything the ticket card shows, for one ticket. */
export function ticketCard(
  store: WorkspaceStore,
  ref: string,
  ui: UiDestinations | string | null = uiDestinations(),
  now: string = nowIso(),
  opts: { retracted?: boolean } = {},
): TicketCard {
  return store.readScope(() => {
    const issue = store.getIssue(ref);
    const status = store.getStatuses().find((candidate) => candidate.id === issue.status);
    const kind = store.getKinds().find((candidate) => candidate.id === issue.kind);
    const category = status?.category ?? issue.status;
    const texts = issue.acceptanceCriteria ?? [];
    let criteria: TicketCard["criteria"] = texts.map((text) => ({ text, mark: category === "done" ? "met" : "open" }));
    if (texts.length > 0) {
      try {
        // A milestone's criteria are always its goal check; a ticket's are its marks, once it has one.
        const check = issue.kind === MILESTONE_KIND ? store.milestones().get(issue.id).goal : criteriaMarks(store, issue);
        if (check) {
          criteria = check.criteria.map((criterion) => ({
            text: criterion.text,
            mark: criterion.verdict === "met" ? "met" : criterion.verdict === "unmet" ? "unmet" : "open",
          }));
        }
      } catch {
        // A check that cannot be read still leaves the criteria, unmarked.
      }
    }
    const gate = store.gate(issue.id);
    const summary = store.attemptSummary(issue.id);
    const shown = summary.current ?? summary.last;
    const timing = store.timing(issue.id);
    const destinations = ticketDestinations(ui, store.slug, issue.identifier, opensInPlan(issue));
    const comments = cardComments(store, issue.id);
    return {
      workspace: store.slug,
      identifier: issue.identifier,
      title: issue.title,
      status: { id: issue.status, label: status?.label ?? issue.status, category },
      kind: { id: issue.kind, label: kind?.label ?? issue.kind },
      priority: issue.priority,
      assignee: issue.assignee,
      criteria,
      gate,
      decision: store.gateDecision(issue.id),
      queuedBy: store.queuedBy(issue.id),
      attempt: shown
        ? {
            ordinal: shown.ordinal,
            agent: shown.agent,
            state: shown.state,
            current: summary.current !== null,
            startedAt: shown.startedAt,
            endedAt: shown.endedAt,
            outcome: shown.outcome,
          }
        : null,
      branch: cardBranch(store, issue.id),
      timing: {
        estimatedSeconds: timing.subtreePlan?.estimatedSeconds ?? timing.estimatedSeconds,
        elapsedSeconds: timing.activeSeconds,
      },
      url: preferredLink(destinations),
      destinations,
      actions: {
        approve: gate?.state === "pending",
        requestChanges: gate?.state === "pending",
        restoreComments: comments.retracted.total > 0 && !issue.voided && store.labFlagState("retraction").effective,
      },
      pullRequests: store.externalLinks().pullRequests([issue.id]).get(issue.id) ?? [],
      subtreePullRequests: subtreePullRequests(store, issue.id),
      description: issue.description && issue.description.trim() !== "" ? issue.description : null,
      comments,
      person: cardPerson(),
      voided: issue.voided ? cardVoid(store, issue, issue.voided) : null,
      ...(opts.retracted ? { retracted: { documents: store.retractedDocuments(issue.id), restore: !issue.voided && store.labFlagState("retraction").effective } } : {}),
      asOf: now,
    };
  });
}

/** `2h 05m`, `12m`, `40s`: how long, for a person. */
export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${String(rest).padStart(2, "0")}m`;
}

const GATE_WORDS: Record<string, string> = {
  pending: "pending",
  approved: "approved",
  changes_requested: "changes requested",
};

/** ` from the ticket card` when a person decided the gate in a view, else nothing. */
function decidedFrom(card: TicketCard): string {
  const via = card.decision?.via;
  if (!via) return "";
  const known = (DECISION_VIEWS as Record<string, { phrase: string }>)[via];
  return ` from ${known ? known.phrase : via.replace(/_/g, " ")}`;
}

function cardVoid(store: WorkspaceStore, issue: Issue, { by, at, reason, root: rootId }: NonNullable<Issue["voided"]>): NonNullable<TicketCard["voided"]> {
  const root = store.issuesById([rootId]).get(rootId);
  const scaffoldUndone = store.scaffoldUndone(issue.id);
  return { by, at, reason, root: root?.identifier ?? issue.identifier, scaffoldUndone, restorable: scaffoldUndone === null && store.labFlagState("retraction").effective };
}

/** Text on one line, cut at `max` characters with an ellipsis. */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The card as prose: the whole answer for a host without MCP Apps. */
export function ticketCardText(card: TicketCard): string {
  const lines = [`${card.identifier} ${card.title}`];
  if (card.voided) {
    const { by, at, reason, root, scaffoldUndone } = card.voided;
    lines.push(
      `VOIDED by ${by ?? "somebody"} on ${at.slice(0, 10)}${root === card.identifier ? "" : ` with ${root}`}: ${reason ?? "no reason recorded"}. ` +
        `It should never have existed: do not work on it. ` +
        (scaffoldUndone !== null ? `Its scaffold was undone; scaffolding ${scaffoldUndone} again makes the task afresh.` : `A person restores it on the card, in the web UI or with staple void restore ${root} --person.`),
    );
  }
  lines.push(
    [card.status.label, card.kind.label, `${card.priority} priority`, card.assignee ? `assigned to ${card.assignee}` : "unassigned"].join(" · "),
  );
  if (card.gate) {
    const gate = card.gate;
    lines.push(
      gate.state === "pending"
        ? `Gate pending: waiting on ${gate.owner}${gate.requestedBy ? ` (requested by ${gate.requestedBy})` : ""}. Approve with approve_task, or send it back with request_changes.`
        : `Gate ${GATE_WORDS[gate.state] ?? gate.state}${gate.resolvedBy ? ` by ${gate.resolvedBy}` : ""}${decidedFrom(card)} (owner ${gate.owner}).`,
    );
  }
  if (card.queuedBy) lines.push(`Queued behind ${card.queuedBy.identifier}, waiting on ${card.queuedBy.owner}.`);
  if (card.attempt) {
    const attempt = card.attempt;
    lines.push(`${attempt.current ? "Attempt" : "Last attempt"} #${attempt.ordinal} by ${attempt.agent}: ${attempt.state}${attempt.outcome ? ` (${attempt.outcome})` : ""}.`);
  }
  if (card.branch) lines.push(`Branch ${card.branch.name}${card.branch.base ? ` (base ${card.branch.base})` : ""}.`);
  // A parent's line is its whole subtree's, its own included, each naming its tickets; a leaf's its own.
  const said = (pr: LinkedPullRequest) => [`${pr.key} ${pr.state ?? "state unknown"}`, checksPhrase(pr.checks)].filter(Boolean).join(", ");
  if (card.subtreePullRequests?.length) {
    const each = card.subtreePullRequests.map((pr) => `${said(pr)} (${pr.tickets.map((t) => t.identifier).join(", ")})`);
    lines.push(`Pull requests: ${each.join("; ")}.`);
  } else if (card.subtreePullRequests === null && card.pullRequests.length) {
    lines.push(`Pull requests: ${card.pullRequests.map(said).join("; ")}.`);
  }
  const { estimatedSeconds, elapsedSeconds } = card.timing;
  if (estimatedSeconds !== null || elapsedSeconds) {
    lines.push(
      [
        estimatedSeconds !== null ? `Estimate ${formatDuration(estimatedSeconds)}` : "No estimate",
        `ran ${formatDuration(elapsedSeconds ?? 0)}`,
      ].join(", ") + ".",
    );
  }
  if (card.description) {
    lines.push("Description:", ...card.description.split("\n").map((line) => `  ${line}`));
  }
  if (card.comments.total > 0) {
    const shown = card.comments.latest.length;
    lines.push(
      `${card.comments.total} comment${card.comments.total === 1 ? "" : "s"}${shown < card.comments.total ? `, the newest ${shown}` : ""}:`,
      ...card.comments.latest.map(
        (comment) => `  ${comment.author} at ${comment.at.slice(0, 16).replace("T", " ")}: “${oneLine(comment.body, 300)}”${comment.truncated ? " (cut; list_comments has it all)" : ""}`,
      ),
    );
  }
  const { retracted } = card.comments;
  if (retracted.total > 0) {
    lines.push(
      `${retracted.total} retracted comment${retracted.total === 1 ? "" : "s"}${retracted.latest.length < retracted.total ? `, the newest ${retracted.latest.length}` : ""}. Only a person brings one back${card.actions.restoreComments ? "" : ", once the retraction experiment is on"}: staple comment restore <comment-id> --person, or Restore in the web UI.`,
      ...retracted.latest.map(
        (comment) => `  ${comment.id} by ${comment.author}, retracted by ${comment.retractedBy ?? "?"} at ${comment.retractedAt.slice(0, 16).replace("T", " ")}: ${oneLine(comment.reason ?? "no reason recorded", 300)}`,
      ),
    );
  }
  if (card.criteria.length > 0) {
    lines.push("Done when:");
    for (const criterion of card.criteria) {
      lines.push(`  ${criterion.mark === "met" ? "[x]" : criterion.mark === "unmet" ? "[!]" : "[ ]"} ${criterion.text}`);
    }
  }
  if (card.retracted) {
    const { documents, restore } = card.retracted;
    lines.push(documents.length > 0 ? "Retracted documents:" : "No document is retracted here.");
    for (const doc of documents) {
      lines.push(`  ${doc.key}, by ${doc.by ?? "unsigned"} at ${doc.at.slice(0, 16).replace("T", " ")}: “${oneLine(doc.reason ?? "no reason given", 300)}”`);
    }
    // The same decision for a host that draws no card, or draws no button on it.
    if (documents.length > 0) {
      lines.push(
        restore
          ? `The person can restore one that still fits this record with staple doc ${card.identifier} <key> --restore --person, or on the ticket's Documents tab in the web UI.`
          : card.voided
            ? "Restore the voided record first."
            : "Restoring is off while the retraction experiment is: only a person turns it on (staple labs on retraction --person).",
      );
    }
  }
  lines.push(...destinationLines(card.destinations));
  return lines.join("\n");
}
