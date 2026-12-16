/**
 * Flows' three touchpoints (DESIGN-SPEC §6.7): the stage chip on a row and its card, a feature
 * Overview's Process card, and an Inbox row for a ticket that reached a person's stage. Each is
 * drawn from a field Flows will send and nothing sends yet, so each is pinned twice: drawn cleanly
 * when the field is there, and absent (the surface exactly as before) when it is not.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProcessSlot } from "@/detail/record/FeatureOverview";
import { processWords } from "@/detail/record/feature-overview-model";
import type { AttentionRow, FeatureProcess, RowFlowStage } from "@/lib/types";
import { InboxRow } from "@/views/attention/InboxParts";
import { stageWords } from "@/views/attention/inbox-model";
import { FlowStageCard, FlowStageCue } from "./RowCues";
import { flowStageCard, flowStageShort, rowAxisCues, stageDuration } from "./row-cues";

const REVIEW: RowFlowStage = {
  name: "Review",
  position: 3,
  count: 4,
  flow: "Build and review",
  version: 3,
  stages: ["Build", "Checks", "Review", "Approval"],
  gate: "a review recorded in a new session",
  round: { at: 1, of: 3 },
  enteredAt: "2026-12-10T10:00:00.000Z",
};
const NOW = Date.parse("2026-12-10T12:10:00.000Z");

describe("the stage chip on a row", () => {
  it("is a button naming the stage, its place and its flow, that opens a 320px card", () => {
    const html = renderToStaticMarkup(<FlowStageCue stage={REVIEW} />);
    expect(html).toMatch(/^<button/);
    expect(html).toContain('data-testid="row-flow-stage"');
    expect(html).toContain('aria-label="Stage Review, 3 of 4, in Build and review"');
    expect(html).toContain("Review <span class=\"staple-row-flow-position\">3/4</span>");
    expect(html).toContain('aria-haspopup="dialog"');
  });

  it("wears the person's icon and the accent when the stage is yours", () => {
    const html = renderToStaticMarkup(<FlowStageCue stage={{ ...REVIEW, name: "Approval", position: 4, yours: true }} />);
    expect(html).toContain("data-flow-yours");
    expect(html).toContain("lucide-user-round");
    expect(html).toContain(", your stage");
  });

  it("has a card saying the flow and version, the stages with this one marked, the gate, the round and the time in it", () => {
    expect(flowStageCard(REVIEW, NOW)).toEqual({
      title: "Build and review · v3",
      position: "Stage 3 of 4, Review",
      stages: ["Build", "Checks", "Review", "Approval"],
      gate: "To leave: a review recorded in a new session",
      foot: "Round 1 of 3 · 2h 10m in this stage",
    });
    const html = renderToStaticMarkup(<FlowStageCard stage={REVIEW} now={NOW} />);
    expect(html).toContain("Build and review · v3");
    expect([...html.matchAll(/aria-current="step"/g)]).toHaveLength(1);
    expect(html).toMatch(/aria-current="step"[^>]*>Review</);
  });

  it("says only what Flows sent: a stage with nothing more is its name and place", () => {
    const bare: RowFlowStage = { name: "Build", position: 1, count: 4, flow: "Build and review" };
    expect(flowStageCard(bare, NOW)).toEqual({ title: "Build and review", position: "Stage 1 of 4, Build", stages: [], gate: null, foot: null });
    const html = renderToStaticMarkup(<FlowStageCard stage={bare} now={NOW} />);
    expect(html).not.toContain("data-flow-stages");
    expect(html).not.toContain("To leave");
    expect(flowStageCard({ ...bare, version: "v2" }, NOW).title).toBe("Build and review · v2");
  });

  it("is not drawn for a row with no stage, which is every row until Flows sends one", () => {
    expect(rowAxisCues({ horizon: null, milestones: [] })?.flowStage).toBeNull();
    expect(rowAxisCues({ horizon: null, milestones: [], flowStage: REVIEW })?.flowStage).toBe(REVIEW);
    expect(flowStageShort(REVIEW)).toBe("Review 3/4");
  });

  it("says the time in the stage in the largest two units", () => {
    expect(stageDuration(20_000)).toBe("under a minute");
    expect(stageDuration(45 * 60_000)).toBe("45m");
    expect(stageDuration(130 * 60_000)).toBe("2h 10m");
    expect(stageDuration(120 * 60_000)).toBe("2h");
    expect(stageDuration((3 * 24 + 4) * 3_600_000)).toBe("3d 4h");
  });
});

describe("the Process card on a feature's Overview", () => {
  const process: FeatureProcess = {
    flow: "Build and review",
    version: 3,
    source: "feature",
    stages: [
      { name: "Build", count: 2 },
      { name: "Checks", count: 0 },
      { name: "Review", count: 0 },
      { name: "Approval", count: 1 },
    ],
  };

  it("names the flow, where it is set, a box per stage with its count, and the tickets in it", () => {
    expect(processWords(process)).toEqual({ title: "Build and review · v3", source: "Set on this feature", foot: "3 tickets in the flow" });
    expect(processWords({ ...process, source: "workspace", version: null, stages: [{ name: "Build", count: 1 }] })).toEqual({ title: "Build and review", source: "From the workspace", foot: "1 ticket in the flow" });
    const html = renderToStaticMarkup(<ProcessSlot process={process} />);
    expect(html).toContain('data-overview-block="process"');
    expect([...html.matchAll(/data-process-stage="/g)].map((m) => m.index)).toHaveLength(4);
    expect(html).toMatch(/data-process-stage="Approval"[\s\S]*?>1</);
  });

  it("is not drawn when no flow applies", () => {
    expect(renderToStaticMarkup(<ProcessSlot process={null} />)).toBe("");
    expect(renderToStaticMarkup(<ProcessSlot process={{ ...process, stages: [] }} />)).toBe("");
  });
});

describe("an Inbox row for a ticket that reached a person's stage", () => {
  const base: AttentionRow = {
    key: "gate:APP-44",
    workspace: "acme",
    kind: "gate_pending",
    label: "Gates waiting on approval",
    ref: "APP-44",
    runId: null,
    conflictId: null,
    conflict: null,
    title: "Ship the export button",
    detail: "Waiting on your approval",
    since: "2026-12-10T10:00:00.000Z",
    ageSeconds: 7200,
    action: { verb: "review", label: "Review", command: "staple approve APP-44" },
    dismissible: false,
  };
  const draw = (row: AttentionRow) =>
    renderToStaticMarkup(<InboxRow row={row} allWorkspaces={false} isNew={false} selected={false} busy={false} expanded={false} active handlers={{ act: () => {}, resolve: () => {}, dismiss: () => {} }} onExpand={() => {}} />);

  it("reads like a gate row: reached the stage, your stage in the flow, and what passed before it", () => {
    const stage = { name: "Approval", flow: "Build and review", passed: "Review passed in round 1, by agent-a" };
    expect(stageWords(stage)).toEqual({ lead: "reached ", rest: ", your stage in Build and review · Review passed in round 1, by agent-a" });
    const html = draw({ ...base, stage });
    expect(html).toContain('data-attention-stage="Approval"');
    expect(html).toContain('reached <span class="font-medium text-foreground">Approval</span>, your stage in Build and review · Review passed in round 1, by agent-a');
    expect(html).toContain('data-attention-action="review"');
  });

  it("is the row it always was without a stage", () => {
    const html = draw(base);
    expect(html).not.toContain("data-attention-stage");
    expect(html).toContain("Waiting on your approval");
    expect(draw({ ...base, stage: null })).toBe(html);
  });
});
