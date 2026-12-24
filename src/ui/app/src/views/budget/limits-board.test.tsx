/**
 * The plan limits board from one `GET /api/usage` answer: a column per window length shared by
 * every row, at risk said with a word, an icon and the hatch, an unknown never drawn as 0, every
 * pooled subscription named without its ref, and the Plan limits tile's sentence.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProxySourceStatus, UsageView } from "@/lib/telemetry-types";
import type { BudgetAccountView, BudgetLimitReading, BudgetView, LimitPressure } from "@/lib/types";
import { PlanLimitsBoard, boardColumns, limitsHeadline } from "./limits-board";
import type { PlanAccountRow, PlanWindowRow } from "./usage-data";

const AS_OF = "2026-12-23T12:00:00.000Z";
const NOW = Date.parse(AS_OF);
const HOUR = 3600;

function pressure(patch: Partial<LimitPressure> = {}): LimitPressure {
  return {
    provisional: true,
    observed: null,
    lastReadingAgeSeconds: 60,
    secondsToReset: 2 * HOUR + 45 * 60,
    reservePercent: 20,
    sustainablePercentPerHour: null,
    ratio: null,
    state: null,
    exhaustion: null,
    reserveReach: null,
    safeConcurrency: null,
    confidence: null,
    missing: { state: "input_missing" },
    missingInputs: { state: ["second_reading"] },
    ...patch,
  };
}

function limit(limitKey: string, windowSeconds: number | null, remaining: number | null, patch: Partial<BudgetLimitReading> = {}, pressurePatch: Partial<LimitPressure> = {}): BudgetLimitReading {
  return {
    limitKey,
    status: "current",
    window: { id: `window-${limitKey}`, label: null, resetsAt: "2026-12-23T14:45:00.000Z", windowSeconds, status: "current" },
    latestSample: { id: `sample-${limitKey}`, observedAt: "2026-12-23T11:59:00.000Z", recordedAt: "2026-12-23T11:59:00.000Z", usedPercent: remaining === null ? null : 100 - remaining, source: { kind: "cliproxy", harnessVersion: null, field: limitKey }, heartbeat: false },
    highWaterPercent: null,
    remainingPercent: remaining,
    regressionCount: 0,
    sampleCount: 1,
    stale: false,
    missing: {},
    quality: { state: "exact", reasons: [] },
    pressure: pressure(pressurePatch),
    ...patch,
  };
}

const AT_RISK: Partial<LimitPressure> = {
  state: "unsafe",
  ratio: 1.6,
  secondsToReset: 3 * HOUR + 25 * 60,
  reserveReach: { atPace: "before_reset", seconds: HOUR + 19 * 60, at: "2026-12-23T13:19:00.000Z" },
  missing: {},
  missingInputs: {},
};
const ON_TRACK: Partial<LimitPressure> = { state: "within", ratio: 0.4, missing: {}, missingInputs: {} };

const pooled = (accountRef: string, name: string, provider: string, patch: Partial<ProxySourceStatus["accounts"][number]> = {}): ProxySourceStatus["accounts"][number] => ({
  accountRef,
  label: `NAS · ${name}`,
  name,
  provider,
  status: "ok",
  limitsCount: 2,
  idle: [],
  error: null,
  errorCode: null,
  unavailable: false,
  lastAttemptAt: "2026-12-23T11:56:00.000Z",
  lastSuccessAt: "2026-12-23T11:56:00.000Z",
  retryAt: null,
  ...patch,
});

const REFS = {
  claude1: "cliproxy-nas-claude-21c727b8",
  claude2: "cliproxy-nas-claude-6dc5e95c",
  codex1: "cliproxy-nas-codex-b15280ab",
  codex2: "cliproxy-nas-codex-bd499633",
  gemini: "cliproxy-nas-gemini-0f0f0f0f",
} as const;

const HUB: ProxySourceStatus = {
  id: "cliproxy-nas",
  kind: "cliproxy",
  label: "NAS",
  url: "http://hub.invalid:8317",
  enabled: true,
  hasKey: true,
  lastCheckedAt: "2026-12-23T11:56:00.000Z",
  lastSuccessAt: "2026-12-23T11:56:00.000Z",
  lastError: null,
  lastErrorCode: null,
  accounts: [
    pooled(REFS.claude1, "Claude #1", "claude", { ordinal: 1 }),
    pooled(REFS.claude2, "Claude #2", "claude", { ordinal: 2 }),
    pooled(REFS.codex1, "Codex #1", "codex", { ordinal: 1 }),
    pooled(REFS.codex2, "Codex #2", "codex", { ordinal: 2 }),
  ],
};

const account = (accountRef: string, provider: string, limits: BudgetLimitReading[]): BudgetAccountView => ({ provider, accountRef, bound: false, limits, missing: {} });

/** VP's four subscriptions: Claude #1 reports only its week, Claude #2's 5-hour limit is at risk, the Codex pair report a week each. */
const LIMITS: BudgetView = {
  asOf: AS_OF,
  budgetCapture: true,
  reserve: { percent: 20, source: "provisional_default", note: null },
  pressureRule: { provisional: true, unsafeAtRatio: 1, note: "" },
  accounts: [
    account(REFS.claude1, "anthropic", [limit("seven_day", 604_800, 100)]),
    account(REFS.claude2, "anthropic", [limit("five_hour", 18_000, 86, {}, AT_RISK), limit("seven_day", 604_800, 46, {}, { secondsToReset: HOUR + 45 * 60 })]),
    account(REFS.codex1, "openai", [limit("codex.primary", 604_800, 77, {}, { secondsToReset: 84 * HOUR })]),
    account(REFS.codex2, "openai", [limit("codex.primary", 604_800, 77, {}, { secondsToReset: 84 * HOUR })]),
  ],
};

