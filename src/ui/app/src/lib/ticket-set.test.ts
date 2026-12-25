import { describe, expect, it } from "vitest";
import { activeFilterChips, applyFilterDimensions, EMPTY_FILTER_CONTEXT } from "./filter-dimensions";
import { emptyFilters } from "./filters";
import { readShellUrl, withShellState } from "./session-url";
import { ticketSet, ticketSetLabel, ticketSetValue } from "./ticket-set";
import type { IssueRow } from "./types";

const rows = (...refs: string[]): IssueRow[] => refs.map((identifier) => ({ issue: { id: identifier, identifier, title: identifier, status: "done", labels: [], assignee: null } }) as unknown as IssueRow);
const kept = (value: string, ...refs: string[]) =>
  applyFilterDimensions(rows(...refs), { ...emptyFilters(), dims: { ticket: [value] }, showDone: true }).map(({ issue }) => issue.identifier);

describe("a set of tickets as one filter value", () => {
  it("writes each prefix once and reads the same tickets back", () => {
    const refs = ["APP-1", "APP-14", "DOC-2", "DOC-3", "APP-9"];
    const value = ticketSetValue("Finished", refs);
    expect(value).toBe("Finished:APP-1.14.DOC-2.3.APP-9");
    expect([...ticketSet(value).refs]).toEqual(refs);
    expect(ticketSetLabel(value)).toBe("Finished (5)");
  });

  it("keeps a label with a colon in it apart from the tickets, and takes a hand-typed list", () => {
    expect([...ticketSet(ticketSetValue("Time at stage: Build", ["APP-1"])).refs]).toEqual(["APP-1"]);
    expect(kept("APP-1.APP-3", "APP-1", "APP-2", "APP-3")).toEqual(["APP-1", "APP-3"]);
  });

  it("selects exactly its tickets, never one whose number begins the same", () => {
    expect(kept(ticketSetValue("Finished", ["APP-1", "DOC-2"]), "APP-1", "APP-2", "APP-11", "DOC-1", "DOC-2")).toEqual(["APP-1", "DOC-2"]);
  });

  it("travels in the address and reads as one chip that takes it off", () => {
    const filters = { ...emptyFilters(), dims: { ticket: [ticketSetValue("Finished", ["APP-1", "APP-2"])] }, showDone: true };
    const address = new URL(withShellState("http://x.invalid/", { ws: "", view: "tree", filters, focus: null, run: null })).search;
    expect(readShellUrl(address)?.filters).toEqual(filters);
    const chips = activeFilterChips(filters, EMPTY_FILTER_CONTEXT);
    expect(chips.map(({ dimension, label }) => [dimension, label])).toEqual([["ticket", "Finished (2)"]]);
    expect(chips[0]!.remove(filters).dims).toEqual({});
  });
});
