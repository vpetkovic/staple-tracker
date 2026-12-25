/**
 * The Flows lens: how tickets move through the flows people made — how long each stage takes, how
 * many rounds, what gates refuse, what waits now.
 *
 * Every figure, bar and row opens the tickets behind it in Tasks, as one filter that holds exactly
 * those (lib/ticket-set.ts). A ticket on Staple's own flow keeps no stage history, so none is here,
 * and the foot of the page says so.
 *
 * The flow and its version are the lens's own control (`FlowPicker`), drawn by the page beside the
 * period: `AnalyticsView` holds what is chosen and reads the figures.
 */
import { CircleDashed, UserRound, Workflow } from "lucide-react";
import type { ReactNode } from "react";
import { BarList } from "@/components/analytics/BarList";
import type { ChartSeries } from "@/components/analytics/chart-parts";
import { ChartLegend } from "@/components/analytics/chart-parts";
import { ColumnChart, columnChartTable } from "@/components/analytics/ColumnChart";
import { formatCount, formatDay, formatNumber, formatSpan } from "@/components/analytics/format";
import { StatTile } from "@/components/analytics/StatTile";
import { Widget, type WidgetState } from "@/components/analytics/Widget";
import { EmptyState, EmptyStateAction, ProblemState } from "@/components/plain/States";
import type { FlowsReport } from "@/lib/analytics-api";
import { cn } from "@/lib/utils";
import {
  capSentence, finishedPoints, gateReason, isEmptyFlows, moveWords, periodWords, refusesMost, roundsSentence, roundWords, stageGroups, stagesSentence, stagesTable, WAITING_SHOWN, waitingSentence,
} from "./flows-data";
import { plural } from "./overview-data";
import type { PeriodAsk } from "./period";

const AGENT = "var(--viz-accent)";
const PERSON = "var(--viz-person)";
const FAINT = `color-mix(in oklab, ${AGENT} 34%, var(--viz-track))`;
const STAGE_LEGEND: readonly ChartSeries[] = [
  { id: "work", label: "an agent at work", color: AGENT },
  { id: "stage", label: "the rest of an agent’s stage", color: FAINT },
  { id: "person", label: "a person’s stage", color: PERSON },
];
const FINISHED: readonly ChartSeries[] = [{ id: "finished", label: "finished", color: AGENT }];
const OPENS = "Open these tickets in Tasks";
const LOADING: WidgetState = { kind: "loading" };
const DEFAULT_FLOW_NOTE = "Tickets on Staple’s default flow keep no stage history, so they are not counted here.";

export interface FlowsLensProps {
  report: FlowsReport | undefined;
  /** The read failed and nothing on screen answers what is asked. */
  problem: Error | null;
  onRetry: () => void;
  period: PeriodAsk;
  /** Opens tickets in Tasks, under a filter called `label`. */
  onOpenTickets: (label: string, tickets: readonly string[]) => void;
  onOpenTicket: (workspace: string, ref: string) => void;
}

export function FlowsLens({ report, problem, onRetry, period, onOpenTickets, onOpenTicket }: FlowsLensProps) {
  if (problem) return <ProblemState title="The flow figures could not be loaded" message={problem.message} action={<EmptyStateAction onClick={onRetry}>Try again</EmptyStateAction>} />;
  if (report && isEmptyFlows(report)) {
    return (
      <EmptyState icon={Workflow} title={report.flows.length ? "No flow history in this period" : "No flow history yet"} footer={DEFAULT_FLOW_NOTE}>
        {report.flows.length ? `Figures come from recorded stage outcomes, and none fall ${periodWords(period)}.` : "Figures come from recorded stage outcomes, once tickets follow a flow you made."}
      </EmptyState>
    );
  }
  /** What opens a figure's tickets; nothing for a figure with none. */
  const opens = (label: string, tickets: readonly string[] | undefined) => (tickets?.length ? { onOpen: () => onOpenTickets(label, tickets), openLabel: OPENS } : {});
  const props = { report, opens, onOpenTicket };
  return (
    <div className="flex flex-col gap-3" data-flows-lens>
      <Tiles {...props} />
      <div className="grid gap-3 lg:grid-cols-3">
        <StageTimes {...props} className="lg:col-span-2" />
        <Waiting {...props} />
        <Rounds {...props} />
        <Gates {...props} />
        <CapAndMoves {...props} />
        <FinishedOverTime {...props} className="lg:col-span-3" />
      </div>
      <Notes report={report} />
    </div>
  );
}

