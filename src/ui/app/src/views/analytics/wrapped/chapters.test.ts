import { describe, expect, it } from "vitest";
import { amountOf, buildChapters, busiestHour, formatTokens, hourName, leader, letters, masks, SHOW_ALL, THIS_COMPUTER, toMarkdown, yearOnYear } from "./chapters";
import { SAMPLE_WORKSPACES, wrappedSample } from "./fixtures";
import { chapterCard, posterFacts, summaryPoster } from "./poster";
import { THEMES } from "./themes";
import { captionOf } from "./share";
import type { WrappedAsk, WrappedReport } from "./types";

const ask = (edition: WrappedAsk["edition"], year = 2026, workspace = ""): WrappedReport => wrappedSample({ edition, year, workspace });
const ids = (report: WrappedReport): string[] => buildChapters(report, SHOW_ALL).map((chapter) => chapter.id);
const HIDE = { names: true, money: true };

describe("the chapters of an edition", () => {
  it("tells three different stories", () => {
    expect(ids(ask("overall"))).toEqual(["cover", "volume", "streak", "workspaces", "epics", "milestones", "bursts", "peak", "rhythm", "record", "return", "tokens"]);
    expect(ids(ask("workspace", 2026, "exercises-api"))).toEqual(["cover", "share", "volume", "mix", "epics", "milestones", "streak", "bursts", "extremes", "rhythm", "return"]);
    expect(ids(ask("ai"))).toEqual(["cover", "hours", "lanes", "peak", "models", "shift", "reliability", "autopilot", "estimates", "tokens", "return", "receipt", "archetype"]);
  });

  it("leaves out what the year has nothing for", () => {
    // A docs workspace with no milestone and no burst, and a year before autopilot.
    const docs = ids(ask("workspace", 2026, "workshop-docs"));
    expect(docs).not.toContain("milestones");
    expect(docs).not.toContain("bursts");
    expect(ids(ask("ai", 2025))).not.toContain("autopilot");
    const bare = { ...ask("overall"), epics: [], milestones: [], bursts: [], peak: null, record: null, returns: null, tokens: null, streak: null };
    expect(ids(bare)).toEqual(["cover", "volume", "workspaces", "rhythm"]);
  });

  it("marks what only this computer knows, and nothing else", () => {
    const local = buildChapters(ask("ai"), SHOW_ALL).filter((chapter) => chapter.local).map((chapter) => chapter.id);
    expect(local).toEqual(["autopilot", "tokens", "receipt"]);
    expect(toMarkdown(ask("ai"), buildChapters(ask("ai"), SHOW_ALL), SHOW_ALL)).toContain(THIS_COMPUTER);
  });
});

