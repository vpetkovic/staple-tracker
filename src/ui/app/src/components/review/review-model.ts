/**
 * THE SOURCE REVIEW'S WORDS AND RULES (DESIGN-SPEC §4.10, C10), apart from the markup so they
 * can be tested on their own: which tickets ask for a decision, which can be ticked together,
 * what each row and the scope bar say, and what the answer applies to.
 */
import type { SourceChange, SourceChangeConsumer, SourceChangeFile } from "@/lib/types";

export type Consumer = SourceChangeConsumer;

/** `<workspace>:<ref>`: how a consumer is named in `for=` and in an answer. */
export function consumerKey(consumer: Pick<Consumer, "workspace" | "identifier">): string {
  return consumer.workspace ? `${consumer.workspace}:${consumer.identifier}` : consumer.identifier;
}

/** Whether a `for=` entry names this consumer: `exe:EXE-418`, `EXE-418` or its id. */
export function namesConsumer(entry: string, consumer: Consumer): boolean {
  const value = entry.trim();
  return value === consumerKey(consumer) || value === consumer.identifier || value === consumer.issueId
    || value.toUpperCase() === consumer.identifier.toUpperCase();
}

/** A ticket that still asks for an answer: behind, or may be behind while the release is a draft. */
export const asksForAnswer = (consumer: Consumer) => consumer.state === "behind" || consumer.state === "may_be_behind";

/** The two groups of the left column, in order: those that ask for a decision, then the rest. */
/** References in a stable, human order: `EXE-3` before `EXE-12`. */
export const byReference = (a: Pick<Consumer, "identifier" | "workspace">, b: Pick<Consumer, "identifier" | "workspace">) =>
  (a.workspace ?? "").localeCompare(b.workspace ?? "") || a.identifier.localeCompare(b.identifier, undefined, { numeric: true });

export function consumerGroups(change: Pick<SourceChange, "consumers" | "draft">) {
  const sorted = [...change.consumers].sort(byReference);
  const asking = sorted.filter(asksForAnswer);
  const rest = sorted.filter((consumer) => !asksForAnswer(consumer));
  return [
    { key: "behind", label: change.draft ? "May be behind" : "Behind", consumers: asking },
    { key: "current", label: "Current", consumers: rest },
  ].filter((group) => group.consumers.length > 0);
}

/**
 * The tickets chosen on arrival: those `for=` names, else the first that asks for an answer,
 * else the first. Several are kept only when they share one base, because the change is
 * measured from it.
 */
export function initialSelection(change: Pick<SourceChange, "consumers">, requested: readonly string[] = []): string[] {
  const sorted = [...change.consumers].sort(byReference);
  const named = sorted.filter((consumer) => requested.some((entry) => namesConsumer(entry, consumer)));
  const first = named[0] ?? sorted.find(asksForAnswer) ?? sorted[0];
  if (!first) return [];
  return [first, ...named.slice(1).filter((consumer) => consumer.baseCommit === first.baseCommit && asksForAnswer(consumer))].map(consumerKey);
}

/**
 * Can this row be ticked beside the current selection? Only tickets at the same base, because
 * the change is measured from that base. A decided ticket is chosen alone.
 */
export function canTickWith(consumer: Consumer, selected: readonly Consumer[]): boolean {
  if (!asksForAnswer(consumer)) return false;
  const anchor = selected[0];
  return !anchor || consumer.baseCommit === anchor.baseCommit;
}

/** Why a row cannot join the selection: `verified at r0, review it on its own`. */
export function separateBaseWords(consumer: Consumer): string {
  return `${consumer.state === "may_be_behind" ? "built" : "verified"} at ${consumer.baseLabel ?? "another revision"}, review it on its own`;
}

/** Toggle one ticket in a selection, keeping only tickets that share the anchor's base. */
export function toggleSelection(selected: readonly string[], consumers: readonly Consumer[], key: string): string[] {
  if (selected.includes(key)) return selected.length > 1 ? selected.filter((each) => each !== key) : [...selected];
  const chosen = consumers.filter((consumer) => selected.includes(consumerKey(consumer)));
  const next = consumers.find((consumer) => consumerKey(consumer) === key);
  if (!next) return [...selected];
  if (!canTickWith(next, chosen.filter(asksForAnswer))) return [key];
  return [...selected.filter((each) => chosen.some((consumer) => consumerKey(consumer) === each && asksForAnswer(consumer))), key];
}

/** "2 of 9 changed files match", or what a decided or spared row says in place of the count. */
export function standingWords(consumer: Consumer, toLabel: string | null): string {
  if (consumer.spared) return `${toLabel ?? "The change"} changed nothing it watches`;
  if (consumer.decidedLabel) return consumer.decidedLabel;
  if (consumer.state === "may_be_behind") return `built at ${consumer.baseLabel ?? "an earlier revision"}${consumer.watches.length ? "" : " · the whole source"}`;
  if (consumer.state === "behind" && consumer.matchedCount !== null && consumer.totalCount !== null) {
    return `${consumer.matchedCount} of ${consumer.totalCount} changed files match`;
  }
  if (consumer.state === "behind") return `at ${consumer.baseLabel ?? "an earlier revision"}`;
  return consumer.baseLabel ? `at ${consumer.baseLabel}` : "Current";
}

/** The ticket references as the form says them: "EXE-418", "EXE-418 and EXE-431", "EXE-1, EXE-2 and EXE-3". */
export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Who the scope bar speaks of: the one ticket, or "the 2 tickets". */
export function subjectOf(selected: readonly Consumer[]): string {
  return selected.length === 1 ? selected[0]!.identifier : `the ${selected.length} tickets`;
}

