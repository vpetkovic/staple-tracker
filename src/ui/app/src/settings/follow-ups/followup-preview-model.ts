/**
 * WHAT THE FOLLOW-UP SETTINGS DO, ON SAMPLE TICKETS. The model behind the live preview under
 * Settings → Follow-up findings (FollowUpPreview.tsx).
 *
 * Pure and browser-safe. Every decision is the store's own: the follow-up order is core's
 * `compareFollowUps`, which follow-ups a run takes and why it leaves the rest is core's
 * `planDrain`, and which priorities count as urgent is core's `DRAIN_HIGH_PRIORITIES`. Only the
 * sample tickets and the words are made here, so the preview cannot drift from what agents do.
 *
 * The sample: a plan of two epics, two follow-ups found while working on Epic A's tickets (one
 * high, one medium priority), and one ordinary backlog task. A run over Epic A is the run shown.
 */
import {
  compareFollowUps,
  DRAIN_HIGH_PRIORITIES,
  FOLLOW_UP_PICKUPS,
  FOLLOW_UP_RUN_CAP_MAX,
  FOLLOW_UP_RUN_POLICIES,
  planDrain,
  type FollowUpParkReason,
  type FollowUpPickup,
  type FollowUpProximity,
  type FollowUpRunPolicy,
} from "../../../../../core/follow-ups";
import type { IssuePriority } from "@/lib/types";

export const FOLLOW_UP_KEYS = {
  queuePolicy: "queue.policy",
  pickup: "queue.followUps",
  runs: "queue.followUpRuns",
  cap: "queue.followUpRunCap",
  urgent: "queue.followUpUrgentAttention",
  staleDays: "queue.followUpStaleDays",
} as const;

export type SampleQueuePolicy = "advisory" | "strict";

/** The registry's defaults, for a value that is neither drafted nor saved (never in practice). */
const DEFAULTS = { queuePolicy: "advisory" as SampleQueuePolicy, pickup: "off", runs: "park", cap: 3, urgent: true, staleDays: 14 } as const;
const STALE_DAYS_MAX = 365;
export const SAMPLE_PREFIX = "STA";

// ---------- the sample ----------

export interface SampleTicket {
  /** Stable across settings: what a row's motion between bands is keyed on. */
  key: string;
  ref: string;
  title: string;
}

export interface SampleFollowUp extends SampleTicket {
  priority: IssuePriority;
  proximity: FollowUpProximity;
  createdAt: string;
  /** The ticket whose work turned it up. */
  foundIn: string;
}

export interface Sample {
  epicA: SampleTicket;
  epicB: SampleTicket;
  followUps: SampleFollowUp[];
  backlog: SampleTicket;
  /**
   * The unqueued work in ordinary list order, follow-ups included: what `off` shows. A fixed
   * order of the sample's own, not a sort made here.
   */
  listOrder: string[];
}

/** A workspace's prefix, or STA when there is none to use. */
export function samplePrefix(prefix: string | null | undefined): string {
  const clean = (prefix ?? "").trim().toUpperCase();
  return /^[A-Z][A-Z0-9]{0,9}$/.test(clean) ? clean : SAMPLE_PREFIX;
}

export function sample(prefix?: string | null): Sample {
  const p = samplePrefix(prefix);
  const ticket = (n: number, title: string): SampleTicket => ({ key: `t${n}`, ref: `${p}-${n}`, title });
  const followUps: SampleFollowUp[] = [
    // Filed oldest first, so the band's order is visibly priority, not age.
    { ...ticket(88, "Retry edge"), priority: "medium", proximity: "active_commitment", createdAt: "2026-10-20T09:00:00.000Z", foundIn: `${p}-55` },
    { ...ticket(91, "Auth leak"), priority: "high", proximity: "active_commitment", createdAt: "2026-11-02T09:00:00.000Z", foundIn: `${p}-52` },
  ];
  return {
    epicA: ticket(50, "Epic A"),
    epicB: ticket(60, "Epic B"),
    followUps,
    backlog: ticket(12, "Cleanup logs"),
    listOrder: [`${p}-91`, `${p}-12`, `${p}-88`],
  };
}

/** The follow-ups in the order the store gives them (`compareFollowUps`). */
export function orderedFollowUps(s: Sample): SampleFollowUp[] {
  return [...s.followUps].sort((a, b) => compareFollowUps({ ...a, id: a.key }, { ...b, id: b.key }));
}

/** "high", "med": the pill's word. */
export function priorityWord(priority: IssuePriority): string {
  return priority === "medium" ? "med" : priority === "critical" ? "crit" : priority;
}

// ---------- reading the draft ----------

export function pickupOf(value: unknown): FollowUpPickup | null {
  return (FOLLOW_UP_PICKUPS as readonly unknown[]).includes(value) ? (value as FollowUpPickup) : null;
}

