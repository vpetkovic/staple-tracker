import { describe, expect, it } from "vitest";
import type { IssueRow } from "@/lib/types";
import { formatAgo, STALE_CLAIM_SECONDS } from "@/lib/claim";
import { effective, entry } from "./fixtures";
import {
  addableOptions,
  coveredBy,
  expansionLines,
  initials,
  moveAnnouncement,
  nothingPickable,
  reasonWithoutRef,
  rollUp,
  rollUp as rollUpWords,
  countsOf,
  OVERLAP_POLICY_TEXT,
  rowState,
  streamCaption,
  whyNext,
} from "./queue-words";
import type { QueueRowCoordination } from "@/lib/types";

describe("the state column", () => {
  it("says Ready for a row an agent can take", () => {
    expect(rowState(effective({ identifier: "STA-1" }))).toEqual({ tone: "ready", words: "Ready" });
  });

  it("names the holder of a claim, with its initials, and says when it has gone quiet", () => {
    const fresh = rowState(effective({ identifier: "STA-2", eligibility: "claimed", detail: { heldBy: "dux-shell", idleSeconds: 120 } }));
    expect(fresh).toMatchObject({ tone: "active", words: "Working · dux-shell", holder: "dux-shell", initials: "DS" });
    expect(fresh.quiet).toBeUndefined();
    const quiet = rowState(effective({ identifier: "STA-2", eligibility: "claimed", detail: { heldBy: "fable", idleSeconds: 8 * 86400 + 5 } }));
    expect(quiet).toMatchObject({ words: "Working · fable · quiet 8d", quiet: "quiet 8d", initials: "F" });
  });

  it("calls a claim quiet when the Tasks list does, and words its age the same way", () => {
    const idle = (idleSeconds: number) => rowState(effective({ identifier: "STA-2", eligibility: "claimed", detail: { heldBy: "fable", idleSeconds } })).quiet;
    expect(idle(STALE_CLAIM_SECONDS - 1)).toBeUndefined();
    expect(idle(STALE_CLAIM_SECONDS)).toBe(`quiet ${formatAgo(STALE_CLAIM_SECONDS)}`);
    expect(idle(46 * 60)).toBe("quiet 46m");
  });

  it("prefers the live claim's holder and idle time over the detail", () => {
    const row = effective({
      identifier: "STA-3",
      eligibility: "claimed",
      detail: { heldBy: "old", idleSeconds: 0 },
      claim: { heldBy: "opus-a", checkoutAt: "", lastActivityAt: "", heldSeconds: 9000, idleSeconds: 7200, scope: "local", lease: null },
    });
    expect(rowState(row).words).toBe("Working · opus-a · quiet 2h");
  });

  it("names a row's blockers, or says a person is in the way when none is named", () => {
    const named = rowState(effective({ identifier: "STA-4", eligibility: "blocked", detail: { blockers: ["STA-467"], crossBlockers: [{ identifier: "FDS-9" }] } }));
    expect(named).toEqual({ tone: "waiting", words: "Waiting on STA-467, FDS-9", blockers: ["STA-467", "FDS-9"] });
    expect(rowState(effective({ identifier: "STA-5", eligibility: "blocked", detail: { blockers: [], crossBlockers: [] } }))).toEqual({
      tone: "person",
      words: "Blocked on a person",
    });
  });

  it("asks for approval on a gated row and says Done on a resolved one", () => {
    expect(rowState(effective({ identifier: "STA-6", eligibility: "gated" }))).toEqual({ tone: "person", words: "Needs your approval" });
    expect(rowState(effective({ identifier: "STA-7", eligibility: "resolved" }))).toEqual({ tone: "done", words: "Done" });
  });

  it("says In review for a row in review, and the store's own sentence for any other unavailable row", () => {
    expect(rowState(effective({ identifier: "STA-8", eligibility: "unavailable", status: "in_review" }))).toEqual({ tone: "person", words: "In review" });
    const other = effective({ identifier: "STA-9", eligibility: "unavailable", status: "in_progress", reason: "STA-9 is in_progress, which cannot be checked out." });
    expect(rowState(other)).toEqual({ tone: "waiting", words: "In progress, which cannot be checked out" });
  });

  it("says the store's sentence for another member's ticket, which names the member", () => {
    const row = effective({ identifier: "STA-10", eligibility: "assigned_to_other_member", reason: "STA-10 is assigned to marko, another member." });
    expect(rowState(row)).toEqual({ tone: "waiting", words: "STA-10 is assigned to marko, another member." });
    expect(rowState(effective({ identifier: "STA-11", eligibility: "assigned_to_other_member" })).words).toBe("Another member's");
  });

  it("drops the reference a store sentence opens with", () => {
    expect(reasonWithoutRef({ identifier: "EXE-1", status: "awaiting_approval", reason: "EXE-1 is awaiting_approval, which cannot be checked out." })).toBe(
      "Awaiting approval, which cannot be checked out",
    );
    expect(initials("design-lead-queue")).toBe("DL");
  });
});