function usage(patch: Partial<UsageView> = {}): UsageView {
  return { asOf: AS_OF, host: "workstation", capture: true, agents: [], series: [], sessions: [], planLimits: LIMITS, proxySources: [HUB], ...patch };
}

const render = (view: UsageView, defaultOpen: readonly string[] = []): string => renderToStaticMarkup(<PlanLimitsBoard view={view} heldSeconds={0} onRefresh={() => {}} defaultOpen={defaultOpen} />);
const text = (markup: string): string => markup.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");
/** The markup from the element carrying `marker` up to the next `until`. */
const between = (markup: string, marker: string, until: string): string => {
  const at = markup.indexOf(marker);
  expect(at, marker).toBeGreaterThan(-1);
  return markup.slice(at).split(until)[0]!;
};
const rowOf = (markup: string, ref: string): string => between(markup, `data-account-row="${ref}"`, "</summary>");
/** A whole row, up to the next row or the board's footer. */
const wholeRow = (markup: string, ref: string): string => {
  const rest = between(markup, `data-account-row="${ref}"`, "<footer");
  const next = rest.indexOf("data-account-row=", 1);
  return next === -1 ? rest : rest.slice(0, next);
};
const columnsOf = (markup: string): string[] => [...markup.matchAll(/data-column="([^"]+)"/g)].map((match) => match[1]!);
const windowRow = (key: string, windowSeconds: number | null): PlanWindowRow => ({ key, span: key, windowSeconds, state: "reading", usedPercent: 10, remainingPercent: 90, resetsAt: null, observedAt: null, ageSeconds: null, stale: false });
const rowWith = (...windows: PlanWindowRow[]): Pick<PlanAccountRow, "windows"> => ({ windows });

describe("the board's columns", () => {
  it("are one per window length across every row, shortest first, named without 'limit'", () => {
    const { columns, keysByRow } = boardColumns([
      rowWith(windowRow("seven_day", 604_800), windowRow("five_hour", 18_000)),
      rowWith(windowRow("codex.primary", 604_800)),
      // Two weekly limits on one account: the later key gets its own column.
      rowWith(windowRow("seven_day", 604_800), windowRow("seven_day_opus", 604_800)),
      rowWith(windowRow("gemini.pro", null)),
    ]);
    expect(columns.map((column) => [column.key, column.label])).toEqual([
      ["w:18000", "5-hour"],
      ["w:604800", "Weekly"],
      ["k:seven_day_opus", "Weekly Opus"],
      ["k:gemini.pro", "Gemini pro"],
    ]);
    expect(keysByRow[1]!.get("codex.primary")).toBe("w:604800");
    expect(keysByRow[2]!.get("seven_day_opus")).toBe("k:seven_day_opus");
  });

  it("stop at four; the rest are behind the row's details", () => {
    const { columns, hidden } = boardColumns([rowWith(windowRow("a", 60), windowRow("b", 3_600), windowRow("c", 18_000), windowRow("d", 86_400), windowRow("e", 604_800))]);
    expect(columns.map((column) => column.label)).toEqual(["A", "1-hour", "5-hour", "Daily"]);
    expect(hidden).toBe(1);
    const markup = render(
      usage({
        proxySources: [],
        planLimits: { ...LIMITS, accounts: [account("local-many", "anthropic", [limit("a", 60, 90), limit("b", 3_600, 90), limit("five_hour", 18_000, 90), limit("d", 86_400, 90), limit("seven_day", 604_800, 90)])] },
      }),
    );
    expect(text(rowOf(markup, "local-many"))).toContain("+1 more in details");
  });

  it("line up: the header and every row draw the same columns in the same order, a blank where a row has none", () => {
    const markup = render(usage());
    const head = [...between(markup, "data-limits-columns", "</div>").matchAll(/data-column-head="([^"]+)"/g)].map((match) => match[1]);
    expect(head).toEqual(["w:18000", "w:604800"]);
    expect(text(between(markup, "data-limits-columns", "</div>"))).toContain("Subscription 5-hour Weekly");
    for (const ref of [REFS.claude1, REFS.claude2, REFS.codex1, REFS.codex2]) expect(columnsOf(rowOf(markup, ref))).toEqual(head);
    // Codex has no 5-hour window: an empty cell holds its place on the desk.
    expect(rowOf(markup, REFS.codex1)).toMatch(/aria-hidden="true" class="hidden @3xl\/limits:block" data-column="w:18000" data-blank/);
    // One template for the header and the rows.
    const template = "--limits-cols:minmax(10rem, 15rem) repeat(2, minmax(0, 1fr)) 1.5rem";
    expect(markup.split(template).length).toBeGreaterThan(4);
  });
});