interface PartProps {
  report: FlowsReport | undefined;
  opens: (label: string, tickets: readonly string[] | undefined) => { onOpen?: () => void; openLabel?: string };
  onOpenTicket: FlowsLensProps["onOpenTicket"];
  className?: string;
}

function Tiles({ report, opens }: PartProps) {
  const loading = report === undefined;
  const finished = report?.finished;
  const refusals = report?.refusals;
  const [cap] = report?.caps.rows ?? [];
  const capped = report?.caps.tickets ?? [];
  const since = report ? formatDay(report.period.from) : "";
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 max-xl:[&>*:last-child]:col-span-2" data-kpi-row>
      <StatTile
        label="Finished" loading={loading} value={finished ? formatCount(finished.count) : null} {...opens("Finished", finished?.tickets)}
        sentence={finished ? <>{finished.count === 1 ? "Ticket" : "Tickets"} through the flow since {since}{finished.pastFlow > 0 ? `, ${finished.pastFlow} closed by hand` : ""}.</> : null}
      />
      <StatTile
        label="Claim to done" loading={loading} value={finished && finished.medianHours !== null ? formatSpan(finished.medianHours) : null} {...opens("Claim to done", finished?.tickets)}
        sentence="Median, from the first claim." emptyText="Nothing finished yet"
      />
      <StatTile
        label="Rounds" loading={loading} value={finished && finished.averageRounds !== null ? formatNumber(finished.averageRounds, 1) : null} {...opens("Rounds", finished?.tickets)}
        sentence={report ? <>Per ticket. {report.rounds[0]?.count ?? 0} of {finished?.count} passed in one.</> : null} emptyText="Nothing finished yet"
      />
      <StatTile
        label="Gate refusals" loading={loading} value={refusals ? formatCount(refusals.count) : null} unit={refusals ? `of ${plural(refusals.outcomes, "outcome")}` : undefined} {...opens("Gate refusals", refusals?.tickets)}
        sentence={report?.gates[0] ? <>Most often {report.gates[0].label}.</> : "No gate refused an outcome."}
      />
      <StatTile
        label="Round cap" loading={loading} value={formatCount(capped.length)} {...opens("Round cap", capped)}
        sentence={cap ? (capped.length === 1 ? <>{cap.identifier}, escalated to {cap.escalatedTo}.</> : <>{plural(capped.length, "ticket")} escalated to a person.</>) : "No ticket ran out of rounds."}
      />
    </div>
  );
}

const quiet = (report: FlowsReport | undefined, has: boolean, title: string, hint?: string): WidgetState => (report === undefined ? LOADING : has ? { kind: "ready" } : { kind: "empty", title, hint });

/** A person's stage says so beside its name, so its colour never says it alone. */
const StageName = ({ name, person }: { name: string; person: boolean }) => (
  <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 align-bottom">
    <span className="truncate">{name}</span>
    {person ? <UserRound role="img" aria-label="A person’s stage" className="size-3.5 shrink-0 text-[var(--viz-person)]" /> : null}
  </span>
);

function StageTimes({ report, opens, className }: PartProps) {
  const stages = report?.stages ?? [];
  const longest = Math.max(0, ...stages.map(({ medianHours }) => medianHours));
  return (
    <Widget
      title="Time in each stage" className={className} state={quiet(report, stages.length > 0, "No ticket left a stage in this period")}
      sentence={stages.length ? stagesSentence(stages) : null} table={report ? stagesTable(report) : undefined}
      help="The median visit, from arriving at the stage to leaving it, for the visits that ended in this period. An agent is at work while its attempt on the ticket runs, with pauses taken out and at most 12 hours counted for one attempt. At a person’s stage only the wait is counted."
      footer={report && report.skewedVisits > 0 ? <Note>{plural(report.skewedVisits, "visit was", "visits were")} recorded by computers whose clocks disagree. None is counted as less than zero.</Note> : null}
    >
      <div className="flex flex-col gap-3">
        {report
          ? stageGroups(report).map(({ key, title, stages: own }) => (
              <div key={key} className="flex flex-col gap-2" data-stage-group={key}>
                {title === null ? null : <h4 className="truncate text-label font-medium text-muted-foreground">{title}</h4>}
                <BarList
                  ariaLabel={title === null ? "Median time in each stage" : `Median time in each stage of ${title}`} max={longest} labelWidth="7.5rem" valueWidth="9.5rem"
                  items={own.map((stage) => ({
                    id: stage.stage, label: <StageName {...stage} />, value: stage.medianHours, text: formatSpan(stage.medianHours),
                    ...(stage.person ? { color: PERSON } : { part: stage.medianAgentHours ?? 0 }),
                    detail: stage.medianAgentHours === null ? "waiting" : `${formatSpan(stage.medianAgentHours)} worked`,
                    ...opens(stage.name, stage.tickets),
                  }))}
                />
              </div>
            ))
          : null}
        <ChartLegend series={STAGE_LEGEND.filter(({ id }) => stages.some(({ person }) => person === (id === "person")))} />
      </div>
    </Widget>
  );
}

