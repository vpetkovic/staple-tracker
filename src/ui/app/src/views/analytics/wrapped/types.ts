/**
 * What one year in review is made of: the answer for one edition of one calendar year.
 *
 * The pages under this folder read only this shape. Today `useWrapped` (`use-wrapped.ts`) fills it
 * from `fixtures.ts`; when the server answers `/api/analytics/wrapped`, that hook is the one place
 * that changes. Names follow `lib/analytics-api.ts` where the figure is the same one.
 *
 * A section the year has nothing for is null or empty, and its chapter is left out (`chapters.ts`).
 */
export type Edition = "overall" | "workspace" | "ai";

export interface WrappedAsk {
  readonly edition: Edition;
  readonly year: number;
  /** The one workspace of the workspace edition; "" otherwise. */
  readonly workspace: string;
}

/** The figures a year is compared by. */
export interface YearFigures {
  readonly done: number;
  readonly created: number;
  readonly epicsDone: number;
  readonly bugsFixed: number;
  readonly agentHours: number;
  readonly activeDays: number;
}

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
  readonly count: number;
  readonly date: string;
  /** "10:40 pm", in the reader's time zone. */
  readonly time: string;
  readonly lanes: readonly { readonly workspace: string; readonly from: number; readonly to: number }[];
}

export interface TicketExtreme {
  readonly workspace: string;
  readonly ref: string;
  readonly title: string;
  readonly hours: number;
}

export interface ReturnYear {
  /** Value of the work for each dollar spent: measured agent time, then planned effort. */
  readonly low: number;
  readonly high: number;
  readonly spend: number;
  /** The spend is this workspace's share of the hub's, by agent hours. */
  readonly prorated: boolean;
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

export interface FleetYear {
  readonly agents: number;
  readonly attempts: number;
  readonly workerHours: number;
  readonly orchestratorHours: number;
  readonly outcomes: { readonly completed: number; readonly yielded: number; readonly interrupted: number; readonly failed: number };
  readonly models: readonly ModelYear[];
  /** Hours whose attempt did not log a model. */
  readonly unloggedHours: number;
  readonly unloggedMonths: readonly number[];
  readonly harnesses: readonly { readonly label: string; readonly agentHours: number }[];
  readonly autopilot: {
    readonly runs: number;
    readonly landed: number;
    readonly longestRunTickets: number;
    readonly longestRunHours: number;
    readonly gatesDecided: number;
  } | null;
  readonly calibration: {
    readonly pairs: number;
    /** Median of the time worked over the time estimated. */
    readonly medianRatio: number;
    readonly under: number;
    readonly bins: readonly { readonly label: string; readonly count: number }[];
  } | null;
}

/** Read from this computer's own usage ledger, which does not sync. */
export interface LocalTokens {
  readonly since: string | null;
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cost: number;
  readonly heaviest: { readonly date: string; readonly tokens: number };
  /** All tokens by month. */
  readonly months: readonly number[];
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
  readonly now: YearFigures;
  /** The same days of the year before; null when that year is not on record. */
  readonly before: YearFigures | null;
  readonly months: readonly MonthPoint[];
  /** Tickets finished on each day of the period, from `period.from`. */
  readonly days: readonly number[];
  readonly streak: { readonly days: number; readonly from: string; readonly to: string } | null;
  readonly bestDay: { readonly date: string; readonly done: number } | null;
  readonly workspaces: readonly WorkspaceShare[];
  /** This workspace's part of the whole hub's year (workspace edition). */
  readonly share: { readonly hours: number; readonly tickets: number; readonly rank: number; readonly of: number } | null;
  readonly byKind: readonly { readonly label: string; readonly count: number }[];
  readonly byPriority: readonly { readonly label: string; readonly count: number }[];
  readonly epics: readonly EpicHighlight[];
  readonly milestones: readonly MilestoneHighlight[];
  readonly bursts: readonly Burst[];
  readonly peak: PeakMoment | null;
  readonly record: { readonly comments: number; readonly documents: number; readonly files: number; readonly approved: number; readonly sentBack: number } | null;
  /** Tickets finished by weekday (Monday first) and hour. */
  readonly rhythm: readonly (readonly number[])[];
  readonly fastest: TicketExtreme | null;
  readonly marathon: TicketExtreme | null;
  readonly returns: ReturnYear | null;
  readonly fleet: FleetYear | null;
  readonly tokens: LocalTokens | null;
}