describe("a row", () => {
  it("at risk wears the hatch, says At risk with an icon, and why", () => {
    const markup = render(usage());
    const row = rowOf(markup, REFS.claude2);
    expect(markup).toContain(`data-account-row="${REFS.claude2}" data-pressure="unsafe"`);
    expect(row).toContain("data-unsafe-hatch");
    const cell = text(between(row, 'data-window="five_hour"', 'data-window="seven_day"'));
    expect(cell).toContain("86% left");
    expect(cell).toContain("At risk");
    expect(cell).toContain("Resets in 3h 25m · reaches the 20% reserve in 1h 19m");
    expect(between(row, 'data-window="five_hour"', "</svg>")).toContain("<svg");
    // The meter says what it shows.
    expect(row).toContain('role="img" aria-label="86% left now. Safety reserve: 20%."');
    // The others are not at risk: no hatch, and a pace not yet measured is said so.
    expect(rowOf(markup, REFS.codex1)).not.toContain("data-unsafe-hatch");
    expect(text(rowOf(markup, REFS.codex1))).toContain("77% left");
    expect(text(rowOf(markup, REFS.codex1))).toContain("Resets in 3 days 12h · pace not measured yet");
    expect(text(rowOf(markup, REFS.codex1))).not.toContain("At risk");
  });

  it("on track says so in muted words, with no suffix", () => {
    const view = usage({ planLimits: { ...LIMITS, accounts: [account(REFS.claude1, "anthropic", [limit("five_hour", 18_000, 60, {}, ON_TRACK), limit("seven_day", 604_800, 80, {}, ON_TRACK)])] } });
    const row = text(rowOf(render(view), REFS.claude1));
    expect(row).toContain("60% left On track");
    expect(row).toContain("Resets in 2h 45m ");
    expect(row).not.toContain("pace not measured");
  });

  it("draws idle, not reported and elapsed windows as full or a dash, never 0%", () => {
    const hub: ProxySourceStatus = { ...HUB, accounts: [pooled(REFS.claude1, "Claude #1", "claude", { idle: ["five_hour"] }), pooled(REFS.claude2, "Claude #2", "claude")] };
    const view = usage({
      proxySources: [hub],
      planLimits: {
        ...LIMITS,
        accounts: [
          account(REFS.claude1, "anthropic", [limit("seven_day", 604_800, 100)]),
          account(REFS.claude2, "anthropic", [limit("five_hour", 18_000, null, { status: "elapsed", window: { id: "w", label: null, resetsAt: "2026-12-23T11:00:00.000Z", windowSeconds: 18_000, status: "elapsed" } })]),
        ],
      },
    });
    const markup = render(view);
    const idle = between(rowOf(markup, REFS.claude1), 'data-window="five_hour"', 'data-window="seven_day"');
    expect(idle).toContain('data-window-state="idle"');
    expect(text(idle)).toContain("100% left");
    expect(text(idle)).toContain("Not started. Counts from your next use.");
    const elapsed = between(rowOf(markup, REFS.claude2), 'data-window="five_hour"', 'data-window="seven_day"');
    expect(elapsed).toContain('data-window-state="elapsed"');
    expect(text(elapsed)).toContain("— ");
    expect(text(elapsed)).toContain("Window ended. No newer reading yet.");
    expect(elapsed).toContain('aria-label="No reading"');
    const missing = between(rowOf(markup, REFS.claude2), 'data-window="seven_day"', "</summary>");
    expect(missing).toContain('data-window-state="not_reported"');
    expect(text(missing)).toContain("— Not reported on the last check");
    expect(missing).not.toContain("data-fill");
    for (const ref of [REFS.claude1, REFS.claude2]) expect(text(rowOf(markup, ref))).not.toMatch(/\b0%/);
  });

  it("for a hub account with nothing stored, says why on one line, and does not open", () => {
    const hub: ProxySourceStatus = {
      ...HUB,
      accounts: [...HUB.accounts, pooled(REFS.gemini, "Gemini #1", "gemini", { status: "unsupported", limitsCount: 0 }), pooled("cliproxy-nas-codex-cccccccc", "Codex #3", "codex", { status: "pending", lastSuccessAt: null })],
    };
    const markup = render(usage({ proxySources: [hub] }));
    const gemini = wholeRow(markup, REFS.gemini);
    expect(gemini.startsWith(`data-account-row="${REFS.gemini}" data-pressure="unknown" class="relative`)).toBe(true);
    expect(gemini).not.toContain("<summary");
    expect(text(gemini)).toContain("Gemini #1 Limits not readable yet");
    expect(text(between(gemini, "data-row-reason", "</p>"))).toContain("Limits can't be read for this provider yet.");
    const pending = wholeRow(markup, "cliproxy-nas-codex-cccccccc");
    expect(text(pending)).toContain("Codex #3 Not checked yet");
    expect(text(between(pending, "data-row-reason", "</p>"))).toContain("Not checked yet.");
  });

  it("opens to the account's plain limit cards, with no second heading", () => {
    const closed = render(usage());
    expect(closed).not.toContain("data-row-details");
    const markup = render(usage(), [REFS.claude2]);
    expect(markup).toMatch(new RegExp(`<details data-account-row="${REFS.claude2}"[^>]* open=""`));
    const details = between(markup, "data-row-details", `data-account-row="${REFS.codex1}"`);
    expect(details).toContain(`data-account="${REFS.claude2}"`);
    expect(details).toContain('data-limit="five_hour"');
    expect(details).toContain('data-limit="seven_day"');
    expect(details).toContain('data-plain-block="measured"');
    expect(details).not.toContain("<h2");
    expect(text(details)).toContain("Checked with the NAS hub 4 min ago.");
  });
});

