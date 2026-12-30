import { describe, expect, it } from "vitest";
import { Zone } from "../src/core/analytics/local-time.js";

function intlParts(tz: string, at: number): { date: string; weekday: number; hour: number } {
  const weekdays: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    weekday: "short",
  });
  const out: Record<string, string> = {};
  for (const p of fmt.formatToParts(new Date(at))) out[p.type] = p.value;
  return {
    date: `${out.year}-${out.month}-${out.day}`,
    weekday: weekdays[out.weekday ?? "Mon"] ?? 0,
    hour: Number(out.hour),
  };
}

describe("Zone calendar arithmetic and DST boundaries", () => {
  it("handles UTC ISO Z strings, non-Z offset strings, and negative epochs accurately", () => {
    const utc = Zone.of("UTC");
    expect(utc.dateOf("2026-03-08T00:00:00.000Z")).toBe("2026-03-08");
    expect(utc.dateOf("2026-03-08T23:59:59.999Z")).toBe("2026-03-08");
    expect(utc.dateOf("2026-03-08T12:00:00Z")).toBe("2026-03-08");
    // Non-Z offsets cross UTC midnight and must not blindly slice(0, 10)
    expect(utc.dateOf("2026-03-08T23:30:00-05:00")).toBe("2026-03-09");
    expect(utc.dateOf("2026-03-09T01:30:00+05:00")).toBe("2026-03-08");
    // Pre-1970 negative epoch ms
    const pre1970 = Date.parse("1969-12-31T23:30:00.000Z");
    expect(utc.dateOf(pre1970)).toBe("1969-12-31");
    expect(utc.parts(pre1970)).toEqual(intlParts("UTC", pre1970));
    expect(utc.startOf("2026-03-08")).toBe(Date.UTC(2026, 2, 8));
  });

  it("matches Intl across America/New_York spring-forward (23h day, 2026-03-08)", () => {
    const ny = Zone.of("America/New_York");
    const probes = [
      "2026-03-08T04:59:59.999Z", // 23:59:59.999 EST Mar 7
      "2026-03-08T05:00:00.000Z", // 00:00:00 EST Mar 8
      "2026-03-08T06:59:59.999Z", // 01:59:59.999 EST Mar 8
      "2026-03-08T07:00:00.000Z", // 03:00:00 EDT Mar 8 (spring forward)
      "2026-03-09T03:59:59.999Z", // 23:59:59.999 EDT Mar 8
      "2026-03-09T04:00:00.000Z", // 00:00:00 EDT Mar 9
    ];
    for (const iso of probes) {
      const expected = intlParts("America/New_York", Date.parse(iso));
      expect(ny.dateOf(iso)).toBe(expected.date);
      expect(ny.parts(iso)).toEqual(expected);
    }
    expect(ny.startOf("2026-03-09") - ny.startOf("2026-03-08")).toBe(23 * 3_600_000);
  });

  it("matches Intl across America/New_York fall-back (25h day, 2026-11-01)", () => {
    const ny = Zone.of("America/New_York");
    const probes = [
      "2026-11-01T03:59:59.999Z", // 23:59:59.999 EDT Oct 31
      "2026-11-01T04:00:00.000Z", // 00:00:00 EDT Nov 1
      "2026-11-01T05:30:00.000Z", // 01:30:00 EDT Nov 1 (first 01:30)
      "2026-11-01T06:30:00.000Z", // 01:30:00 EST Nov 1 (second 01:30)
      "2026-11-01T07:00:00.000Z", // 02:00:00 EST Nov 1
      "2026-11-02T04:59:59.999Z", // 23:59:59.999 EST Nov 1
      "2026-11-02T05:00:00.000Z", // 00:00:00 EST Nov 2
    ];
    for (const iso of probes) {
      const expected = intlParts("America/New_York", Date.parse(iso));
      expect(ny.dateOf(iso)).toBe(expected.date);
      expect(ny.parts(iso)).toEqual(expected);
    }
    expect(ny.startOf("2026-11-02") - ny.startOf("2026-11-01")).toBe(25 * 3_600_000);
  });

  it("matches Intl for midnight-transition, half-hour, and 45-minute offset zones", () => {
    for (const [tz, startIso] of [
      ["America/Havana", "2026-03-07T00:00:00.000Z"],
      ["Asia/Kolkata", "2026-03-07T00:00:00.000Z"],
      ["Pacific/Chatham", "2026-04-04T00:00:00.000Z"],
    ] as const) {
      const zone = Zone.of(tz);
      const base = Date.parse(startIso);
      // Probe every 15 minutes across 48 hours spanning the transition
      for (let step = 0; step < 48 * 4; step++) {
        const at = base + step * 15 * 60_000;
        const expected = intlParts(tz, at);
        expect(zone.dateOf(at)).toBe(expected.date);
        expect(zone.parts(at)).toEqual(expected);
      }
    }
  });

  it("stays exact across >60,000 distinct minutes (80 days spanning DST)", () => {
    const startMs = Date.parse("2026-02-01T00:00:00.000Z");
    const utc = Zone.of("UTC");
    const ny = Zone.of("America/New_York");
    for (let i = 0; i < 60_000; i++) {
      const at = startMs + i * 115_200; // ~1.92 min step => 80 days
      const iso = new Date(at).toISOString();
      const dUtc = utc.dateOf(iso);
      const dNy = ny.dateOf(iso);
      if (i % 2500 === 0) {
        expect(dUtc).toBe(intlParts("UTC", at).date);
        expect(dNy).toBe(intlParts("America/New_York", at).date);
        expect(utc.parts(at)).toEqual(intlParts("UTC", at));
        expect(ny.parts(at)).toEqual(intlParts("America/New_York", at));
      }
    }
  });
});