describe("the figures it says", () => {
  it("compares with the same days a year earlier, and says so when there is no such year", () => {
    expect(yearOnYear(ask("overall"), (figures) => figures.done)).toBe("+143% on 2025");
    expect(yearOnYear(ask("overall", 2025), (figures) => figures.done)).toBeNull();
    expect(buildChapters(ask("overall", 2025), SHOW_ALL)[1]!.headline).toContain("2025 is the first year on record.");
  });

  it("names the model that led each quarter", () => {
    expect(leader(ask("ai"), 0)?.label).toBe("Claude Sonnet");
    expect(leader(ask("ai"), 3)?.label).toBe("Claude Opus");
    const shift = (year: number) => buildChapters(ask("ai", year), SHOW_ALL).find((chapter) => chapter.id === "shift")!;
    expect([shift(2026).hero, shift(2026).unit]).toEqual(["Opus", "took the lead from Sonnet"]);
    expect(shift(2025).headline).toContain("Claude Sonnet led every quarter.");
  });

  it("gives the type the server worked out, with the picture its evidence comes from", () => {
    const typed = (id: string) => {
      const report = { ...ask("ai"), archetype: { id, title: "Night owl", summary: "Most of it shipped at night.", evidence: "51 of 90 shipped at night" } };
      return buildChapters(report, SHOW_ALL).at(-1)!;
    };
    expect(typed("night")).toMatchObject({ id: "archetype", hero: "Night owl", headline: "Most of it shipped at night. 51 of 90 shipped at night.", visual: { kind: "heat" } });
    expect(typed("parallel").visual.kind).toBe("lanes");
    // A type this page has not heard of is still said, over the year's months.
    expect(typed("something-new").visual.kind).toBe("columns");
    expect(ids({ ...ask("ai"), archetype: null })).not.toContain("archetype");
  });

  it("counts novels as the server did, at 100,000 tokens each", () => {
    const receipt = (over: Partial<WrappedReport>) => buildChapters({ ...ask("ai"), ...over }, SHOW_ALL).find((chapter) => chapter.id === "receipt")!;
    expect(receipt({})).toMatchObject({ hero: "4,860", unit: "novels written", headline: "486M output tokens, at 100,000 for a novel.", local: true });
    // Whatever the server counted is what is said: the page does not divide again.
    expect(receipt({ equivalents: { weekHours: 40, workWeeks: 96, novels: 12.4 } }).hero).toBe("12");
    expect(receipt({ equivalents: { weekHours: 40, workWeeks: 96, novels: 0.3 } })).toMatchObject({ unit: "days without sleep", local: false });
  });

  it("does not call a year the first when the one before it is on record with nothing finished", () => {
    const volume = buildChapters({ ...ask("overall"), before: { done: 0, epicsDone: 0, bugsFixed: 0, agentHours: 3 } }, SHOW_ALL)[1]!;
    expect(volume.headline).toBe("November was the biggest month, with 429.");
  });

  it("says a return whichever way round the two counts come, and with only one of them", () => {
    const base = ask("overall").returns!;
    const back = (returns: WrappedReport["returns"]) => buildChapters({ ...ask("overall"), returns }, SHOW_ALL).find((chapter) => chapter.id === "return")!;
    expect(back({ ...base, measured: { multiple: 5, worth: 50 }, planned: { multiple: 2, worth: 20 } }).hero).toBe("2–5×");
    expect(back({ ...base, planned: null })).toMatchObject({ hero: "2.1×", headline: "The work was worth 2.1× the spend by the time agents worked.", visual: { measured: 2.1, planned: null } });
  });

  it("says hours, tokens and the busiest hour as a person does", () => {
    expect([0, 9, 12, 22].map(hourName)).toEqual(["midnight", "9 am", "noon", "10 pm"]);
    expect([64_017_000_000, 486_000_000].map(formatTokens)).toEqual(["64B", "486M"]);
    const rhythm = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
    expect(busiestHour({ rhythm })).toBeNull();
    rhythm[1]![22] = 3;
    rhythm[5]![12] = 1;
    expect(busiestHour({ rhythm })).toEqual({ weekday: "Tuesday", hour: "10 pm", count: 3, night: 0.75, weekend: 0.25 });
  });
});

describe("hiding names and money", () => {
  const editions = [ask("overall"), ask("ai"), ask("workspace", 2026, "exercises-api"), ask("workspace", 2025, "staple")];

  it("leaves no workspace, prefix, title or amount anywhere it can be taken from", () => {
    for (const report of editions) {
      const chapters = buildChapters(report, HIDE);
      const sheets = THEMES.flatMap((theme) => [summaryPoster(report, theme, HIDE), ...chapters.map((chapter, index) => chapterCard(report, chapter, index, theme, HIDE))]);
      const everything = JSON.stringify([chapters, toMarkdown(report, chapters, HIDE), sheets]).replaceAll(/STAPLE · \d{4} YEAR IN REVIEW/g, "");
      for (const { slug, prefix } of SAMPLE_WORKSPACES) {
        expect(everything).not.toContain(slug);
        expect(everything).not.toMatch(new RegExp(`\\b${prefix}-\\d`));
      }
      for (const row of [...report.epics, ...report.milestones, ...[report.fastest, report.marathon].filter((ticket) => ticket !== null)]) expect(everything).not.toContain(row.title);
      expect(everything).not.toMatch(/\$\d/);
    }
  });

  it("leaves out every amount and its currency, not just dollars, and says nothing was hidden", () => {
    for (const code of ["USD", "EUR", "GBP", "CHF", "CAD", "JPY", "SEK"]) {
      const sign = amountOf(0, code).replace(/[\d\s]/g, "");
      const live = (edition: WrappedAsk["edition"]): WrappedReport => {
        const report = ask(edition);
        return {
          ...report,
          returns: { ...report.returns!, currency: code },
          tokens: { ...report.tokens!, cost: { amount: 11_840, currency: code } },
          limits: [{ code: "local_cost_mixed_currencies", sentence: "Costs were recorded in 2 currencies, so they are not added up." }, { code: "local_cost_estimated", sentence: "Part of the recorded cost is an estimate, not a bill." }],
        };
      };
      for (const report of [live("overall"), live("ai")]) {
        const say = (hide: typeof SHOW_ALL): string => {
          const chapters = buildChapters(report, hide);
          const scenes = THEMES.flatMap((theme) => [summaryPoster(report, theme, hide), ...chapters.map((chapter, index) => chapterCard(report, chapter, index, theme, hide))]);
          // The theme is the poster's own colours: only what it writes can carry an amount.
          const written = scenes.flatMap((scene) => [scene.title, ...scene.marks.flatMap((mark) => (mark.t === "text" ? [mark.text] : []))]);
          return JSON.stringify([chapters, toMarkdown(report, chapters, hide), written, [null, ...chapters].map((chapter) => captionOf(report, chapter, hide))]);
        };
        expect(say(SHOW_ALL), code).toContain(amountOf(11_840, code));
        const hidden = say({ names: false, money: true });
        expect(hidden, code).not.toContain(sign);
        expect(hidden, code).not.toMatch(/Recorded cost|recorded cost|Spent|11\.8K|hidden|currenc/);
        // The return is a multiple: it stays.
        expect(hidden).toContain("2.1–4.9×");
      }
    }
  });

  it("keeps the ticket's number and one letter a workspace, whatever the edition", () => {
    const epic = (report: WrappedReport) => buildChapters(report, HIDE).find((chapter) => chapter.id === "epics")!;
    expect(epic(ask("overall")).headline).toContain("A-301");
    expect(epic(ask("workspace", 2026, "staple")).headline).toMatch(/B-\d+/);
    expect(posterFacts(ask("workspace", 2026, "staple"), HIDE).title).toBe("Workspace B");
    // The multiple says nothing about the amount, so it stays.
    expect(buildChapters(ask("overall"), HIDE).find((chapter) => chapter.id === "return")!.hero).toBe("2.1–4.9×");
  });
});

