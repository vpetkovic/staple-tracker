/** The pages as markup, and the pure rules under them: the keys, the rows of the Wall and the address. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildCommands, type PaletteContext } from "@/components/command-palette/commands";
import { openingLens } from "../AnalyticsView";
import { askedPlace, settlePlace, withPlace, type Known } from "./address";
import { ChapterFace, measure } from "./ChapterFace";
import { buildChapters, SHOW_ALL } from "./chapters";
import { SAMPLE_WORKSPACES, SAMPLE_YEARS, wrappedSample } from "./fixtures";
import { PosterSvg } from "./PosterSvg";
import { PosterWall, tileSpans } from "./PosterWall";
import { summaryPoster } from "./poster";
import { StoryDeck, turnKey } from "./StoryDeck";
import { generateRecipe, customSpec } from "./custom-themes";
import { builtIn, THEMES } from "./themes";
import type { Pictures } from "./use-pictures";

const report = wrappedSample({ edition: "ai", year: 2026, workspace: "" });
const chapters = buildChapters(report, SHOW_ALL);
const known: Known = { years: SAMPLE_YEARS.map((year) => ({ year, done: 10, complete: year < 2026 })), workspaces: SAMPLE_WORKSPACES, all: true };
const readPlace = (search: string, over: Partial<Known> = {}, own: { id: `custom-${string}` }[] = [], remembered: string | null = null) => settlePlace(askedPlace(search, own, remembered), { ...known, ...over })!;
const nothing = () => {};
const pictures: Pictures = { canShare: false, prepare: nothing, share: nothing, save: nothing, copy: nothing, said: null, copied: false };
const custom = customSpec(generateRecipe("signal", [], () => 0.5, "custom-t1"));

describe("the Story", () => {
  it("turns with the arrows, jumps with Home and End, and stops at both ends", () => {
    expect(turnKey("ArrowRight", 0, 14)).toBe(1);
    expect(turnKey("ArrowRight", 13, 14)).toBe(13);
    expect(turnKey("ArrowLeft", 0, 14)).toBe(0);
    expect([turnKey("Home", 6, 14), turnKey("End", 6, 14)]).toEqual([0, 13]);
    expect(turnKey("a", 6, 14)).toBeNull();
  });

  const deck = (at: number, over: Partial<Pictures> = {}, theme = builtIn("signal")) => renderToStaticMarkup(<StoryDeck chapters={chapters} theme={theme} poster={summaryPoster(report, theme, SHOW_ALL)} title="Your year in AI, 2026 in review" at={at} onTurn={nothing} pictures={{ ...pictures, ...over }} onWall={nothing} />);

  it("draws one chapter at a time, names its place, and has a step for each chapter and the poster", () => {
    const html = deck(4);
    expect(html).toContain('aria-label="5 of 14: Models"');
    expect(html.match(/data-chapter=/g)).toHaveLength(1);
    const progress = html.slice(html.indexOf('aria-label="Chapters"'), html.indexOf('aria-roledescription="slide"'));
    expect(progress.match(/<button/g)).toHaveLength(chapters.length + 1);
    expect(progress.match(/data-past/g)).toHaveLength(4);
  });

  it("ends on the poster", () => {
    const html = deck(99);
    expect(html).toContain('data-poster="finale"');
    expect(html).toContain("Save PNG");
    expect(html).not.toContain("data-chapter=");
  });

  it("offers Share on every page where the browser has a share sheet, and Save on every page either way", () => {
    for (const at of [3, 99]) {
      expect(deck(at)).not.toMatch(/lucide-share/);
      expect(deck(at, { canShare: true })).toMatch(/lucide-share/);
      for (const canShare of [false, true]) expect(deck(at, { canShare })).toMatch(/lucide-download/);
    }
    expect(deck(3, { canShare: true })).toContain('aria-label="Share “Peak”"');
  });
});

describe("a generated theme", () => {
  it("wears its layout and brings every colour with it, in the Story, on the Wall and on a poster", () => {
    const pages = [
      renderToStaticMarkup(<StoryDeck chapters={chapters} theme={custom} poster={summaryPoster(report, custom, SHOW_ALL)} title="t" at={1} onTurn={nothing} pictures={pictures} onWall={nothing} />),
      renderToStaticMarkup(<PosterWall report={report} chapters={chapters} theme={custom} pictures={pictures} />),
      renderToStaticMarkup(<PosterSvg scene={summaryPoster(report, custom, SHOW_ALL)} id="t" />),
    ];
    for (const html of pages) {
      expect(html).toContain('data-wrapped-theme="signal" data-wrapped-custom=""');
      for (const [role, colour] of Object.entries(custom.roles!)) expect(html).toContain(`--w-${role}:${colour}`);
    }
  });

  it("is an address in the browser that has it, and the usual theme in one that does not", () => {
    expect(readPlace("?theme=custom-t1", {}, [{ id: "custom-t1" }]).theme).toBe("custom-t1");
    expect(readPlace("?theme=custom-t1", {}, [], "print").theme).toBe("print");
  });
});

describe("a chapter", () => {
  it("says its figure once to a screen reader, and wears the local badge only when it is local", () => {
    const face = (id: string) => renderToStaticMarkup(<ChapterFace chapter={chapters.find((chapter) => chapter.id === id)!} index={0} />);
    expect(face("tokens")).toContain("This computer only");
    expect(face("models")).not.toContain("This computer only");
    expect(face("tokens")).toMatch(/<span class="sr-only">64B<\/span><span aria-hidden="true">64B<\/span>/);
  });

  it("gives a wide figure the room it takes", () => {
    expect(measure("39%")).toBeGreaterThan(measure("391"));
    expect(measure("3,291")).toBeLessThan(measure("32910"));
  });
});

describe("the Wall", () => {
  it("fills every row to twelve columns, however many chapters there are", () => {
    for (let count = 1; count <= chapters.length; count += 1) {
      let row = 0;
      for (const span of tileSpans(chapters.slice(0, count))) {
        row += span;
        expect(row).toBeLessThanOrEqual(12);
        if (row === 12) row = 0;
      }
      expect(row, `${count} chapters`).toBe(0);
    }
  });

  it("draws every chapter in every theme", () => {
    for (const theme of THEMES) {
      const html = renderToStaticMarkup(<PosterWall report={report} chapters={chapters} theme={theme} pictures={pictures} />);
      expect(html.match(/<article/g)).toHaveLength(chapters.length);
      expect(html).toContain(`data-wrapped-theme="${theme.id}"`);
      expect(html).not.toContain("data-wrapped-custom");
    }
  });

  it("hands a tile to the share sheet on a phone, and to a file at a desk", () => {
    const wall = (phone: boolean, canShare: boolean) => renderToStaticMarkup(<PosterWall report={report} chapters={chapters} theme={builtIn("print")} pictures={{ ...pictures, canShare }} phone={phone} />);
    expect(wall(true, true)).toContain('aria-label="Share “Models”"');
    for (const html of [wall(false, true), wall(true, false)]) expect(html).toContain('aria-label="Save “Models” as a picture"');
  });
});

it("draws a poster as one named image, coloured only by the theme's roles", () => {
  const html = renderToStaticMarkup(<PosterSvg scene={summaryPoster(report, builtIn("print"), SHOW_ALL)} id="t" />);
  expect(html).toContain('role="img"');
  expect(html).toContain("3,832 agent hours");
  expect(html).not.toMatch(/#[0-9a-f]{6}/i);
});

describe("the address", () => {
  it("opens on what it names, and on the newest year of everything when it names nothing it knows", () => {
    expect(readPlace("?edition=workspace&workspace=staple&year=2025&theme=print&show=wall")).toEqual({ edition: "workspace", workspace: "staple", year: 2025, theme: "print", show: "wall" });
    expect(readPlace("?edition=else&year=1999&theme=neon&show=x&workspace=gone")).toEqual({ edition: "overall", workspace: "exercises-api", year: 2026, theme: "obsidian", show: "story" });
    expect(readPlace("", {}, [], "signal").theme).toBe("signal");
  });

  it("has no edition for every workspace on a page for one, and opens on that workspace", () => {
    const one = { workspaces: [{ slug: "staple", prefix: "STA" }], all: false };
    expect(readPlace("", one)).toMatchObject({ edition: "workspace", workspace: "staple" });
    expect(readPlace("?edition=overall&year=2025", one)).toMatchObject({ edition: "workspace", workspace: "staple", year: 2025 });
    expect(readPlace("?edition=ai", one).edition).toBe("ai");
  });

  it("falls back to every workspace when the one it names is gone", () => {
    expect(readPlace("?edition=workspace&workspace=gone").edition).toBe("overall");
  });

  it("opens on the newest year with something finished, and nowhere with no year at all", () => {
    const years = [{ year: 2027, done: 0, complete: false }, { year: 2026, done: 40, complete: true }];
    expect(readPlace("", { years }).year).toBe(2026);
    expect(readPlace("?year=2027", { years }).year).toBe(2027);
    expect(readPlace("", { years: [{ year: 2027, done: 0, complete: false }] }).year).toBe(2027);
    expect(settlePlace(askedPlace("?year=2026"), { ...known, years: [] })).toBeNull();
  });

  it("is written while the lens is open and leaves nothing behind", () => {
    const place = readPlace("?edition=workspace&workspace=staple&theme=swiss");
    const open = withPlace("http://x/?view=analytics&lens=wrapped&period=30d&wrappedPromo=2026", place);
    expect(open).toBe("http://x/?view=analytics&lens=wrapped&wrappedPromo=2026&edition=workspace&year=2026&theme=swiss&show=story&workspace=staple");
    expect(withPlace(open, null)).toBe("http://x/?view=analytics&lens=wrapped&wrappedPromo=2026&workspace=staple");
  });

  it("is a lens of Analytics, by address and by landing", () => {
    expect(openingLens("?view=analytics&lens=wrapped", null)).toBe("wrapped");
    expect(openingLens("", { lens: "wrapped", workspace: "", seq: 2, year: 2025 })).toBe("wrapped");
  });
});

describe("finding it", () => {
  it("has a command wherever Analytics has one", () => {
    const context = { view: "tree", ws: "", hub: false, workspaces: [], selection: null, assignees: [], assignee: "", filters: undefined } as unknown as PaletteContext;
    expect(buildCommands(context).find((command) => command.id === "wrapped")).toMatchObject({ label: "Go to Wrapped", action: { type: "wrapped" } });
    expect(buildCommands({ ...context, hiddenViews: new Set(["analytics"]) } as PaletteContext).some((command) => command.id === "wrapped")).toBe(false);
  });

  it("names the cue's year while the cue shows", () => {
    const context = { view: "tree", ws: "", hub: false, workspaces: [], selection: null, assignees: [], assignee: "", filters: undefined } as unknown as PaletteContext;
    const wrapped = (over: Partial<PaletteContext>) => buildCommands({ ...context, ...over }).filter((command) => command.action.type === "wrapped").map((command) => [command.label, command.action]);
    expect(wrapped({})).toEqual([["Go to Wrapped", { type: "wrapped" }]]);
    expect(wrapped({ wrappedYear: 2026 })).toEqual([["Go to Wrapped", { type: "wrapped" }], ["Open 2026 Wrapped", { type: "wrapped", year: 2026 }]]);
  });
});