describe("the board", () => {
  it("names every subscription without its ref while closed, and says the reserve and the risk in its header", () => {
    const markup = render(usage());
    const closed = text(markup.replace(/<details data-details[\s\S]*?<\/details>/g, ""));
    expect(closed).not.toMatch(/cliproxy-/);
    expect(closed).not.toMatch(/@/);
    expect(closed).toContain("Claude #1");
    expect(closed).toContain("Codex #2");
    const header = text(between(markup, "<header", "</header>"));
    expect(header).toContain("Plan limits 4 subscriptions. Staple keeps 20% of each limit in reserve (a default until you set one).");
    expect(header).toContain("1 limit at risk");
    expect(text(between(markup, 'data-plan-group="hub:cliproxy-nas"', "</div>"))).toContain("NAS CLIProxyAPI hub · 4 subscriptions checked 4 min ago");
  });

  it("says a hub's own error under its group, and that the readings shown are the last good ones", () => {
    const markup = render(usage({ proxySources: [{ ...HUB, lastError: "The NAS hub turned down the management key.", lastErrorCode: "rejected" }] }));
    const line = between(markup, "<p data-hub-error", "</p>");
    expect(text(line)).toContain("The NAS hub turned down the management key. Showing the last good readings.");
    expect(line).toContain("<svg");
    // Each of its rows says it couldn't be checked, the reason in its title.
    expect(rowOf(markup, REFS.codex1)).toContain('title="The NAS hub turned down the management key."');
    expect(text(rowOf(markup, REFS.codex1))).toContain("Couldn’t check");
  });
});

