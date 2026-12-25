/**
 * Two of Flows' touchpoints (DESIGN-SPEC §6.7): a feature Overview's Process card, and an Inbox row
 * for a ticket that reached a person's stage. Each is drawn from a field Flows will send and nothing
 * sends yet, so each is pinned twice: drawn cleanly when the field is there, and absent (the surface
 * exactly as before) when it is not. The row's own is `flow-cue-row.test.tsx`.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProcessSlot } from "@/detail/record/FeatureOverview";
import { processWords } from "@/detail/record/feature-overview-model";
import type { AttentionRow, FeatureProcess } from "@/lib/types";
import { InboxRow } from "@/views/attention/InboxParts";
import { stageWords } from "@/views/attention/inbox-model";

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
