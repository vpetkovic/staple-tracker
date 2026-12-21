/**
 * The follow-up preview card, rendered to a string (the suite has no DOM; see
 * settings-verification.test.tsx). A draft edit is a new `read`: rendering again with it is
 * what the page does on every keystroke, so each case below is one state of the live card.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FOLLOW_UP_KEYS } from "./followup-preview-model";
import { flipDeltas, FollowUpPreview } from "./FollowUpPreview";

const SAVED = {
  [FOLLOW_UP_KEYS.pickup]: "off",
  [FOLLOW_UP_KEYS.runs]: "park",
  [FOLLOW_UP_KEYS.cap]: 3,
  [FOLLOW_UP_KEYS.urgent]: true,
  [FOLLOW_UP_KEYS.staleDays]: 14,
} as Record<string, unknown>;

function card(draft: Record<string, unknown> = {}, over: { dirty?: boolean; valid?: boolean; prefix?: string } = {}): string {
  const values = { ...SAVED, ...draft };
  return renderToStaticMarkup(
    <FollowUpPreview
      group={{ dirty: over.dirty ?? Object.keys(draft).length > 0, valid: over.valid ?? true, read: (key) => values[key], saved: (key) => SAVED[key] }}
      prefix={over.prefix}
    />,
  );
}

/** The refs in one pickup band, in order. */
function band(html: string, id: string): string[] {
  const start = html.indexOf(`data-followup-band="${id}"`);
  if (start < 0) return [];
  const end = html.indexOf("</ol>", start);
  return [...html.slice(start, end).matchAll(/data-followup-preview-row="([^"]+)"/g)].map((m) => m[1]!);
}

const steps = (html: string) => [...html.matchAll(/data-followup-step="([a-z]+)"(?: data-followup-step-ref="([^"]+)")?/g)].map((m) => [m[1], m[2] ?? null]);

describe("the follow-up preview", () => {
  it("is a labelled group with a heading, the sample hint and a polite live summary", () => {
    const html = card();
    expect(html).toMatch(/<section role="group" aria-labelledby="([^"]+)-title"/);
    expect(html).toContain("What happens with these settings");
    expect(html).toContain("Sample tickets");
    expect(html).toMatch(/<p aria-live="polite" class="sr-only" data-followup-preview-summary="">Follow-ups wait in the backlog/);
    expect(html).toMatch(/<ol [^>]*aria-label="Autopilot over STA-50 Epic A"/);
  });

  it("saved settings: no follow-up band, follow-ups mixed into the backlog, the run leaves both", () => {
    const html = card();
    expect(html).not.toContain("data-followup-preview-unsaved");
    expect(band(html, "plan")).toEqual(["STA-50", "STA-60"]);
    expect(band(html, "follow_up")).toEqual([]);
    expect(band(html, "unqueued")).toEqual(["STA-91", "STA-12", "STA-88"]);
    expect(html).toContain('data-followup-from="STA-52"');
    expect(steps(html)).toEqual([["work", null], ["leave", "STA-91"], ["leave", "STA-88"], ["finish", null]]);
  });

  it("redraws from the draft: own band, take urgent ones, a limit of 1, and an Unsaved chip", () => {
    const html = card({ [FOLLOW_UP_KEYS.pickup]: "band", [FOLLOW_UP_KEYS.runs]: "drain_high", [FOLLOW_UP_KEYS.cap]: 1 });
    expect(html).toMatch(/data-followup-preview-unsaved=""[^>]*>Unsaved</);
    expect(band(html, "follow_up")).toEqual(["STA-91", "STA-88"]);
    expect(band(html, "unqueued")).toEqual(["STA-12"]);
    expect(steps(html)).toEqual([["work", null], ["take", "STA-91"], ["leave", "STA-88"], ["finish", null]]);
    expect(html).toContain(">1 of 1<");
    expect(html).toContain('data-followup-pickup="band"');
  });

  it("the Inbox strip follows the two Inbox settings", () => {
    const on = card();
    expect(on).toMatch(/data-followup-inbox="STA-91" data-followup-inbox-tone="now"/);
    expect(on).toContain(">after 14 days<");
    const off = card({ [FOLLOW_UP_KEYS.urgent]: false, [FOLLOW_UP_KEYS.staleDays]: 0 });
    expect(off).toMatch(/data-followup-inbox="STA-91" data-followup-inbox-tone="never"/);
    expect(off).toMatch(/data-followup-inbox="STA-88" data-followup-inbox-tone="never"/);
  });

  it("a half-typed limit keeps the card drawn on the saved limit and says so quietly", () => {
    const html = card({ [FOLLOW_UP_KEYS.runs]: "drain_all", [FOLLOW_UP_KEYS.cap]: "" }, { valid: false });
    expect(html).toContain("data-followup-preview-invalid");
    expect(html).toContain(">1 of 3<");
    expect(html).toContain(">2 of 3<");
    expect(card()).not.toContain("data-followup-preview-invalid");
  });

  it("uses the workspace's prefix for the sample", () => {
    const html = card({}, { prefix: "APP" });
    expect(band(html, "plan")).toEqual(["APP-50", "APP-60"]);
    expect(html).not.toContain("STA-");
  });

  it("is built from theme tokens, narrows to one column, and never overflows its row", () => {
    const html = card({ [FOLLOW_UP_KEYS.pickup]: "band" });
    expect(html).toContain("@min-[560px]:grid-cols-2");
    expect(html).toContain("var(--plain-tight-bg)");
    expect(html).not.toMatch(/#[0-9a-f]{6}/i);
    expect(html).toMatch(/class="min-w-0 truncate/);
  });

  it("marks a moved row only through a transition reduced motion switches off", () => {
    const html = card();
    expect(html).toContain("motion-reduce:transition-none");
    expect(html).toContain("data-[moved]:ring-2");
  });

  it("explains strict queue precedence when queue.policy is strict and draining is enabled", () => {
    const html = card({ [FOLLOW_UP_KEYS.queuePolicy]: "strict", [FOLLOW_UP_KEYS.runs]: "drain_high", [FOLLOW_UP_KEYS.cap]: 3 });
    expect(html).toContain("data-followup-preview-strict");
    expect(html).toContain("out of order");
    expect(html).not.toContain("Takes STA-91");
  });

  it("does not blame an invalid number when all numeric fields are valid", () => {
    const html = card({ [FOLLOW_UP_KEYS.cap]: 3, [FOLLOW_UP_KEYS.staleDays]: 14 }, { valid: false });
    expect(html).not.toContain("data-followup-preview-invalid");
  });
});

describe("which rows slide", () => {
  it("only rows that stayed on screen and moved", () => {
    const before = new Map([["t91", { top: 80, left: 0 }], ["t12", { top: 40, left: 0 }], ["gone", { top: 0, left: 0 }]]);
    const after = new Map([["t91", { top: 40, left: 0 }], ["t12", { top: 40.5, left: 0 }], ["new", { top: 10, left: 0 }]]);
    expect(flipDeltas(before, after)).toEqual([{ key: "t91", dx: 0, dy: 40 }]);
    expect(flipDeltas(new Map(), after)).toEqual([]);
  });
});