describe("the Plan limits tile", () => {
  it("counts the limits at risk and says why the soonest one is", () => {
    expect(limitsHeadline(usage(), NOW)).toEqual({
      label: "Plan limits",
      value: "1",
      unit: "at risk",
      risk: true,
      sentence: "Claude #2's 5-hour limit reaches the 20% reserve in 1h 19m.",
      note: "Pace not measured yet for 4 of 5",
    });
    const two = usage({ planLimits: { ...LIMITS, accounts: [...LIMITS.accounts, account("local", "anthropic", [limit("seven_day", 604_800, 15, {}, { ...AT_RISK, reserveReach: { atPace: "already", seconds: 0, at: null } })])] } });
    const head = limitsHeadline(two, NOW);
    expect(head.value).toBe("2");
    expect(head.sentence).toBe("local's weekly limit is at or below the 20% reserve. 1 more at risk.");
  });

  it("with none at risk, names the lowest limit and how many are on track", () => {
    const view = usage({
      planLimits: { ...LIMITS, accounts: [account(REFS.claude1, "anthropic", [limit("five_hour", 18_000, 64, {}, ON_TRACK), limit("seven_day", 604_800, 41, {}, ON_TRACK)]), account(REFS.codex1, "openai", [limit("codex.primary", 604_800, 77)])] },
    });
    expect(limitsHeadline(view, NOW)).toEqual({ label: "Lowest plan limit", value: "41%", unit: "left", risk: false, sentence: "Claude #1, weekly. 2 of 3 on track, 1 with no pace measured yet." });
  });

  it("with nothing readable, has no figure", () => {
    const view = usage({ planLimits: { ...LIMITS, accounts: [account(REFS.claude1, "anthropic", [])] } });
    expect(limitsHeadline(view, NOW)).toEqual({ label: "Plan limits", value: null, risk: false });
  });
});

describe("one subscription signed in twice on a hub", () => {
  // Codex #2 is the same ChatGPT account as Codex #1: the hub marks the second sign-in, and so does its stored display.
  const twice = usage({
    proxySources: [{ ...HUB, accounts: HUB.accounts.map((entry) => (entry.accountRef === REFS.codex2 ? { ...entry, duplicateOf: REFS.codex1 } : entry)) }],
  });

  it("is one row that names its other sign-in, and is counted once", () => {
    const markup = render(twice);
    expect(markup).toContain(`data-account-row="${REFS.codex1}"`);
    expect(markup).not.toContain(`data-account-row="${REFS.codex2}"`);
    expect(text(rowOf(markup, REFS.codex1))).toContain("Codex #1 2 sign-ins");
    expect(text(markup)).not.toContain("Codex #2 ");
    expect(text(between(markup, 'data-testid="usage-limits-sentence"', "</p>"))).toContain("3 subscriptions.");
    expect(text(between(markup, 'data-plan-group="hub:cliproxy-nas"', "</div>"))).toContain("CLIProxyAPI hub · 3 subscriptions");
    // Without the mark, they stay two rows.
    expect(render(usage())).toContain(`data-account-row="${REFS.codex2}"`);
  });

  it("says in its details that the other sign-in is the same allowance", () => {
    const open = wholeRow(render(twice, [REFS.codex1]), REFS.codex1);
    expect(text(between(open, "data-row-duplicates", "</p>"))).toContain("Also signed in as Codex #2 on this hub. It is the same subscription, so there is one allowance.");
  });

  it("counts its limits once in the tile", () => {
    const calm = (view: UsageView): UsageView => ({ ...view, planLimits: { ...LIMITS, accounts: LIMITS.accounts.map((entry) => (entry.accountRef === REFS.claude2 ? account(REFS.claude2, "anthropic", [limit("seven_day", 604_800, 46)]) : entry)) } });
    expect(limitsHeadline(calm(usage()), NOW).sentence).toContain("0 of 4 on track");
    expect(limitsHeadline(calm(twice), NOW).sentence).toContain("0 of 3 on track");
  });

  it("is drawn from the sign-in that has a reading when the first has none", () => {
    const secondOnly = { ...twice, planLimits: { ...LIMITS, accounts: LIMITS.accounts.filter((entry) => entry.accountRef !== REFS.codex1) } };
    const markup = render(secondOnly);
    expect(markup).toContain(`data-account-row="${REFS.codex2}"`);
    expect(markup).not.toContain(`data-account-row="${REFS.codex1}"`);
    expect(text(rowOf(markup, REFS.codex2))).toContain("77% left");
  });
});

describe("a hub's last check", () => {
  it("is said as out of date once it is older than a reading may be, and plainly before that", () => {
    const fresh = between(render(usage()), "data-hub-checked", "</span>");
    expect(fresh).not.toContain("data-out-of-date");
    expect(text(fresh)).toContain("checked 4 min ago");
    const old = between(render(usage({ asOf: "2026-12-23T12:30:00.000Z" })), "data-hub-checked", "</span>");
    expect(old).toContain("data-out-of-date");
    expect(text(old)).toContain("checked 34 min ago, out of date");
  });
});