describe("why the next pick is the one it is", () => {
  const next = effective({ identifier: "STA-566", position: 5 });

  it("is first in the order when nothing open is ahead of it", () => {
    expect(whyNext(next, [effective({ identifier: "STA-1", eligibility: "resolved" })], true).wide).toBe("First in the order");
    // Another workspace's member is shown above it and taken there: it is not ahead here.
    expect(whyNext(next, [effective({ identifier: "GLX-1", foreign: true, eligibility: "eligible" })], true).wide).toBe("First in the order");
  });

  it("gives its place and counts what is ahead, leaving finished rows out", () => {
    const ahead = [
      effective({ identifier: "STA-1", eligibility: "claimed" }),
      effective({ identifier: "STA-2", eligibility: "claimed" }),
      effective({ identifier: "STA-3", eligibility: "blocked" }),
      effective({ identifier: "STA-4", eligibility: "resolved" }),
    ];
    expect(whyNext(next, ahead, true)).toEqual({
      wide: "#5 in the order · ahead of it: 2 being worked on, 1 waiting",
      narrow: "#5 in the order · ahead: 2 being worked on, 1 waiting",
    });
  });

  it("says where a pick from after the plan comes from", () => {
    const after = effective({ identifier: "STA-90", unqueued: true });
    expect(whyNext(after, [], true).wide).toBe("The plan has nothing ready, so agents take this from the open work");
    expect(whyNext(after, [], false).wide).toBe("No plan, so agents take open work in list order");
  });

  it("counts what is waiting and being worked on when nothing can be picked", () => {
    const rows = [
      effective({ identifier: "A", eligibility: "blocked" }),
      effective({ identifier: "B", eligibility: "gated" }),
      effective({ identifier: "C", eligibility: "claimed" }),
      effective({ identifier: "D", eligibility: "resolved" }),
    ];
    expect(nothingPickable(rows)).toBe("2 waiting · 1 being worked on. Agents asking for work get none.");
  });
});

describe("a container's roll-up", () => {
  it("counts its tasks, then what is ready and being worked on", () => {
    const rows = [
      effective({ identifier: "A" }),
      effective({ identifier: "B" }),
      effective({ identifier: "C", eligibility: "claimed" }),
      effective({ identifier: "D", eligibility: "blocked" }),
    ];
    expect(rollUp(rows)).toBe("4 tasks · 2 ready · 1 being worked on");
    expect(rollUp(rows, true)).toBe("4 tasks · 2 ready · 1 working");
  });

  it("says what is waiting only when nothing is ready or being worked on", () => {
    const rows = [effective({ identifier: "A", eligibility: "blocked" }), effective({ identifier: "B", eligibility: "resolved" })];
    expect(rollUp(rows)).toBe("2 tasks · 1 waiting");
    expect(rollUp([effective({ identifier: "A" })])).toBe("1 task · 1 ready");
  });
});

describe("an entry the order already reached", () => {
  it("names where the order reached it and through which entry", () => {
    const view = {
      effective: [
        effective({ identifier: "EXE-96", position: 76, via: "EXE-234", epicPath: ["EXE-234"] }),
        effective({ identifier: "EXE-97", position: 77, via: null }),
      ],
    };
    expect(coveredBy(entry({ identifier: "EXE-96" }), view)).toEqual({ position: 76, via: "EXE-234", identifier: "EXE-96" });
    expect(coveredBy(entry({ identifier: "EXE-97" }), view)).toBeNull();
  });

  it("finds a container whose tasks came out of an earlier entry", () => {
    const view = { effective: [effective({ identifier: "STA-9", position: 3, via: "STA-1", epicPath: ["STA-1", "STA-5"] })] };
    expect(coveredBy(entry({ identifier: "STA-5", kind: "epic" }), view)).toEqual({ position: 3, via: "STA-1", identifier: "STA-9" });
  });
});

