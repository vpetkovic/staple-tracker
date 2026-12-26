import { describe, expect, it } from "vitest";
import { archetypes, buildChapters, busiestHour, formatTokens, hourName, leader, SHOW_ALL, THIS_COMPUTER, toMarkdown, yearOnYear } from "./chapters";
import { SAMPLE_WORKSPACES, wrappedSample } from "./fixtures";
import { chapterCard, posterFacts, summaryPoster } from "./poster";
import { THEMES } from "./themes";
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
    expect(local).toEqual(["tokens", "receipt"]);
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

  it("gives the type whose rule the year meets first, with the figures that met it", () => {
    const all = archetypes(ask("ai"));
    expect(all.filter((row) => row.met).map((row) => row.name)).toEqual(["The Conductor", "The Steady Hand"]);
    expect(all[0]!.yours).toBe("14 at once, 19% directing");
    expect(archetypes(ask("ai", 2025)).find((row) => row.met)?.name).toBe("The Steady Hand");
    // The page marks one as the year's.
    const visual = buildChapters(ask("ai"), SHOW_ALL).at(-1)!.visual;
    expect(visual.kind === "rules" && visual.rules.filter((rule) => rule.met).map((rule) => rule.name)).toEqual(["The Conductor"]);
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
      const sheets = THEMES.flatMap((theme) => [summaryPoster(report, theme.id, HIDE), ...chapters.map((chapter, index) => chapterCard(report, chapter, index, theme.id, HIDE))]);
      const everything = JSON.stringify([chapters, toMarkdown(report, chapters, HIDE), sheets]).replaceAll(/STAPLE · \d{4} YEAR IN REVIEW/g, "");
      for (const { slug, prefix } of SAMPLE_WORKSPACES) {
        expect(everything).not.toContain(slug);
        expect(everything).not.toMatch(new RegExp(`\\b${prefix}-\\d`));
      }
      for (const row of [...report.epics, ...report.milestones, ...[report.fastest, report.marathon].filter((ticket) => ticket !== null)]) expect(everything).not.toContain(row.title);
      expect(everything).not.toMatch(/\$\d/);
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

describe("a poster", () => {
  it("keeps every mark on the sheet and its type readable at a phone's width", () => {
    for (const report of [ask("overall"), ask("ai"), ask("workspace", 2025, "workshop-docs")]) {
      const chapters = buildChapters(report, SHOW_ALL);
      for (const theme of THEMES) {
        for (const scene of [summaryPoster(report, theme.id, SHOW_ALL), ...chapters.map((chapter, index) => chapterCard(report, chapter, index, theme.id, SHOW_ALL))]) {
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
    for (const theme of THEMES) expect(summaryPoster(ask("overall"), theme.id, SHOW_ALL).marks.some((mark) => mark.t === "text" && mark.text === "STAPLE · 2026 YEAR IN REVIEW")).toBe(true);
  });
});
