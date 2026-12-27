/** Where the Flows page is: its workspace on All workspaces, and its place in the address. */
import { describe, expect, it } from "vitest";
import { flowsWorkspace, readFlowsPlace, withFlowsPlace } from "./flows-place";
import { needsYouWords, waitingByWorkspace, waitingInScope, type FlowsWaiting } from "./flows-waiting";
import { emptyFilters } from "./filters";
import type { ViewName, WorkspaceScope } from "./session";
import { afterWorkspaceSwitch, readShellUrl, withShellState } from "./session-url";

const workspaces = ["orchard", "harbor", "pinecone"].map((slug) => ({ slug, prefix: slug.slice(0, 3).toUpperCase() })) as WorkspaceScope["workspaces"];
const all: WorkspaceScope = { mode: "hub", ws: "", workspaces };
const none = new Map<string, number>();

describe("the workspace whose flows are shown", () => {
  it("is the scope's, whatever the page was on before", () => {
    expect(flowsWorkspace({ ...all, ws: "harbor" }, "orchard", none, "pinecone")).toBe("harbor");
    expect(flowsWorkspace({ mode: "workspace", ws: "", workspaces: workspaces.slice(0, 1) }, "", undefined, "")).toBe("orchard");
  });

  it("is on All workspaces the one chosen here, else the last shown, else one that waits on a person, else the first", () => {
    const waiting = new Map([["orchard", 0], ["pinecone", 2]]);
    expect(flowsWorkspace(all, "harbor", waiting, "pinecone")).toBe("harbor");
    expect(flowsWorkspace(all, "", waiting, "harbor")).toBe("harbor");
    expect(flowsWorkspace(all, "gone", waiting, "gone too")).toBe("pinecone");
    expect(flowsWorkspace(all, "", none, "")).toBe("orchard");
    // Which one waits is not known yet, so none is opened and then swapped for another.
    expect(flowsWorkspace(all, "", undefined, "")).toBeNull();
    expect(flowsWorkspace({ ...all, workspaces: [] }, "", none, "")).toBeNull();
  });
});

describe("its address", () => {
  const PLACE = { workspace: "harbor", flow: "f-1", stage: null, ticket: "HAR-4", proposal: null, mode: null };
  const href = "http://localhost/?view=flows&token=t";

  it("says the workspace only on All workspaces, where it is the page's own", () => {
    const written = withFlowsPlace(href, PLACE, true);
    expect(new URL(written).search).toBe("?view=flows&token=t&workspace=harbor&flow=f-1&ticket=HAR-4");
    expect(readFlowsPlace(new URL(written).search)).toEqual(PLACE);
    expect(new URL(withFlowsPlace(written, { ...PLACE, ticket: null }, false)).search).toBe("?view=flows&token=t&flow=f-1");
  });

  const state = (view: ViewName) => ({ ws: "", view, filters: emptyFilters(), focus: null, run: null });
  it("keeps it while the page is open, never names a scope, and leaves nothing on the next page", () => {
    const written = withFlowsPlace(href, PLACE, true);
    const stays = withShellState(written, state("flows"));
    expect(readFlowsPlace(new URL(stays).search)).toEqual(PLACE);
    expect(readShellUrl(new URL(stays).search)).toMatchObject({ ws: "", view: "flows" });
    // The Inbox links to a proposal, and a draft is edited at an address of its own.
    const open = { ...PLACE, ticket: null, proposal: "p-1", mode: "edit" as const };
    const proposed = withShellState(withFlowsPlace(written, open, true), state("flows"));
    expect(readFlowsPlace(new URL(proposed).search)).toEqual(open);
    expect(readFlowsPlace("?view=flows&mode=preview").mode).toBeNull();
    expect(new URL(withShellState(proposed, state("attention"))).search).toBe("?view=inbox&token=t");
    // Analytics narrows itself by the same word.
    expect(new URL(withShellState(written, state("analytics"))).search).toBe("?view=analytics&token=t");
    expect(new URL(withShellState("http://localhost/?view=analytics&workspace=harbor", state("analytics"))).search).toBe("?view=analytics&workspace=harbor");
  });

  it("is kept through a switch of the scope, as every page of a workspace's is", () => {
    expect(afterWorkspaceSwitch({ view: "flows" }, "harbor", () => emptyFilters())).toMatchObject({ ws: "harbor", view: "flows" });
  });
});

describe("what waits on a person", () => {
  const read: FlowsWaiting = { workspaces: [{ workspace: "orchard", flows: { a: 1, b: 2 } }, { workspace: "harbor", flows: {} }] };
  it("is counted by workspace, and in the page's scope", () => {
    expect([...waitingByWorkspace(read)!]).toEqual([["orchard", 3], ["harbor", 0]]);
    expect([waitingInScope(read, ""), waitingInScope(read, "orchard"), waitingInScope(read, "harbor"), waitingInScope(undefined, "")]).toEqual([3, 3, 0, 0]);
    expect([0, 1, 3].map(needsYouWords)).toEqual([null, "1 needs you", "3 need you"]);
  });
});
