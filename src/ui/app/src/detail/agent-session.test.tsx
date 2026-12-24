/** The agent session line in the task drawer and the same session's card on a run, in every state. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentSessionStatus } from "@/components/AgentSessionStatus";
import type { AgentSession } from "@/lib/types";
import { SessionLine } from "./IssueActions";

const session = (patch: Partial<AgentSession>): AgentSession => ({
  provider: "Claude Code", model: "opus", code: "abcd1234", state: "connected", ref: "APP-1", checkpoint: "current", reminders: false, seen: null, usage: null, ...patch,
});
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
const drawer = (patch: Partial<AgentSession>) => renderToStaticMarkup(<SessionLine session={session(patch)} />);
const card = (patch: Partial<AgentSession>) => renderToStaticMarkup(<AgentSessionStatus session={session(patch)} />);

const STATES: Array<[AgentSession["state"], string, string | null]> = [
  ["connected", "Connected", null],
  ["paused", "Paused", null],
  ["identified", "Identified · waiting for first stop", "Connects by itself"],
  ["observe_only", "Observation only", "Assist mode"],
  ["unreported", "Session not reported", "checks out, comments or checkpoints"],
  ["ended", "Last session", null],
];

describe("an agent session", () => {
  it.each(STATES)("%s reads the same in the drawer and on a run", (state, label, hint) => {
    for (const html of [drawer({ state }), card({ state })]) {
      expect(text(html)).toContain(label);
      expect(text(html)).toContain("…abcd1234");
      if (hint) expect(text(html)).toContain(hint);
      expect(text(html)).not.toMatch(/no hook pairing|unpaired|error|fail/i);
    }
    // Only a connected session is live; the rest are plain facts, not warnings.
    expect(drawer({ state })).toContain(`data-detail-notice="${state === "connected" ? "live" : "neutral"}"`);
    expect(card({ state }).includes("rounded-full")).toBe(state === "connected");
  });

  it("names nobody it does not know", () => {
    const unknown = { state: "unreported", provider: null, model: null, code: null } as const;
    expect(text(drawer(unknown))).toMatch(/^Agent · Session not reported/);
    expect(text(card(unknown))).not.toContain("…");
  });
});
