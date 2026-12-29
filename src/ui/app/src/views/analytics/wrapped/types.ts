/**
 * What one year in review is made of: the answer for one edition of one calendar year.
 *
 * The pages under this folder read only this shape. `adapt.ts` makes it from what
 * `/api/analytics/wrapped` answers; the tests make it from `fixtures.ts`. Names follow
 * `lib/analytics-api.ts` where the figure is the same one.
 *
 * A section the year has nothing for is null or empty, and its chapter is left out (`chapters.ts`).
 */
import type { CaveatCode, WrappedEdition } from "@/lib/analytics-api";

export type Edition = WrappedEdition;

export interface WrappedAsk {
  readonly edition: Edition;
  readonly year: number;
  /** The one workspace of the workspace edition; "" otherwise. */
  readonly workspace: string;
}

export interface YearFigures {
  readonly done: number;
  readonly created: number;
  readonly epicsDone: number;
  readonly bugsFixed: number;
  readonly agentHours: number;
  /** Days with a ticket finished. */
  readonly activeDays: number;
}
/** The figures a year is compared by. */
export type ComparedFigures = Pick<YearFigures, "done" | "epicsDone" | "bugsFixed" | "agentHours">;

export interface MonthPoint {
  /** 0 to 11. */
  readonly month: number;
  readonly done: number;
  readonly agentHours: number;
  /** The same month a year earlier; null when that year is not on record. */
  readonly previousDone: number | null;
}

export interface WorkspaceShare {
  readonly slug: string;
  readonly prefix: string;
  readonly done: number;
  readonly agentHours: number;
  readonly epicsDone: number;
}

export interface EpicHighlight {
  readonly workspace: string;
  readonly ref: string;
  readonly title: string;
  readonly closedOn: string;
  readonly tickets: number;
  readonly agentHours: number;
}

export interface MilestoneHighlight {
  readonly workspace: string;
  readonly ref: string;
  readonly title: string;
  readonly reachedOn: string;
  readonly criteria: number;
  readonly verified: number;
}

export interface Burst {
  readonly from: string;
  readonly to: string;
  readonly days: number;
  readonly done: number;
  readonly agentHours: number;
  readonly best: { readonly date: string; readonly done: number };
}

/** The moment the most agents were working at once: a lane per agent, in minutes round that moment. */
export interface PeakMoment {
  /** Every agent at that moment. `lanes` holds the first dozen of them. */
  readonly count: number;
  readonly date: string;
  /** "10:40 pm", in the reader's time zone. */
  readonly time: string;
  /** How much time the lanes are cut to, before and after the moment together. */
  readonly windowMinutes: number;
  readonly lanes: readonly { readonly workspace: string; readonly from: number; readonly to: number }[];
}

export interface TicketExtreme {
  readonly workspace: string;
  readonly ref: string;
  readonly title: string;
  readonly hours: number;
}

/** What the work was worth for each unit spent, counted two ways. Either can be the larger. */
export interface ReturnYear {
  /** By the agent time measured. */
  readonly measured: ReturnEnd;
  /** By the effort planned; null when nothing finished had an estimate. */
  readonly planned: ReturnEnd | null;
  readonly spend: number;
  /** ISO code. */
  readonly currency: string;
  /** The spend counts the person's own hours beside the AI bill. */
  readonly ownTime: boolean;
  readonly localOnly?: boolean;
  readonly invoice?: boolean;
  /** The spend is this workspace’s allocated share of the hub. */
  readonly prorated: boolean;
}
export interface ReturnEnd {
  readonly multiple: number;
  readonly worth: number;
}

export interface ModelYear {
  readonly id: string;
  readonly label: string;
  readonly agentHours: number;
  readonly attempts: number;
  readonly completed: number;
  /** Agent hours by month. */
  readonly months: readonly number[];
}

export type Outcome = "completed" | "yielded" | "interrupted" | "failed" | "orphaned";