export function policyOf(value: unknown): FollowUpRunPolicy | null {
  return (FOLLOW_UP_RUN_POLICIES as readonly unknown[]).includes(value) ? (value as FollowUpRunPolicy) : null;
}

/** A whole number in `[0, max]`, or null for anything being typed that is not one yet. */
export function wholeIn(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

export function queuePolicyOf(value: unknown): SampleQueuePolicy | null {
  return value === "advisory" || value === "strict" ? value : null;
}

export interface PreviewSettings {
  queuePolicy: SampleQueuePolicy;
  pickup: FollowUpPickup;
  policy: FollowUpRunPolicy;
  cap: number;
  urgent: boolean;
  staleDays: number;
  /** Settings whose shown value is not usable yet, and which stand in with their saved value. */
  fallbacks: Array<"cap" | "staleDays">;
}

/**
 * The settings the preview draws: each shown (draft) value, or, while a number is being typed
 * and is not one yet, its saved value. Never throws on a half-typed field.
 */
export function previewSettings(read: (key: string) => unknown, saved: (key: string) => unknown = () => undefined): PreviewSettings {
  const fallbacks: PreviewSettings["fallbacks"] = [];
  const number = (which: "cap" | "staleDays", key: string, max: number, fallback: number) => {
    const shown = wholeIn(read(key), max);
    if (shown !== null) return shown;
    fallbacks.push(which);
    return wholeIn(saved(key), max) ?? fallback;
  };
  const urgent = read(FOLLOW_UP_KEYS.urgent);
  return {
    queuePolicy: queuePolicyOf(read(FOLLOW_UP_KEYS.queuePolicy)) ?? queuePolicyOf(saved(FOLLOW_UP_KEYS.queuePolicy)) ?? DEFAULTS.queuePolicy,
    pickup: pickupOf(read(FOLLOW_UP_KEYS.pickup)) ?? pickupOf(saved(FOLLOW_UP_KEYS.pickup)) ?? DEFAULTS.pickup,
    policy: policyOf(read(FOLLOW_UP_KEYS.runs)) ?? policyOf(saved(FOLLOW_UP_KEYS.runs)) ?? DEFAULTS.runs,
    cap: number("cap", FOLLOW_UP_KEYS.cap, FOLLOW_UP_RUN_CAP_MAX, DEFAULTS.cap),
    urgent: typeof urgent === "boolean" ? urgent : DEFAULTS.urgent,
    staleDays: number("staleDays", FOLLOW_UP_KEYS.staleDays, STALE_DAYS_MAX, DEFAULTS.staleDays),
    fallbacks,
  };
}

// ---------- 1. pickup order ----------

export type PreviewBandId = "plan" | "follow_up" | "unqueued";

export interface PreviewRow extends SampleTicket {
  /** Set on a follow-up, in any band: its priority and where it was found. */
  followUp: { priority: IssuePriority; word: string; foundIn: string } | null;
}

export interface PreviewBand {
  id: PreviewBandId;
  title: string;
  hint: string;
  rows: PreviewRow[];
}

const followUpRow = (f: SampleFollowUp): PreviewRow => ({
  key: f.key,
  ref: f.ref,
  title: f.title,
  followUp: { priority: f.priority, word: priorityWord(f.priority), foundIn: f.foundIn },
});

const plainRow = (t: SampleTicket): PreviewRow => ({ ...t, followUp: null });

/** The bands an agent asking for work meets, in order, under `pickup`. */
export function previewQueue(pickup: FollowUpPickup, s: Sample = sample()): PreviewBand[] {
  const plan: PreviewBand = { id: "plan", title: "Your plan", hint: "in your order", rows: [plainRow(s.epicA), plainRow(s.epicB)] };
  if (pickup === "band") {
    return [
      plan,
      { id: "follow_up", title: "Follow-ups", hint: "most urgent first", rows: orderedFollowUps(s).map(followUpRow) },
      { id: "unqueued", title: "Rest of the backlog", hint: "list order", rows: [plainRow(s.backlog)] },
    ];
  }
  const byRef = new Map<string, PreviewRow>([
    ...s.followUps.map((f) => [f.ref, followUpRow(f)] as const),
    [s.backlog.ref, plainRow(s.backlog)],
  ]);
  return [
    plan,
    { id: "unqueued", title: "Rest of the backlog", hint: "list order, follow-ups mixed in", rows: s.listOrder.map((ref) => byRef.get(ref)!) },
  ];
}

// ---------- 2. an autopilot run over Epic A ----------

export type RunStepKind = "work" | "take" | "leave" | "finish";

export interface RunStep {
  kind: RunStepKind;
  /** Stable across settings. */
  key: string;
  text: string;
  /** The follow-up this step is about. */
  ticket?: PreviewRow;
  /** "1 of 3", or why it is left: "policy", "limit reached". */
  tag?: string;
}

export interface RunPreview {
  steps: RunStep[];
  taken: number;
  left: number;
  cap: number;
  /** True when strict queue order parks would-be drains because Epic B still has ready plan work. */
  strictBlocked: boolean;
}

/** Why a run leaves a follow-up, as its tag says. `policy` reads as what the policy is. */
const LEAVE_WORDS: Record<Exclude<FollowUpParkReason, "policy">, string> = {
  cap: "limit reached",
  not_eligible: "not ready",
  out_of_order: "out of order",
};

function leaveWord(why: FollowUpParkReason, policy: FollowUpRunPolicy): string {
  if (why !== "policy") return LEAVE_WORDS[why];
  return policy === "park" ? "parked" : "not urgent";
}

/** What a run over Epic A does, step by step, under `policy`, `cap` and `queuePolicy`. */
export function previewRun(
  policy: FollowUpRunPolicy,
  cap: number,
  s: Sample = sample(),
  queuePolicy: SampleQueuePolicy = "advisory",
): RunPreview {
  const ordered = orderedFollowUps(s).map((f) => ({ ...f, issueId: f.key, eligible: true, held: false }));
  const planned = planDrain(ordered, policy, cap, new Set());
  const strictBlocked = queuePolicy === "strict" && planned.take.length > 0;
  const take = strictBlocked ? [] : planned.take;
  const parked = strictBlocked
    ? [...planned.take.map((f) => ({ ...f, why: "out_of_order" as FollowUpParkReason })), ...planned.parked]
    : planned.parked;
  const steps: RunStep[] = [{ kind: "work", key: "work", text: `Works ${s.epicA.title}'s tickets` }];
  take.forEach((f, index) =>
    steps.push({ kind: "take", key: `take-${f.key}`, text: `Takes ${f.ref} ${f.title}`, ticket: followUpRow(f), tag: `${index + 1} of ${cap}` }),
  );
  for (const f of parked) {
    steps.push({ kind: "leave", key: `leave-${f.key}`, text: `Leaves ${f.ref} ${f.title}`, ticket: followUpRow(f), tag: leaveWord(f.why, policy) });
  }
  steps.push({
    kind: "finish",
    key: "finish",
    text:
      parked.length === 0
        ? "Finishes"
        : `Finishes and lists ${parked.length === 1 ? "1 follow-up" : `${parked.length} follow-ups`} for you`,
  });
  return { steps, taken: take.length, left: parked.length, cap, strictBlocked };
}

// ---------- 3. the Inbox ----------

export interface InboxLine {
  key: string;
  ref: string;
  title: string;
  priority: IssuePriority;
  word: string;
  /** "now", "after 14 days", or "never". */
  when: string;
  tone: "now" | "later" | "never";
}

/** When each sample follow-up shows up in the Inbox: the store's urgent and stale rules. */
export function previewInbox(urgent: boolean, staleDays: number, s: Sample = sample()): InboxLine[] {
  return orderedFollowUps(s).map((f) => {
    const now = urgent && DRAIN_HIGH_PRIORITIES.includes(f.priority);
    const tone: InboxLine["tone"] = now ? "now" : staleDays > 0 ? "later" : "never";
    const when = now ? "now" : staleDays > 0 ? `after ${staleDays === 1 ? "1 day" : `${staleDays} days`}` : "never";
    return { key: f.key, ref: f.ref, title: f.title, priority: f.priority, word: priorityWord(f.priority), when, tone };
  });
}

// ---------- the one sentence a screen reader hears ----------

export function previewSummary(settings: PreviewSettings, s: Sample = sample()): string {
  const bands = previewQueue(settings.pickup, s);
  const run = previewRun(settings.policy, settings.cap, s, settings.queuePolicy);
  const inbox = previewInbox(settings.urgent, settings.staleDays, s);
  const pickup =
    settings.pickup === "band"
      ? `Follow-ups wait in their own band after your plan, ${bands[1]!.rows.map((row) => row.ref).join(" before ")}.`
      : "Follow-ups wait in the backlog with the rest of the open work.";
  const takes = run.strictBlocked
    ? `Under strict queue order, a run over ${s.epicA.ref} leaves unqueued follow-ups while ${s.epicB.ref} is still in the plan.`
    : run.taken === 0
      ? `A run over ${s.epicA.ref} takes no follow-ups.`
      : `A run over ${s.epicA.ref} takes ${run.taken} of its ${run.cap === 1 ? "1 allowed follow-up" : `${run.cap} allowed follow-ups`}.`;
  const inboxWords = inbox.map((line) => `${line.ref} ${line.tone === "now" ? "shows up now" : line.tone === "later" ? `shows up ${line.when}` : "never shows up"}`).join(", ");
  return `${pickup} ${takes} In the Inbox, ${inboxWords}.`;
}
