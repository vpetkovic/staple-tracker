/**
 * Phase 4 coordination where the work already is: every "See what changed" opens the
 * one source review, a relation narrows what it watches (Relate, Connections, the drawer), the
 * drawer says `Behind · follow-up EXE-563` and `Verified (r2) via EXE-563` and lets a person
 * withdraw an answer, a checkpoint to re-verify links to the change and takes a ticket from any
 * workspace as evidence, and a review ticket reads as a review in the Queue.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ConnectionGroups } from "@/components/relate/ConnectionGroups";
import { addPath, cleanPath, watchesHelp, WatchesChips, WatchesEditor } from "@/components/relate/WatchesEditor";
import { FollowUpHint } from "@/components/coordination/follow-up";
import { detail, issue } from "@/detail/detail-fixture";
import { CoordinationNotices } from "@/detail/CoordinationNotices";
import { Properties } from "@/detail/IssueDetailPanel";
import { CheckpointForm, ticketEvidence } from "@/detail/record/milestone/CheckpointPopover";
import { VerificationList, withdrawVerdict } from "@/detail/tabs/OverviewTab";
import type { Connections } from "@/lib/api";
import { SessionContext, type StapleSession } from "@/lib/session";
import type { AttentionRow, CoordinationNotice, IssueDetail, SourceUse } from "@/lib/types";
import { InboxRow } from "@/views/attention/InboxParts";
import type { AttentionHandlers } from "@/views/attention/use-attention";
import { fakeSession } from "@/views/fake-session";
import { criterion, goal, view } from "@/views/milestones/fixtures";
import { effective, entry, queue } from "@/views/queue/fixtures";
import { planRows, nextEligible, skippedBefore } from "@/views/queue/queue-model";
import { NO_FOLDS, sectionLayout } from "@/views/queue/queue-lines";
import { isReviewRow, rowState, whyNext } from "@/views/queue/queue-words";
import { SectionBody } from "@/views/queue/QueueSection";

const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const noop = () => {};
const LABS = { computer: { unifiedWorkflow: true }, workspaces: { exe: { coordination: true }, fds: { coordination: true } } };
const session = (over: Partial<StapleSession> = {}) =>
  fakeSession({ ws: "exe", mode: "hub", workspaces: [{ slug: "exe", prefix: "EXE" }, { slug: "fds", prefix: "FDS" }], labs: LABS, ...over } as Partial<StapleSession>);
const draw = (node: React.ReactNode, over: Partial<StapleSession> = {}) =>
  renderToStaticMarkup(<SessionContext.Provider value={session(over)}>{node}</SessionContext.Provider>);

const ticket = (patch: Partial<IssueDetail> = {}) =>
  detail({ workspace: "exe", issue: issue({ id: "id-418", identifier: "EXE-418", status: "done" }), ...patch });

function use(over: Partial<SourceUse> = {}): SourceUse {
  return {
    type: "contract", source: "FDS equipment vocabulary", ref: "FDS-41", workspace: "fds", kind: "paths",
    watches: ["schemas/equipment/**"], sourceTracks: ["schemas", "docs"], pin: "r1", verifiedAt: "r1", revision: "r2",
    state: "behind", pill: { state: "behind", text: "r1 → r2" },
    compatibility: { verdict: "Behind", detail: "at r1, source r2", tone: "warn", text: "Behind · at r1, source r2" },
    verification: { verdict: "Verified", detail: "r1", tone: "good", text: "Verified · r1" },
    hint: null, speculative: false, ...over,
  } as SourceUse;
}

const BEHIND: CoordinationNotice = {
  kind: "behind", tone: "warn", heading: "Behind its source",
  body: "FDS equipment vocabulary moved to r2 on Dec 8. This ticket was verified at r1 on Nov 30. Nothing was reopened.",
  note: "2 of 9 changed files match what it watches: schemas/equipment/**",
  actions: [{ verb: "verify", label: "Verify at r2" }, { verb: "follow_up", label: "File follow-up" }, { verb: "not_affected", label: "Not affected" }],
  link: { label: "See what changed", verb: "see_changes" },
  source: { key: "repo-fds/id-41", ref: "FDS-41", workspace: "fds", name: "FDS equipment vocabulary" },
  revision: { from: "r1", to: "r2" },
} as CoordinationNotice;

describe("See what changed, wherever a ticket is behind", () => {
  it("links the drawer's Behind card to the review of that source on this ticket", () => {
    const html = draw(<CoordinationNotices detail={ticket({ coordination: { notices: [BEHIND] } })} refresh={noop} />);
    expect(html).toContain('data-see-what-changed="FDS-41"');
    expect(words(html)).toContain("See what changed");
    expect(words(html)).toContain("2 of 9 changed files match what it watches: schemas/equipment/**");
  });

  it("ends an Inbox row's tickets with See what changed and the range", () => {
    const row: AttentionRow = {
      key: "exe/behind_source/repo/fds-41@r2", workspace: "exe", kind: "behind_source", label: "Behind its source",
      ref: "FDS-41", runId: null, conflictId: null, conflict: null, title: "FDS equipment vocabulary moved to r2",
      detail: "1 ticket is behind it. Nothing was reopened", since: "2026-12-08T00:00:00Z", ageSeconds: 7200,
      action: { verb: "assess", label: "Review", command: "staple source show FDS-41 --ws fds" }, dismissible: false,
      group: "behind:repo/fds-41@r2", children: [{
        workspace: "exe", issueId: "id-418", identifier: "EXE-418", title: "Conformance", status: "done", category: "done",
        fromRevision: "r1", toRevision: "r2", pillState: "behind", verifiedAt: "r1", isDone: true, claimedBy: null,
      }],
    } as AttentionRow;
    const handlers: AttentionHandlers = { act: noop, resolve: noop, dismiss: noop };
    const html = draw(<InboxRow row={row} allWorkspaces isNew={false} selected={false} busy={false} expanded active handlers={handlers} onExpand={noop} />);
    expect(html).toContain("data-attention-see-changes");
    expect(words(html)).toContain("See what changed · r1 → r2");
  });
});

describe("what a relation watches", () => {
  it("edits paths as chips, suggests what the source tracks, and says what empty means", () => {
    expect(cleanPath(" ./schemas/equipment/** ")).toBe("schemas/equipment/**");
    expect(addPath(["schemas"], "schemas")).toEqual(["schemas"]);
    expect(addPath(["schemas"], "/docs/")).toEqual(["schemas", "docs/"]);
    const html = renderToStaticMarkup(<WatchesEditor paths={["schemas/equipment/**"]} onChange={noop} suggestions={["schemas", "docs"]} ticket="EXE-534" />);
    expect(html).toContain('data-watch-chip="schemas/equipment/**"');
    expect(html).toContain('data-watch-suggestion="docs"');
    expect(words(html)).toContain(watchesHelp("EXE-534"));
    expect(watchesHelp("EXE-534")).toBe("Only changes under these paths ask EXE-534 to check again. Empty means the whole source.");
    expect(words(renderToStaticMarkup(<WatchesChips paths={[]} />))).toContain("the whole source");
  });

  it("shows what a Uses row watches in Connections, as the trigger of Narrow what it watches", () => {
    const links = {
      incoming: [{ type: "contract", relationId: "r1", workspace: "fds", issueId: "id-41", identifier: "FDS-41", title: "RFC", status: "done",
        source: "FDS equipment vocabulary", watches: "schemas, docs", agreement: "agreed" }],
      outgoing: [], checkpoints: [],
    } as unknown as Connections;
    const html = draw(<ConnectionGroups detail={ticket({ uses: [use()] })} links={links} />);
    expect(html).toContain('data-connection-watches="FDS-41"');
    expect(html).toContain('data-watches="schemas/equipment/**"');
  });

  it("lists what each source use watches in the drawer, with Narrow what it watches where coordination is on", () => {
    const html = draw(<Properties detail={ticket({ uses: [use({ narrowed: { matched: 2, total: 9, spared: false, watches: ["schemas/equipment/**"] } })] })} layout="grid" mode="workspace" refresh={noop} />);
    expect(html).toContain('data-narrow-use="FDS-41"');
    expect(words(html)).toContain("2 of 9 changed files match");
    expect(words(html)).toContain("Narrow what it watches");
    const off = draw(<Properties detail={ticket({ uses: [use()] })} layout="grid" mode="workspace" refresh={noop} />, { labs: { computer: {}, workspaces: {} } } as Partial<StapleSession>);
    expect(off).not.toContain("data-narrow-use");
  });
});

describe("a follow-up, and withdrawing an answer", () => {
  it("reads Behind · follow-up while the follow-up is open, then Verified via it", () => {
    const open = draw(<Properties detail={ticket({ uses: [use({ followUpRef: "EXE-563" })] })} layout="grid" mode="workspace" refresh={noop} />);
    expect(words(open)).toContain("Behind · follow-up EXE-563");
    expect(open).toContain('data-follow-up-ref="EXE-563"');
    const done = draw(<Properties detail={ticket({ uses: [use({ verifiedVia: "EXE-563", state: "current" })] })} layout="grid" mode="workspace" refresh={noop} />);
    expect(words(done)).toContain("Verified (r2) via EXE-563");
    expect(words(draw(<FollowUpHint verifiedVia="EXE-563" revision="r2" workspace="exe" />)).trim()).toBe("Verified (r2) via EXE-563");
  });

  it("offers a person Withdraw on an answer that stands, including follow-ups, and hides it once withdrawn", () => {
    const record = (over: object) => ({
      id: "v1", kind: "verify", source: "FDS equipment vocabulary", sourceRef: "FDS-41", revision: "r2", commit: "c2",
      at: "2026-12-08T10:58:00Z", actor: "claude", evidence: ["https://ci.example.org/runs/4812"], reason: null, followUpIssueId: null, withdrawn: false, ...over,
    });
    const verifications = [record({}), record({ id: "v2", kind: "not_affected", evidence: [], reason: "Enum names only" }),
      record({ id: "v3", withdrawn: true }), record({ id: "v4", kind: "follow_up", evidence: [] })] as IssueDetail["verifications"];
    const html = draw(<VerificationList detail={ticket({ verifications })} refresh={noop} />);
    expect(html).toContain('data-withdraw="v1"');
    expect(html).toContain('data-withdraw="v2"');
    expect(html).not.toContain('data-withdraw="v3"');
    expect(html).toContain('data-withdraw="v4"');
    expect(draw(<VerificationList detail={ticket({ verifications })} refresh={noop} />, { labs: { computer: {}, workspaces: {} } })).not.toContain("data-withdraw");
    expect(words(html)).toContain("Withdraw");
  });

  it("posts the verdict id and reason to the retraction registry as the person", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "staple:me" ? "Alex" : null });
    try {
      await withdrawVerdict(ticket(), { id: "v4", sourceRef: "FDS-41" }, "  Wrong scope  ");
      expect(fetch).toHaveBeenCalledTimes(1);
      const [path, init] = fetch.mock.calls[0]!;
      expect(path).toBe("/api/retract");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({
        ws: "exe", actor: "Alex", kind: "source_verdict",
        input: { source: "FDS-41", consumer: "EXE-418", workspace: "exe", supersedes: "v4", reason: "Wrong scope" },
      });
    } finally {
      vi.unstubAllGlobals();
      fetch.mockRestore();
    }
  });
});

describe("a checkpoint to re-verify", () => {
  const milestone = (marked: "met" | null, verdict: "met" | "unknown") => view({
    milestone: { id: "id-ms", identifier: "EXE-512", title: "FDS v1.21 rollout" } as never,
    goal: goal({ criteria: [criterion({ position: 1, criterionId: "c1", text: "The conformance suite is green at FDS v1.21", marked, verdict,
      markedBy: "vp", markedAt: "2026-11-30T10:00:00Z" })] }),
  });

  it("says the source moved, links to what changed, and asks to verify at the new revision", () => {
    const html = draw(<CheckpointForm view={milestone("met", "unknown")} workspace="exe" close={noop} line={{
      position: 1, text: "The conformance suite is green at FDS v1.21", status: "reverify", evidence: "Verified at r1. Source is at r2",
      from: "r1", to: "r2", source: { ref: "FDS-41", workspace: "fds" }, tickets: [{ ref: "EXE-418", workspace: "exe" }],
    }} />);
    const text = words(html);
    expect(text).toContain("To re-verify");
    expect(text).toContain("Source is at r2");
    expect(html).toContain('data-see-what-changed="FDS-41"');
    expect(text).toContain("Verify at r2");
    expect(text).toContain("Mark verified at r2");
  });

  it("keeps a met checkpoint's record with Reopen checkpoint", () => {
    const html = draw(<CheckpointForm view={milestone("met", "met")} workspace="exe" close={noop} line={{
      position: 1, text: "The conformance suite is green at FDS v1.21", status: "met", evidence: "Met · vp",
    }} />);
    expect(words(html)).toContain("Reopen checkpoint");
    expect(html).not.toContain("data-see-what-changed");
  });

  it("takes a ticket from any workspace as evidence", () => {
    expect(ticketEvidence("EXE-533")).toEqual({ workspace: null, ref: "EXE-533" });
    expect(ticketEvidence("exe:exe-533")).toEqual({ workspace: "exe", ref: "EXE-533" });
    expect(ticketEvidence("fds:FDS-41+2")).toEqual({ workspace: "fds", ref: "FDS-41+2" });
    expect(ticketEvidence("a note")).toBeNull();
  });
});

describe("a review ticket in the Queue", () => {
  const review = effective({ identifier: "EXE-561", title: "Check EXE-418 against FDS equipment vocabulary r2", originKind: "source_review", originId: "id-418/repo-fds/id-41" });

  it("reads Ready · a review, with the narrowing when the row carries it, and says why it is safe to take", () => {
    expect(isReviewRow(review)).toBe(true);
    expect(rowState(review).words).toBe("Ready · a review");
    expect(rowState({ ...review, detail: { narrowed: { matched: 2, total: 9 } } } as typeof review).words).toBe("Ready · a review, 2 of 9 changed files match");
    expect(rowState({ ...review, eligibility: "resolved" }).words).toBe("Done");
    expect(whyNext(review, [], true).wide).toBe("First in the order · a review");
    expect(rowState(effective({ identifier: "EXE-1" })).words).toBe("Ready");
  });

  it("wears scan-search beside its reference, on its plan entry and on the Next row", () => {
    const data = queue({ entries: [entry({ identifier: "EXE-561", title: review.title })], effective: [{ ...review, planPosition: 1 }] });
    const rows = planRows(data, [], "exe");
    const next = nextEligible(data.effective);
    const layout = sectionLayout({ workspace: "exe", view: data, rows, unqueued: [], next, known: new Map() }, NO_FOLDS);
    const html = renderToStaticMarkup(
      <SectionBody workspace="exe" layout={layout} folded={false} hasPlan busy={false} pending={null} failure={null}
        next={next ? { kind: "pick", row: next, why: whyNext(next, skippedBefore(data.effective, next), true) } : { kind: "empty" }}
        activeKey={layout.keys[0] ?? null} onOpen={noop} onShow={noop} onToggle={noop} onWhole={noop} onBand={noop} onBandWhole={noop}
        onAdd={noop} onRetry={noop} onDismiss={noop} menu={(_place, _identifier, trigger) => trigger} />,
    );
    expect(html).toMatch(/data-queue-entry="EXE-561"[\s\S]*data-queue-review=""/);
    expect(html).toContain("lucide-scan-search");
    expect(words(html)).toContain("a review");
  });
});
