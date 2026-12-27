import { describe, expect, it } from "vitest";
import type { FlowSummary } from "../../../../../core/flow-actions";
import type { FlowTicket, FlowTicketState } from "../../../../../core/flow-tickets";
import { serializeFlow } from "../../../../../core/flows/stored-form";
import { oneLine } from "../../../../../../test/flow-fixtures";
import { columnsAt } from "./FlowTicketList";
import { appliesWords, emptyWords, isUnsynced, groupTickets, openingFlow, ruleWords, scopeWords, startOfDay, versionWords } from "./flows-model";
import { readFlow } from "@/components/flows/flow-words";

const ticket = (ref: string, state: FlowTicketState) => ({ ref, state }) as FlowTicket;
const published = { versionId: "fv_1", number: 3, author: "Sam", note: "", publishedAt: "2026-12-02T10:00:00.000Z", current: true, publications: [] };
const flow = (id: string, over: Partial<FlowSummary> = {}): FlowSummary => ({
  id, name: id, builtIn: false, protected: false, retired: false, appliesTo: [], revision: "fr_1", published, draft: null, waitingProposals: 0, createdBy: "sam", createdAt: null, updatedAt: null, ...over,
});
const staple = flow("staple-default", { name: "Staple default", builtIn: true, protected: true, appliesTo: [{ kind: "workspace" }] });
const main = flow("Build", { appliesTo: [{ kind: "workspace" }] });
const bug = flow("Bug fix", { appliesTo: [{ kind: "kind", id: "bug" }] });
const draft = flow("Docs", { published: null, draft: { name: "Docs", author: "sam", person: true, savedAt: "2026-12-02T10:00:00.000Z", baseVersionId: null, stale: false } });
const elsewhere = flow("Elsewhere", { published: null });

describe("the ticket list's groups", () => {
  const tickets = [ticket("APP-1", "working"), ticket("APP-2", "finished"), ticket("APP-3", "needs_you"), ticket("APP-4", "working"), ticket("APP-5", "blocked"), ticket("APP-6", "waiting")];
  it("lead with who has to move, keep the order they came in, and are not drawn empty", () => {
    expect(groupTickets(tickets).map(({ state, tickets: own }) => [state, own.map(({ ref }) => ref)])).toEqual([["needs_you", ["APP-3"]], ["blocked", ["APP-5"]], ["working", ["APP-1", "APP-4"]], ["waiting", ["APP-6"]], ["finished", ["APP-2"]]]);
  });
  it("are one group while a state is picked, and none once nothing is in it", () => {
    expect(groupTickets(tickets, "working").map(({ state }) => state)).toEqual(["working"]);
    expect(groupTickets(tickets.slice(0, 4), "waiting")).toEqual([]);
  });
  it("keep what finished since the reader's own midnight", () => {
    const now = new Date(2026, 11, 11, 14, 25);
    expect(new Date(startOfDay(now)).getTime()).toBe(new Date(2026, 11, 11).getTime());
  });
});

describe("the flow the page opens on", () => {
  it("is the one asked for, else one that waits on a person, else the workspace's, else one somebody made", () => {
    const flows = [staple, bug, main, draft];
    expect(openingFlow(flows, "Docs", { Build: 1 })).toBe(draft);
    expect(openingFlow(flows, "gone", { "Bug fix": 1 })).toBe(bug);
    expect(openingFlow(flows, null, {})).toBe(main);
    expect(openingFlow([staple, draft, bug], null, {})).toBe(bug);
  });
  it("is Staple's own where nobody has made one, or only drafts", () => {
    expect(openingFlow([staple], null, {})).toBe(staple);
    expect(openingFlow([staple, draft], null, {})).toBe(staple);
  });
});

describe("what it says of a flow", () => {
  it("names where it applies", () => {
    expect([staple, main, bug, draft, flow("Loose")].map(scopeWords)).toEqual(["Built in · protected", "Workspace default", "Task type: Bug", "Not published yet", "Applies to nothing yet"]);
    expect(scopeWords(flow("Epic's", { appliesTo: [{ kind: "issue", id: "i", ref: "APP-9", title: "Spring", issueKind: "epic" }] }))).toBe("APP-9 and what is in it");
  });
  it("says of one whose text is still on another device that it has not synced, and calls it no draft", () => {
    expect([staple, main, draft, elsewhere].map(isUnsynced)).toEqual([false, false, false, true]);
    expect(scopeWords(elsewhere)).toBe("Not synced to this computer yet");
    expect(appliesWords(elsewhere, [staple, elsewhere], "orchard")).toBe("Not synced to this computer yet");
    expect(emptyWords(elsewhere, [staple, elsewhere], "orchard").title).toBe("No tickets here yet");
    expect(readFlow(undefined)).toBeNull();
    expect(readFlow("{ not a flow")).toBeNull();
    expect(readFlow(serializeFlow(oneLine))).toMatchObject({ name: "Build and review" });
  });
  it("says of Staple's own that the workspace follows it until a flow somebody made is its default", () => {
    expect(appliesWords(staple, [staple, bug], "orchard")).toBe("Built in · workspace default");
    expect(emptyWords(staple, [staple], "orchard").sentence).toMatch(/^Tickets in orchard are worked as they always were/);
    expect(appliesWords(staple, [staple, main], "orchard")).toBe("Built in · applies to nothing in orchard now");
    expect(emptyWords(staple, [staple, main], "orchard")).toEqual({ title: "No tickets on Staple default", sentence: "Nothing in orchard follows it now." });
    expect(emptyWords(draft, [staple, draft], "orchard").title).toBe("This flow is a draft");
  });
  it("dates its version, and never one that is Staple's or not published", () => {
    const now = new Date("2026-12-11T14:00:00.000Z");
    expect([main, staple, draft].map((each) => versionWords(each, now))).toEqual(["v3 · published Dec 2 by Sam", "Changes only with a Staple release", null]);
    expect(versionWords(main, new Date("2026-12-02T12:00:00.000Z"))).toBe("v3 · published 2h ago by Sam");
    expect(ruleWords(oneLine)).toBe("Round cap 3 · A person merges");
  });
});

it("gives up columns before titles as the list narrows", () => {
  expect([1190, 806, 700, 600, 520].map((width) => columnsAt(width).shown.length)).toEqual([4, 4, 3, 3, 2]);
});