export interface FleetYear {
  readonly agents: number;
  readonly attempts: number;
  readonly workerHours: number;
  readonly orchestratorHours: number;
  /** How the attempts started this year ended. */
  readonly outcomes: Readonly<Record<Outcome, number>>;
  readonly stillRunning: number;
  /** Model families, most hours first. The small ones past the sixth are one row. */
  readonly models: readonly ModelYear[];
  readonly modelFamilies: number;
  /** Hours whose attempt did not log a model. */
  readonly unloggedHours: number;
  readonly unloggedMonths: readonly number[];
  readonly harnesses: readonly { readonly label: string; readonly agentHours: number }[];
  /** Read from this computer's own runs, which do not sync. */
  readonly autopilot: {
    readonly runs: number;
    readonly landed: number;
    readonly longestRunTickets: number;
    readonly longestRunHours: number | null;
  } | null;
  readonly calibration: {
    readonly pairs: number;
    /** Median of the time worked over the time estimated. */
    readonly medianRatio: number;
    readonly under: number;
    readonly bins: readonly { readonly label: string; readonly count: number }[];
  } | null;
}

/** Read from this computer's own usage ledger, which does not sync. A part it did not record is null. */
export interface LocalTokens {
  readonly since: string | null;
  readonly total: number;
  readonly input: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly output: number | null;
  readonly reasoning: number | null;
  readonly cacheHitRate: number | null;
  /** Null with no cost on record, or with costs in more than one currency. */
  readonly cost: { readonly amount: number; readonly currency: string } | null;
  readonly heaviest: { readonly date: string; readonly tokens: number } | null;
}

/** The year's type, as the server worked it out. `id` picks the picture that shows it. */
export interface Archetype {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly evidence: string;
}

export interface WrappedReport {
  /** The figures are invented, for judging the design. The page says so. */
  readonly sample: boolean;
  readonly edition: Edition;
  readonly year: number;
  readonly workspace: { readonly slug: string; readonly prefix: string } | null;
  /** Every workspace in the hub, in a fixed order: what a masked name counts from. */
  readonly hub: readonly { readonly slug: string; readonly prefix: string }[];
  readonly period: { readonly from: string; readonly to: string; readonly days: number; readonly complete: boolean };
  /** The years this scope did anything in, newest first: one workspace can have fewer than the hub. */
  readonly activeYears: readonly number[];
  readonly now: YearFigures;
  /** The same days of the year before; null when that year is not on record. */
  readonly before: ComparedFigures | null;
  readonly months: readonly MonthPoint[];
  /** Tickets finished on each day of the period, from `period.from`. */
  readonly days: readonly number[];
  readonly streak: { readonly days: number; readonly from: string; readonly to: string } | null;
  readonly bestDay: { readonly date: string; readonly done: number } | null;
  readonly workspaces: readonly WorkspaceShare[];
  /** This workspace's part of the whole hub's year (workspace edition, with another workspace to share it with). */
  readonly share: { readonly hours: number; readonly tickets: number; readonly rank: number; readonly of: number; readonly hubHours: number; readonly hubDone: number } | null;
  readonly byKind: readonly { readonly id: string; readonly label: string; readonly count: number }[];
  readonly byPriority: readonly { readonly id: string; readonly label: string; readonly count: number }[];
  readonly epics: readonly EpicHighlight[];
  readonly milestones: readonly MilestoneHighlight[];
  readonly bursts: readonly Burst[];
  readonly peak: PeakMoment | null;
  readonly record: { readonly comments: number; readonly documents: number; readonly files: number } | null;
  /** Approval gates decided in the year. Who approved and who sent back is not on record. */
  readonly gates: number;
  /** Tickets finished by weekday (Monday first) and hour. */
  readonly rhythm: readonly (readonly number[])[];
  readonly fastest: TicketExtreme | null;
  readonly marathon: TicketExtreme | null;
  readonly returns: ReturnYear | null;
  readonly fleet: FleetYear | null;
  readonly tokens: LocalTokens | null;
  readonly equivalents: {
    readonly weekHours: number;
    readonly workWeeks: number;
    /** At 100,000 output tokens each; null with no tokens on record. */
    readonly novels: number | null;
  };
  readonly archetype: Archetype | null;
  /** What limits the figures, in words that name no workspace. */
  readonly limits: readonly { readonly code: CaveatCode; readonly sentence: string }[];
}