const ROW = "focus-ring relative -mx-1.5 flex min-h-0 w-[calc(100%+0.75rem)] items-center gap-3 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-surface-hover";
const LINK = "focus-ring relative min-h-0 rounded-sm text-label text-muted-foreground underline underline-offset-2 before:absolute before:-inset-2 before:content-[''] hover:text-foreground";

function Waiting({ report, opens, onOpenTicket }: PartProps) {
  const waiting = report?.waiting ?? [];
  const all = opens("At a stage now", waiting.map(({ identifier }) => identifier));
  return (
    <Widget
      title="Waiting now" sentence={waiting.length ? waitingSentence(waiting.length) : null} state={quiet(report, waiting.length > 0, "No ticket is at a stage")}
      footer={<button type="button" onClick={all.onOpen} className={LINK}>{waiting.length > WAITING_SHOWN ? `Show all ${waiting.length} in Tasks` : "Show in Tasks"}</button>}
    >
      <ul aria-label="The tickets that have waited longest" className="flex flex-col divide-y">
        {waiting.slice(0, WAITING_SHOWN).map((ticket) => (
          <li key={ticket.identifier} className="py-0.5">
            <button type="button" className={ROW} onClick={() => onOpenTicket(ticket.workspace, ticket.identifier)} data-waiting={ticket.identifier}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body">{ticket.title}</span>
                <span className="flex items-center gap-1.5 text-label text-muted-foreground">
                  <span className="shrink-0 text-text-tertiary tabular-nums">{ticket.identifier}</span>
                  <span aria-hidden data-mark className="ml-1 size-1.5 shrink-0 rounded-full" style={{ background: ticket.person || ticket.atCap ? PERSON : AGENT }} />
                  <span className="truncate">{ticket.stage}{ticket.atCap ? ", at the cap" : ""}</span>
                  {ticket.person ? <span className="sr-only">, a person’s stage</span> : null}
                </span>
              </span>
              <span className="shrink-0 text-label whitespace-nowrap text-muted-foreground tabular-nums">{formatSpan(ticket.hours)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Widget>
  );
}

function Rounds({ report, opens }: PartProps) {
  const rounds = report?.rounds ?? [];
  return (
    <Widget title="Rounds" sentence={report ? roundsSentence(report) : null} state={quiet(report, rounds.length > 0, "Nothing finished in this period")}>
      <BarList
        ariaLabel="Finished tickets by how many rounds they took" labelWidth="5rem" valueWidth="2.5rem"
        items={rounds.map((row) => ({ id: String(row.rounds), label: roundWords(row.rounds), value: row.count, text: formatCount(row.count), ...opens(roundWords(row.rounds), row.tickets) }))}
      />
    </Widget>
  );
}

function Gates({ report, opens }: PartProps) {
  const gates = report?.gates ?? [];
  return (
    <Widget
      title="Gate refusals" sentence={refusesMost(gates)} state={quiet(report, gates.length > 0, "No gate refused an outcome")}
      help="An outcome is refused when a gate that holds it is not met. Each gate is counted against the outcomes it held, so one refusal can count for several gates. The same refusal again, with nothing changed, counts once."
    >
      <BarList
        ariaLabel="Refused outcomes by gate" labelWidth="9.5rem" valueWidth="4.5rem"
        items={gates.map((row) => {
          const reason = gateReason(row);
          return {
            id: row.gate ?? "none", value: row.refused, text: formatCount(row.refused), detail: `of ${formatCount(row.of)}`,
            label: <span title={row.label}>{row.label}{reason ? <span className="block truncate text-caption text-text-tertiary">{reason}</span> : null}</span>,
            ...opens(row.label, row.tickets),
          };
        })}
      />
    </Widget>
  );
}

function CapAndMoves({ report, opens }: PartProps) {
  const caps = report?.caps;
  const moves = report?.moves ?? [];
  const moved = [...new Set(moves.flatMap(({ tickets }) => tickets))];
  return (
    <Widget title="Round cap and version moves" sentence={report ? capSentence(report) : null} state={quiet(report, true, "")}>
      <div className="grid grid-cols-2 gap-4">
        <Part label="Reached the cap" count={caps?.tickets.length ?? 0} {...opens("Round cap", caps?.tickets)}>
          {caps?.rows.slice(0, 3).map((row) => (
            <li key={`${row.identifier}${row.at}`}>{row.identifier} · {formatDay(dayOf(row.at, report!.period.tz))}</li>
          ))}
        </Part>
        <Part label="Moved between versions" count={moves.reduce((sum, { count }) => sum + count, 0)} {...opens("Moved between versions", moved)}>
          {moves.slice(0, 3).map((row) => (
            <li key={`${row.flowId}${row.from}${row.to}`}>{row.count > 1 && moves.length > 1 ? `${row.count}, ` : ""}{moveWords(row)} · {formatDay(dayOf(row.lastAt, report!.period.tz))}</li>
          ))}
        </Part>
      </div>
    </Widget>
  );
}

const dayOf = (at: string, tz: string): string => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(at));

function Part({ label, count, onOpen, openLabel, children }: { label: string; count: number; onOpen?: () => void; openLabel?: string; children?: ReactNode }) {
  const body = (
    <>
      <span className="block text-label text-muted-foreground">{label}</span>
      <span className="mt-1 block text-reading font-semibold tabular-nums">{formatCount(count)}</span>
    </>
  );
  return (
    <div className="min-w-0">
      {onOpen ? (
        <button type="button" onClick={onOpen} className="focus-ring -mx-1.5 min-h-0 w-[calc(100%+0.75rem)] rounded-md px-1.5 py-1 text-left transition-colors hover:bg-surface-hover">
          {body}
          <span className="sr-only">{openLabel}</span>
        </button>
      ) : (
        <div className="py-1">{body}</div>
      )}
      <ul className="text-label text-muted-foreground tabular-nums">{children}</ul>
    </div>
  );
}

function FinishedOverTime({ report, opens, className }: PartProps) {
  const points = report ? finishedPoints(report) : [];
  const bucket = report?.period.bucket ?? "day";
  const count = report?.finished.count ?? 0;
  const sentence = report ? `${plural(count, "ticket")} since ${formatDay(report.period.from)}.` : "";
  return (
    <Widget
      title={`Finished per ${bucket}`} className={className} sentence={sentence} state={quiet(report, count > 0, "Nothing finished in this period")}
      table={columnChartTable(bucket === "day" ? "Day" : "Starting", FINISHED, points)}
    >
      <ColumnChart
        series={FINISHED} points={points} ariaLabel={`Tickets finished per ${bucket}: ${sentence}`} openHint="Press Enter to open its tickets in Tasks."
        onOpen={(point) => opens(`Finished ${point.label}`, report?.series.find(({ start }) => start === point.key)?.tickets).onOpen?.()}
      />
    </Widget>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="inline-flex min-h-6 items-start gap-1.5 text-label text-muted-foreground" data-flows-note>
    <CircleDashed aria-hidden className="mt-0.5 size-3.5 shrink-0" />
    <span>{children}</span>
  </p>
);

function Notes({ report }: { report: FlowsReport | undefined }) {
  if (!report) return null;
  const missing = report.scope.workspaces.filter(({ available }) => !available).length;
  return (
    <div className={cn("flex flex-col gap-1")}>
      {missing > 0 ? <Note>{plural(missing, "workspace")} could not be opened, so {missing === 1 ? "its" : "their"} tickets are missing here.</Note> : null}
      <Note>{DEFAULT_FLOW_NOTE}</Note>
    </div>
  );
}
