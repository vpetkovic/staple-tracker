/**
 * The two Inbox rows a flow leaves to a person, closed and opened in place, what their buttons send,
 * and which of them the Inbox notification counts as news.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { attentionNotice, createNotifiedStore } from "@/lib/attention-notify";
import { triageInbox } from "@/lib/inbox-triage";
import type { AttentionProposal, AttentionRow, AttentionStage } from "@/lib/types";
import { AttentionLists } from "./AttentionView";
import { InboxRow, actOnRow } from "./InboxParts";
import { attentionGo } from "./attention-model";
import { proposalHref } from "./inbox-model";
import { decisionBody } from "./use-attention";

const APPROVE = { outcome: "pass", label: "Approve", back: false, approves: true as const };
const SEND_BACK = { outcome: "send_back", label: "Send back to Build", back: true };
const STAGE: AttentionStage = {
  name: "Approval", flow: "Build and review", version: 3, owner: "sam", asked: "Is the export safe to ship?", note: "Built and checked", round: 1, cap: 3, atCap: false, stateVersion: 4,
  gates: [
    { gate: "pr-linked", label: "Pull request linked", state: "met", message: "acme/api#7 is linked." },
    { gate: "criteria-marked", label: "Acceptance criteria marked", state: "missing", message: "1 of 2 is not marked." },
  ],
  pullRequests: [{ provider: "github", number: 7, url: "https://github.com/acme/api/pull/7", state: "open", title: "Export", updatedAt: null, checks: "passing" }],
  openFindings: 0, decisions: [APPROVE, SEND_BACK],
};
const PROPOSAL: AttentionProposal = {
  flowId: "f-1", flow: "Bug fix", proposalId: "p-1", by: "claude", note: "Reproduce before fixing", stale: false,
  summary: "1 stage added", changes: ["Stage added: Reproduce · Agent work · 2 gates", "Fix: gates removed: Branch recorded"],
};
const base = { workspace: "orchard", runId: null, conflictId: null, conflict: null, since: "2026-12-10T10:00:00.000Z", ageSeconds: 7200, dismissible: false };
const staged = (stage: Partial<AttentionStage> = {}, entry = "e-1"): AttentionRow => ({
  ...base, key: `orchard/stage_reached/i-1@${entry}`, kind: "stage_reached", label: "At your stage", ref: "APP-12", title: "Export the report",
  detail: "reached Approval · Checks passed in round 1, by codex", action: { verb: "decide", label: "Decide", command: "staple flow record APP-12 pass --person" }, stage: { ...STAGE, ...stage },
});
const proposed = (proposal: Partial<AttentionProposal> = {}): AttentionRow => ({
  ...base, key: "orchard/flow_proposal/p-1", kind: "flow_proposal", label: "Flow versions proposed", ref: null, title: "claude proposes v3",
  detail: "Reproduce before fixing · 1 stage added", action: { verb: "review", label: "Review", command: "staple flow diff f-1 current p-1" }, proposal: { ...PROPOSAL, ...proposal },
});
const draw = (row: AttentionRow, expanded: boolean, allWorkspaces = true) =>
  renderToStaticMarkup(<InboxRow row={row} allWorkspaces={allWorkspaces} isNew={false} selected={false} busy={false} expanded={expanded} active handlers={{ act: () => {}, resolve: () => {}, dismiss: () => {} }} onExpand={() => {}} />);
/** Each button's words, and whether it is the filled one. */
const buttons = (html: string) => [...html.matchAll(/<(?:button|a)\b[^>]*data-slot="button"[^>]*>[\s\S]*?<\/(?:button|a)>/g)].map(([button]) => [button.replace(/<[^>]*>/g, ""), /data-variant="([a-z]+)"/.exec(button)![1]]);