/** A line of an expansion as text: `[epic caption]`, `{stream caption}` or the task's reference. */
function lineText(line: ReturnType<typeof expansionLines>[number]): string {
  if (line.kind === "caption") return `[${line.identifier} ${line.title}]`;
  if (line.kind === "stream") return `{${streamCaption(line.name, line.workspace, line.foreign)}}`;
  return line.row.identifier;
}

describe("what a container expands to", () => {
  const known = new Map<string, IssueRow>([
    ["STA-10", { workspace: "staple", issue: { identifier: "STA-10", title: "First epic", kind: "epic" }, claim: null } as unknown as IssueRow],
  ]);

  it("captions each epic between the entry and its tasks once, in effective order", () => {
    const rows = [
      effective({ identifier: "STA-11", via: "STA-1", epicPath: ["STA-1", "STA-10"] }),
      effective({ identifier: "STA-12", via: "STA-1", epicPath: ["STA-1", "STA-10"] }),
      effective({ identifier: "STA-21", via: "STA-1", epicPath: ["STA-1", "STA-20"] }),
      effective({ identifier: "STA-13", via: "STA-1", epicPath: ["STA-1", "STA-10"] }),
      effective({ identifier: "STA-2", via: "STA-1", epicPath: ["STA-1"] }),
    ];
    const lines = expansionLines(rows, "STA-1", known).map(lineText);
    // A later row under an earlier epic repeats its caption rather than jumping the order.
    expect(lines).toEqual(["[STA-10 First epic]", "STA-11", "STA-12", "[STA-20 ]", "STA-21", "[STA-10 First epic]", "STA-13", "STA-2"]);
  });

  it("captions nothing above a queued task, whose chain sits above it", () => {
    const rows = [effective({ identifier: "STA-31", via: "STA-30", epicPath: ["STA-10"] })];
    expect(expansionLines(rows, "STA-30", known).map((line) => line.kind)).toEqual(["task"]);
  });

  it("captions an epic under a queued milestone", () => {
    const rows = [effective({ identifier: "STA-41", via: "STA-40", milestonePath: ["STA-40"], epicPath: ["STA-10"] })];
    expect(expansionLines(rows, "STA-40", known).map((line) => line.kind)).toEqual(["caption", "task"]);
  });
});

it("announces a move as a place in the plan", () => {
  expect(moveAnnouncement("STA-465", 0, 3)).toBe("STA-465 is now 1 of 3");
});

it("offers no finished work to add to the plan", () => {
  const options = [
    { value: "FDS-3", label: "FDS-3", status: "done" as const },
    { value: "FDS-16", label: "FDS-16", status: "backlog" as const },
    { value: "FDS-40", label: "FDS-40" },
  ];
  expect(addableOptions(options, (status) => status === "done").map((option) => option.value)).toEqual(["FDS-16", "FDS-40"]);
});

// ---------- Phase 3 coordination (DESIGN-SPEC §4.11, C8) ----------

const OVERLAP = {
  otherIdentifier: "EXE-532", otherWorkspace: "exercises-api", otherAgent: "opus-b", files: ["src/api/routes.ts", "src/api/auth.ts"],
  predicted: true, held: false, pairKey: "pair-1", otherRepositoryId: "repo-exe", otherIssueId: "id-EXE-532",
};
const SPECULATIVE = [{ producerIdentifier: "EXE-524", producerWorkspace: "exercises-api", sourceName: "Exercise API contract", revisionLabel: "r1", commitSha: null }];

function coordinated(over: Parameters<typeof effective>[0], coordination: QueueRowCoordination) {
  return rowState(effective({ ...over, detail: { ...(over.detail ?? {}), coordination } }));
}

