/**
 * Calendar arithmetic in one named time zone, for the analytics read.
 *
 * Every figure the Analytics page draws per day, per weekday or per hour is a statement about
 * the reader's calendar, not UTC's: a ticket closed at 23:30 in New York belongs to that day,
 * not to the next. So the read takes an IANA zone, and every instant is placed with it here.
 *
 * Only `Intl` is used. A zone's offset is read at the instant in question, so a period that
 * crosses a daylight-saving change still cuts each day at its own local midnight (a 23- or
 * 25-hour day), which is what a person counting "days" means.
 */
import { addDays, daysBetween } from "../plan.js";
import { StapleError } from "../types.js";

/** A calendar day, `YYYY-MM-DD`. */
export type DateKey = string;

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The parts of one instant on the zone's wall clock. */
export interface ZonedParts {
  readonly date: DateKey;
  /** 0 = Monday … 6 = Sunday (ISO order, as the heatmap draws it). */
  readonly weekday: number;
  readonly hour: number;
}

const WEEKDAYS: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

interface DaySpan {
  readonly start: number;
  readonly end: number;
  readonly date: DateKey;
  readonly weekday: number;
  /** True when the day is 24h with a constant UTC offset (no DST jump inside it). */
  readonly fixedOffset: boolean;
}

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;

/**
 * A validated zone and the formatter that places instants in it.
 *
 * There is one instance per zone name for the life of the process. What a zone's calendar says
 * about an instant or a day never changes, and one Analytics page load asks about the same days
 * in several reads.
 */
export class Zone {
  private static readonly known = new Map<string, Zone>();
  private readonly format: Intl.DateTimeFormat;
  private readonly isUtc: boolean;
  /** Minute-level memo used only on DST-transition days (~2 days/year). */
  private readonly memo = new Map<number, ZonedParts>();
  private readonly starts = new Map<DateKey, number>();
  /** UTC day number -> YYYY-MM-DD (used for numeric/non-Z instants in UTC). */
  private readonly utcDays = new Map<number, DateKey>();
  /** UTC day number -> overlapping local DaySpans (1-2 entries per UTC day). */
  private readonly byUtcDay = new Map<number, DaySpan[]>();
  /** Single-slot MRU cache for consecutive timestamps in the same local day. */
  private lastDayStart = Number.NaN;
  private lastDayEnd = Number.NaN;
  private lastDate: DateKey = "";
  private lastSpan: DaySpan | null = null;

