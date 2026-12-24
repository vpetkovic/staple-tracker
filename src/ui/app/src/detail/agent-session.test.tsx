/** The agent session line in the task drawer and the same session's card on a run, in every state. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentSessionStatus } from "@/components/AgentSessionStatus";
import type { AgentSession } from "@/lib/types";
import { SessionLine } from "./IssueActions";

const session = (patch: Partial<AgentSession>): AgentSession => ({
  provider: "Claude Code", model: "opus", code: "abcd1234", state: "connected", assist: null, ref: "APP-1", checkpoint: "current", reminders: false, seen: null, usage: null, ...patch,
});
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
const drawer = (patch: Partial<AgentSession>) => renderToStaticMarkup(<SessionLine session={session(patch)} />);
const card = (patch: Partial<AgentSession>) => renderToStaticMarkup(<AgentSessionStatus session={session(patch)} />);

const STATES: Array<[AgentSession["state"], AgentSession["assist"], string, string | null]> = [
  ["connected", null, "Connected", null],
  ["paused", null, "Paused", null],
  ["identified", "on", "Identified · waiting for first stop", "Connects by itself"],
  ["identified", "off", "Identified", "turn on Assist mode in Settings → Usage"],
  ["identified", "unsupported", "Identified", "isn't supported for this agent"],
  ["observe_only", "off", "Observation only", "Assist mode in Settings → Usage"],
  ["observe_only", "unsupported", "Observation only", "Connecting its sessions isn't supported"],
  ["unreported", null, "Session not reported", "checks out, comments or checkpoints"],
  ["ended", null, "Last session", null],
];
const both = (patch: object) => [drawer(patch), card(patch)];

describe("an agent session", () => {
  it("labels shared usage and cost provenance on the ticket and run", () => {
    const cost = { currency: "USD", amount: 0.42, costProvenance: "reported" };
    for (const html of both({ usage: { tokens: 125, cost, costs: [cost], shared: true, observedAt: "2026-12-23T12:00:00Z" } })) {
      expect(text(html)).toContain("Shared across tickets · 125 tokens · Cost $0.42 (Reported)");
    }
  });

  it("shows cache reads and separates lifetime cost from the attempt on the ticket and run", () => {
    const sessionCost = { currency: "USD", amount: 3, costProvenance: "api_equivalent", sessionLifetime: true };
    for (const html of both({ usage: { tokens: 125, inputTokens: 10, cacheReadTokens: 100, outputTokens: 15,
      cost: null, costs: [], sessionCost, shared: false, observedAt: "2026-12-23T12:00:00Z" } })) {
      expect(text(html)).toContain("This attempt · 125 tokens · 10 fresh · 100 cache reads · 15 output");
      expect(text(html)).toContain("Session cost $3.00 (API-equivalent)");
      expect(text(html)).not.toContain("Cost $3.00");
    }
  });

  it.each(STATES)("%s (assist %s) reads the same in the drawer and on a run", (state, assist, label, hint) => {
    for (const html of both({ state, assist })) {
      expect(text(html)).toContain(label);
      expect(text(html)).toContain("…abcd1234");
      if (hint) expect(text(html)).toContain(hint);
      expect(text(html)).not.toMatch(/no hook pairing|unpaired|error|fail/i);
    }
    // Only a connected session is live; the rest are plain facts, not warnings.
    expect(drawer({ state })).toContain(`data-detail-notice="${state === "connected" ? "live" : "neutral"}"`);
    expect(card({ state }).includes("rounded-full")).toBe(state === "connected");
  });

  it.each(["identified", "observe_only"] as const)("%s promises a connection only where a stop can make one", (state) => {
    for (const html of [...both({ state, assist: "off" }), ...both({ state, assist: "unsupported" }), ...both({ state, assist: undefined })]) {
      expect(text(html)).not.toMatch(/waiting for first stop|Connects by itself/);
    }
    // Assist mode is no way out for an agent that has none.
    for (const html of both({ state, assist: "unsupported" })) expect(text(html)).not.toContain("Assist mode");
  });

  it.each([
    ["paired", "Connected", "live"],
    ["unpaired", "Session not reported", "neutral"],
    ["something_newer", "Status unknown", "neutral"],
    ["constructor", "Status unknown", "neutral"],
  ])("reads the state %s of another server version", (state, label, tone) => {
    const { assist: _assist, ...older } = session({});
    const payload = { ...older, state } as unknown as AgentSession;
    const line = renderToStaticMarkup(<SessionLine session={payload} />);
    const status = renderToStaticMarkup(<AgentSessionStatus session={payload} />);
    for (const html of [line, status]) expect(text(html)).toContain(label);
    expect(line).toContain(`data-detail-notice="${tone}"`);
    expect(status.includes("rounded-full")).toBe(tone === "live");
  });

  it("names nobody it does not know", () => {
    const unknown = { state: "unreported", provider: null, model: null, code: null } as const;
    expect(text(drawer(unknown))).toMatch(/^Agent · Session not reported/);
    expect(text(card(unknown))).not.toContain("…");
  });
});
