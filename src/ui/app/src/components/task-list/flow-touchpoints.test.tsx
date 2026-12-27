/**
 * A touchpoint of Flows (DESIGN-SPEC §6.7): a feature Overview's Process card. It is drawn from a field
 * Flows will send and nothing sends yet, so it is pinned twice: drawn cleanly when the field is there, and
 * absent (the surface exactly as before) when it is not. A row's stage is `flow-cue-row.test.tsx`, and an
 * Inbox row for a ticket at a person's stage is views/attention/flow-in-place.test.tsx.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProcessSlot } from "@/detail/record/FeatureOverview";
import { processWords } from "@/detail/record/feature-overview-model";
import type { FeatureProcess } from "@/lib/types";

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