  private constructor(readonly name: string) {
    this.isUtc = name === "UTC" || name === "Etc/UTC";
    this.format = new Intl.DateTimeFormat("en-US", {
      timeZone: name,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
  }

  /** Refuses anything `Intl` does not know as a zone, by name, rather than silently reading UTC. */
  static of(asked: string | undefined | null): Zone {
    const wanted = (asked ?? "").trim() || "UTC";
    try {
      const name = new Intl.DateTimeFormat("en-US", { timeZone: wanted }).resolvedOptions().timeZone;
      let zone = Zone.known.get(name);
      if (!zone) Zone.known.set(name, (zone = new Zone(name)));
      return zone;
    } catch {
      throw new StapleError("validation", `tz takes an IANA time zone such as America/New_York or UTC; got "${wanted}".`);
    }
  }

  /** Where `instant` falls on this zone's wall clock. */
  parts(instant: string | number): ZonedParts {
    const at = typeof instant === "number" ? instant : Date.parse(instant);
    if (this.isUtc) {
      if (Number.isNaN(at)) this.fields(at);
      const dayNum = Math.floor(at / MS_PER_DAY);
      const date = this.utcDateOfDay(dayNum);
      const weekday = (((dayNum + 3) % 7) + 7) % 7;
      const hour = Math.floor((at - dayNum * MS_PER_DAY) / MS_PER_HOUR);
      return { date, weekday, hour };
    }
    const span = at >= this.lastDayStart && at < this.lastDayEnd && this.lastSpan !== null ? this.lastSpan : this.daySpanOf(at);
    if (span.fixedOffset) {
      return { date: span.date, weekday: span.weekday, hour: Math.floor((at - span.start) / MS_PER_HOUR) };
    }
    const minute = Math.floor(at / 60_000);
    const held = this.memo.get(minute);
    if (held) return held;
    const fields = this.fields(at);
    const out: ZonedParts = {
      date: `${fields.year}-${fields.month}-${fields.day}`,
      weekday: WEEKDAYS[fields.weekday ?? "Mon"] ?? 0,
      hour: Number(fields.hour),
    };
    if (this.memo.size > 50_000) this.memo.clear();
    this.memo.set(minute, out);
    return out;
  }

  /** The calendar day `instant` falls on here. */
  dateOf(instant: string | number): DateKey {
    if (this.isUtc) {
      if (
        typeof instant === "string" &&
        instant.length >= 20 &&
        instant.charCodeAt(instant.length - 1) === 90 &&
        instant.charCodeAt(4) === 45 &&
        instant.charCodeAt(7) === 45 &&
        instant.charCodeAt(10) === 84
      ) {
        return instant.slice(0, 10);
      }
      const at = typeof instant === "number" ? instant : Date.parse(instant);
      if (Number.isNaN(at)) return this.rawDateOf(at);
      return this.utcDateOfDay(Math.floor(at / MS_PER_DAY));
    }
    const at = typeof instant === "number" ? instant : Date.parse(instant);
    if (at >= this.lastDayStart && at < this.lastDayEnd) return this.lastDate;
    return this.daySpanOf(at).date;
  }

  /**
   * The UTC instant (epoch ms) at which `date` begins in this zone: its local midnight.
   *
   * Found by reading the zone's offset near the guess and correcting once more, which settles
   * on the right side of a transition; a midnight that does not exist (a zone that skips it)
   * resolves to the first instant of that day. Memoized per day.
   */
  startOf(date: DateKey): number {
    const held = this.starts.get(date);
    if (held !== undefined) return held;
    const start = this.findStart(date);
    if (this.starts.size > 50_000) this.starts.clear();
    this.starts.set(date, start);
    return start;
  }

  private utcDateOfDay(dayNum: number): DateKey {
    let date = this.utcDays.get(dayNum);
    if (date !== undefined) return date;
    date = new Date(dayNum * MS_PER_DAY).toISOString().slice(0, 10);
    if (this.utcDays.size > 50_000) this.utcDays.clear();
    this.utcDays.set(dayNum, date);
    return date;
  }

  private daySpanOf(at: number): DaySpan {
    if (Number.isNaN(at)) this.fields(at);
    const utcDay = Math.floor(at / MS_PER_DAY);
    const bucket = this.byUtcDay.get(utcDay);
    if (bucket !== undefined) {
      for (let i = 0; i < bucket.length; i++) {
        const span = bucket[i]!;
        if (at >= span.start && at < span.end) {
          this.lastDayStart = span.start;
          this.lastDayEnd = span.end;
          this.lastDate = span.date;
          this.lastSpan = span;
          return span;
        }
      }
    }
    const fields = this.fields(at);
    const date: DateKey = `${fields.year}-${fields.month}-${fields.day}`;
    const weekday = WEEKDAYS[fields.weekday ?? "Mon"] ?? 0;
    const start = this.startOf(date);
    const end = this.startOf(nextDate(date));
    const fixedOffset = end - start === MS_PER_DAY && this.offsetAt(start) === this.offsetAt(end - 1);
    const span: DaySpan = { start, end, date, weekday, fixedOffset };
    if (start < end) {
      if (this.byUtcDay.size > 50_000) this.byUtcDay.clear();
      const firstUtc = Math.floor(start / MS_PER_DAY);
      const lastUtc = Math.floor((end - 1) / MS_PER_DAY);
      for (let d = firstUtc; d <= lastUtc; d++) {
        let list = this.byUtcDay.get(d);
        if (!list) this.byUtcDay.set(d, (list = []));
        list.push(span);
      }
      this.lastDayStart = start;
      this.lastDayEnd = end;
      this.lastDate = date;
      this.lastSpan = span;
    }
    return span;
  }

  private rawDateOf(at: number): DateKey {
    const f = this.fields(at);
    return `${f.year}-${f.month}-${f.day}`;
  }

  private findStart(date: DateKey): number {
    const match = DATE_KEY.exec(date);
    if (!match) throw new StapleError("validation", `Expected a calendar day YYYY-MM-DD; got "${date}".`);
    const utcMidnight = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (this.isUtc) return utcMidnight;
    let guess = utcMidnight - this.offsetAt(utcMidnight);
    guess = utcMidnight - this.offsetAt(guess);
    // A skipped midnight: step forward to the first instant whose local date is `date`.
    while (this.rawDateOf(guess) < date) guess += 15 * 60_000;
    while (this.rawDateOf(guess - 1) === date) guess -= 15 * 60_000;
    return guess;
  }

  /** The zone's offset from UTC at `at`, in ms (positive east of Greenwich). */
  private offsetAt(at: number): number {
    const f = this.fields(at);
    const wall = Date.UTC(Number(f.year), Number(f.month) - 1, Number(f.day), Number(f.hour), Number(f.minute), Number(f.second));
    return wall - Math.floor(at / 1000) * 1000;
  }

  private fields(at: number): Record<string, string> {
    const out: Record<string, string> = {};
    for (const part of this.format.formatToParts(new Date(at))) out[part.type] = part.value;
    return out;
  }
}

/** The day after `date`, as a calendar (not 24-hour) step. */
export function nextDate(date: DateKey): DateKey {
  return addDays(date, 1);
}

/** Whole calendar days from `from` to `to`, both included. */
export function daysInclusive(from: DateKey, to: DateKey): number {
  return daysBetween(from, to) + 1;
}

/** Every day from `from` to `to`, both included. */
export function eachDate(from: DateKey, to: DateKey): DateKey[] {
  const out: DateKey[] = [];
  for (let day = from; day <= to; day = nextDate(day)) out.push(day);
  return out;
}

/** True for a well-formed calendar day that exists (`2026-02-30` does not). */
export function isDateKey(value: string): boolean {
  const match = DATE_KEY.exec(value);
  if (!match) return false;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).toISOString().slice(0, 10) === value;
}