describe("the state column with coordination facts", () => {
  it("leaves a row with no coordination exactly as it was", () => {
    expect(rowState(effective({ identifier: "STA-1", detail: {} }))).toEqual({ tone: "ready", words: "Ready" });
    expect(coordinated({ identifier: "STA-1" }, {})).toEqual({ tone: "ready", words: "Ready" });
    expect(coordinated({ identifier: "STA-1" }, { predictionSkipped: "no_declared_paths_or_branch" })).toEqual({ tone: "ready", words: "Ready" });
  });

  it("says a ready row is speculative, against its producer and revision, with the neutral cue", () => {
    const state = coordinated({ identifier: "EXE-530" }, { speculative: SPECULATIVE });
    expect(state).toMatchObject({ tone: "ready", cue: "speculative", words: "Ready · speculative, against EXE-524 r1" });
    expect(state.tail).toEqual([" · ", "speculative, against ", { ref: "EXE-524" }, " r1"]);
    const unpinned = coordinated({ identifier: "EXE-530" }, { speculative: [{ ...SPECULATIVE[0]!, revisionLabel: null }] });
    expect(unpinned.words).toBe("Ready · speculative, against EXE-524");
  });

  it("says a claimed row works speculatively, naming its holder", () => {
    const state = coordinated({ identifier: "EXE-530", eligibility: "claimed", detail: { heldBy: "opus-a", idleSeconds: 30 } }, { speculative: SPECULATIVE });
    expect(state).toMatchObject({ tone: "active", holder: "opus-a", cue: "speculative", words: "Working · opus-a · speculative, against EXE-524 r1" });
  });

  it("says a row held by an agreement waits on it, its producer a link", () => {
    const state = coordinated(
      { identifier: "EXE-531", eligibility: "blocked", detail: { blockers: [], crossBlockers: [] } },
      { waitsOnAgreement: [{ producerIdentifier: "EXE-524", workspace: "exercises-api", state: "draft", reason: "EXE-524's contract is a draft" }] },
    );
    expect(state.words).toBe("Waits on agreement · EXE-524");
    expect(state.parts).toEqual(["Waits on agreement · ", { ref: "EXE-524" }]);
    expect(state.tone).toBe("waiting");
  });

  it("keeps named blockers ahead of an agreement hold", () => {
    const state = coordinated(
      { identifier: "EXE-531", eligibility: "blocked", detail: { blockers: ["EXE-520"] } },
      { waitsOnAgreement: [{ producerIdentifier: "EXE-524", workspace: null, state: "draft", reason: "draft" }] },
    );
    expect(state.words).toBe("Waiting on EXE-520");
  });

  it("says a claimed row's agreement was revoked, the last two words in the warn tone", () => {
    const state = coordinated(
      { identifier: "EXE-533", eligibility: "claimed", detail: { heldBy: "opus-a", idleSeconds: 10 } },
      { agreementRevoked: [{ producerIdentifier: "EXE-524", sourceName: "Exercise API contract", state: "revoked", by: "VP", at: null, reason: null }] },
    );
    expect(state.words).toBe("Working · opus-a · agreement revoked");
    expect(state.tail).toEqual([" · ", { warn: "agreement revoked" }]);
    expect(state.cue).toBeUndefined();
  });

  it("says a ready row overlaps a live claim on how many files, with the amber cue", () => {
    const state = coordinated({ identifier: "EXE-534" }, { overlap: OVERLAP });
    expect(state).toMatchObject({ cue: "overlap", words: "Ready · overlaps EXE-532 on 2 files" });
    expect(coordinated({ identifier: "EXE-534" }, { overlap: { ...OVERLAP, files: ["a.ts"] } }).words).toBe("Ready · overlaps EXE-532 on 1 file");
    // Overlap is worth saying before speculative.
    expect(coordinated({ identifier: "EXE-534" }, { overlap: OVERLAP, speculative: SPECULATIVE }).words).toBe("Ready · overlaps EXE-532 on 2 files");
  });

  it("says a row the hold policy keeps back is held by the overlap", () => {
    const state = coordinated({ identifier: "EXE-534", eligibility: "blocked", reason: "Held · overlaps EXE-532" }, { overlap: { ...OVERLAP, held: true } });
    expect(state).toMatchObject({ tone: "waiting", cue: "overlap", words: "Held · overlaps EXE-532" });
    expect(state.parts).toEqual(["Held · overlaps ", { ref: "EXE-532" }]);
  });

  it("says a deferred row is held for the other ticket", () => {
    const state = coordinated(
      { identifier: "EXE-535", eligibility: "blocked", reason: "Held · deferred for EXE-522" },
      { deferred: { otherIdentifier: "EXE-522", otherWorkspace: "exercises-api", files: ["a.ts"], by: "VP", at: "2026-12-20T00:00:00Z", pairKey: "p" } },
    );
    expect(state).toMatchObject({ tone: "waiting", words: "Held · deferred for EXE-522" });
    expect(state.blockers).toBeUndefined();
  });

  it("says a claimed row overlaps another, naming its holder", () => {
    const state = coordinated({ identifier: "EXE-536", eligibility: "claimed", detail: { heldBy: "opus-a", idleSeconds: 10 } }, { overlap: { ...OVERLAP, predicted: false } });
    expect(state).toMatchObject({ cue: "overlap", holder: "opus-a", words: "Working · opus-a · overlaps EXE-532" });
  });

  it("says a row in review may be behind, with the revision it was built at and the hollow ring", () => {
    const state = coordinated(
      { identifier: "EXE-537", eligibility: "unavailable", status: "in_review" },
      { mayBeBehind: { sourceName: "Exercise API contract", fromLabel: "v1.20", draftLabel: "v1.21 draft" } },
    );
    expect(state).toMatchObject({ tone: "person", cue: "behind", words: "In review · may be behind, built at v1.20" });
  });

  it("never says conflict or checkpoint for any of it", () => {
    const words = [
      coordinated({ identifier: "A-1" }, { overlap: OVERLAP }).words,
      coordinated({ identifier: "A-1", eligibility: "blocked" }, { overlap: { ...OVERLAP, held: true } }).words,
      OVERLAP_POLICY_TEXT.warn.body,
      OVERLAP_POLICY_TEXT.hold.body,
    ].join(" ");
    expect(words).not.toMatch(/conflict|checkpoint/i);
  });
});

