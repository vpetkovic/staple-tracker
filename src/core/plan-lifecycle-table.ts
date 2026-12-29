/**
 * The plan's lifecycle table (design/plan.md, "Lifecycle"): the states, the actions, which
 * actions each state offers and who may take them. Pure data and pure functions with no imports,
 * so the page and its tests read the very table the store enforces. The refusals are `plan-lifecycle.ts`.
 */
export const IDEA_STATES = ["raw", "exploring", "shaped", "started", "shipped", "dropped"] as const;
export type IdeaState = (typeof IDEA_STATES)[number];

export const HORIZON_STATES = ["planned", "active", "shipped"] as const;
export type HorizonState = (typeof HORIZON_STATES)[number];

/** Who may take an action: anyone (an agent included), or only the person. */
export type Who = "anyone" | "person";

export interface ActionRule {
  /** What the person reads on a button or a menu item. */
  label: string;
  /** What it does, in the words a refusal uses ("cannot be <verb>"). */
  verb: string;
  who: Who;
}

export const IDEA_ACTIONS = {
  edit: { label: "Edit title and brief", verb: "edited", who: "anyone" },
  ask: { label: "Ask a question", verb: "given questions", who: "anyone" },
  decide: { label: "Record a decision", verb: "given decisions", who: "anyone" },
  explore: { label: "Start exploring", verb: "moved to exploring", who: "person" },
  shape: { label: "Mark shaped", verb: "marked shaped", who: "person" },
  /** An agent says the plan is ready: shown under Needs you, and the person accepts it with Mark shaped. Held to the shaped gate. */
  propose_shape: { label: "Propose shaped", verb: "proposed for shaped", who: "anyone" },
  /** The person sets a standing proposal aside without shaping. Offered only while one stands. */
  dismiss_proposal: { label: "Dismiss the proposal", verb: "cleared of its proposal", who: "person" },
  unshape: { label: "Back to exploring", verb: "moved back to exploring", who: "person" },
  /** No state offers it: an idea is refined forward from raw and never goes back there. */
  back_to_raw: { label: "Back to raw", verb: "moved back to raw", who: "person" },
  drop: { label: "Drop", verb: "dropped", who: "person" },
  restore: { label: "Restore", verb: "restored", who: "person" },
  schedule: { label: "Schedule on a horizon", verb: "scheduled", who: "person" },
  plan_dates: { label: "Plan dates", verb: "given planned dates", who: "person" },
  reorder: { label: "Reorder", verb: "reordered", who: "person" },
  reparent: { label: "Move under another idea", verb: "moved under another idea", who: "person" },
  promote: { label: "Promote to epic", verb: "promoted", who: "anyone" },
  scaffold: { label: "Scaffold epic and tasks", verb: "scaffolded", who: "anyone" },
  adopt: { label: "Adopt existing work", verb: "linked to work", who: "anyone" },
  unlink: { label: "Unlink work", verb: "unlinked from work", who: "anyone" },
  /** Research or a proof of concept: listed on the record on its own, and nothing it is measured by (it starts nothing). */
  link_research: { label: "Link research", verb: "linked to research", who: "anyone" },
  unlink_research: { label: "Unlink research", verb: "unlinked from research", who: "anyone" },
  reset_baseline: { label: "Reset baseline to the plan", verb: "re-baselined", who: "person" },
  open_epic: { label: "Open the epic", verb: "opened as an epic", who: "anyone" },
  /** The person says it was delivered outside the tracker, on a day: it reads shipped with no ticket. */
  mark_delivered: { label: "Mark delivered outside the tracker", verb: "marked delivered outside the tracker", who: "person" },
  clear_delivered: { label: "Clear the delivered mark", verb: "cleared of its delivered mark", who: "person" },
} as const satisfies Record<string, ActionRule>;
export type IdeaAction = keyof typeof IDEA_ACTIONS;
export const IDEA_ACTION_IDS = Object.keys(IDEA_ACTIONS) as IdeaAction[];

/**
 * The idea table. Raw is captured thinking: it is refined, explored, shaped or dropped, never
 * scheduled, promoted or linked to work while it is raw. Exploring may reserve a horizon slot and
 * link work that already exists, which starts it while its scope is still open. Shaped is ready: it is scheduled, promoted or
 * linked to existing work, or scaffolded: promoted with its task breakdown as the epic's tasks.
 * Raw, exploring, shaped, started and shipped may also link research or a proof of concept, and
 * exploring onward unlink it, which is listed on its own and starts nothing: an exploring record
 * with only research linked is still exploring, and a shipped one stays shipped. Linking research
 * to a raw idea makes it more complete, which moves it to exploring, as its plan sections,
 * questions and decisions do. Raw and exploring may be proposed shaped by anyone (an agent's
 * proposal the person accepts with Mark shaped, or dismisses).
 * Started (promoted, or linked to work) is re-planned, not re-shaped, and never promoted again;
 * one that was scaffolded scaffolds again only to add the rows written since. Exploring and shaped may be marked delivered outside the tracker by
 * the person, which ships them with no ticket. Shipped offers no edits: only linking more work (history that landed
 * elsewhere, or new work, which reopens it) and opening the epic. Dropped can only be restored.
 *
 * A state is the record's own: its maturity, its own promotion and its own links. Work under its
 * sub-ideas is a rollup the record displays, and never moves it from one row to another.
 */