describe("a ticket at a person's stage", () => {
  it("is a line with what it waits for and Decide, and opens in place rather than its ticket", () => {
    const closed = draw(staged(), false);
    expect(closed).toContain("reached Approval · Checks passed in round 1, by codex");
    expect(closed).toContain('data-attention-action="decide"');
    expect(closed).toContain('aria-label="Decide APP-12 Export the report"');
    expect(closed).not.toContain("data-attention-flow");
    const [act, onExpand] = [vi.fn(), vi.fn()];
    const handlers = { act, resolve: () => {}, dismiss: () => {} };
    actOnRow(staged(), { busy: false, expanded: false }, handlers, onExpand);
    actOnRow(staged(), { busy: false, expanded: true }, handlers, onExpand);
    actOnRow(staged(), { busy: true, expanded: true }, handlers, onExpand);
    expect(onExpand.mock.calls).toEqual([[true], [false]]);
    expect(act).not.toHaveBeenCalled();
    // The notification, and Open in the opened part, still go to the ticket.
    expect(attentionGo(staged())).toEqual({ to: "issue", workspace: "orchard", ref: "APP-12" });
  });

  it("opens on the flow, the gates, the pull request and what was said, with Approve and Send back", () => {
    const html = draw(staged(), true);
    for (const text of ["Build and review · v3", "Is the export safe to ship?", "“Built and checked”", "Pull request linked", "Acceptance criteria marked", ": 1 of 2 is not marked.", "#7 open · checks passing", "Open APP-12"]) expect(html).toContain(text);
    expect(html).not.toContain("acme/api#7 is linked.</span>");
    expect(buttons(html)).toEqual([["Approve", "default"], ["Send back to Build…", "outline"]]);
    expect(html).not.toContain("data-attention-note");
  });

  it("offers one more round at the cap alone, and only that where nothing else takes it on", () => {
    expect(buttons(draw(staged({ round: 3, atCap: true }), true))).toEqual([["Approve", "outline"], ["Send back to Build…", "outline"], ["Allow one more round", "outline"]]);
    expect(buttons(draw(staged({ atCap: true, decisions: [] }), true))).toEqual([["Allow one more round", "default"]]);
    expect(draw(staged({ round: 2 }), true)).not.toContain("Allow one more round");
  });

  it("has a filled button and a key only for what is alone in what it does", () => {
    const keys = (html: string) => [...html.matchAll(/<button\b[^>]*data-stage-press="([a-z]+)"[^>]*>([\s\S]*?)<\/button>/g)].map(([, key, words]) => [key, words]);
    const merged = { outcome: "merged", label: "Record merged", back: false };
    const mergedFirst = draw(staged({ decisions: [merged, APPROVE, SEND_BACK] }), true);
    expect(buttons(mergedFirst)).toEqual([["Record merged", "outline"], ["Approve", "default"], ["Send back to Build…", "outline"]]);
    expect(keys(mergedFirst)).toEqual([["approve", "Approve"], ["back", "Send back to Build…"]]);
    const several = [merged, { outcome: "ship", label: "Approve as ship", back: false }, { outcome: "stage", label: "Approve as stage", back: false }, SEND_BACK, { ...SEND_BACK, outcome: "redo", label: "Send back to Plan" }];
    const none = draw(staged({ decisions: several }), true);
    expect(new Set(buttons(none).map(([, variant]) => variant))).toEqual(new Set(["outline"]));
    expect(keys(none)).toEqual([]);
    // One more round is a button of its own, and no key's.
    expect(keys(draw(staged({ atCap: true, decisions: [] }), true))).toEqual([]);
  });

  it("counts the findings nobody classified, unless a gate already says so", () => {
    expect(draw(staged({ openFindings: 2 }), true)).toContain("2 findings still open");
    expect(draw(staged({ openFindings: 1, gates: [{ gate: "findings-classified", label: "Findings classified", state: "missing", message: "1 is open." }] }), true)).not.toContain("still open");
  });

  it("sends the decision with the state the row was read at, and takes the round a send back at the cap needs", () => {
    expect(decisionBody(staged(), APPROVE)).toEqual({ ws: "orchard", ref: "APP-12", outcome: "pass", stateVersion: 4 });
    expect(decisionBody(staged(), SEND_BACK, " Name the columns ", "sam")).toEqual({ ws: "orchard", ref: "APP-12", outcome: "send_back", stateVersion: 4, note: "Name the columns", actor: "sam" });
    expect(decisionBody(staged({ atCap: true }), SEND_BACK, "Again")).toMatchObject({ allowRound: true });
    expect(decisionBody(staged({ atCap: true }), APPROVE)).not.toHaveProperty("allowRound");
  });
});

describe("a proposed version", () => {
  it("is a line under its flow's name, and opens on the note and the changes, with the way to the Flows page", () => {
    const closed = draw(proposed(), false);
    for (const text of ["Bug fix", "claude proposes v3", "Reproduce before fixing · 1 stage added", 'data-attention-action="review"']) expect(closed).toContain(text);
    expect(closed).not.toContain('disabled=""');
    expect(closed).not.toContain("data-attention-dismiss");
    const html = draw(proposed(), true);
    for (const change of PROPOSAL.changes) expect(html).toContain(change);
    expect(buttons(html)).toEqual([["Review in Flows", "default"], ["Dismiss…", "outline"]]);
    expect(html).toContain('href="?view=flows&amp;workspace=orchard&amp;flow=f-1&amp;proposal=p-1"');
    expect(html).not.toMatch(/Publish/);
    expect(html).not.toContain("Another version was published since");
    expect(draw(proposed({ stale: true }), true)).toContain("Another version was published since");
  });

  it("keeps the page's workspace on the way there", () => {
    expect(proposalHref("orchard", PROPOSAL, false)).toBe("?ws=orchard&view=flows&workspace=orchard&flow=f-1&proposal=p-1");
  });
});