describe("the overlap policy's words", () => {
  it("names each policy and says what it does, in C8's words", () => {
    expect(OVERLAP_POLICY_TEXT.warn.name).toBe("Overlaps: warn");
    expect(OVERLAP_POLICY_TEXT.warn.body).toBe("Two claims on one file are allowed. Both agents are told and the Inbox gets a row.");
    expect(OVERLAP_POLICY_TEXT.hold.name).toBe("Overlaps: hold");
    expect(OVERLAP_POLICY_TEXT.hold.body).toBe(
      "A ticket that would change a file another live claim is changing is not handed out until that claim ends.",
    );
  });
});

describe("a milestone's streams and another workspace's members", () => {
  const rows = [
    effective({ identifier: "EXE-1", via: "EXE-100", milestonePath: ["EXE-100"], streamKey: "api", streamName: "API", workspace: "exercises-api" }),
    effective({ identifier: "EXE-2", via: "EXE-100", milestonePath: ["EXE-100"], streamKey: "web", streamName: "Web", workspace: "exercises-api" }),
    effective({ identifier: "EXE-3", via: "EXE-100", milestonePath: ["EXE-100"], streamKey: "api", streamName: "API", workspace: "exercises-api" }),
    effective({ identifier: "FDS-44", via: "EXE-100", milestonePath: ["EXE-100"], streamKey: "spec", streamName: "Spec", workspace: "fds", foreign: true, eligibility: "eligible" }),
  ];

  it("captions each stream once and groups its rows under it, another workspace's saying where its work is taken", () => {
    expect(expansionLines(rows, "EXE-100", new Map()).map(lineText)).toEqual([
      "{API}", "EXE-1", "EXE-3", "{Web}", "EXE-2", "{Spec · workspace fds · taken from the fds queue}", "FDS-44",
    ]);
  });

  it("names a workspace that is not on this computer", () => {
    expect(streamCaption("Spec", null, true)).toBe("Spec · workspace not on this computer");
  });

  it("never counts another workspace's member here", () => {
    expect(countsOf(rows)).toEqual({ done: 0, active: 0, ready: 3, waiting: 0 });
    expect(rollUpWords(rows)).toBe("3 tasks · 3 ready");
  });
});