describe("letters for names", () => {
  it("go past Z as a sheet's columns do, one name for each workspace", () => {
    expect([0, 25, 26, 27, 51, 52, 701, 702].map(letters)).toEqual(["A", "Z", "AA", "AB", "AZ", "BA", "ZZ", "AAA"]);
    const hub = Array.from({ length: 60 }, (_, index) => ({ slug: `ws-${index}`, prefix: `W${index}` }));
    const say = masks({ hub }, HIDE);
    expect(new Set(hub.map((row) => say.workspace(row.slug))).size).toBe(60);
    expect(say.workspace("ws-26")).toBe("Workspace AA");
    expect(say.ref("ws-59", "W59-412")).toBe("BH-412");
  });

  it("never pass a workspace nobody listed off as the first one", () => {
    const say = masks({ hub: [{ slug: "staple", prefix: "STA" }] }, HIDE);
    expect(say.workspace("secret")).toBe("Another workspace");
    expect(say.title("secret", "SEC-9", "Buy the company")).toBe("?-9");
    // An identifier with no number in it says nothing of itself.
    expect(say.ref("staple", "acquisition")).toBe("A-?");
    expect(say.tone("secret")).toBe("other");
  });
});

describe("a poster", () => {
  it("keeps every mark on the sheet and its type readable at a phone's width", () => {
    for (const report of [ask("overall"), ask("ai"), ask("workspace", 2025, "workshop-docs")]) {
      const chapters = buildChapters(report, SHOW_ALL);
      for (const theme of THEMES) {
        for (const scene of [summaryPoster(report, theme, SHOW_ALL), ...chapters.map((chapter, index) => chapterCard(report, chapter, index, theme, SHOW_ALL))]) {
          for (const mark of scene.marks) {
            if (mark.t === "rect") {
              expect(mark.x).toBeGreaterThanOrEqual(0);
              expect(mark.x + mark.w).toBeLessThanOrEqual(1081);
              expect(mark.y + mark.h).toBeLessThanOrEqual(1350);
            }
            if (mark.t === "text") {
              expect(mark.y).toBeLessThanOrEqual(1330);
              expect(mark.size, `${theme.id}: ${mark.text}`).toBeGreaterThanOrEqual(23);
            }
          }
        }
      }
    }
  });

  it("carries the stamp in every theme", () => {
    for (const theme of THEMES) expect(summaryPoster(ask("overall"), theme, SHOW_ALL).marks.some((mark) => mark.t === "text" && mark.text === "STAPLE · 2026 YEAR IN REVIEW")).toBe(true);
  });
});
