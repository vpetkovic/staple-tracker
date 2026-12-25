/**
 * The drawing family over what the server says of real tickets: the trail with a refusal and its
 * findings, the cue, the stepper, the gates, and two diagrams on one page.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { writeCheckpoint } from "../../../../../core/checkpoint";
import { openDb } from "../../../../../core/db";
import { readFlows, writeFlows } from "../../../../../core/flow-actions";
import { recordFinding, recordReview } from "../../../../../core/flow-evidence-store";
import { recordOutcome } from "../../../../../core/flow-outcomes";
import { flowTickets, flowTrail, type FlowTicket, type FlowTrail as Trail } from "../../../../../core/flow-tickets";
import { serializeFlow } from "../../../../../core/flows/stored-form";
import { migrateWorkspace } from "../../../../../core/schema";
import { sessionStamp } from "../../../../../core/session-identity";
import { WorkspaceStore } from "../../../../../core/store";
import { buildAndReview, oneLine, reviewer, withStage } from "../../../../../../test/flow-fixtures";
import { FlowCue } from "./FlowCue";
import { FlowDiagram } from "./FlowDiagram";
import { FlowStepper } from "./FlowStepper";
import { findingNow, FlowTrail } from "./FlowTrail";
import { GateList } from "./GateList";
import { layoutFlow } from "./flow-layout";
import { outcomeFacts, stageFacts, stageLine, stagesPassed, wayTaken, workedStages } from "./flow-words";

const SAM = { actor: "sam", person: { via: "cli" } } as const;
const source = (id: string) => ({ env: { CLAUDE_CODE_SESSION_ID: id }, process: `${id}-p` });
const bot = { actor: "claude", stamp: () => sessionStamp(source("builder")) };
let loop: Trail;
let tickets: FlowTicket[];

beforeAll(async () => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  const store = new WorkspaceStore(db, "orchard", "APP");
  const publish = (flow: typeof oneLine, id?: string) => {
    const at = id ?? (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as any).flow.id;
    const revision = () => (readFlows(store, { action: "show", flow: at }) as { revision: string }).revision;
    writeFlows(store, { action: "draft", flow: at, stored: serializeFlow(flow), baseRevision: revision() }, SAM);
    writeFlows(store, { action: "publish", flow: at, note: "v", baseRevision: revision(), ...(id ? {} : { scope: "workspace" }) }, SAM);
    return at as string;
  };
  const claim = (title: string) => {
    const { id } = store.createIssue({ title });
    store.checkoutIssue(id, "claude", undefined, { stamp: bot.stamp });
    writeCheckpoint(store, id, { done: "d", next: "n", filesTouched: "f" }, "claude");
    return id;
  };
  const record = (id: string, outcome: string, by: typeof bot | typeof SAM = bot) => recordOutcome(store, id, { outcome }, by);
  const flow = publish(oneLine);
  const [first, second] = [claim("Export the report"), claim("Import the report")];
  for (const id of [first, second]) for (const outcome of ["done", "pass"]) await record(id, outcome);
  await record(first, "pass").catch(() => {});
  const review = recordReview(store, first, { verdict: "changes", reviewer: "Reviewer", findings: 3 }, "codex", source("critic"));
  recordFinding(store, first, { review: review.id, number: 1, disposition: "fix-here", note: "Totals are off by one" }, "claude", source("builder"));
  recordFinding(store, first, { review: review.id, number: 2, disposition: "follow-up", ticket: store.createIssue({ title: "Later" }).identifier, note: "Dates need a zone" }, "claude", source("builder"));
  await record(first, "changes");
  recordReview(store, second, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "codex", source("critic"));
  await record(second, "pass");
  publish({ ...oneLine, fields: { ...oneLine.fields, roundCap: 5 } }, flow);
  loop = flowTrail(store, first)!;
  tickets = flowTickets(store);
});

const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const now = Date.now();

describe("the trail", () => {
  it("tells each round in order: what was recorded, what was refused and why, and what became of each finding", () => {
    const said = words(renderToStaticMarkup(<FlowTrail trail={loop} now={now} />));
    const order = ["Round 1 of 3", "Build done", "Checks pass", "Review refused", "Staple refused pass: 2 gates missing", "Review recorded.", "Review changes", "Reviewed by codex", "Totals are off by one Fixing in round 2 fix here", "Dates need a zone Filed as APP-3 follow-up", "1 finding is not classified yet.", "Round 2 of 3", "Build working"];
    let from = 0;
    for (const part of order) {
      const at = said.indexOf(part, from);
      expect(at, `${part} after ${said.slice(0, from).slice(-60)} in ${said}`).toBeGreaterThanOrEqual(0);
      from = at + part.length;
    }
  });

  it("says a date once: where the day changes", () => {
    const at = (iso: string, id: string) => ({ ...loop.steps[0]!, id, startedAt: iso, at: iso });
    const trail = { ...loop, ticket: { ...loop.ticket, state: "finished" as const }, steps: [at("2026-12-10T10:00:00", "a"), at("2026-12-10T11:00:00", "b"), at("2026-12-11T09:00:00", "c")] };
    const times = [...renderToStaticMarkup(<FlowTrail trail={trail} now={now} />).matchAll(/staple-step-time">([^<]*)</g)].map((match) => match[1]!.split(" · ")[0]);
    expect(times).toEqual(["Dec 10, 10:00", "11:00", "Dec 11, 09:00"]);
  });

  it("says a finding is being fixed only in the round that fixes it", () => {
    const fix = { disposition: "fix-here" as const, ticket: null };
    const step = { round: 1, line: "back" as const, to: { id: "build", name: "Build", kind: "agent" } };
    const during = (round: number, state: FlowTicket["state"] = "working") => findingNow(fix, step, { ticket: { ...loop.ticket, round, state } });
    expect([during(2), during(3), during(2, "finished")]).toEqual(["Fixing in round 2", "Sent to round 2", "Sent to round 2"]);
    expect(findingNow({ disposition: "note-only", ticket: null }, step, loop)).toBe("");
    // At the round cap it went out by another way, or nowhere until a person allowed the round.
    expect(findingNow(fix, { ...step, line: "exit" }, { ticket: { ...loop.ticket, round: 1 } })).toBe("");
    const stopped = { ...step, to: null };
    expect([1, 2].map((round) => findingNow(fix, stopped, { ticket: { ...loop.ticket, round } }))).toEqual(["", "Fixing in round 2"]);
  });

  it("draws an outcome the round cap turned as the way out, and says where to", () => {
    const step = { ...loop.steps.at(-1)!, line: "exit" as const, atCap: true, to: { id: "approval", name: "Approval", kind: "person" } };
    const markup = renderToStaticMarkup(<FlowTrail trail={{ ...loop, ticket: { ...loop.ticket, round: 1 }, steps: [step] }} now={now} />);
    expect(markup).toContain('data-tone="plain">changes<');
    expect(words(markup)).toContain("the round cap was reached, so it went to Approval");
    expect(words(markup)).not.toContain("round 2");
  });

  it("says a status in words, and leaves a name as it is written", () => {
    const step = { ...loop.steps[0]!, kind: "override" as const, actor: "ci_bot", from: "in_progress", into: "in_review", to: { id: "qa", name: "QA_gate", kind: "review" } };
    expect(words(renderToStaticMarkup(<FlowTrail trail={{ ...loop, steps: [step] }} now={now} />))).toContain("ci_bot set it from in progress to in review, past the flow, back to QA_gate");
  });
});

describe("the cue", () => {
  it("has a pip for each stage of work, and says everything it draws", () => {
    const [building, waiting] = [tickets.find(({ title }) => title.startsWith("Export"))!, tickets.find(({ title }) => title.startsWith("Import"))!];
    const cue = renderToStaticMarkup(<FlowCue ticket={building} />);
    expect([...cue.matchAll(/data-pip="(\w+)"/g)].map((match) => match[1])).toEqual(["at", "ahead", "ahead", "ahead"]);
    expect(cue).toContain('aria-label="Build, stage 1 of 4, round 2 of 3, on v1, claude is working"');
    expect(words(cue)).toBe("Build r2 v1");
    expect(renderToStaticMarkup(<FlowCue ticket={waiting} />)).toMatch(/data-state="needs_you"[^>]*aria-label="Approval, stage 4 of 4, on v1, waiting on sam"/);
  });
});

it("calls a stage passed only where the ticket last left it the way forward", () => {
  expect([...stagesPassed(loop.steps)]).toEqual(["build", "checks"]);
  const at = { ...loop.ticket, stage: { id: "review", name: "Review", kind: "review" }, place: { index: 3, count: 4 } };
  const said = words(renderToStaticMarkup(<FlowStepper upright stages={workedStages(oneLine)} ticket={at} passed={new Set(["build"])} now="2h">open</FlowStepper>));
  expect(said).toBe("Build Passed Agent work Checks Check Review 2h Review open Approval Person");
});

it("gives every mark of a gate a word beside its colour", () => {
  const markup = renderToStaticMarkup(<GateList label="Gates" gates={(["met", "missing", "refused", "unverified"] as const).map((mark) => ({ id: mark, label: "Gate", mark }))} />);
  expect(words(markup)).toBe("Gate , met Gate , not met Gate , refused Gate , not verified");
});

describe("the diagram", () => {
  it("gives each instance arrowheads of its own: a marker is found in the whole document", () => {
    const markup = renderToStaticMarkup(<><FlowDiagram flow={oneLine} /><FlowDiagram flow={oneLine} /></>);
    const ids = [...markup.matchAll(/<marker id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it("has a twin in words for a reader who does not see it", () => {
    const markup = renderToStaticMarkup(<FlowDiagram flow={oneLine} tickets={tickets} />);
    expect(markup).toContain('role="application" aria-label="Build and review, diagram"');
    expect(words(markup)).toContain("Checks, check. gates: Worklog current. outcomes: pass goes to Review; fail goes to Build");
    expect(words(markup)).toMatch(/Approval, person\. [^]*tickets: APP-2, Approval, waiting on sam/);
  });

  it("lights the way a ticket took, and nothing a refusal would have", () => {
    const { edges, stages } = wayTaken(layoutFlow(oneLine), loop.ticket, loop.steps);
    expect([...edges].sort()).toEqual(["build>checks:forward", "checks>review:forward", "review>build:back", "start>build:forward"]);
    expect([...stages].sort()).toEqual(["build", "checks", "review"]);
    // Changes asked for at the round cap: the ticket went out by the cap, and not back.
    const capped = { ...loop.steps.at(-1)!, to: { id: "approval", name: "Approval", kind: "person" } };
    expect([...wayTaken(layoutFlow(oneLine), loop.ticket, [capped]).edges]).toContain("review>approval:exit");
  });
});

it("reads a stage's rules from the registry, and an outcome's defaults with them", () => {
  const review = withStage("security", { fields: { reviewers: [reviewer("one", { suggestedAgent: "Codex" }), reviewer("two", { independence: "provider" })] } }).stages.find(({ id }) => id === "security")!;
  expect(stageFacts(review)).toMatchObject({ kind: "Review", suggested: ["Codex"], independence: ["A new session", "Another provider"] });
  expect(stageLine(stageFacts(review))).toBe("1 gate · Codex");
  expect(outcomeFacts(buildAndReview, buildAndReview.stages[1]!)[0]).toMatchObject({ label: "done", to: "Security", when: "label is security", countsRound: false });
  expect(outcomeFacts(oneLine, oneLine.stages[3]!).map(({ label, countsRound }) => [label, countsRound])).toEqual([["pass", false], ["changes", true], ["round cap", false]]);
});
