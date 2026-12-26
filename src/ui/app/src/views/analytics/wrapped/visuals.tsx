/**
 * The pictures of the year, one for each `Visual` in `chapters.ts`.
 *
 * They draw with the theme's roles (`--w-*`), so one component is four posters. The heatmap and the
 * return range are the page's own widgets: `wrapped.css` hands them the theme through the app tokens
 * they already read. A value that is only a colour or a height is said in words when it is pointed
 * at or focused, and the resting line says the one that matters.
 */
import { Check } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";
import { formatDay, formatEffortHours, formatPercent } from "@/components/analytics/format";
import { Heatmap } from "@/components/analytics/Heatmap";
import { ReturnRange } from "@/components/analytics/ReturnRange";
import { cn } from "@/lib/utils";
import { hourName, type Part, type Tone, type Visual } from "./chapters";

type Of<K extends Visual["kind"]> = Extract<Visual, { kind: K }>;
const tone = (name: Tone): string => `var(--w-${name})`;
const MONTH_LETTERS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function VisualView({ visual, label, compact = false }: { visual: Visual; label: string; compact?: boolean }) {
  switch (visual.kind) {
    case "columns": return <Columns visual={visual} label={label} />;
    case "bars": return <Bars visual={visual} label={label} />;
    case "splits": return <Splits visual={visual} />;
    case "shift": return <Shift visual={visual} label={label} />;
    case "calendar": return <Calendar visual={visual} label={label} />;
    case "list": return <List visual={visual} label={label} limit={compact ? 4 : 5} />;
    case "lanes": return <Lanes visual={visual} label={label} />;
    case "heat": return <Heat visual={visual} />;
    case "range":
      return (
        <div className="w-return">
          {visual.money.length > 0 ? <Bars visual={{ kind: "bars", caption: "What went in, and what came out", rows: visual.money }} label="Spend and value" /> : null}
          <ReturnRange className="w-range" low={{ value: visual.low, label: "by measured agent time" }} high={{ value: visual.high, label: "by planned effort" }} />
        </div>
      );
    case "receipt": return <Receipt visual={visual} />;
    case "rules": return <Rules visual={visual} />;
  }
}

/** One slot at a time, by pointer or by arrow key. Home, End and the arrows are the chart's while it has the focus. */
function useSlots(count: number) {
  const [active, setActive] = useState<number | null>(null);
  return {
    active,
    setActive,
    keys: {
      tabIndex: 0,
      onBlur: () => setActive(null),
      onPointerLeave: () => setActive(null),
      onKeyDown: (event: React.KeyboardEvent) => {
        const next = event.key === "ArrowRight" ? Math.min(count - 1, (active ?? -1) + 1) : event.key === "ArrowLeft" ? Math.max(0, (active ?? count) - 1) : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : event.key === "Escape" && active !== null ? null : undefined;
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        setActive(next);
      },
    },
  };
}

function Readout({ children }: { children: ReactNode }) {
  return <p aria-live="polite" className="w-readout">{children}</p>;
}

function Columns({ visual, label }: { visual: Of<"columns">; label: string }) {
  const { active, setActive, keys } = useSlots(visual.points.length);
  const max = Math.max(...visual.points.flatMap((point) => [point.value, point.ghost ?? 0]), 1);
  const best = visual.points.reduce((top, point, index) => (point.value > visual.points[top]!.value ? index : top), 0);
  const said = visual.points[active ?? best]!;
  return (
    <div className="w-columns" data-chart="wrapped-columns">
      <div role="img" aria-label={`${label}, ${visual.unit} by month. Most in ${visual.points[best]!.name}: ${visual.points[best]!.text}.`} className="w-columns-plot focus-ring" {...keys}>
        {visual.points.map((point, index) => (
          <div key={point.name} className="w-column" onPointerEnter={() => setActive(index)} data-on={(active ?? best) === index ? "" : undefined}>
            {point.ghost !== null ? <span data-mark className="w-column-ghost" style={{ height: `${(point.ghost / max) * 100}%` }} /> : null}
            <span data-mark className="w-column-bar" style={{ height: `${Math.max((point.value / max) * 100, point.value > 0 ? 1.5 : 0)}%`, "--i": index } as CSSProperties} />
          </div>
        ))}
      </div>
      <div aria-hidden className="w-columns-axis">
        {visual.points.map((point) => <span key={point.name}>{point.label}</span>)}
      </div>
      <Readout>
        {visual.ghostLabel ? <span aria-hidden className="w-ghost-key">{visual.ghostLabel}</span> : null}
        <strong>{said.name}</strong> {said.text}
        {said.ghost !== null && visual.ghostLabel ? <span className="w-quiet">{` · ${said.ghost.toLocaleString("en-US")} in ${visual.ghostLabel}`}</span> : null}
      </Readout>
    </div>
  );
}

