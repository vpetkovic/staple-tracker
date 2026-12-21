/**
 * The follow-up preview's model: every pickup, run policy, limit and Inbox combination on the
 * sample tickets, and a half-typed number never breaking it. The decisions are core's own
 * (`compareFollowUps`, `planDrain`, `DRAIN_HIGH_PRIORITIES`); these pin that the preview asks
 * them and words their answers.
 */
import { describe, expect, it } from "vitest";
import { FOLLOW_UP_PICKUPS, FOLLOW_UP_RUN_POLICIES } from "../../../../../core/follow-ups";
import {
  FOLLOW_UP_KEYS,
  previewInbox,
  previewQueue,
  previewRun,
  previewSettings,
  previewSummary,
  sample,
  samplePrefix,
} from "./followup-preview-model";

const refs = (rows: ReadonlyArray<{ ref: string }>) => rows.map((row) => row.ref);
const reader = (values: Record<string, unknown>) => (key: string) => values[key];

describe("the sample", () => {
  it("wears the workspace's prefix, else STA", () => {
    expect(sample("APP").epicA.ref).toBe("APP-50");
    expect(sample("app").followUps.map((f) => f.foundIn)).toEqual(["APP-55", "APP-52"]);
    expect(samplePrefix(undefined)).toBe("STA");
    expect(samplePrefix("")).toBe("STA");
    expect(samplePrefix("not a prefix")).toBe("STA");
  });
});

describe("pickup order", () => {
  it("band: the plan, then follow-ups most urgent first (core's order), then the rest of the backlog", () => {
    const bands = previewQueue("band");
    expect(bands.map((band) => band.id)).toEqual(["plan", "follow_up", "unqueued"]);
    expect(refs(bands[0]!.rows)).toEqual(["STA-50", "STA-60"]);
    // STA-88 was filed first; STA-91 is high priority, so priority wins over age.
    expect(refs(bands[1]!.rows)).toEqual(["STA-91", "STA-88"]);
    expect(bands[1]!.rows.map((row) => row.followUp)).toEqual([
      { priority: "high", word: "high", foundIn: "STA-52" },
      { priority: "medium", word: "med", foundIn: "STA-55" },
    ]);
    expect(refs(bands[2]!.rows)).toEqual(["STA-12"]);
  });

  it("off: no follow-up band; follow-ups sit in the backlog in list order and keep their badges", () => {
    const bands = previewQueue("off");
    expect(bands.map((band) => band.id)).toEqual(["plan", "unqueued"]);
    expect(refs(bands[1]!.rows)).toEqual(["STA-91", "STA-12", "STA-88"]);
    expect(bands[1]!.rows.map((row) => row.followUp?.foundIn ?? null)).toEqual(["STA-52", null, "STA-55"]);
  });

  it("a row keeps its key in either band, so it can slide between them", () => {
    const keyOf = (pickup: (typeof FOLLOW_UP_PICKUPS)[number]) =>
      new Map(previewQueue(pickup).flatMap((band) => band.rows.map((row) => [row.ref, row.key] as const)));
    expect(keyOf("band")).toEqual(keyOf("off"));
  });
});

describe("an autopilot run over Epic A", () => {
  const steps = (policy: (typeof FOLLOW_UP_RUN_POLICIES)[number], cap: number) =>
    previewRun(policy, cap).steps.map((step) => [step.kind, step.ticket?.ref ?? null, step.tag ?? null]);

  it("park: works its tickets, parks both follow-ups, and lists them", () => {
    expect(steps("park", 3)).toEqual([
      ["work", null, null],
      ["leave", "STA-91", "parked"],
      ["leave", "STA-88", "parked"],
      ["finish", null, null],
    ]);
    expect(previewRun("park", 3).steps.at(-1)!.text).toBe("Finishes and lists 2 follow-ups for you");
  });

  it("drain_high: takes the high one, leaves the medium one as not urgent", () => {
    expect(steps("drain_high", 3)).toEqual([
      ["work", null, null],
      ["take", "STA-91", "1 of 3"],
      ["leave", "STA-88", "not urgent"],
      ["finish", null, null],
    ]);
  });

  it("drain_all: takes both, counting each against the limit, and finishes clean", () => {
    expect(steps("drain_all", 3)).toEqual([
      ["work", null, null],
      ["take", "STA-91", "1 of 3"],
      ["take", "STA-88", "2 of 3"],
      ["finish", null, null],
    ]);
    expect(previewRun("drain_all", 3).steps.at(-1)!.text).toBe("Finishes");
  });

  it("a limit of 1 takes the most urgent and leaves the next as limit reached", () => {
    expect(steps("drain_all", 1)).toEqual([
      ["work", null, null],
      ["take", "STA-91", "1 of 1"],
      ["leave", "STA-88", "limit reached"],
      ["finish", null, null],
    ]);
  });

  it("a limit of 0 takes nothing new, under either taking policy", () => {
    expect(steps("drain_all", 0)).toEqual([
      ["work", null, null],
      ["leave", "STA-91", "limit reached"],
      ["leave", "STA-88", "limit reached"],
      ["finish", null, null],
    ]);
    expect(steps("drain_high", 0).map((step) => step[2])).toEqual([null, "limit reached", "not urgent", null]);
  });

  it("every policy and limit accounts for both follow-ups exactly once", () => {
    for (const policy of FOLLOW_UP_RUN_POLICIES) {
      for (const cap of [0, 1, 2, 3, 50]) {
        const run = previewRun(policy, cap);
        expect(run.taken + run.left, `${policy} ${cap}`).toBe(2);
        expect(run.taken, `${policy} ${cap}`).toBeLessThanOrEqual(cap);
      }
    }
  });
});

