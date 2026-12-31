/**
 * The Milestones index's lenses (unified workflow): Open draws the open milestones, Shipped the
 * finished ones without the shelf, on one workspace and on All workspaces. Without a lens (the
 * experiment off) the page is byte for byte the outline with its Finished shelf.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext } from "@/lib/session";
import { fakeSession } from "@/views/fake-session";
import { AllWorkspacesOutline } from "./AllWorkspacesMilestones";
import { listRow } from "./fixtures";
import { loadMilestonesLens, MILESTONES_LENS_KEY, saveMilestonesLens } from "./milestones-lens";
import { groupAllMilestones } from "./milestones-model";
import { landingOf, MilestonesOutline, outlineGroups } from "./MilestonesOutline";

const NOW = new Date("2026-09-04T12:00:00.000Z");
const rows = [
  listRow({ milestone: { id: "m1", identifier: "APP-30", title: "Beta launch", state: "active" } }),
  listRow({ milestone: { id: "m2", identifier: "APP-31", title: "Spring cut", state: "done", status: "done", closedAt: "2026-08-01T00:00:00Z" } }),
];

const inSession = (node: ReactNode, over = {}) => renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ ws: "acme", ...over })}>{node}</SessionContext.Provider>);
const outline = (lens?: "open" | "shipped" | null, list = rows) =>
  inSession(<MilestonesOutline workspace="acme" rows={list} effective={[]} queueRevision={1} onAuthError={() => {}} {...(lens === undefined ? {} : { lens })} />);

describe("the index on one workspace", () => {
  it("is the outline with its Finished shelf without a lens, exactly as before", () => {
    expect(outline(null)).toBe(outline(undefined));
    const html = outline(undefined);
    expect(html).toContain('data-milestone-section="APP-30"');
    expect(html).toContain("data-milestones-finished");
    expect(html).toContain("data-milestones-shelf");
    expect(html).not.toContain("data-milestones-shipped");
  });

  it("draws only the open milestones on Open, with no shelf", () => {
    const html = outline("open");
    expect(html).toContain('data-milestone-section="APP-30"');
    expect(html).not.toContain("data-milestones-finished");
    expect(html).not.toContain('data-milestone-finished-line="APP-31"');
  });

  it("draws only the finished milestones on Shipped, unshelved, and says when there are none", () => {
    const html = outline("shipped");
    expect(html).toContain("data-milestones-shipped");
    expect(html).toContain('data-milestone-finished-line="APP-31"');
    expect(html).not.toContain('data-milestone-section="APP-30"');
    expect(html).not.toContain("data-milestones-shelf");
    expect(html).toMatch(/data-milestones-fold-all="[a-z]+"[^>]*disabled=""|disabled=""[^>]*data-milestones-fold-all/);
    expect(outline("shipped", [rows[0]!])).toContain("Nothing shipped yet");
  });
});

describe("the index on All workspaces", () => {
  const all = groupAllMilestones([
    { workspace: "acme-api", ok: true, rows },
    { workspace: "acme-web", ok: true, rows: [listRow({ milestone: { id: "w1", identifier: "WEB-4", title: "Web beta", state: "active" } })] },
  ]);
  const draw = (lens?: "open" | "shipped" | null) => inSession(<AllWorkspacesOutline all={all} now={NOW} onOpen={() => {}} {...(lens === undefined ? {} : { lens })} />, { mode: "hub", ws: "" });

  it("keeps every workspace's section and its shelf without a lens", () => {
    expect(draw(null)).toBe(draw(undefined));
    expect(draw(undefined)).toContain('data-milestone-group-shelf="acme-api"');
  });

  it("sections by workspace on both lenses", () => {
    const open = draw("open");
    expect(open).toContain('data-milestone-group="acme-api"');
    expect(open).toContain('data-milestone-group="acme-web"');
    expect(open).toContain('data-milestone-header-link="WEB-4"');
    expect(open).not.toContain("data-milestone-group-shelf");
    const shipped = draw("shipped");
    expect(shipped).toContain('data-milestone-finished-link="APP-31"');
    expect(shipped).not.toContain('data-milestone-header-link="APP-30"');
    // acme-web has nothing shipped: its section says so instead of vanishing.
    expect(shipped).toContain('data-milestone-group="acme-web"');
    expect(shipped).toContain("Nothing shipped yet");
    expect(shipped).toContain("1 open · 0 shipped");
  });
});

describe("the remembered lens", () => {
  it("is Open until Shipped is chosen, and survives a storage that throws", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
    expect(loadMilestonesLens(storage)).toBe("open");
    saveMilestonesLens(storage, "shipped");
    expect(store.get(MILESTONES_LENS_KEY)).toBe("shipped");
    expect(loadMilestonesLens(storage)).toBe("shipped");
    expect(loadMilestonesLens({ getItem: () => { throw new Error("denied"); } })).toBe("open");
    expect(loadMilestonesLens(undefined)).toBe("open");
  });
});

it("groups undated open milestones after dated ones on both outlines, even when queued first", () => {
  const undated = {
    ...listRow({ milestone: { id: "m3", identifier: "APP-32", title: "Post-MVP", targetDate: null, planPosition: 1 } }),
    roadmap: { rank: 1, archived: false, reopened: false, ideaCount: 1, featureCount: 2 },
  };
  const list = [undated, ...rows];
  expect(landingOf("APP-32", outlineGroups(list))).toEqual({ kind: "open", identifier: "APP-32" });
  const all = groupAllMilestones([{ workspace: "acme", ok: true, rows: list }]);
  for (const html of [outline("open", list), inSession(<AllWorkspacesOutline all={all} onOpen={() => {}} lens="open" />)]) {
    expect(html).toMatch(/Beta launch.*>No date<.*Post-MVP.*◇ On roadmap/);
  }
  expect(outline(null, list)).not.toContain(">No date<");
  expect(outline("shipped", list)).not.toContain(">No date<");
  const shipped = { ...rows[1]!, roadmap: { ...undated.roadmap, archived: true } };
  expect(outline("shipped", [shipped])).toContain("◇ On roadmap");
});
