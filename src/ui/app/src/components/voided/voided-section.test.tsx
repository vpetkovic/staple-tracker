/**
 * Show voided: off until it is asked for, offered on Tasks and the plan with no experiment on, and
 * then each voided record under its badge with who voided it, when, with which record and why.
 */
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { FilterBar } from "@/components/filters/FilterBar";
import { Toolbar } from "@/components/filters/Toolbar";
import { Tabs } from "@/components/ui/tabs";
import { emptyFilters, withText } from "@/lib/filters";
import type { PlanData } from "@/lib/plan-types";
import { SessionContext, type StapleSession } from "@/lib/session";
import { setShowVoided } from "@/lib/show-voided";
import type { IssueRow } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { PlanBar } from "@/views/plan/PlanView";
import { matching, voidedIdeas, voidedTickets, type VoidedEntry } from "./voided-model";
import { VoidedMenuRow, VoidedSection } from "./VoidedSection";

const render = (node: ReactNode, over: Partial<StapleSession> = {}) => renderToStaticMarkup(<SessionContext.Provider value={fakeSession(over)}>{node}</SessionContext.Provider>);
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const mark = (root: string, at: string, reason: string | null = "scaffolded twice") => ({ at, by: "Ada Person", reason, root });
const row = (id: string, identifier: string, title: string, voided?: ReturnType<typeof mark>) => ({ workspace: "app", issue: { id, identifier, title, ...(voided ? { voided } : {}) } }) as unknown as IssueRow;
const NEW = "2026-12-20T10:00:00.000Z";
const OLD = "2026-12-01T10:00:00.000Z";
const ROWS = [
  row("c", "APP-12", "Pay by card, again", mark("e", NEW)),
  row("f", "APP-14", "A finding", mark("f", OLD, null)),
  row("e", "APP-11", "Checkout again", mark("e", NEW)),
];

afterEach(() => setShowVoided(false));

describe("the voided records", () => {
  it("come newest void first, each named record before what it took along", () => {
    expect(voidedTickets(ROWS).map((entry) => [entry.ref, entry.with])).toEqual([["APP-11", null], ["APP-12", "APP-11"], ["APP-14", null]]);
  });

  it("open by the ticket number, else the idea number", () => {
    const plan = { enabled: true, ideas: [{ id: "i", identifier: null, number: "I-APP-4", title: "An idea", voided: mark("i", NEW) }, { id: "p", identifier: "APP-9", number: "I-APP-5", title: "Promoted", voided: mark("i", NEW) }] } as unknown as PlanData;
    expect(voidedIdeas([{ workspace: "app", plan }]).map((entry) => [entry.ref, entry.with])).toEqual([["I-APP-4", null], ["APP-9", "I-APP-4"]]);
  });

  it("list the epics with no idea behind them where Features asks for them", () => {
    const plan = { enabled: true, ideas: [], voidedEpics: [{ id: "e", identifier: "APP-20", title: "Wrong epic", voided: mark("e", NEW) }] } as unknown as PlanData;
    expect(voidedIdeas([{ workspace: "app", plan }])).toMatchObject([{ ref: "APP-20", title: "Wrong epic", workspace: "app", with: null }]);
  });

  it("are found by number, title, reason or person", () => {
    const entries = voidedTickets(ROWS);
    const refs = (typed: string) => matching(entries, typed).map((entry) => entry.ref);
    expect(refs("  ")).toHaveLength(3);
    expect(refs("app-14")).toEqual(["APP-14"]);
    expect(refs("TWICE card")).toEqual(["APP-12"]);
    expect(refs("ada")).toHaveLength(3);
    expect(refs("nothing like it")).toEqual([]);
  });

  it("are drawn under a badge with who, when, with which record and why", () => {
    const markup = render(<VoidedSection what="ticket" entries={voidedTickets(ROWS)} />);
    expect(markup.match(/data-voided-badge/g)).toHaveLength(3);
    const child = markup.slice(markup.indexOf('data-voided-entry="APP-12"'), markup.indexOf('data-voided-entry="APP-14"'));
    expect(text(`<x ${child}`)).toMatch(/^APP-12 Pay by card, again Voided By Ada Person .* with APP-11: scaffolded twice/);
    expect(child).toContain(`dateTime="${NEW}"`);
    expect(child).toContain("Voided by Ada Person on 2026-12-20: scaffolded twice");
    expect(text(markup)).toContain("no reason recorded");
  });

  it("follow the page's search, and say when there is none", () => {
    const entries: VoidedEntry[] = voidedTickets(ROWS);
    const searched = render(<VoidedSection what="ticket" entries={entries} />, { filters: withText(emptyFilters(), "finding") });
    expect(searched.match(/data-voided-entry="[^"]+"/g)).toEqual(['data-voided-entry="APP-14"']);
    expect(text(render(<VoidedSection what="idea" entries={entries} />, { filters: withText(emptyFilters(), "zzz") }))).toContain("No voided idea matches “zzz”.");
    expect(text(render(<VoidedSection what="ticket" entries={[]} />))).toContain("Nothing is voided.");
  });
});

describe("Show voided", () => {
  const planBar = <Tabs value="ideas"><PlanBar lens="ideas" plan={{ enabled: true, today: "2026-12-24", horizons: [], ideas: [] }} focus="all" onFocus={() => {}} text="" onText={() => {}} onCapture={async () => true} onViewIdeas={() => {}} tools={null} /></Tabs>;

  it("is offered on Tasks and the plan, off, with every experiment off, and on no view it changes nothing on", () => {
    for (const markup of [render(<Toolbar />), render(planBar), render(<VoidedMenuRow />)]) {
      expect(markup).toContain('data-show-voided="off"');
      expect(markup).toMatch(/Show voided/);
    }
    expect(render(<Toolbar />, { view: "graph" })).not.toContain("data-show-voided");
    // The phone's row is full: there it is the last row of the Filter menu.
    expect(render(<FilterBar />)).not.toContain("data-show-voided");
  });

  it("reads pressed everywhere once it is on", () => {
    setShowVoided(true);
    for (const markup of [render(<Toolbar />), render(planBar), render(<VoidedMenuRow />)]) {
      expect(markup).toMatch(/aria-pressed="true"[^>]*data-show-voided="on"|data-show-voided="on"[^>]*aria-pressed="true"/);
      expect(markup).toContain("Hide voided");
    }
  });
});