describe("the Inbox", () => {
  it("urgent on: the high one now, the medium one once it has waited", () => {
    expect(previewInbox(true, 14).map((line) => [line.ref, line.when, line.tone])).toEqual([
      ["STA-91", "now", "now"],
      ["STA-88", "after 14 days", "later"],
    ]);
  });

  it("urgent off: both only once they have waited", () => {
    expect(previewInbox(false, 1).map((line) => line.when)).toEqual(["after 1 day", "after 1 day"]);
  });

  it("zero days turns waiting notices off; urgent still flags the high one", () => {
    expect(previewInbox(true, 0).map((line) => [line.when, line.tone])).toEqual([["now", "now"], ["never", "never"]]);
    expect(previewInbox(false, 0).map((line) => line.tone)).toEqual(["never", "never"]);
  });
});

describe("reading a draft that is being typed", () => {
  it("uses every shown value as it stands", () => {
    const settings = previewSettings(
      reader({
        [FOLLOW_UP_KEYS.pickup]: "band",
        [FOLLOW_UP_KEYS.runs]: "drain_high",
        [FOLLOW_UP_KEYS.cap]: 1,
        [FOLLOW_UP_KEYS.urgent]: false,
        [FOLLOW_UP_KEYS.staleDays]: 7,
      }),
    );
    expect(settings).toEqual({ queuePolicy: "advisory", pickup: "band", policy: "drain_high", cap: 1, urgent: false, staleDays: 7, fallbacks: [] });
  });

  it("a number not yet valid stands in with its saved value and says so", () => {
    const saved = reader({ [FOLLOW_UP_KEYS.cap]: 2, [FOLLOW_UP_KEYS.staleDays]: 30 });
    for (const typed of ["", "1.5", 1.5, -1, 400, Number.NaN, null, undefined]) {
      const settings = previewSettings(reader({ [FOLLOW_UP_KEYS.cap]: typed, [FOLLOW_UP_KEYS.staleDays]: typed }), saved);
      expect(previewSettings(reader({ [FOLLOW_UP_KEYS.cap]: 51 }), saved).cap).toBe(2);
      expect(settings.cap, String(typed)).toBe(2);
      expect(settings.staleDays, String(typed)).toBe(30);
      expect(settings.fallbacks, String(typed)).toEqual(["cap", "staleDays"]);
    }
  });

  it("falls back to the registry's defaults when nothing is readable", () => {
    expect(previewSettings(() => undefined)).toEqual({
      queuePolicy: "advisory",
      pickup: "off",
      policy: "park",
      cap: 3,
      urgent: true,
      staleDays: 14,
      fallbacks: ["cap", "staleDays"],
    });
  });

  it("models strict queue order honestly when Epic B is still in the plan", () => {
    const strict = previewSettings(reader({ [FOLLOW_UP_KEYS.queuePolicy]: "strict", [FOLLOW_UP_KEYS.runs]: "drain_high", [FOLLOW_UP_KEYS.cap]: 3 }));
    expect(strict.queuePolicy).toBe("strict");
    const run = previewRun("drain_high", 3, sample(), "strict");
    expect(run.strictBlocked).toBe(true);
    expect(run.taken).toBe(0);
    expect(run.steps.filter((step) => step.kind === "leave").map((step) => [step.ticket?.ref, step.tag])).toEqual([
      ["STA-91", "out of order"],
      ["STA-88", "not urgent"],
    ]);
    expect(previewSummary(strict)).toContain("Under strict queue order");
  });

  it("365 days is the stale limit's edge; 366 is not a value", () => {
    expect(previewSettings(reader({ [FOLLOW_UP_KEYS.staleDays]: 365 })).staleDays).toBe(365);
    expect(previewSettings(reader({ [FOLLOW_UP_KEYS.staleDays]: 366 })).fallbacks).toContain("staleDays");
  });
});

describe("the summary a screen reader hears", () => {
  it("names the order, what the run takes and when each shows up", () => {
    const text = previewSummary({ queuePolicy: "advisory", pickup: "band", policy: "drain_all", cap: 1, urgent: true, staleDays: 14, fallbacks: [] });
    expect(text).toBe(
      "Follow-ups wait in their own band after your plan, STA-91 before STA-88. A run over STA-50 takes 1 of its 1 allowed follow-up. In the Inbox, STA-91 shows up now, STA-88 shows up after 14 days.",
    );
    expect(previewSummary({ queuePolicy: "advisory", pickup: "off", policy: "park", cap: 3, urgent: false, staleDays: 0, fallbacks: [] })).toBe(
      "Follow-ups wait in the backlog with the rest of the open work. A run over STA-50 takes no follow-ups. In the Inbox, STA-91 never shows up, STA-88 never shows up.",
    );
  });
});
