/**
 * Finishing, archiving and History (Features, unified workflow): finished horizons leave the
 * Roadmap for one line, Archive all sends exactly what it counts and skips a queued one with the
 * server's reason, a reopened horizon is back with Keep on Roadmap, a new horizon's name an
 * archived one holds offers a way out, and History is `PlanSection`s with `PlanTree` rows, its
 * folds remembered.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HorizonData, OfferedAction } from "@/lib/plan-types";
import { horizon, idea, kitOf, planOf, shippedFeature } from "./fixtures";
import { archiveAllOf, archiveHorizons, FinishedLine } from "./FinishedLine";
import { byQuarter, HistoryView, LegacyHistory, quarterOf } from "./HistoryView";
import { RoadmapBoard } from "./HorizonsLens";
import { archivedNamed, archivedRename } from "./NewHorizonDialog";
import type { SendResult } from "./plan-board";
import { historyFoldKey, HISTORY_SECTIONS } from "./plan-memory";
import type { Notice } from "./PlanNotice";

const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const archive = (disabledReason?: string): OfferedAction => ({ id: "archive", label: "Archive", who: "person", ...(disabledReason ? { disabledReason } : {}) });
const finished = (id: string, extra: Partial<HorizonData> = {}) => horizon(id, { name: id, state: "shipped", shipped: true, shippedAt: "2026-12-02T00:00:00.000Z", actions: [{ id: "remove", label: "Remove", who: "person" }, archive()], ...extra });
const QUEUED = "It is in the queue; take it off the queue before archiving.";

const plan = planOf({
  horizons: [
    horizon("now", { name: "Now" }),
    finished("q3", { name: "Q3 Clients" }),
    finished("q2", { name: "Q2 Core", queued: true, actions: [archive(QUEUED)] }),
    horizon("launch", { name: "Launch prep", state: "shipped", shipped: true, archived: true, effectivelyArchived: true, shippedAt: "2026-06-19T00:00:00.000Z", actions: [{ id: "rename", label: "Rename", who: "person" }, { id: "unarchive", label: "Restore to the Roadmap", who: "person" }] }),
    horizon("someday", { name: "Someday", state: "planned", archived: true, effectivelyArchived: true, memberCount: 0, ideaCount: 0, actions: [{ id: "unarchive", label: "Restore to the Roadmap", who: "person" }] }),
  ],
  ideas: [
    idea("a", { title: "Open work" }),
    idea("d", { title: "Desktop client", horizonId: "q3", carriedBy: "q3", state: "shipped", actual: { start: null, end: "2026-12-01", forecastEnd: null } }),
    idea("l", { title: "Pricing page", horizonId: "launch", carriedBy: "launch", state: "shipped", actual: { start: null, end: "2026-06-18", forecastEnd: null } }),
  ],
  features: [shippedFeature("t", "2026-08-31T00:00:00.000Z", { title: "Tidy up old import code", horizonId: null })],
});

describe("finished horizons on the Roadmap", () => {
  it("leave it for one line: Archive all and View in History", () => {
    const html = renderToStaticMarkup(<RoadmapBoard kit={kitOf(plan)} />);
    expect(html).not.toContain('data-plan-section="ACM-q3"');
    expect(html).not.toContain('data-plan-section="ACM-launch"');
    expect(text(html)).toContain("2 finished milestones");
    expect(text(html)).toContain("Archive 1 of 2");
    expect(text(html)).toContain(QUEUED);
    expect(html).toContain("data-plan-history-link");
  });

  it("archives exactly what it counts: all, the ones shown while filtering, never a queued one", () => {
    const [q3, q2] = [plan.horizons[1]!, plan.horizons[2]!];
    expect(archiveAllOf([q3], false)).toEqual({ refs: ["q3"], label: "Archive all", held: null });
    expect(archiveAllOf([q3], true)).toMatchObject({ refs: ["q3"], label: "Archive 1 shown" });
    expect(archiveAllOf([q3, q2], false)).toEqual({ refs: ["q3"], label: "Archive 1 of 2", held: QUEUED });
  });

  it("names each refusal the server gives back", async () => {
    const sent: unknown[] = [];
    const notices: Array<Notice | null> = [];
    const send = async (verb: string, body: Record<string, unknown>): Promise<SendResult> => (sent.push([verb, body]), { plan, idea: null, archived: ["q3"], refused: [{ ref: "q2", message: QUEUED }] });
    await archiveHorizons({ send, notify: (notice) => notices.push(notice), onSub: () => {}, plan }, ["q3", "q2"]);
    expect(sent).toEqual([["horizon-archive", { refs: ["q3", "q2"] }]]);
    expect(notices[0]).toMatchObject({ text: "Archived Q3 Clients.", detail: [`Q2 Core: ${QUEUED}`] });
  });

  it("says History · N archived when nothing is finished", () => {
    const html = renderToStaticMarkup(<FinishedLine kit={kitOf(plan)} finished={[]} history={2} />);
    expect(text(html)).toContain("History · 2 archived");
    expect(renderToStaticMarkup(<FinishedLine kit={kitOf(plan)} finished={[]} history={0} />)).toBe("");
  });
});

describe("a reopened horizon", () => {
  it("is back on the Roadmap, says it archives again when done, and offers Keep on Roadmap", () => {
    const reopened = planOf({
      horizons: [horizon("beta", { name: "Beta", archived: true, effectivelyArchived: false, reopened: true, actions: [{ id: "unarchive", label: "Restore to the Roadmap", who: "person" }] })],
      ideas: [idea("x", { title: "Came back", horizonId: "beta", carriedBy: "beta" })],
    });
    const html = renderToStaticMarkup(<RoadmapBoard kit={kitOf(reopened)} />);
    expect(html).toContain("data-plan-horizon-reopened-badge");
    expect(text(html)).toContain("archives again when done");
    expect(html).toContain('data-plan-horizon-keep="ACM-beta"');
  });
});

describe("a horizon's risks", () => {
  it("says what is overdue on its second line, from the server's count", () => {
    const late = planOf({ horizons: [horizon("now", { name: "Now", lateCount: 1, notStartedCount: 2 })], ideas: [idea("a", { title: "Late one", late: true })] });
    const html = text(renderToStaticMarkup(<RoadmapBoard kit={kitOf(late)} />));
    expect(html).toContain("1 overdue");
    expect(html).toContain("2 start overdue");
    // And the row's cue says Overdue, ahead of any other.
    expect(html).toContain("Overdue");
  });
});

describe("a new horizon's name", () => {
  it("finds the archived horizon holding it, case aside, and names its rename by the month it finished", () => {
    expect(archivedNamed(plan, "launch PREP")?.id).toBe("launch");
    expect(archivedNamed(plan, "Now")).toBeNull();
    expect(archivedRename(plan.horizons[3]!, plan.today)).toBe("Launch prep · Jun 2026");
  });
});

describe("History", () => {
  it("is PlanSections with PlanTree rows: finished, archived by quarter, unused, and shipped without a horizon", () => {
    const html = renderToStaticMarkup(<HistoryView kit={kitOf(plan)} onBack={() => {}} />);
    for (const title of ["Finished milestones", "Archived milestones", "Unused milestones", "Shipped without a milestone"]) expect(text(html)).toContain(title);
    expect([...html.matchAll(/data-plan-section="(history:[a-z-]+)"/g)].map((m) => m[1])).toEqual(["history:finished", "history:archived", "history:unused", "history:shipped-without-horizon"]);
    expect(html).toContain('data-plan-history-horizon="ACM-q3"');
    expect(html).toContain('data-plan-history-quarter="Q2 2026"');
    expect(html).toContain('data-plan-feature="ACM-T"');
    // The finished one's Archive is held back with the server's reason.
    expect(html).toMatch(new RegExp(`disabled=""[^>]*title="${QUEUED.replace(/[.;]/g, "\\$&")}"[^>]*data-plan-history-action="archive"`));
    // A horizon inside a section starts folded: its rows are not drawn.
    expect(html).not.toContain("Desktop client");
  });

  it("opens a horizon from the remembered folds, and searches unfold what they find", () => {
    const open = renderToStaticMarkup(<HistoryView kit={kitOf(plan, { folded: { [historyFoldKey("q3")]: false } })} onBack={() => {}} />);
    expect(open).toContain("Desktop client");
    // The horizon is a line on the rows' grid, its counts in Stage and Progress; its features one level in.
    expect(open).toMatch(/data-plan-section-header="history:ACM-q3" data-plan-section-grid=""/);
    expect(open).toMatch(/data-plan-section-stage="">1 feature</);
    expect(open).toMatch(/aria-level="2"[^>]*data-plan-outline-key="idea:d"/);
    const embedded = renderToStaticMarkup(<HistoryView kit={kitOf(plan)} onBack={() => {}} embedded={{ query: "pricing" }} />);
    expect(embedded).toContain("Pricing page");
    expect(embedded).not.toContain("Desktop client");
  });

  it("folds a whole section by its key", () => {
    const html = renderToStaticMarkup(<HistoryView kit={kitOf(plan, { folded: { [historyFoldKey("shipped-without-horizon")]: true } })} onBack={() => {}} />);
    expect(html).not.toContain("Tidy up old import code");
    expect(HISTORY_SECTIONS).toContain("shipped-without-horizon");
  });

  it("groups archived horizons by the quarter they finished in, newest first", () => {
    expect(quarterOf({ shippedAt: "2026-09-25T00:00:00.000Z", date: null })).toBe("Q3 2026");
    expect(quarterOf({ shippedAt: null, date: null })).toBe("Undated");
    const groups = byQuarter([horizon("a", { shippedAt: "2026-06-19T00:00:00.000Z" }), horizon("b", { shippedAt: "2026-09-25T00:00:00.000Z" }), horizon("c", { shippedAt: "2026-04-02T00:00:00.000Z" })]);
    expect(groups.map((group) => [group.quarter, group.horizons.map((h) => h.id)])).toEqual([
      ["Q3 2026", ["b"]],
      ["Q2 2026", ["a", "c"]],
    ]);
  });

  it("with the flag off lists the archived horizons with today's idea rows, nothing else", () => {
    const html = renderToStaticMarkup(<LegacyHistory plan={plan} write={async () => true} onOpen={() => {}} onBack={() => {}} />);
    expect(html).toContain('data-plan-history-horizon="ACM-launch"');
    expect(html).toContain("Filter archived horizons…");
    expect(html).not.toContain("history:finished");
    expect(html).not.toContain("data-plan-feature");
    expect(html).not.toContain("data-plan-features-tree");
  });
});