export const IDEA_LIFECYCLE: Readonly<Record<IdeaState, readonly IdeaAction[]>> = {
  raw: ["edit", "ask", "decide", "explore", "shape", "propose_shape", "dismiss_proposal", "drop", "reparent", "reorder", "link_research"],
  exploring: ["edit", "ask", "decide", "shape", "propose_shape", "dismiss_proposal", "drop", "schedule", "plan_dates", "reparent", "reorder", "adopt", "link_research", "unlink_research", "mark_delivered"],
  shaped: ["edit", "ask", "decide", "unshape", "drop", "schedule", "plan_dates", "reparent", "reorder", "promote", "scaffold", "adopt", "link_research", "unlink_research", "mark_delivered"],
  started: ["edit", "ask", "decide", "schedule", "plan_dates", "reorder", "scaffold", "adopt", "unlink", "link_research", "unlink_research", "reset_baseline", "open_epic"],
  shipped: ["adopt", "link_research", "unlink_research", "open_epic"],
  dropped: ["restore"],
};

/**
 * A promoted record is an ordinary epic: its title, brief and documents are edited as any epic's,
 * whatever its plan state. These it offers in every state it reaches, on top of the state's row.
 */
export const PROMOTED_ALWAYS: readonly IdeaAction[] = ["edit", "ask", "decide"];

/**
 * A record that linked work while it was still exploring reads started, and its maturity is still
 * the person's to move: it offers Mark shaped on top of the started row (held to the gate as
 * any shaping is), and an agent's proposal of it and its dismissal, as exploring does. Its
 * questions are already in that row (ask).
 */
export const UNSHAPED_STARTED: readonly IdeaAction[] = ["shape", "propose_shape", "dismiss_proposal"];

/**
 * A record the person marked delivered outside the tracker reads shipped, and is still the idea it
 * was: its title, brief, questions and decisions are edited as before (a promoted shipped record
 * keeps these the same way), and the person may clear the mark. These it offers on top of its
 * state's row while it is marked.
 */
export const DELIVERED_MARKED: readonly IdeaAction[] = ["edit", "ask", "decide", "clear_delivered"];

/**
 * What a record offers: its state's row, for a promoted record the epic's own edits, for a
 * started record whose maturity is still exploring, Mark shaped, and for a record marked delivered
 * outside the tracker, its edits and clearing the mark.
 */
export function ideaOffered(state: IdeaState, promoted = false, maturity?: string, delivered = false): readonly IdeaAction[] {
  const row = IDEA_LIFECYCLE[state];
  const extra = [
    ...(promoted ? PROMOTED_ALWAYS : []),
    ...(state === "started" && maturity === "exploring" ? UNSHAPED_STARTED : []),
    ...(delivered ? DELIVERED_MARKED : []),
  ];
  const added = [...new Set(extra)].filter((id) => !row.includes(id));
  return added.length > 0 ? [...row, ...added] : row;
}

/** Named horizons may be undated: the same lifecycle applies. Only dated horizons list in
 * Milestones. Unscheduled is the absence of a horizon, never an actionable milestone. */
export const HORIZON_ACTIONS = {
  rename: { label: "Rename", verb: "renamed", who: "person" },
  date: { label: "Set the date", verb: "dated", who: "person" },
  reorder: { label: "Reorder", verb: "reordered", who: "person" },
  remove: { label: "Remove", verb: "removed", who: "person" },
  queue: { label: "Queue the horizon", verb: "queued", who: "anyone" },
  /** How far agents take the horizon when they pick its work up, and its goal: a setting, the person's. Nothing runs from it. */
  run: { label: "Set how agents run it", verb: "set to run", who: "person" },
  /**
   * The person is done with it: it moves to History and out of every place work is moved to. It
   * stays a horizon: what it carries stays on it, its members stay its members, nothing is unscheduled.
   */
  archive: { label: "Archive", verb: "archived", who: "person" },
  /** Back on the Roadmap. Offered only while it is archived (`ARCHIVED_HORIZON`), whatever its state. */
  unarchive: { label: "Restore to the Roadmap", verb: "restored to the Roadmap", who: "person" },
} as const satisfies Record<string, ActionRule>;
export type HorizonAction = keyof typeof HORIZON_ACTIONS;
export const HORIZON_ACTION_IDS = Object.keys(HORIZON_ACTIONS) as HorizonAction[];