describe("where they are listed", () => {
  const lanes = (rows: AttentionRow[], snoozed?: ReadonlyMap<string, number>) =>
    Object.entries(triageInbox(rows, snoozed)).flatMap(([lane, listed]) => listed.map(({ kind, subgroup, cta }) => [lane, kind, subgroup, cta]));
  const owned = (mine: boolean) => ({ ...staged(), triage: { owner: "sam", mine } });
  const page = (row: AttentionRow, view: "needs" | "waiting") => renderToStaticMarkup(
    <AttentionLists list={{ rows: [row], workspaces: ["orchard"], failed: [], now: base.since }} busy={null} handlers={{ act: () => {}, resolve: () => {}, dismiss: () => {}, clear: () => {}, restore: () => {}, snooze: () => {} }} allWorkspaces={false} view={view} />);

  it("needs you, under Approvals, unless the stage names somebody else", () => {
    expect(lanes([staged(), proposed()])).toEqual([["needs", "flow_proposal", "Approvals", "Review proposal"], ["needs", "stage_reached", "Approvals", "Decide"]]);
    expect(lanes([owned(true)])).toEqual([["needs", "stage_reached", "Approvals", "Decide"]]);
    expect(lanes([owned(false)])).toEqual([["waiting", "stage_reached", "Other owners", "View"]]);
    // Who it names is no lock: it opens on the same buttons there.
    expect(buttons(draw(owned(false), true))).toEqual([["Approve", "default"], ["Send back to Build…", "outline"]]);
  });

  it("can be put off when nothing waits behind it, and is never marked read or dismissed away", () => {
    expect(lanes([staged(), proposed()], new Map([staged(), proposed()].map(({ key }) => [key, Date.now() + 60_000])))).toEqual([["needs", "stage_reached", "Approvals", "Decide"], ["waiting", "flow_proposal", "Snoozed", "Review proposal"]]);
    for (const row of [staged(), proposed()]) {
      const html = page(row, "needs");
      expect(html).toContain(`data-attention-kind="${row.kind}"`);
      expect(html).not.toMatch(/data-attention-(?:clear|unread|dismiss)|data-inbox-acknowledge/);
      expect(html.includes("data-attention-snooze")).toBe(row.kind === "flow_proposal");
    }
  });
});

describe("the Inbox notification", () => {
  let read = 0;
  const list = (...rows: AttentionRow[]) => ({ rows, workspaces: ["orchard"], failed: [], now: new Date(Date.UTC(2026, 11, 10) + (read += 1000)).toISOString() });

  it("tells of each time a ticket comes to the stage once, and of a poll never", () => {
    const store = createNotifiedStore(() => null);
    const news = (...rows: AttentionRow[]) => store.plan(list(...triageInbox(rows).needs)).map(({ key }) => key);
    expect(news()).toEqual([]);
    expect(news(staged())).toEqual(["orchard/stage_reached/i-1@e-1"]);
    expect(news(staged())).toEqual([]);
    // Sent back and returned between two reads: no read ever saw it gone.
    expect(news(staged({}, "e-2"))).toEqual(["orchard/stage_reached/i-1@e-2"]);
    expect(news(staged({}, "e-2"), proposed())).toEqual(["orchard/flow_proposal/p-1"]);
    expect(news(staged({ atCap: true }, "e-2"), proposed())).toEqual([]);
    // A round allowed there, or a new priority, asks nothing new.
    expect(news({ ...staged({ stateVersion: 9, cap: 4 }, "e-2"), triage: { priority: "high" } }, proposed())).toEqual([]);
  });

  it("is not told to one person of what waits on another", () => {
    const store = createNotifiedStore(() => null);
    const news = (...rows: AttentionRow[]) => store.plan(list(...triageInbox(rows).needs)).length;
    expect(news()).toBe(0);
    expect(news({ ...staged(), triage: { owner: "pat", mine: false } })).toBe(0);
    expect(news({ ...staged(), triage: { owner: "sam", mine: true } })).toBe(1);
  });

  it("reads as every other does: the subject and the section, then the row's line", () => {
    expect(attentionNotice(staged(), false)).toEqual({ title: "APP-12 · At your stage", body: "Export the report", tag: "orchard/stage_reached/i-1@e-1" });
    expect(attentionNotice(proposed(), false)).toMatchObject({ title: "claude proposes v3 · Flow versions proposed", body: "Reproduce before fixing · 1 stage added" });
  });
});
