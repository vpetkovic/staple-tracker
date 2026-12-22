/**
 * What an agent is told about coordination (DESIGN-SPEC C8, board 9-07): working
 * speculatively, overlapping another ticket's files, a contract revoked mid-claim, and a
 * release a person asked for. One source of words for the run brief, `get_task`,
 * `/api/agent-context` and the drawer's For agents tab. Pure: no reads, no clock.
 */
import type { SourceReviewMeta } from "./review-tasks.js";
import type { AgreementRevoked, SpeculativeContract } from "./resolver.js";

export type SpeculativeBrief = Pick<SpeculativeContract, "producerIdentifier" | "sourceName" | "revisionLabel" | "commitSha">;

export interface OverlapBrief {
  /** The other ticket changing the same files. */
  otherRef: string;
  /** Who holds it, when someone does. */
  otherAgent: string | null;
  files: readonly string[];
}

export type AgreementRevokedBrief = Pick<AgreementRevoked, "producerIdentifier" | "sourceName" | "state" | "by" | "reason">;

/** A person deferred this ticket because it overlaps another: release it at the next handoff. */
export interface ReleaseRequestedBrief {
  by: string;
  otherRef: string;
  files: readonly string[];
}

export interface CoordinationBriefContext {
  ref: string;
  /** Carried for surfaces that title the block; the block's own words do not use them. */
  milestoneTitle?: string | null;
  streamName?: string | null;
  reviews?: readonly SourceReviewMeta[];
  guidanceLines?: string[];
  speculative?: readonly SpeculativeBrief[] | null;
  overlaps?: readonly OverlapBrief[] | null;
  agreementRevoked?: readonly AgreementRevokedBrief[] | null;
  releaseRequested?: ReleaseRequestedBrief | null;
}

export type CoordinationSectionKind = "source_review" | "release_requested" | "agreement_revoked" | "speculative" | "overlap";

export interface CoordinationSection {
  kind: CoordinationSectionKind;
  /** The block as lines: a heading line where the spec has one, then its sentences. */
  lines: string[];
}

/** `A`, `A and B`, `A, B and C`. */
function listWords(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** A reason ends the sentence it is quoted in: drop its own closing stop. */
const clause = (text: string) => text.trim().replace(/[.!]+$/, "");

const shortSha = (sha: string | null | undefined) => sha ? sha.slice(0, 7) : null;

function speculativeLine(ref: string, item: SpeculativeBrief): string {
  const rev = item.revisionLabel;
  const sha = shortSha(item.commitSha);
  // A git label without a number is already the short commit: say it once.
  const at = rev ? ` ${rev}${sha && sha !== rev ? ` (${sha})` : ""}` : "";
  const producer = item.producerIdentifier;
  return `${ref} is built against ${item.sourceName}${at}, which ${producer} has agreed and not finished. `
    + `Do not treat ${producer} as done. If ${rev ?? "it"} changes you will be asked to check again.`;
}

function overlapLine(item: OverlapBrief): string {
  const who = item.otherAgent ? ` (${item.otherAgent})` : "";
  const which = item.files.length === 1 ? "that file" : "those files";
  return `${item.otherRef}${who} is changing ${listWords(item.files)} too. Keep your change to ${which} small and say so in your worklog.`;
}

function revokedSentence(item: AgreementRevokedBrief): string {
  const ref = item.producerIdentifier;
  if (item.state === "cancelled") return `${ref}${item.sourceName ? ` (${item.sourceName})` : ""} was cancelled.`;
  const on = item.sourceName ? `${item.sourceName} (${ref})` : ref;
  const why = item.reason?.trim() ? `: ${clause(item.reason)}` : "";
  return item.by ? `${item.by} revoked the agreement on ${on}${why}.` : `The agreement on ${on} was revoked${why}.`;
}

const STAYS = "Your claim stays intact; check with the team before finishing or release at your next handoff.";

export function matchSummary(counts: { matched: number | null; total: number | null }) {
  return counts.matched == null || counts.total == null ? null : `${counts.matched} of ${counts.total} changed files match`;
}

export function sourceReviewLine(review: SourceReviewMeta) {
  const { consumerRef, sourceName, sourceRef, fromLabel, toLabel, watches } = review;
  const summary = matchSummary(review);
  return `${consumerRef} is behind ${sourceName} (${sourceRef}), ${fromLabel} → ${toLabel}. `
    + `Watches ${watches.length ? watches.join(", ") : "the whole source"}.${summary ? " " + summary + "." : ""} `
    + `Inspect with source_change for ${consumerRef}. Use answer_source with expected ${toLabel}. `
    + "Choose verify with evidence, follow_up to file a ticket, or not_affected with a reason.";
}

/** The blocks that apply, most pressing first. Empty when nothing applies. */
export function coordinationGuidanceSections(ctx: CoordinationBriefContext): CoordinationSection[] {
  const sections: CoordinationSection[] = [];
  const release = ctx.releaseRequested;
  if (release) {
    sections.push({ kind: "release_requested", lines: [
      `Deferred. ${release.by} deferred ${ctx.ref} because it overlaps ${release.otherRef} on ${listWords(release.files)}. `
      + `Record a handoff and release ${ctx.ref} at your next handoff; it will be held until ${release.otherRef} is done.`,
    ] });
  }
  const revoked = ctx.agreementRevoked ?? [];
  if (revoked.length) {
    sections.push({ kind: "agreement_revoked", lines: [
      ["Its contract is no longer agreed.", ...revoked.map(revokedSentence), STAYS].join(" "),
    ] });
  }
  for (const review of ctx.reviews ?? []) sections.push({ kind: "source_review", lines: [sourceReviewLine(review)] });
  const speculative = ctx.speculative ?? [];
  if (speculative.length) {
    sections.push({ kind: "speculative", lines: ["You are working speculatively.", ...speculative.map(item => speculativeLine(ctx.ref, item))] });
  }
  const overlaps = (ctx.overlaps ?? []).filter(item => item.files.length > 0);
  if (overlaps.length) sections.push({ kind: "overlap", lines: ["Overlap.", ...overlaps.map(overlapLine)] });
  return sections;
}

/** Every block as one string each, for a payload's `guidanceLines`. */
export function coordinationGuidanceLines(ctx: CoordinationBriefContext): string[] {
  return coordinationGuidanceSections(ctx).map(section => section.lines.join("\n"));
}

/** The blocks as one text, separated by a blank line; empty when nothing applies. */
export function renderCoordinationBrief(ctx: CoordinationBriefContext | null | undefined): string {
  return ctx ? coordinationGuidanceLines(ctx).join("\n\n") : "";
}