function Bars({ visual, label }: { visual: Of<"bars">; label: string }) {
  const max = Math.max(...visual.rows.map((row) => row.value), 1);
  return (
    <div className="w-bars" data-chart="wrapped-bars">
      <p className="w-caption">{visual.caption}</p>
      <ul role="list" aria-label={label}>
        {visual.rows.map((row, index) => (
          <li key={row.label}>
            <span className="w-bars-label">{row.label}</span>
            <span className="w-bars-value">{row.text}</span>
            <span aria-hidden data-track className="w-bars-track">
              <span data-mark style={{ width: `${Math.max((row.value / max) * 100, row.value > 0 ? 1.5 : 0)}%`, background: tone(row.tone), "--i": index } as CSSProperties} />
            </span>
            {row.detail ? <span className="w-bars-detail">{row.detail}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Legend({ parts, share }: { parts: readonly Part[]; share?: number }) {
  return (
    <ul role="list" className="w-legend">
      {parts.map((part) => (
        <li key={part.label}>
          <span aria-hidden data-mark style={{ background: tone(part.tone) }} />
          <span className="w-legend-name">{part.label}</span>
          <strong>{part.text}</strong>
          {share ? <span className="w-quiet">{formatPercent(part.value / share)}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function Splits({ visual }: { visual: Of<"splits"> }) {
  return (
    <div className="w-splits" data-chart="wrapped-splits">
      {visual.splits.map((split) => {
        const all = split.parts.reduce((sum, part) => sum + part.value, 0);
        return (
          <section key={split.title} aria-label={split.title}>
            <p className="w-caption">{split.title}</p>
            <div aria-hidden className="w-split-bar">
              {split.parts.filter((part) => part.value > 0).map((part, index) => <span key={part.label} data-mark style={{ flexGrow: part.value, background: tone(part.tone), "--i": index } as CSSProperties} />)}
            </div>
            <Legend parts={split.parts} share={all} />
          </section>
        );
      })}
    </div>
  );
}

function Shift({ visual, label }: { visual: Of<"shift">; label: string }) {
  const { active, setActive, keys } = useSlots(visual.months);
  const totals = Array.from({ length: visual.months }, (_, month) => visual.series.reduce((sum, row) => sum + (row.months[month] ?? 0), 0));
  const month = active ?? visual.months - 1;
  const ranked = [...visual.series].sort((a, b) => (b.months[month] ?? 0) - (a.months[month] ?? 0)).filter((row) => (row.months[month] ?? 0) > 0);
  return (
    <div className="w-shift" data-chart="wrapped-shift">
      <p className="w-caption">Share of agent hours each month</p>
      <div role="img" aria-label={label} className="w-shift-plot focus-ring" {...keys}>
        {totals.map((all, index) => (
          <div key={index} className="w-shift-month" onPointerEnter={() => setActive(index)} data-on={active === index ? "" : undefined}>
            {visual.series.map((row) => ((row.months[index] ?? 0) > 0 ? <span key={row.label} data-mark style={{ flexGrow: (row.months[index] ?? 0) / all, background: tone(row.tone) }} /> : null))}
          </div>
        ))}
      </div>
      <div aria-hidden className="w-columns-axis">{MONTH_LETTERS.map((letter, index) => <span key={index}>{letter}</span>)}</div>
      <ul role="list" className="w-legend">
        {visual.series.map((row) => (
          <li key={row.label}>
            <span aria-hidden data-mark style={{ background: tone(row.tone) }} />
            <span className="w-legend-name">{row.label}</span>
          </li>
        ))}
      </ul>
      <Readout>
        <strong>{MONTH_NAMES[month]}</strong> {ranked.slice(0, 2).map((row) => `${row.label} ${formatPercent((row.months[month] ?? 0) / (totals[month] || 1))}`).join(", ")}
        <span className="w-quiet">{` · ${formatEffortHours(totals[month] ?? 0)}`}</span>
      </Readout>
    </div>
  );
}

const DAY = 86_400_000;

function Calendar({ visual, label }: { visual: Of<"calendar">; label: string }) {
  const start = Date.parse(`${visual.from}T00:00:00Z`);
  const lead = (new Date(start).getUTCDay() + 6) % 7;
  const max = Math.max(...visual.days, 1);
  const from = (Date.parse(`${visual.mark.from}T00:00:00Z`) - start) / DAY;
  const to = (Date.parse(`${visual.mark.to}T00:00:00Z`) - start) / DAY;
  const [active, setActive] = useState<number | null>(null);
  // Placed by hand: a column for each week, Monday at the top, in two rows of half a year (one row of 53 would be too fine).
  const columns = Math.ceil((lead + visual.days.length) / 14);
  return (
    <div className="w-calendar" data-chart="wrapped-calendar" style={{ "--columns": columns } as CSSProperties}>
      <div role="img" aria-label={`${label}: every day of the year, with the longest streak marked.`} className="w-calendar-grid" onPointerLeave={() => setActive(null)}>
        {visual.days.map((count, index) => {
          const week = Math.floor((lead + index) / 7);
          const row = (week >= columns ? 8 : 0) + ((lead + index) % 7) + 1;
          const streak = index >= from && index <= to;
          return (
            <span
              key={index}
              data-mark
              data-streak={streak ? "" : undefined}
              data-none={count === 0 ? "" : undefined}
              onPointerEnter={() => setActive(index)}
              style={{ gridColumn: (week % columns) + 1, gridRow: row, "--level": count === 0 ? 0 : 0.35 + 0.65 * (count / max) } as CSSProperties}
            />
          );
        })}
      </div>
      <Readout>
        {active === null ? (
          <>
            <span aria-hidden data-mark className="w-calendar-key" /> <strong>The streak</strong> {formatDay(visual.mark.from)} to {formatDay(visual.mark.to)}
          </>
        ) : (
          <>
            <strong>{formatDay(new Date(start + active * DAY).toISOString().slice(0, 10))}</strong> {visual.days[active] === 0 ? "Nothing finished" : `${visual.days[active]} finished`}
          </>
        )}
      </Readout>
    </div>
  );
}

function List({ visual, label, limit }: { visual: Of<"list">; label: string; limit: number }) {
  return (
    <ol role="list" aria-label={label} className="w-list" data-chart="wrapped-list">
      {visual.rows.slice(0, limit).map((row) => (
        <li key={`${row.title}:${row.meta}`}>
          <span aria-hidden data-mark className="w-list-mark" style={{ background: tone(row.tone) }} />
          <span className="w-list-title">{row.title}</span>
          <span className="w-list-value">{row.value}</span>
          <span className="w-list-meta">{row.meta}</span>
          {row.checks ? (
            <span aria-hidden className="w-checks">
              {Array.from({ length: row.checks.of }, (_, index) => <span key={index} data-mark data-met={index < row.checks!.met ? "" : undefined}>{index < row.checks!.met ? <Check strokeWidth={3.5} /> : null}</span>)}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function Lanes({ visual, label }: { visual: Of<"lanes">; label: string }) {
  const start = Math.min(...visual.lanes.map((lane) => lane.from));
  const end = Math.max(...visual.lanes.map((lane) => lane.to));
  const place = (minute: number): number => ((minute - start) / (end - start)) * 100;
  return (
    <div className="w-lanes" data-chart="wrapped-lanes">
      <div role="img" aria-label={`${label}: ${visual.lanes.length} agents, each a bar from start to stop, all of them crossing ${visual.moment}.`} className="w-lanes-plot">
        {visual.lanes.map((lane, index) => (
          <span key={index} className="w-lane">
            <span data-mark style={{ left: `${place(lane.from)}%`, width: `${place(lane.to) - place(lane.from)}%`, background: tone(lane.tone), "--i": index } as CSSProperties} />
          </span>
        ))}
        <span aria-hidden className="w-lanes-now" style={{ left: `${place(0)}%` }}><span>{visual.moment}</span></span>
      </div>
      <Legend parts={visual.legend} />
    </div>
  );
}

const TICKS = Array.from({ length: 24 }, (_, hour) => (hour % 6 === 0 ? hourName(hour) : ""));

function Heat({ visual }: { visual: Of<"heat"> }) {
  return (
    <Heatmap
      className="w-heat"
      cells={visual.cells}
      rows={["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]}
      columns={TICKS}
      columnNames={Array.from({ length: 24 }, (_, hour) => hourName(hour))}
      format={(value) => `${value} ${value === 1 ? "ticket" : "tickets"}`}
      ariaLabel="Tickets finished by weekday and hour of day"
    />
  );
}

function Receipt({ visual }: { visual: Of<"receipt"> }) {
  return (
    <dl className="w-receipt">
      {visual.lines.map((line) => (
        <div key={line.label + line.value}>
          <dt>{line.label}</dt>
          <dd>{line.value}{line.detail ? <small>{line.detail}</small> : null}</dd>
        </div>
      ))}
      {visual.total ? (
        <div className="w-receipt-total">
          <dt>{visual.total.label}</dt>
          <dd>{visual.total.value}</dd>
        </div>
      ) : null}
    </dl>
  );
}

function Rules({ visual }: { visual: Of<"rules"> }) {
  return (
    <ul role="list" className="w-rules">
      {visual.rules.map((rule) => (
        <li key={rule.name} className={cn(rule.met && "w-rule-met")}>
          <strong>{rule.name}{rule.met ? <span className="w-rule-tag"><Check aria-hidden strokeWidth={3} />Yours</span> : null}</strong>
          <span>{rule.rule}</span>
          <span className="w-rule-yours">You: {rule.yours}</span>
        </li>
      ))}
    </ul>
  );
}