/** The scope bar: `2 of 9 changed files match what EXE-418 watches`, or the whole source. */
export function scopeWords(change: Pick<SourceChange, "matchedCount" | "totalFiles" | "watchesWholeSource">, selected: readonly Consumer[]): string {
  const total = change.totalFiles ?? 0;
  const files = `${total} changed ${total === 1 ? "file" : "files"}`;
  const subject = subjectOf(selected);
  const verb = selected.length === 1 ? "watches" : "watch";
  if (change.watchesWholeSource) return `${subject[0]!.toUpperCase()}${subject.slice(1)} ${verb} the whole source. ${files[0]!.toUpperCase()}${files.slice(1)}`;
  return `${change.matchedCount ?? 0} of ${files} match what ${subject} ${verb}`;
}

/** Nothing in scope changed: `Nothing changed in what EXE-418 watches. 9 files changed elsewhere.` */
export function nothingInScope(change: Pick<SourceChange, "matchedCount" | "totalFiles" | "watchesWholeSource">, selected: readonly Consumer[]): string | null {
  if (change.watchesWholeSource || change.matchedCount !== 0 || !change.totalFiles) return null;
  const subject = subjectOf(selected);
  return `Nothing changed in what ${subject} ${selected.length === 1 ? "watches" : "watch"}. ${change.totalFiles} ${change.totalFiles === 1 ? "file" : "files"} changed elsewhere.`;
}

/** The divider above the files outside the scope: `Outside what it watches · 7 files`. */
export function outsideWords(count: number, several: boolean): string {
  return `Outside what ${several ? "they watch" : "it watches"} · ${count} ${count === 1 ? "file" : "files"}`;
}

/** The files in scope, then those outside it. */
export function splitFiles(files: readonly SourceChangeFile[] | null) {
  const list = files ?? [];
  return { inside: list.filter((file) => file.inScope), outside: list.filter((file) => !file.inScope) };
}

/** The range pill: `r1 → r2`, the coalesced `r1 → r3`, or a draft `v1.20 → v1.21 draft`. */
export function rangeText(change: Pick<SourceChange, "fromLabel" | "toLabel">): string {
  if (change.fromLabel && change.toLabel && change.fromLabel !== change.toLabel) return `${change.fromLabel} → ${change.toLabel}`;
  return change.toLabel ?? change.fromLabel ?? "no revision yet";
}

/** The release a draft waits for: the contract's next release, else "the next release". */
export function nextReleaseOf(change: Pick<SourceChange, "source" | "toLabel">): string {
  const definition = change.source.definition as { kind: string; nextRelease?: string | null };
  if (definition.kind === "tags" && definition.nextRelease) return definition.nextRelease;
  const label = change.toLabel ?? "";
  return label.endsWith(" draft") ? label.slice(0, -" draft".length) : "the next release";
}

/** Line 2 of the head: `fds · main · 1 commit · a4f8c1d · merged in #58`. */
export function headFacts(change: Pick<SourceChange, "repo" | "branch" | "commitCount" | "headCommit" | "prNumber" | "draft" | "fromLabel" | "source">): string {
  const definition = change.source.definition as { kind: string; pattern?: string };
  const parts = [change.repo ?? null];
  if (change.draft) {
    parts.push(definition.pattern ? `tags ${definition.pattern}` : null);
    if (change.commitCount) parts.push(`${change.commitCount} ${change.commitCount === 1 ? "commit" : "commits"} past ${change.fromLabel ?? "the last release"}`);
    parts.push("not released");
  } else {
    parts.push(change.branch ?? null);
    if (change.commitCount) parts.push(`${change.commitCount} ${change.commitCount === 1 ? "commit" : "commits"}`);
    if (change.headCommit) parts.push(change.headCommit.slice(0, 7));
    if (change.prNumber) parts.push(`merged in #${change.prNumber}`);
  }
  return parts.filter(Boolean).join(" · ");
}

/** The foot's sentence for one ticket: `Done, verified at r1. It stays done.` */
export function footSentence(consumer: Consumer): string {
  const done = consumer.category === "done";
  const at = consumer.baseLabel ? ` at ${consumer.baseLabel}` : "";
  if (consumer.decidedLabel) return consumer.decidedLabel;
  if (done) return `Done, verified${at}. It stays done.`;
  if (consumer.state === "may_be_behind") return `Built${at}.`;
  return consumer.category === "active" || consumer.category === "review" ? `In progress, started${at}.` : `Not done, verified${at}.`;
}

/** The default title of a follow-up, editable in the preview. */
export function followUpTitle(consumer: Pick<Consumer, "identifier">, sourceName: string, to: string | null): string {
  return `Follow up ${sourceName}${to ? ` ${to}` : ""} in ${consumer.identifier}`;
}

/** "10:58" from an ISO time, for `Verified at r2 by claude at 10:58`. */
export function clockOf(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** What someone else's answer says in the form's place: `Verified at r2 by claude at 10:58`. */
export function answeredWords(existing: { kind: string; actor: string; at: string }, to: string | null): string {
  const word = existing.kind === "verify" ? `Verified at ${to ?? "this revision"}` : existing.kind === "not_affected" ? "Not affected" : "Follow-up filed";
  return `${word} by ${existing.actor} at ${clockOf(existing.at)}`;
}

/** The revision a moved source is at now, from the refusal: its detail, else its sentence. */
export function movedTo(error: { detail?: Record<string, unknown>; message?: string }): string | null {
  const current = error.detail?.currentRevision as { label?: string | null; tag?: string | null; number?: number | null } | undefined;
  const label = current?.label ?? current?.tag ?? (current?.number ? `r${current.number}` : null);
  if (label) return label;
  return /moved to (\S+?) while/.exec(error.message ?? "")?.[1] ?? null;
}