/**
 * The horizon table. Planned holds no open work: it is defined and may be removed (a person's
 * removal is the only way a horizon is cancelled) or archived, but there is nothing to queue.
 * Active holds open work: it is queued, and it stays while it holds that work; it is never
 * archived. Shipped (its milestone is done) is archived or removed, by a person, once nothing is
 * left to do in it. Archiving is held back, with the reason, while an idea on it is not shipped,
 * its close waits for approval or it is in the queue (`archiveHeldBack`).
 */
export const HORIZON_LIFECYCLE: Readonly<Record<HorizonState, readonly HorizonAction[]>> = {
  planned: ["rename", "date", "reorder", "run", "remove", "archive"],
  active: ["rename", "date", "reorder", "queue", "run"],
  shipped: ["remove", "archive"],
};

/**
 * What an archived horizon offers on top of its state's row, which loses Archive: Restore to the
 * Roadmap, whatever its state, and Rename, so a name it holds can be freed for a new horizon. An
 * archived horizon that took open work again (reopened) is in the state that work puts it in.
 */
export const ARCHIVED_HORIZON: readonly HorizonAction[] = ["rename", "unarchive"];

/** What a horizon offers: its state's row, and while it is archived, `ARCHIVED_HORIZON` in place of Archive. */
export function horizonOffered(state: HorizonState, archived = false): readonly HorizonAction[] {
  const row = HORIZON_LIFECYCLE[state];
  if (!archived) return row;
  const kept: HorizonAction[] = row.filter((id) => id !== "archive");
  return [...kept, ...ARCHIVED_HORIZON.filter((id) => !kept.includes(id))];
}

/** What keeps a horizon whose state offers Archive from being archived yet: the reason, or null when nothing does. */
export function archiveHeldBack(facts: { held: number; awaitingApproval: boolean; queued: boolean }): string | null {
  if (facts.queued) return "It is in the queue; take it off the queue before archiving.";
  if (facts.awaitingApproval) return "Its close waits for the person's approval; approve or reopen it first.";
  if (facts.held > 0) return `${facts.held === 1 ? "An idea on it is" : `${facts.held} ideas on it are`} not shipped yet; ship, move or drop ${facts.held === 1 ? "it" : "them"} first.`;
  return null;
}

/** A record's state from its derived stage: a scheduled idea is in the state of its maturity. */
export function ideaState(view: { stage: string; maturity: string }): IdeaState {
  const state = view.stage === "scheduled" ? view.maturity : view.stage;
  return (IDEA_STATES as readonly string[]).includes(state) ? (state as IdeaState) : "raw";
}

/** A horizon's state: shipped once its milestone is done, active while it holds open work, planned otherwise. */
/**
 * How far agents take a horizon when they pick its work up (`plan_run_mode`). Agents read it;
 * the person sets it. Three, because they are the three places a run can stop: the last member,
 * the goal, or each epic for review.
 */
export const RUN_MODES = {
  work: {
    label: "Until its work is done",
    asks: "Take its work through the queue (staple queue next) until every member has landed. Do not add work beyond it, and do not start a goal run over it. It ships when its last member lands and no idea on it is left unshipped.",
  },
  goal: {
    label: "Until its goal is met",
    asks: "Work toward its goal: a goal run over it (staple run start --scope <horizon>) works its members, judges each criterion with evidence, and may file the tickets the goal still needs. It ends waiting for the person to approve the close.",
  },
  epic: {
    label: "Stop for review after each epic",
    asks: "Work one epic at a time. When an epic under it lands, stop and leave the next for the person to release; do not start the next epic on your own, and do not start a goal run over it.",
  },
} as const;
export type RunMode = keyof typeof RUN_MODES;
export const RUN_MODE_IDS = Object.keys(RUN_MODES) as RunMode[];

export function isRunMode(value: unknown): value is RunMode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(RUN_MODES, value);
}

export function horizonState(view: { shipped: boolean; openWork: number }): HorizonState {
  if (view.shipped) return "shipped";
  return view.openWork > 0 ? "active" : "planned";
}

/**
 * Which action a maturity change is, from where the record stands: null when the maturity is the
 * one it already has (a no-op, whatever the state). Out of dropped it is restoring; to exploring
 * it is going back from shaped and exploring otherwise; to raw it is going back to raw, which no
 * state offers.
 */
export function maturityAction(record: { state: IdeaState; maturity: string }, to: string): IdeaAction | null {
  if (to === record.maturity) return null;
  if (record.state === "dropped") return "restore";
  if (to === "dropped") return "drop";
  if (to === "shaped") return "shape";
  if (to === "exploring") return record.maturity === "shaped" ? "unshape" : "explore";
  if (to === "raw") return "back_to_raw";
  return null;
}

export function ideaOffers(state: IdeaState, action: IdeaAction, promoted = false, maturity?: string, delivered = false): boolean {
  return ideaOffered(state, promoted, maturity, delivered).includes(action);
}

export function horizonOffers(state: HorizonState, action: HorizonAction, archived = false): boolean {
  return horizonOffered(state, archived).includes(action);
}

