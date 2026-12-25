/** What the panel says of a ticket and offers for it, over the trail the server gives. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FlowTicket, FlowTrail } from "../../../../../core/flow-tickets";
import { serializeFlow } from "../../../../../core/flows/stored-form";
import { oneLine } from "../../../../../../test/flow-fixtures";
import { TicketView } from "@/components/flows/TicketView";

const now = Date.parse("2026-12-11T14:00:00.000Z");
const ticket: FlowTicket = {
  id: "i1", ref: "APP-12", title: "Export the report", status: "in_review", state: "needs_you", flowId: "f1", version: { id: "v1", number: 1 }, newer: null, stage: { id: "approval", name: "Approval", kind: "person" },
  place: { index: 4, count: 4 }, round: 3, cap: 3, blockedAtCap: false, heldBy: null, waitsOn: "sam", unblock: null, since: "2026-12-11T12:00:00.000Z", finishedAt: null, cancelled: false, stateVersion: 4,
};
const pass = { outcome: "pass", kind: "pass", to: "Finished" };
const back = { outcome: "send_back", kind: "send_back", to: "Build" };
const panel = (over: Partial<Omit<FlowTrail, "ticket">> & { ticket?: Partial<FlowTicket> } = {}, phone = false) => {
  const trail: FlowTrail = { flow: { id: "f1", name: "Build and review", stored: serializeFlow(oneLine) }, steps: [], gates: null, told: null, decisions: [], roundsSpent: true, move: null, ...over, ticket: { ...ticket, ...over.ticket } };
  const markup = renderToStaticMarkup(<TicketView trail={{ data: trail, error: undefined, loading: false, reload: () => {} }} workspace="orchard" now={now} phone={phone} onChanged={() => {}} />);
  const words = (part: string) => part.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { all: words(markup), foot: words(markup.split("data-flow-decision")[1]?.replace(/^[^>]*>/, "") ?? ""), stages: [...markup.matchAll(/staple-stepper-name">([^<]*)/g)].map((match) => match[1]) };
};

describe("the round cap, in the panel's foot", () => {
  it("says what sending it back does where that is what a person can do", () => {
    expect(panel({ decisions: [pass, back] }).foot).toBe("Round 3 of 3. Sending it back allows one more. Approve Send back to Build…");
  });
  it("says nothing of it where nothing can go back", () => {
    expect(panel({ decisions: [pass] }).foot).toBe("Approve");
  });
  it("says it goes on with another round where the cap blocked it, whatever else is offered", () => {
    const blocked = { blockedAtCap: true };
    expect(panel({ ticket: blocked }).foot).toBe("Round 3 of 3. It goes on once a person allows one more. Allow one more round");
    expect(panel({ ticket: blocked, decisions: [pass, back] }).foot).toBe("Round 3 of 3. It goes on once a person allows one more. Approve Allow one more round");
  });
  it("has no foot for a ticket with nothing to decide", () => {
    expect(panel({ roundsSpent: false }).foot).toBe("");
  });
});

describe("what it says of the ticket", () => {
  it("says how it was finished", () => {
    const finished = { state: "finished" as const, round: 1, finishedAt: "2026-12-11T13:00:00.000Z" };
    expect(panel({ ticket: finished }).all).toContain("Done · 1 round");
    expect(panel({ ticket: { ...finished, cancelled: true } }).all).toMatch(/Cancelled · 1 round(?!.*Done)/);
  });
  it("names who it is blocked on and what they have to do, and calls nobody the next agent", () => {
    const gates = [{ gate: "worklog-current", label: "Worklog current", state: "missing" as const, message: "Nobody holds APP-12. Claim it, then checkpoint." }];
    expect(panel({ gates, ticket: { state: "waiting", waitsOn: null } }).all).toContain("Claim it, then checkpoint");
    const { all } = panel({ told: "stage Build", gates, roundsSpent: false, ticket: { state: "blocked", waitsOn: "vendor", unblock: "Send the key", stage: { id: "build", name: "Build", kind: "agent" } } });
    expect(all).toContain("Blocked on vendor");
    expect(all).toContain("Blocked on vendor. Send the key");
    expect(all).toContain("What the ticket says now");
    expect(all).not.toMatch(/next agent|Nobody holds|Claim it/);
  });
  it("draws the stages of the version the ticket is on, and none where that is not here", () => {
    const older = serializeFlow({ ...oneLine, stages: oneLine.stages.filter(({ id }) => id !== "checks") });
    expect(panel({}, true).stages).toEqual(["Build", "Checks", "Review", "Approval"]);
    expect(panel({ flow: { id: "f1", name: null, stored: older } }, true).stages).toEqual(["Build", "Review", "Approval"]);
    expect(panel({ flow: { id: "f1", name: null, stored: null } }, true).stages).toEqual([]);
  });
});
