/**
 * The source review as the web UI draws it (DESIGN-SPEC §4.10, §4.14, C10): its address, the
 * tickets that use the source and which can be answered together, the narrowed files, the three
 * answers single and several at once, a draft, a repository not on this computer, the states that
 * take the form's place (some follow-ups refused, someone answered first, the source moved), and
 * the phone's chooser and bottom sheet. Rendered to markup, as the other component tests are; the
 * clicks run in test/ui-phase4-coordination.test.ts.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext } from "@/lib/session";
import { readReviewUrl, reviewRef, withReviewRequest } from "@/lib/session-url";
import type { SourceChange, SourceChangeConsumer, SourceChangeFile } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { emptyDraft, OutcomePanel, ReviewAnswer, type AnswerDraft } from "./ReviewAnswer";
import { ReviewFiles } from "./ReviewFiles";
import {
  andList,
  answeredWords,
  canTickWith,
  consumerGroups,
  consumerKey,
  footSentence,
  headFacts,
  initialSelection,
  movedTo,
  nextReleaseOf,
  nothingInScope,
  outsideWords,
  rangeText,
  scopeWords,
  separateBaseWords,
  standingWords,
  toggleSelection,
} from "./review-model";
import { isReviewTask, parseReviewOrigin } from "./review-task";
import { ReviewTasksToggle, withoutReviewTasks } from "./ReviewTasksToggle";
import { ConsumerList, PhoneChooser, ReviewHead } from "./SourceReview";

const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const noop = () => {};
const draw = (node: React.ReactNode) =>
  renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ ws: "exe", mode: "hub", workspaces: [{ slug: "exe", prefix: "EXE" }, { slug: "fds", prefix: "FDS" }] })}>{node}</SessionContext.Provider>);

function consumer(identifier: string, over: Partial<SourceChangeConsumer> = {}): SourceChangeConsumer {
  return {
    workspace: "exe", repositoryId: "repo-exe", issueId: `id-${identifier}`, identifier, title: `Ticket ${identifier}`,
    status: "done", category: "done", watches: ["schemas/equipment/**"], baseCommit: "c1", baseLabel: "r1",
    sameBaseAsSelected: true, matchedCount: 2, totalCount: 9, spared: false, state: "behind", ...over,
  };
}

function file(path: string, over: Partial<SourceChangeFile> = {}): SourceChangeFile {
  return {
    path, oldPath: null, status: "modified", added: 18, removed: 4, binary: false, inScope: true, tooLarge: false,
    hunks: [{ header: "@@ -41,9 +41,23 @@", lines: [
      { oldNo: 41, newNo: 41, sign: " ", text: '"equipment": {' },
      { oldNo: 43, newNo: null, sign: "-", text: '"enum": ["barbell"]' },
      { oldNo: null, newNo: 43, sign: "+", text: '"enum": ["barbell", "cable"]' },
    ] }],
    ...over,
  };
}

const outside = Array.from({ length: 7 }, (_, i) => file(`docs/rfc/notes-${i}.md`, { inScope: false, hunks: null, added: 1, removed: 0, status: "added" }));

function change(over: Partial<SourceChange> = {}): SourceChange {
  return {
    source: {
      repositoryId: "repo-fds", issueId: "id-FDS-41", identifier: "FDS-41", workspace: "fds", name: "FDS equipment vocabulary",
      definition: { name: "FDS equipment vocabulary", kind: "paths", repository: "github.com/team/fds", paths: ["schemas", "docs"] },
    },
    repository: "github.com/team/fds", repo: "fds", branch: "main", draft: false, revoked: false,
    fromCommit: "c1", fromLabel: "r1", toCommit: "c2", toLabel: "r2",
    consumers: [
      consumer("EXE-431", { matchedCount: 1 }),
      consumer("EXE-418"),
      consumer("EXE-522", { state: "current", spared: true, matchedCount: 0, watches: ["schemas/exercise/"], category: "active", status: "in_progress" }),
    ],
    watches: ["schemas/equipment/**"], sparedCount: 1, totalFiles: 9, matchedCount: 2, watchesWholeSource: false, truncated: false,
    state: "ready", files: [file("schemas/equipment/equipment.schema.json"), file("schemas/equipment/aliases.json", { added: 12, removed: 1 }), ...outside],
    headCommit: "a4f8c1d0", headDate: "2026-12-08T10:00:00Z", commitCount: 1, prNumber: 58,
    ...over,
  } as SourceChange;
}

describe("the review's address", () => {
  it("names the source, the revision and the tickets, workspace-qualified, and keeps every other parameter", () => {
    expect(readReviewUrl("?ws=exe&view=tasks&review=fds:FDS-12&to=r2&for=exe:EXE-418")).toEqual({ source: "fds:FDS-12", to: "r2", for: ["exe:EXE-418"] });
    expect(readReviewUrl("?review=fds:FDS-12&for=exe:EXE-418,exe:EXE-431&for=exe:EXE-418")).toEqual({ source: "fds:FDS-12", for: ["exe:EXE-418", "exe:EXE-431"] });
    expect(readReviewUrl("?ws=exe&view=tasks")).toBeNull();
    const href = withReviewRequest("http://x/?ws=exe&view=queue&issue=EXE-1", { source: "fds:FDS-12", to: "r3", for: ["exe:EXE-418"] });
    const params = new URL(href).searchParams;
    expect(params.get("review")).toBe("fds:FDS-12");
    expect(params.get("to")).toBe("r3");
    expect(params.get("for")).toBe("exe:EXE-418");
    expect(params.get("issue")).toBe("EXE-1");
    expect(new URL(withReviewRequest(href, null)).search).toBe("?ws=exe&view=queue&issue=EXE-1");
    expect(reviewRef("FDS-12", "fds")).toBe("fds:FDS-12");
    expect(reviewRef("fds:FDS-12", "other")).toBe("fds:FDS-12");
  });
});

describe("the tickets that use it", () => {
  it("groups Behind before Current in reference order, and opens on the ticket asked for", () => {
    const groups = consumerGroups(change());
    expect(groups.map((group) => [group.label, group.consumers.map((c) => c.identifier)])).toEqual([
      ["Behind", ["EXE-418", "EXE-431"]],
      ["Current", ["EXE-522"]],
    ]);
    expect(initialSelection(change())).toEqual(["exe:EXE-418"]);
    expect(initialSelection(change(), ["exe:EXE-431"])).toEqual(["exe:EXE-431"]);
    expect(initialSelection(change(), ["EXE-431", "exe:EXE-418"])).toEqual(["exe:EXE-418", "exe:EXE-431"]);
  });

  it("ticks tickets together only at the same base, and says why another must be reviewed on its own", () => {
    const at0 = consumer("EXE-500", { baseCommit: "c0", baseLabel: "r0" });
    const all = [...change().consumers, at0];
    const chosen = [all[1]!];
    expect(canTickWith(all[0]!, chosen)).toBe(true);
    expect(canTickWith(at0, chosen)).toBe(false);
    expect(separateBaseWords(at0)).toBe("verified at r0, review it on its own");
    expect(toggleSelection(["exe:EXE-418"], all, "exe:EXE-431")).toEqual(["exe:EXE-418", "exe:EXE-431"]);
    // A ticket at another base starts a selection of its own.
    expect(toggleSelection(["exe:EXE-418"], all, "exe:EXE-500")).toEqual(["exe:EXE-500"]);
    // The last ticked ticket stays chosen.
    expect(toggleSelection(["exe:EXE-418"], all, "exe:EXE-418")).toEqual(["exe:EXE-418"]);
  });

  it("says each ticket's standing in place of the count once it is decided or spared", () => {
    expect(standingWords(consumer("EXE-418"), "r2")).toBe("2 of 9 changed files match");
    expect(standingWords(consumer("EXE-522", { spared: true, state: "current" }), "r2")).toBe("r2 changed nothing it watches");
    expect(standingWords(consumer("EXE-418", { state: "follow_up", decidedLabel: "Follow-up EXE-563" }), "r2")).toBe("Follow-up EXE-563");
    expect(standingWords(consumer("EXE-418", { state: "verified", decidedLabel: "Verified (r2) via EXE-563" }), "r2")).toBe("Verified (r2) via EXE-563");
    expect(footSentence(consumer("EXE-418"))).toBe("Done, verified at r1. It stays done.");
  });

  it("draws the left column with checkboxes on Behind, the spared line and the ticket at another base", () => {
    const at0 = consumer("EXE-500", { baseCommit: "c0", baseLabel: "r0" });
    const html = draw(<ConsumerList change={change({ consumers: [...change().consumers, at0] })} selected={["exe:EXE-418"]} choose={noop} />);
    const text = words(html);
    expect(text).toContain("Behind 3");
    expect(text).toContain("Current 1");
    expect(html).toContain('data-review-tick="EXE-418"');
    expect(html).not.toContain('data-review-tick="EXE-522"');
    expect(text).toContain("verified at r0, review it on its own");
    expect(text).toContain("r2 changed nothing it watches");
    expect(text).toContain("1 ticket was not asked. What it watches did not change.");
    expect(html).toMatch(/data-review-consumer="EXE-418"[^>]*data-selected=""/);
  });

  it("heads the review with the source, its range and its facts, and says when the agreement was revoked", () => {
    const html = draw(<ReviewHead change={change({ revoked: true })} request={{ source: "fds:FDS-41" }} desk close={noop} />);
    const text = words(html);
    expect(text).toContain("FDS equipment vocabulary");
    expect(text).toContain("r1 → r2");
    expect(text).toContain("fds · main · 1 commit · a4f8c1d · merged in #58");
    expect(html).toContain('data-review-source-ticket="FDS-41"');
    expect(text).toContain("Revoked");
    expect(rangeText(change({ toLabel: "r3" }))).toBe("r1 → r3");
  });
});

describe("the narrowed change", () => {
  const files = (over: Partial<SourceChange> = {}, showAll = false, chosen = [consumer("EXE-418")]) =>
    draw(<ReviewFiles change={change(over)} chosen={chosen} showAll={showAll} toggleAll={noop} loading={false} desk />);

  it("says how many changed files match what the ticket watches, and draws those with their gutters", () => {
    const html = files();
    expect(words(html)).toContain("2 of 9 changed files match what EXE-418 watches");
    expect(words(html)).toContain("Show all 9 files");
    expect(html).toContain('role="switch" aria-checked="false"');
    expect((html.match(/data-review-file=/g) ?? []).length).toBe(2);
    expect(html).toContain('data-sign="+"');
    expect(html).toContain('data-sign="-"');
    expect(words(html)).toContain("+18");
    expect(html).not.toContain("data-review-outside");
  });

  it("shows the files outside the scope under their own divider, folded, with Show all on", () => {
    const html = files({}, true);
    expect(words(html)).toContain(outsideWords(7, false));
    expect(outsideWords(7, false)).toBe("Outside what it watches · 7 files");
    expect(outsideWords(7, true)).toBe("Outside what they watch · 7 files");
    expect((html.match(/data-review-file=/g) ?? []).length).toBe(9);
    expect((html.match(/aria-expanded="false"/g) ?? []).length).toBe(7);
  });

  it("speaks of several tickets at once", () => {
    const chosen = [consumer("EXE-418"), consumer("EXE-431")];
    expect(scopeWords(change(), chosen)).toBe("2 of 9 changed files match what the 2 tickets watch");
    expect(scopeWords(change({ watchesWholeSource: true, watches: [] }), [consumer("EXE-418")])).toBe("EXE-418 watches the whole source. 9 changed files");
  });

  it("says when nothing changed in what it watches, and when the repository is not on this computer", () => {
    expect(nothingInScope(change({ matchedCount: 0 }), [consumer("EXE-418")])).toBe("Nothing changed in what EXE-418 watches. 9 files changed elsewhere.");
    expect(words(files({ matchedCount: 0, files: outside }))).toContain("Nothing changed in what EXE-418 watches.");
    const here = files({ state: "not_here", files: null } as Partial<SourceChange>);
    expect(words(here)).toContain("Not on this computer");
    expect(words(here)).toContain("The fds repository is not on this computer, so the change cannot be shown here. You can still record an answer.");
  });

  it("draws renames, binary files and a file too large with its link and command", () => {
    const html = draw(<ReviewFiles chosen={[consumer("EXE-418")]} showAll={false} toggleAll={noop} loading={false} desk change={change({ files: [
      file("schemas/equipment/new.json", { oldPath: "schemas/equipment/old.json", status: "renamed" }),
      file("schemas/equipment/icon.png", { binary: true, hunks: null }),
      file("schemas/equipment/huge.json", { tooLarge: true, hunks: null, tooLargeUrl: "https://github.com/team/fds/blob/c2/schemas/equipment/huge.json", tooLargeCommand: "git show c2:schemas/equipment/huge.json" }),
    ] })} />);
    const text = words(html);
    expect(text).toContain("schemas/equipment/old.json → schemas/equipment/new.json");
    expect(text).toContain("renamed");
    expect(text).toContain("A binary file. Its contents are not shown.");
    expect(text).toContain("Too large to show here.");
    expect(text).toContain("Open it in the repository");
    expect(text).toContain("git show c2:schemas/equipment/huge.json");
  });
});

describe("the answers", () => {
  const foot = (over: { change?: SourceChange; chosen?: SourceChangeConsumer[]; draft?: Partial<AnswerDraft>; desk?: boolean } = {}) => draw(
    <ReviewAnswer change={over.change ?? change()} chosen={over.chosen ?? [consumer("EXE-418")]} ws="exe" draft={{ ...emptyDraft(), ...over.draft }}
      setDraft={noop} desk={over.desk ?? true} onAnswered={noop} onMoved={noop} close={noop} />,
  );

  it("offers Verify at r2, File follow-up and Not affected beside the ticket and its sentence", () => {
    const text = words(foot());
    expect(text).toContain("EXE-418");
    expect(text).toContain("Done, verified at r1. It stays done.");
    for (const label of ["Verify at r2", "File follow-up", "Not affected"]) expect(text).toContain(label);
  });

  it("asks for evidence to verify, and a reason to say not affected", () => {
    const verify = foot({ draft: { open: "verify" } });
    expect(words(verify)).toContain("Records that EXE-418 holds at r2.");
    for (const mode of ["CI run", "Ticket", "Note"]) expect(words(verify)).toContain(mode);
    expect(verify).toMatch(/data-review-submit="verify"[^>]*disabled=""|disabled=""[^>]*data-review-submit="verify"/);
    expect(words(verify)).toContain("Record verification");
    const reason = foot({ draft: { open: "not_affected", reason: "Only the enum names are read" } });
    expect(words(reason)).toContain("Record");
    expect(reason).not.toMatch(/data-review-submit="not_affected"[^>]*disabled=""/);
  });

  it("previews each follow-up, found in its ticket, and says the done tickets stay done", () => {
    const html = foot({ chosen: [consumer("EXE-418"), consumer("EXE-431")], draft: { open: "follow_up" } });
    const text = words(html);
    expect(text).toContain("2 tickets selected");
    expect(text).toContain("Applies to EXE-418 and EXE-431");
    expect((html.match(/data-review-follow-up=/g) ?? []).length).toBe(2);
    expect(text).toContain("Task in exe");
    expect(text).toContain("Found in EXE-418");
    expect(text).toContain("Contract with FDS equipment vocabulary at r2");
    expect(text).toContain("EXE-418 and EXE-431 stay done. They are not reopened.");
    expect(text).toContain("Create 2 follow-ups");
    expect(words(foot({ draft: { open: "follow_up" } }))).toContain("EXE-418 stays done. It is not reopened.");
  });

  it("offers Not affected first when nothing it watches changed", () => {
    const html = foot({ change: change({ matchedCount: 0 }) });
    expect(html.indexOf('data-review-answer="not_affected"')).toBeLessThan(html.indexOf('data-review-answer="verify"'));
  });

  it("on a draft, offers only File follow-up until the release is tagged", () => {
    const draft = change({
      draft: true, toLabel: "v1.21 draft", fromLabel: "v1.20",
      source: { ...change().source, definition: { name: "FDS release", kind: "tags", repository: "github.com/team/fds", pattern: "v*", nextRelease: "v1.21" } },
      consumers: [consumer("FDS-33", { state: "may_be_behind", baseLabel: "v1.20", workspace: "fds" })],
    } as Partial<SourceChange>);
    expect(nextReleaseOf(draft)).toBe("v1.21");
    const html = foot({ change: draft, chosen: draft.consumers });
    expect(html).toContain('data-review-answer="follow_up"');
    expect(html).not.toContain('data-review-answer="verify"');
    expect(html).not.toContain('data-review-answer="not_affected"');
    expect(words(html)).toContain("Verify and Not affected open when v1.21 is tagged");
    expect(headFacts({ ...draft, commitCount: 14 })).toBe("fds · tags v* · 14 commits past v1.20 · not released");
  });

  it("says every ticket is decided once none asks for an answer", () => {
    const decided = change({ consumers: [
      consumer("EXE-418", { state: "verified", decidedLabel: "Verified at r2" }),
      consumer("EXE-431", { state: "follow_up", decidedLabel: "Follow-up EXE-563" }),
    ] });
    expect(words(foot({ change: decided, chosen: [decided.consumers[0]!] }))).toContain("Both tickets are decided for r2");
  });

  it("reports some follow-ups refused, with Try again, someone answering first, and a source that moved", () => {
    const partial = words(draw(<OutcomePanel change={change()} saving={false} cancel={noop} retry={noop} review={noop} outcome={{
      kind: "partial", created: ["EXE-563 created · found in EXE-418"],
      refused: [{ key: "exe:EXE-431", identifier: "EXE-431", message: "A task with this title is already open." }],
    }} />));
    expect(partial).toContain("EXE-563 created");
    expect(partial).toContain("EXE-431: refused. A task with this title is already open.");
    expect(partial).toContain("Try again");
    expect(partial).toContain("Trying again never makes a second follow-up.");
    expect(answeredWords({ kind: "verify", actor: "claude", at: "2026-12-08T10:58:00" }, "r2")).toBe("Verified at r2 by claude at 10:58");
    const moved = draw(<OutcomePanel change={change()} saving={false} cancel={noop} retry={noop} review={noop} outcome={{ kind: "moved", to: "r3", message: "" }} />);
    expect(words(moved)).toContain("FDS equipment vocabulary moved to r3 while you were reviewing");
    expect(words(moved)).toContain("Nothing was recorded. The change shown is from r1 to r2.");
    expect(moved).toContain('data-review-again="r3"');
    expect(movedTo({ message: "FDS equipment vocabulary moved to r3 while you were reviewing. Nothing was recorded." })).toBe("r3");
    expect(movedTo({ detail: { currentRevision: { label: "r4" } } })).toBe("r4");
    expect(andList(["EXE-1", "EXE-2", "EXE-3"])).toBe("EXE-1, EXE-2 and EXE-3");
  });
});

describe("on a phone", () => {
  it("chooses the ticket in a compact chooser and answers in a bottom sheet with the filled button at full width", () => {
    const all = consumerGroups(change()).flatMap((group) => group.consumers);
    const chooser = words(draw(<PhoneChooser consumers={all} chosen={all[0]!} choose={noop} toLabel="r2" />));
    expect(chooser).toContain("1 of 3");
    expect(chooser).toContain("EXE-418");
    const sheet = draw(<ReviewAnswer change={change()} chosen={[consumer("EXE-418")]} ws="exe" draft={{ ...emptyDraft(), open: "verify" }}
      setDraft={noop} desk={false} onAnswered={noop} onMoved={noop} close={noop} />);
    expect(sheet).toContain("data-review-bottom-bar");
    expect(sheet).toContain("data-review-sheet");
    expect(sheet).toMatch(/data-review-submit="verify"[^>]*class="[^"]*w-full|class="[^"]*w-full[^"]*"[^>]*data-review-submit="verify"/);
    expect(consumerKey(all[0]!)).toBe("exe:EXE-418");
  });
});

describe("review tickets", () => {
  it("reads the ticket a review checks and its source from its origin, and can be left out of Tasks", () => {
    expect(parseReviewOrigin("id-418/repo-fds/id-41")).toEqual({ consumerId: "id-418", sourceKey: "repo-fds/id-41" });
    expect(parseReviewOrigin("nonsense")).toBeNull();
    expect(isReviewTask({ originKind: "source_review" })).toBe(true);
    expect(isReviewTask({ originKind: "manual" })).toBe(false);
    const rows = [{ issue: { originKind: "source_review" } }, { issue: { originKind: "manual" } }] as never[];
    expect(withoutReviewTasks(rows, true)).toMatchObject({ hidden: 1 });
    expect(withoutReviewTasks(rows, false).rows).toHaveLength(2);
    expect(words(renderToStaticMarkup(<ReviewTasksToggle count={2} hide={false} onChange={noop} />))).toContain("2 review tasks · Hide review tasks");
    expect(words(renderToStaticMarkup(<ReviewTasksToggle count={1} hide onChange={noop} />))).toContain("1 review task hidden · Include review tasks");
    expect(renderToStaticMarkup(<ReviewTasksToggle count={0} hide={false} onChange={noop} />)).toBe("");
  });
});
