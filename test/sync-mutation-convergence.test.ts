/**
 * Every public store mutation, and every conflict resolution, leaves every synchronized
 * column identical on the device that made it, a device that read it in the ordered tail,
 * and a device that hydrated afterwards from the snapshot.
 *
 * One generic property instead of a test per path. Paths were fixed one at a time — a
 * derived move, a gate, a checkout — and each round found the next one that journaled
 * fewer columns than it wrote: a release's `status_version`, a partial approval's
 * `gate_released`, an assignment's `updated_at`, a resolution's `normalized_title`. The
 * journal now records every synchronized column a mutation changed (`journal.ts`), and
 * this is what holds it to that: the registry below names every public mutation of the
 * four stores, a new one fails the first test until it is listed, and each is run and
 * compared column for column over every synchronized table (`design/sync.md`, "What
 * synchronizes").
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../src/core/attachments.js";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { listConflicts, resolveConflict, type ResolutionChoice } from "../src/core/cloud/conflicts.js";
import { acquireClaim, releaseClaim } from "../src/core/cloud/lease.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { OlderBuildDevice } from "./fixtures/older-build.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const REPO = "5eed0000-0000-4000-8000-000000000180";
const ROOT = join(import.meta.dirname, "..");

let fleet: Fleet | null = null;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 3));

// ------------------------------------------------------------------ the registry

const SOURCES = {
  WorkspaceStore: "src/core/store.ts",
  MilestoneStore: "src/core/milestone-store.ts",
  QueueStore: "src/core/queue-store.ts",
  ProjectStore: "src/core/project-store.ts",
  PlanStore: "src/core/plan-store.ts",
  VoidStore: "src/core/void-store.ts",
  UnscaffoldStore: "src/core/unscaffold.ts",
  ActorRetractionStore: "src/core/actor-retraction.ts",
} as const;
type StoreName = keyof typeof SOURCES;

/** Every public method a store declares, read from its source: TypeScript's `private` is not visible at run time. */
function publicMethods(store: StoreName): string[] {
  const text = readFileSync(join(ROOT, SOURCES[store]), "utf8");
  const names = new Set<string>();
  for (const match of text.matchAll(/^ {2}(private |protected |static |readonly )*(async )?(get |set )?([a-zA-Z_][a-zA-Z0-9_]*)\s*(<[^>\n]*>)?\(/gm)) {
    if (match[1] || match[3]) continue;
    const name = match[4]!;
    if (["constructor", "if", "for", "while", "switch", "return"].includes(name)) continue;
    names.add(name);
  }
  return [...names].sort();
}

/** A 1x1 PNG, the payload of the base64 evidence document an agent used to write. */
const EVIDENCE_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** Public methods that write nothing: reads, and the scope helper every mutation runs in. */
const READS: Record<StoreName, readonly string[]> = {
  WorkspaceStore: [
    "externalLinks", "journaled", "getStatuses", "getKinds", "kindAppearance", "getKindsWithAppearance", "kindOrder", "defaultKind",
    "statusOrder", "openStatusOrder", "inboxPickupOrder", "checkoutExpectedStatuses", "categoryOf", "isResolvedStatus",
    "isActiveStatus", "primaryStatusFor", "assertConfiguredStatus", "assertConfiguredKind", "statusUsageCount", "statusUsageCounts",
    "kindUsageCount", "kindUsageCounts", "getSetting", "settingValue", "settingChanges", "settingValues", "unknownSettingKeys", "labFlagState", "labFlagStates", "assertLabFlag", "ignoredPlanFiles", "movedOff", "removedByRestore", "getIssue", "issuesById", "listGraphNodes", "presentationOrder", "presentationQuery", "resolvedSql",
    "readScope", "inScope", "stmt",
    "listEvents", "members", "otherMemberAssignees", "blockersOf", "dependentsOf", "unresolvedBlockersOf", "unresolvedBlockersFor", "openDependentsFor",
    "blockingChildrenOf", "gate", "gateFor", "gateDecision", "queuedByFor", "gateQueueOf", "gateReleasesOf", "queuedBy", "claimActivity",
    "claimActivityFor", "worklogSummaryFor", "timingFor", "timing", "detailTiming", "listComments", "latestComments", "commentCount", "listCommentsPage", "retractedOutput", "retractedCommentNotes", "listIssueEvents",
    "getDocument", "listDocuments", "listDocumentRevisions", "retractedDocuments", "instructions", "listIssues", "listIssuesPage", "openSibling", "inbox", "context", "tree",
    "edges", "milestones", "queue", "projects", "pages", "plan", "planningOn", "planningInitialized", "isPlanIssue", "isHorizon", "writeTarget", "liveTarget", "voids", "unscaffolds", "actorRetractions", "scaffoldUndone",
    // What a comment and a document say to being taken back, asked for a preview.
    "gateStanding", "takeBackRefusal",
    // The attempt ledger the mutators write through; its own writes are the store's methods below.
    "attempts",
    // The attempt read surfaces: pure reads, which write no stored orphan end either.
    "hookTarget", "attemptSummary", "listAttempts", "getAttempt", "attemptTransitions",
    // The orchestrator lane's read summary (`orchestration` on show/get_task).
    "orchestrationSummary",
    // The certified plan reads (`planSummary` on show/get_task, `staple compare`).
    "planSummary", "planSummariesFor", "comparePlans", "timingQuality", "calibration", "remainingForecasts", "forecast",
    // File metadata and bytes. Writes are attachFile and removeFile below.
    "listFiles", "readFile",
    // A base64 evidence document, checked. Its write is adoptDocumentFile below.
    "documentEvidence",
    // The autopilot run service. Its writes touch only `runs` and `run_tickets`, which are
    // machine-local and never journaled (`run-store.ts`); `test/run-store.test.ts` pins
    // that a run leaves no outbox row on a device that journals. `run continue`'s take
    // claims through `checkoutIssue`, and a stated failure releases through
    // `releaseIssue`: both are this store's own mutations, covered by their scenarios.
    "runs",
    // Whether some horizon's status inputs moved since this device last settled them (`rederivePlanHolds`).
    "owesPlanHolds",
    // This machine's hub links into the workspace (`hub-cross-blockers.ts`), read-only.
    "crossBlockers", "queueOrderCheck",
    // Read-only coordination guidance for `get_task` and `/api/agent-context`.
    "agentContextCoordination",
    // Overlap Defer/Proceed decisions write only `overlap_decisions`, machine-local like `runs`.
    "decideOverlap",
  ],
  // `criteriaCheck`: the goal check's criteria half, read by a goal run's stop rules.
  // `leafProgress`: the ticket leaves a horizon's accounting starts from.
  // `milestonesOf`: the task list's milestone axis, beside the horizon.
  MilestoneStore: ["queueSeam", "get", "list", "listedIds", "milestoneOf", "effectiveMilestone", "criteriaCheck", "leafProgress", "milestonesOf", "streamMembers", "holdingsOf"],
  // `scopeMembership`: which issues a scope holds, the same resolution a scoped `effectiveQueue` reads.
  QueueStore: ["revision", "entries", "effectiveQueue", "effectiveQueueWithPlanHead", "milestoneNext", "view", "scopeMembership", "scopeContains", "holdsWork", "resolveScopeWork", "pickupSteps", "scopeProgress", "placesOf"],
  ProjectStore: ["list", "get", "issueCounts"],
  // The plan layer's reads, and the lifecycle checks the tracker asks of it: derived on every call, nothing stored.
  PlanStore: ["assertEnabled", "today", "enabled", "view", "deliveryHorizons", "plainEpics", "voidedEpics", "plainEpicState", "startedFeatures", "allStartedFeatures", "ideaView", "detail", "stateOf", "assertEditable", "assertDocumentWrite", "assertQueueable", "sectionsOf", "scaffoldPreview", "horizonsOf", "horizonIds", "accountingOf", "heldByPlan", "holdOf", "holdsByHorizon", "planStepsOf", "pickupPlanSteps", "discoverFiles", "isPlainEpic", "epicHorizon", "epicScheduleRefusal", "horizonChoices", "holdingsOf"],
  // What a void would take, and why it may not.
  // `cutCrossLinks` writes only this machine's hub, after the workspace's own write.
  VoidStore: ["preview", "gather", "cutCrossLinks"],
  UnscaffoldStore: ["preview", "scope", "gather"],
  ActorRetractionStore: ["preview"],
};

/** A workspace root holding plan files, made once: the plan-file scenarios read it on device A. */
let filesRoot: string | null = null;
function planFilesRoot(): string {
  if (filesRoot !== null) return filesRoot;
  filesRoot = mkdtempSync(join(tmpdir(), "staple-mutation-files-"));
  for (const [path, body] of [["plans/found.md", "# Found\n"], ["plans/ignored.md", "# Ignored\n"], ["plans/other.md", "# Other\n"], ["plans/sso/sso.md", "# SSO\n"], ["plans/sso/assets/flow.jsx", "export {};\n"]] as const) {
    mkdirSync(dirname(join(filesRoot, path)), { recursive: true });
    writeFileSync(join(filesRoot, path), body);
  }
  return filesRoot;
}
afterAll(() => {
  if (filesRoot !== null) rmSync(filesRoot, { recursive: true, force: true });
});

interface World {
  readonly a: Machine;
  /** The tail device, which can write too — before it has heard of what A just wrote. */
  readonly b: Machine;
  readonly fleet: Fleet;
  /** Named rows the scenarios share, by id. */
  readonly ids: Record<string, string>;
}

interface Scenario {
  /** A store's public method, or a lease verb (`cloud/lease.ts`), which claims through the store. */
  readonly method: `${StoreName | "lease"}.${string}`;
  readonly name: string;
  /** Run on A, then synchronized with B before `run` — so `run` edits rows every device holds. */
  readonly prep?: (world: World) => void;
  readonly run: (world: World) => void | Promise<void>;
}

const issue = (w: World, title: string, extra: Record<string, unknown> = {}): string => {
  const created = w.a.store.createIssue({ title, ...extra } as never);
  w.ids[title] = created.id;
  return created.id;
};
const PERSON = { person: { via: "cli" } } as const;
const voidIt = (w: World, title: string): void => void w.a.store.voids().void(w.ids[title]!, { reason: "a mistake" }, "vp", PERSON);
const restoreIt = (w: World, title: string): void => void w.a.store.voids().restore(w.ids[title]!, "vp", PERSON);
const milestoneIdOf = (w: World, view: unknown): string =>
  w.a.store.getIssue((view as { milestone: { identifier: string } }).milestone.identifier).id;

const SCENARIOS: readonly Scenario[] = [
  // ---- vocabulary
  { method: "WorkspaceStore.addStatus", name: "add a status after another", run: (w) => void w.a.store.addStatus({ id: "qa", category: "review", label: "QA", after: "in_progress" }, "alice") },
  { method: "WorkspaceStore.renameStatus", name: "rename a status", run: (w) => void w.a.store.renameStatus("qa", "Quality", "alice") },
  { method: "WorkspaceStore.recategorizeStatus", name: "recategorize a status", run: (w) => void w.a.store.recategorizeStatus("qa", "active", "alice") },
  {
    method: "WorkspaceStore.reorderStatuses",
    name: "reorder the statuses",
    run: (w) => {
      const order = w.a.store.getStatuses().map((status) => status.id);
      w.a.store.reorderStatuses([...order.slice(1), order[0]!], "alice");
    },
  },
  {
    method: "WorkspaceStore.removeStatus",
    name: "remove a status an issue holds",
    prep: (w) => void w.a.store.updateIssue(issue(w, "In QA", { assignee: "alice" }), { status: "qa" }, "alice"),
    run: (w) => void w.a.store.removeStatus("qa", { migrateTo: "todo" }, "alice"),
  },
  { method: "WorkspaceStore.addKind", name: "add a kind", run: (w) => void w.a.store.addKind({ id: "research", label: "Research" }, "alice") },
  { method: "WorkspaceStore.renameKind", name: "rename a kind", run: (w) => void w.a.store.renameKind("research", "Study", "alice") },
  {
    method: "WorkspaceStore.reorderKinds",
    name: "reorder the kinds",
    run: (w) => {
      const order = w.a.store.getKinds().map((kind) => kind.id);
      w.a.store.reorderKinds([...order].reverse(), "alice");
    },
  },
  {
    method: "WorkspaceStore.removeKind",
    name: "remove a kind an issue holds",
    prep: (w) => void issue(w, "A study", { kind: "research" }),
    run: (w) => void w.a.store.removeKind("research", { migrateTo: "task" }, "alice"),
  },
  // A built-in removed and added back is not a built-in on any device — a fresh one holds
  // the built-in from its migrations, and learns it from the create.
  { method: "WorkspaceStore.removeStatus", name: "remove a built-in status", run: (w) => void w.a.store.removeStatus("in_review", { migrateTo: "todo" }, "alice") },
  { method: "WorkspaceStore.addStatus", name: "add a removed built-in status back", run: (w) => void w.a.store.addStatus({ id: "in_review", category: "review", label: "In review" }, "alice") },
  { method: "WorkspaceStore.removeKind", name: "remove a built-in kind", run: (w) => void w.a.store.removeKind("spike", { migrateTo: "task" }, "alice") },
  { method: "WorkspaceStore.addKind", name: "add a removed built-in kind back", run: (w) => void w.a.store.addKind({ id: "spike", label: "Spike" }, "alice") },
  {
    method: "WorkspaceStore.applyStatusOps",
    name: "a status batch",
    run: (w) =>
      void w.a.store.applyStatusOps(
        [
          { op: "add", id: "triage", category: "unstarted", label: "Triage" },
          { op: "rename", id: "triage", label: "Triaging" },
        ],
        "alice",
      ),
  },
  {
    method: "WorkspaceStore.applyKindOps",
    name: "a kind batch",
    run: (w) => void w.a.store.applyKindOps([{ op: "add", id: "discovery" }, { op: "rename", id: "discovery", label: "Discovery!" }], "alice"),
  },
  { method: "WorkspaceStore.setSetting", name: "set a setting", run: (w) => void w.a.store.setSetting("queue.policy", "strict", "alice") },
  { method: "WorkspaceStore.resetSetting", name: "reset a setting", run: (w) => void w.a.store.resetSetting("queue.policy", "alice") },
  {
    method: "WorkspaceStore.applySettingOps",
    name: "a settings batch",
    run: (w) => void w.a.store.applySettingOps([{ op: "set", key: "queue.policy", value: "advisory" }], "alice"),
  },

  // ---- issues
  {
    method: "WorkspaceStore.createIssue",
    name: "create an issue with every field",
    prep: (w) => void w.a.store.projects().create({ name: "Web" }, "alice"),
    run: (w) =>
      void issue(w, "Everything", {
        description: "All of it",
        priority: "high",
        assignee: "bob",
        createdBy: "alice",
        labels: ["x", "y"],
        acceptanceCriteria: ["one", "two"],
        estimatedSeconds: 3600,
        originKind: "github",
        originId: "gh-1",
        idempotencyKey: "create-everything",
        project: "web",
        status: "blocked",
        unblockOwner: "carol",
        unblockAction: "review",
        blockedBy: [issue(w, "Its blocker")],
      }),
  },
  {
    method: "WorkspaceStore.createIssueResult",
    name: "create by retry key, then replay it",
    run: (w) => {
      w.ids["Retried"] = w.a.store.createIssueResult({ title: "Retried", idempotencyKey: "retry-1" }).issue.id;
      w.a.store.createIssueResult({ title: "Retried", idempotencyKey: "retry-1" });
    },
  },
  { method: "WorkspaceStore.createChild", name: "create a child", prep: (w) => void issue(w, "The epic", { kind: "epic" }), run: (w) => void (w.ids["The child"] = w.a.store.createChild(w.ids["The epic"]!, { title: "The child", assignee: "alice" }).id) },
  {
    method: "WorkspaceStore.relation",
    name: "a typed dependency alongside a hard blocker",
    prep: (w) => void w.a.store.setSetting("labs.coordination", true, "alice", { via: "settings" }),
    run: (w) => void w.a.store.relation("set", { producer: w.ids["The child"]!, consumer: w.ids["Everything"]!, type: "contract" }, "alice"),
  },
  { method: "WorkspaceStore.setBlockedBy", name: "set blockers", run: (w) => void w.a.store.setBlockedBy(w.ids["Everything"]!, [w.ids["Retried"]!], "alice") },
  { method: "WorkspaceStore.setEstimate", name: "re-estimate without restating the status", run: (w) => void w.a.store.setEstimate(w.ids["The child"]!, 5400, "alice") },
  { method: "WorkspaceStore.setEstimate", name: "clear the estimate", run: (w) => void w.a.store.setEstimate(w.ids["The child"]!, null, "alice") },
  {
    method: "WorkspaceStore.updateIssueResult",
    name: "edit the criteria in place",
    prep: (w) => void issue(w, "Rescoped", { acceptanceCriteria: ["one", "two"] }),
    run: (w) => void w.a.store.updateIssueResult(w.ids["Rescoped"]!, { removeCriteria: [1], addCriteria: ["three"] }, "alice"),
  },
  {
    method: "WorkspaceStore.updateIssueResult",
    name: "move a subtree under a deeper parent",
    prep: (w) => {
      const from = issue(w, "Move from", { kind: "epic" });
      const program = issue(w, "Move program", { kind: "epic" });
      issue(w, "Move to", { kind: "epic", parent: program });
      const mover = issue(w, "Mover", { parent: from, blockParentUntilDone: true });
      issue(w, "Mover child", { parent: mover });
    },
    run: (w) => void w.a.store.updateIssueResult(w.ids["Mover"]!, { parent: w.ids["Move to"]! }, "alice"),
  },
  { method: "WorkspaceStore.updateIssue", name: "retitle", run: (w) => void w.a.store.updateIssue(w.ids["Everything"]!, { title: "Everything, renamed" }, "alice") },
  { method: "WorkspaceStore.updateIssue", name: "start work", run: (w) => void w.a.store.updateIssue(w.ids["The child"]!, { status: "in_progress" }, "alice") },
  { method: "WorkspaceStore.updateIssue", name: "finish work, moving the epic", run: (w) => void w.a.store.updateIssue(w.ids["The child"]!, { status: "done" }, "alice") },
  { method: "WorkspaceStore.updateIssue", name: "reopen", run: (w) => void w.a.store.updateIssue(w.ids["The child"]!, { status: "todo" }, "alice") },
  {
    method: "WorkspaceStore.updateIssue",
    name: "edit every other field, with a comment",
    run: (w) =>
      void w.a.store.updateIssue(
        w.ids["Everything"]!,
        {
          description: "Changed",
          priority: "low",
          assignee: null,
          labels: ["z"],
          acceptanceCriteria: ["three"],
          estimatedSeconds: 7200,
          kind: "bug",
          unblockOwner: "dave",
          unblockAction: "sign it off",
          comment: "Edited it all",
        },
        "alice",
      ),
  },
  {
    method: "WorkspaceStore.gateIssue",
    name: "gate an epic",
    prep: (w) => {
      const epic = issue(w, "Gated epic", { kind: "epic" });
      w.ids["Gated child one"] = w.a.store.createChild(epic, { title: "Gated child one" }).id;
      w.ids["Gated child two"] = w.a.store.createChild(epic, { title: "Gated child two" }).id;
    },
    run: (w) => void w.a.store.gateIssue(w.ids["Gated epic"]!, { owner: "VP", comment: "Hold" }, "alice"),
  },
  { method: "WorkspaceStore.approveGate", name: "approve one child of a gate", run: (w) => void w.a.store.approveGate(w.ids["Gated epic"]!, { children: [w.ids["Gated child one"]!] }, "VP") },
  { method: "WorkspaceStore.recallGate", name: "recall one child of a gate", run: (w) => void w.a.store.recallGate(w.ids["Gated epic"]!, [w.ids["Gated child one"]!], "VP") },
  { method: "WorkspaceStore.approveGate", name: "approve a gate", run: (w) => void w.a.store.approveGate(w.ids["Gated epic"]!, {}, "VP") },
  {
    method: "WorkspaceStore.requestChanges",
    name: "send a gate back",
    prep: (w) => { w.ids["Sent back child"] = w.a.store.createChild(issue(w, "Sent back", { kind: "epic" }), { title: "Sent back child" }).id; w.a.store.gateIssue(w.ids["Sent back"]!, { owner: "VP" }, "alice"); },
    run: (w) => void w.a.store.requestChanges(w.ids["Sent back"]!, { comment: "Not yet" }, "VP"),
  },
  { method: "WorkspaceStore.checkoutIssue", name: "check out", prep: (w) => void issue(w, "Claimed"), run: (w) => void w.a.store.checkoutIssue(w.ids["Claimed"]!, "agent-a") },
  { method: "WorkspaceStore.releaseIssue", name: "release", run: (w) => void w.a.store.releaseIssue(w.ids["Claimed"]!, "agent-a") },
  {
    method: "WorkspaceStore.releaseIssue",
    name: "release an idle claim",
    prep: (w) => void w.a.store.checkoutIssue(issue(w, "Idle claim"), "agent-a"),
    run: (w) => void w.a.store.releaseIssue(w.ids["Idle claim"]!, "agent-b", { ifIdleSeconds: 0 }),
  },
  // ---- execution attempts (protocol 3): each is a side effect above, or reported here
  {
    method: "WorkspaceStore.checkoutIssue",
    name: "check out with a harness session, then take it over",
    prep: (w) =>
      void w.a.store.checkoutIssue(issue(w, "Attempted"), "agent-a", undefined, {
        attempt: { harness: "claude_code", harnessSession: "session-1", model: "claude-test", account: "personal-max" },
      }),
    run: (w) => void w.a.store.checkoutIssue(w.ids["Attempted"]!, "agent-b", undefined, { stealIfIdleSeconds: 0 }),
  },
  {
    method: "WorkspaceStore.attachHookSession",
    name: "attach a verified session to the worker that took over",
    run: (w) => {
      const target = w.a.store.hookTarget(w.ids["Attempted"]!, "agent-b");
      w.a.store.attachHookSession(target, { harness: "codex", sessionRef: "a001b002c003d004" });
    },
  },
  { method: "WorkspaceStore.recordAttemptEvent", name: "pause an attempt", run: (w) => void w.a.store.recordAttemptEvent(w.ids["Attempted"]!, "pause", "agent-b", { reason: "checkpoint_before_reset" }) },
  { method: "WorkspaceStore.recordAttemptEvent", name: "resume an attempt", run: (w) => void w.a.store.recordAttemptEvent(w.ids["Attempted"]!, "resume", "agent-b") },
  { method: "WorkspaceStore.recordAttemptEvent", name: "record an attempt milestone", run: (w) => void w.a.store.recordAttemptEvent(w.ids["Attempted"]!, "milestone", "agent-b", { label: "tests green" }) },
  // Machine-local: it changes no synchronized column, so every device still reads the same state.
  { method: "WorkspaceStore.recordAttemptEvent", name: "record an attempt heartbeat", run: (w) => void w.a.store.recordAttemptEvent(w.ids["Attempted"]!, "heartbeat", "agent-b") },
  { method: "WorkspaceStore.recordAttemptEvent", name: "report an interruption", run: (w) => void w.a.store.recordAttemptEvent(w.ids["Attempted"]!, "interrupt", "agent-b", { reason: "provider_limit" }) },
  {
    method: "WorkspaceStore.openOrchestratorAttempt",
    name: "open an orchestrator attempt",
    run: (w) => void w.a.store.openOrchestratorAttempt(w.ids["Everything"]!, "coordinator", "orchestrator"),
  },
  {
    method: "WorkspaceStore.endOrchestratorAttempt",
    name: "end an orchestrator attempt",
    prep: (w) => void w.a.store.openOrchestratorAttempt(w.ids["Everything"]!, "coordinator", "orchestrator"),
    run: (w) => void w.a.store.endOrchestratorAttempt(w.ids["Everything"]!, "coordinator", "orchestrator"),
  },
  {
    method: "WorkspaceStore.updateIssue",
    name: "re-claim after an interruption, then fail it",
    prep: (w) => void w.a.store.checkoutIssue(w.ids["Attempted"]!, "agent-b"),
    run: (w) => void w.a.store.updateIssue(w.ids["Attempted"]!, { status: "todo" }, "agent-b", { outcome: "failed", reason: "cannot reproduce" }),
  },
  {
    method: "WorkspaceStore.reconstructAttemptHistory",
    name: "reconstruct attempts from the event log",
    prep: (w) => {
      // History from before capture, as an older build left it: the events of a checkout, a
      // steal and a release, and no attempt rows behind them.
      const id = issue(w, "Before capture");
      const event = w.a.db.prepare("INSERT INTO events (kind, issue_id, actor, payload, dedup_key, created_at) VALUES (?, ?, ?, ?, ?, ?)");
      event.run("checkout", id, "agent-old", "{}", "old-1", "2026-01-01T00:00:00.000Z");
      event.run("claim_stolen", id, "agent-new", JSON.stringify({ previousHolder: "agent-old", previousLastActivityAt: "2026-01-01T01:00:00.000Z" }), "old-2", "2026-01-01T05:00:00.000Z");
      event.run("release", id, "agent-new", "{}", "old-3", "2026-01-01T06:00:00.000Z");
    },
    run: (w) => void w.a.store.reconstructAttemptHistory(),
  },
  {
    // The hub fan-out's note on a waiting ticket: an event and nothing synchronized.
    method: "WorkspaceStore.recordCrossBlockersResolved",
    name: "record a cross-repository blocker resolved",
    run: (w) => void w.a.store.recordCrossBlockersResolved(w.ids["Everything"]!, [{ identifier: "APP-1", workspace: "app" }], "cross_blockers_resolved:test"),
  },
  { method: "WorkspaceStore.addComment", name: "comment", run: (w) => void w.a.store.addComment(w.ids["Everything"]!, "A comment", "alice") },
  {
    method: "WorkspaceStore.addCommentResult",
    name: "comment by retry key, twice",
    run: (w) => {
      w.a.store.addCommentResult(w.ids["Everything"]!, "Once", "alice", "user", { idempotencyKey: "comment-1" } as never);
      w.a.store.addCommentResult(w.ids["Everything"]!, "Once", "alice", "user", { idempotencyKey: "comment-1" } as never);
    },
  },
  {
    method: "WorkspaceStore.retractComment",
    name: "retract a comment",
    run: (w) => {
      w.a.store.setSetting("labs.retraction", true, "alice", { via: "test" });
      const comment = w.a.store.addComment(w.ids["Everything"]!, "A mistaken comment", "alice");
      w.a.store.retractComment(comment.id, { reason: "mistaken", person: { via: "test" } }, "alice");
    },
  },
  {
    method: "WorkspaceStore.restoreComment",
    name: "restore a retracted comment",
    run: (w) => {
      const [retracted] = w.a.store.retractedOutput(w.ids["Everything"]!).comments;
      w.a.store.restoreComment(retracted!.id, { person: { via: "test" } }, "alice");
    },
  },
  { method: "WorkspaceStore.putDocument", name: "write a document", run: (w) => void w.a.store.putDocument(w.ids["Everything"]!, "spec", "v1", { author: "alice", title: "Spec" }) },
  { method: "WorkspaceStore.putDocument", name: "revise a document", run: (w) => void w.a.store.putDocument(w.ids["Everything"]!, "spec", "v2", { author: "bob", changeSummary: "second" }) },
  {
    method: "WorkspaceStore.putDocument",
    name: "write the same revision on two devices at once",
    run: (w) => {
      w.b.use();
      w.b.store.putDocument(w.ids["Everything"]!, "concurrent", "B's text", { author: "bob" });
      w.a.use();
      w.a.store.putDocument(w.ids["Everything"]!, "concurrent", "A's text", { author: "alice" });
    },
  },
  { method: "WorkspaceStore.restoreDocumentRevision", name: "restore a revision", run: (w) => void w.a.store.restoreDocumentRevision(w.ids["Everything"]!, "spec", 1, "carol") },
  {
    method: "WorkspaceStore.revertDocument",
    name: "revert a document, instruction flag and all",
    prep: (w) => {
      w.a.store.setSetting("labs.retraction", true, "alice", { via: "settings" });
      w.a.store.putDocument(w.ids["Everything"]!, "house-rules", "agreed", { author: "alice", instructions: true });
      w.a.store.putDocument(w.ids["Everything"]!, "house-rules", "not agreed", { author: "bob", instructions: false });
    },
    run: (w) => void w.a.store.revertDocument(w.ids["Everything"]!, "house-rules", 1, { reason: "not agreed", person: { via: "test" } }, "alice"),
  },
  { method: "WorkspaceStore.retractDocument", name: "retract a document", run: (w) => void w.a.store.retractDocument(w.ids["Everything"]!, "house-rules", { reason: "wrong ticket", person: { via: "test" } }, "alice") },
  { method: "WorkspaceStore.restoreDocument", name: "restore a retracted document", run: (w) => void w.a.store.restoreDocument(w.ids["Everything"]!, "house-rules", { person: { via: "test" } }, "alice") },

  // ---- the plan layer: every write is issue fields, documents or a new issue
  { method: "PlanStore.migrateLegacyLater", name: "upgrade the undated Later bucket without losing hand membership", run: (w) => {
    const plan = w.a.store.plan();
    const later = plan.createHorizon({ name: "Later" }, "alice", { person: { via: "test" } });
    plan.capture({ title: "Unscheduled research", maturity: "exploring", horizon: later.id }, "alice", { person: { via: "test" } });
    w.a.store.milestones().addMember(later.id, issue(w, "Retained hand placement"), {}, "alice");
    plan.migrateLegacyLater();
  } },
  {
    method: "PlanStore.numberIdeas",
    name: "number what an earlier build left: a draft idea and a promoted record with no kept number",
    prep: (w) => {
      const plan = w.a.store.plan();
      w.ids["Legacy idea"] = plan.capture({ title: "Legacy idea" }, "alice", { person: { via: "test" } }).id;
      w.ids["Legacy promoted"] = plan.capture({ title: "Legacy promoted", maturity: "shaped", plan: READY_PLAN }, "alice", { person: { via: "test" } }).id;
      plan.promote(w.ids["Legacy promoted"], "alice", { person: { via: "test" } });
    },
    run: (w) => {
      const id = w.ids["Legacy idea"]!;
      w.a.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run(`~${id.replace(/-/g, "")}`, id);
      w.a.db.prepare("UPDATE issues SET plan_idea_number = NULL WHERE id = ?").run(w.ids["Legacy promoted"]!);
      w.a.store.plan().numberIdeas();
    },
  },
  {
    method: "PlanStore.noteDocumentWrite",
    name: "explore a raw idea from a raw write of one of its plan sections",
    prep: (w) => {
      w.ids["Raw to explore"] = w.a.store.plan().capture({ title: "Raw to explore" }, "alice").id;
    },
    run: (w) => void w.a.store.putDocument(w.ids["Raw to explore"]!, "risks", "Lost devices.", { author: "alice" }),
  },
  {
    method: "PlanStore.upgradeRecords",
    name: "run the open-time upgrades: the old Later bucket and the idea numbers",
    prep: (w) => {
      w.ids["Upgraded idea"] = w.a.store.plan().capture({ title: "Upgraded idea" }, "alice", { person: { via: "test" } }).id;
    },
    run: (w) => {
      const id = w.ids["Upgraded idea"]!;
      w.a.db.prepare("UPDATE issues SET identifier = 'TST-77' WHERE id = ?").run(id);
      w.a.store.plan().upgradeRecords();
    },
  },
  {
    method: "PlanStore.capture",
    name: "capture a scheduled, dated idea",
    run: (w) => {
      const plan = w.a.store.plan();
      const now = plan.view().horizons[0]!.id;
      w.ids["Idea"] = plan.capture({ title: "Idea", maturity: "shaped", plan: READY_PLAN, horizon: now, plannedStart: "2026-10-01", plannedTarget: "2026-12-01", brief: "why" }, "alice", { person: { via: "test" } }).id;
      w.ids["Child idea"] = plan.capture({ title: "Child idea", parent: w.ids["Idea"], maturity: "exploring" }, "alice", { person: { via: "test" } }).id;
    },
  },
  {
    method: "PlanStore.update",
    name: "re-plan, re-file and re-order an idea",
    run: (w) =>
      void w.a.store.plan().update(w.ids["Child idea"]!, { maturity: "shaped", plan: READY_PLAN, plannedTarget: "2026-11-20", parent: null, before: w.ids["Idea"]!, brief: "more" }, "alice", { person: { via: "test" } }),
  },
  {
    method: "PlanStore.update",
    name: "mark an idea delivered outside the tracker, with its note",
    prep: (w) => void (w.ids["Delivered"] = w.a.store.plan().capture({ title: "Delivered", maturity: "shaped", plan: READY_PLAN }, "alice", { person: { via: "test" } }).id),
    run: (w) => void w.a.store.plan().update(w.ids["Delivered"]!, { delivered: { on: "2026-10-01", note: "Shipped by hand." } }, "alice", { person: { via: "test" } }),
  },
  {
    method: "PlanStore.update",
    name: "clear the delivered mark, emptying its note",
    run: (w) => void w.a.store.plan().update(w.ids["Delivered"]!, { delivered: null }, "alice", { person: { via: "test" } }),
  },
  { method: "PlanStore.addQuestion", name: "ask on an idea", run: (w) => void w.a.store.plan().addQuestion(w.ids["Idea"]!, "Which units?", "alice") },
  { method: "PlanStore.resolveQuestion", name: "resolve a question", run: (w) => void w.a.store.plan().resolveQuestion(w.ids["Idea"]!, 1, "alice") },
  { method: "PlanStore.deferQuestion", name: "defer a question", prep: (w) => void w.a.store.plan().addQuestion(w.ids["Idea"]!, "Later?", "alice"), run: (w) => void w.a.store.plan().deferQuestion(w.ids["Idea"]!, 2, "alice") },
  { method: "PlanStore.addDecision", name: "record a decision", run: (w) => void w.a.store.plan().addDecision(w.ids["Idea"]!, "Metric only", "alice") },
  {
    method: "PlanStore.block",
    name: "block an idea on another",
    prep: (w) => {
      const plan = w.a.store.plan();
      w.ids["Blocked idea"] = plan.capture({ title: "Blocked idea", maturity: "exploring" }, "alice", { person: { via: "test" } }).id;
      w.ids["Blocker idea"] = plan.capture({ title: "Blocker idea", maturity: "exploring" }, "alice", { person: { via: "test" } }).id;
    },
    run: (w) => void w.a.store.plan().block(w.ids["Blocked idea"]!, w.ids["Blocker idea"]!, "alice"),
  },
  {
    method: "PlanStore.unblock",
    name: "unblock an idea",
    prep: (w) => {
      const plan = w.a.store.plan();
      w.ids["Lifted blocker"] = plan.capture({ title: "Lifted blocker", maturity: "exploring" }, "alice", { person: { via: "test" } }).id;
      plan.block(w.ids["Blocked idea"]!, w.ids["Lifted blocker"]!, "alice");
    },
    run: (w) => void w.a.store.plan().unblock(w.ids["Blocked idea"]!, w.ids["Lifted blocker"]!, "alice"),
  },
  { method: "PlanStore.promote", name: "promote an idea in place", run: (w) => void w.a.store.plan().promote(w.ids["Idea"]!, "alice", { person: { via: "test" } }) },
  {
    method: "PlanStore.importPlan",
    name: "import a plan file",
    run: (w) =>
      void (w.ids["Imported"] = w.a.store.plan().importPlan(
        { name: "plan.md", content: "# Imported plan\n\n## Goal\n\nShip it.\n\n## Task breakdown\n\n| # | Task | Est. |\n|---|---|---|\n| 1 | Build | 2h |\n\n## Acceptance criteria\n\n- Works\n" },
        {},
        "alice",
      ).idea.idea.id),
  },
  {
    method: "PlanStore.importDiscovered",
    name: "import plan files found in the workspace, a folder with assets as one",
    run: (w) =>
      void w.a.store.plan().importDiscovered(planFilesRoot(), ["plans/found.md", "plans/sso"], {}, "alice", { person: { via: "test" } }),
  },
  {
    method: "PlanStore.ignoreDiscovered",
    name: "ignore a plan file found in the workspace, then end another's ignore",
    run: (w) => {
      const plan = w.a.store.plan();
      plan.ignoreDiscovered(planFilesRoot(), "plans/ignored.md", true, "alice", { person: { via: "test" } });
      plan.ignoreDiscovered(planFilesRoot(), "plans/other.md", true, "alice", { person: { via: "test" } });
      plan.ignoreDiscovered(planFilesRoot(), "plans/other.md", false, "alice", { person: { via: "test" } });
    },
  },
  {
    method: "WorkspaceStore.setIgnoredPlanFile",
    name: "ignore a plan file by path and hash",
    run: (w) => void w.a.store.setIgnoredPlanFile({ path: "plans/raw.md", hash: `sha256:${"b".repeat(64)}` }, true, "alice"),
  },
  {
    method: "PlanStore.scaffold",
    name: "scaffold an idea into its epic and tasks",
    prep: (w) =>
      void (w.ids["Scaffolded"] = w.a.store.plan().capture(
        {
          title: "Scaffolded",
          maturity: "shaped",
          plan: {
            goal: "Two tasks, one waiting on the other.",
            acceptance: ["Both done"],
            breakdown: [
              { key: "1", title: "First", estimate: "2h", dependsOn: [], acceptance: "First done", owner: null, notes: null },
              { key: "2", title: "Second", estimate: "1h", dependsOn: ["1"], acceptance: "Second done", owner: null, notes: null },
            ],
          },
        },
        "alice",
        { person: { via: "test" } },
      ).id),
    run: (w) => {
      const plan = w.a.store.plan();
      plan.scaffold(w.ids["Scaffolded"]!, plan.scaffoldPreview(w.ids["Scaffolded"]!).fingerprint, "alice");
    },
  },
  {
    method: "WorkspaceStore.promoteInPlace",
    name: "number and re-kind an idea on its own record",
    prep: (w) => void (w.ids["Bare idea"] = w.a.store.plan().capture({ title: "Bare idea" }, "alice").id),
    run: (w) => void w.a.store.promoteInPlace(w.ids["Bare idea"]!, "task", "alice"),
  },
  {
    method: "PlanStore.convertTicket",
    name: "convert a misfiled ticket and its child into ideas, leaving its tracker parent",
    prep: (w) => {
      issue(w, "Misfiled parent", { kind: "epic" });
      issue(w, "Misfiled", { parent: w.ids["Misfiled parent"]! });
      issue(w, "Misfiled child", { parent: w.ids["Misfiled"]! });
    },
    run: (w) => void w.a.store.plan().convertTicket(w.ids["Misfiled"]!, "alice"),
  },
  {
    method: "WorkspaceStore.convertToIdea",
    name: "number and re-kind a ticket as an idea on its own record",
    prep: (w) => void issue(w, "Bare ticket"),
    run: (w) => void w.a.store.convertToIdea(w.ids["Bare ticket"]!, 999_424, "alice"),
  },
  {
    method: "PlanStore.adopt",
    name: "adopt existing work",
    prep: (w) => void issue(w, "Adoptable"),
    run: (w) => void w.a.store.plan().adopt(w.ids["Child idea"]!, w.ids["Adoptable"]!, "alice"),
  },
  { method: "PlanStore.unlink", name: "unlink work", run: (w) => void w.a.store.plan().unlink(w.ids["Child idea"]!, w.ids["Adoptable"]!, "alice") },
  {
    method: "PlanStore.resetBaseline",
    name: "re-plan a started idea and reset its baseline",
    run: (w) => {
      const plan = w.a.store.plan();
      plan.update(w.ids["Idea"]!, { plannedTarget: "2027-01-15" }, "alice", { person: { via: "test" } });
      plan.resetBaseline(w.ids["Idea"]!, "alice", { person: { via: "test" } });
    },
  },
  { method: "PlanStore.createHorizon", name: "add a dated horizon", run: (w) => void (w.ids["Q2"] = w.a.store.plan().createHorizon({ name: "Q2", date: "2027-06-30" }, "alice", { person: { via: "test" } }).id) },
  { method: "PlanStore.updateHorizon", name: "rename, re-date and move a horizon", run: (w) => void w.a.store.plan().updateHorizon(w.ids["Q2"]!, { name: "Q2 launch", date: "2027-06-15", before: null }, "alice", { person: { via: "test" } }) },
  {
    method: "PlanStore.scheduleEpic",
    name: "schedule a plain epic on a horizon, its task inheriting it",
    prep: (w) => {
      issue(w, "Plain epic", { kind: "epic" });
      issue(w, "Plain epic task", { parent: w.ids["Plain epic"]! });
    },
    // On the second default horizon, which no later step removes: an epic holding open work holds its horizon's removal back.
    run: (w) => void w.a.store.plan().scheduleEpic(w.ids["Plain epic"]!, w.a.store.plan().view().horizons[1]!.id, "alice", { person: { via: "test" } }),
  },
  {
    method: "PlanStore.setHorizonRun",
    name: "set how agents run a horizon, and its goal",
    run: (w) => void w.a.store.plan().setHorizonRun(w.ids["Q2"]!, { mode: "goal", goal: ["Checkout works end to end"] }, "alice", { person: { via: "test" } }),
  },
  { method: "PlanStore.archiveHorizon", name: "archive a horizon the person is done with", run: (w) => void w.a.store.plan().archiveHorizon(w.ids["Q2"]!, "alice", { person: { via: "test" } }) },
  { method: "PlanStore.unarchiveHorizon", name: "restore an archived horizon to the Roadmap", run: (w) => void w.a.store.plan().unarchiveHorizon(w.ids["Q2"]!, "alice", { person: { via: "test" } }) },
  {
    method: "PlanStore.archiveHorizons",
    name: "archive the visible horizons an Archive all names",
    prep: (w) => void (w.ids["Spare"] = w.a.store.plan().createHorizon({ name: "Spare" }, "alice", { person: { via: "test" } }).id),
    run: (w) => void w.a.store.plan().archiveHorizons([w.ids["Spare"]!], "alice", { person: { via: "test" } }),
  },
  {
    method: "PlanStore.bulkSchedule",
    name: "move ideas onto a horizon in one batch",
    run: (w) => void w.a.store.plan().bulkSchedule([w.ids["Child idea"]!], w.ids["Q2"]!, "alice", { person: { via: "test" } }),
  },
  {
    method: "PlanStore.removeHorizon",
    name: "remove a horizon an idea sat on",
    prep: (w) => void w.a.store.plan().update(w.ids["Child idea"]!, { horizon: w.ids["Q2"]! }, "alice", { person: { via: "test" } }),
    run: (w) => void w.a.store.plan().removeHorizon(w.ids["Q2"]!, "alice", { person: { via: "test" } }),
  },
  {
    // A horizon that reads done while an idea scheduled on it is unshipped (an older build's
    // derivation, say) reopens, and the derived move travels like any other.
    method: "WorkspaceStore.rederivePlanHolds",
    name: "a horizon an unshipped idea holds reopens",
    prep: (w) => {
      const plan = w.a.store.plan();
      const now = plan.view().horizons[0]!.id;
      w.ids["Now"] = now;
      plan.capture({ title: "Holds Now", maturity: "shaped", plan: READY_PLAN, horizon: now }, "alice", { person: { via: "test" } });
      w.a.store.journaled(() => {
        w.a.db.prepare("UPDATE issues SET status = 'done', derived_status = 'done' WHERE id = ?").run(now);
        w.a.store.journal.record({ entity: "issue", entityId: now, verb: "update", payload: { status: "done", derivedStatus: "done" }, actor: null });
      });
    },
    run: (w) => {
      w.a.store.rederivePlanHolds("plan", "alice");
      if (w.a.store.categoryOf(w.a.store.getIssue(w.ids["Now"]!).status) === "done") throw new Error("the held horizon did not reopen");
    },
  },

  // ---- milestones
  {
    method: "MilestoneStore.create",
    name: "create a milestone",
    // Turning planning on added the kind already; a workspace without the plan adds it here.
    prep: (w) => void (w.a.store.getKinds().some((kind) => kind.id === "milestone") || w.a.store.addKind({ id: "milestone", label: "Milestone" }, "alice")),
    run: (w) => void (w.ids["M1"] = milestoneIdOf(w, w.a.store.milestones().create({ title: "M1", targetDate: "2026-11-01" }, "alice"))),
  },
  {
    method: "MilestoneStore.create",
    name: "create a milestone from an epic",
    prep: (w) => {
      const epic = issue(w, "Shipped epic", { kind: "epic" });
      w.a.store.createChild(epic, { title: "Shipped child" });
    },
    run: (w) => void (w.ids["M2"] = milestoneIdOf(w, w.a.store.milestones().create({ title: "M2", fromEpic: w.ids["Shipped epic"]! }, "alice"))),
  },
  { method: "MilestoneStore.update", name: "move a milestone's dates", run: (w) => void w.a.store.milestones().update(w.ids["M1"]!, { targetDate: "2026-12-01", startDate: "2026-10-01" }, "alice") },
  {
    // The goal (description, criteria) is an issue edit; the mark is the milestone field
    // `criterion<n>`, and every device holds it.
    method: "MilestoneStore.markCriterion",
    name: "judge a milestone criterion",
    prep: (w) => void w.a.store.milestones().update(w.ids["M1"]!, { description: "Why", acceptanceCriteria: ["It ships", "It is documented"] }, "alice"),
    run: (w) => void w.a.store.milestones().markCriterion(w.ids["M1"]!, 2, { verdict: "met", evidence: ["the README says so"] }, "alice"),
  },
  {
    method: "MilestoneStore.addMember",
    name: "add milestone members",
    prep: (w) => {
      issue(w, "Member one");
      issue(w, "Member two");
    },
    run: (w) => {
      w.a.store.milestones().addMember(w.ids["M1"]!, w.ids["Member one"]!, { note: "first" }, "alice");
      w.a.store.milestones().addMember(w.ids["M1"]!, w.ids["Member two"]!, {}, "alice");
    },
  },
  {
    method: "MilestoneStore.editStream",
    name: "give the workspace stream a name",
    prep: (w) => void w.a.store.setSetting("labs.coordination", true, "alice", { via: "settings" }),
    run: (w) => void w.a.store.milestones().editStream(w.ids["M1"]!, { action: "add", workspace: w.a.store.slug, name: "Delivery" }, "alice"),
  },
  {
    method: "MilestoneStore.addReferences",
    name: "reference two tickets and name the epic stream in one batch",
    prep: (w) => {
      issue(w, "Referenced epic", { kind: "epic" });
      issue(w, "Referenced task");
    },
    run: async (w) => {
      const milestones = w.a.store.milestones();
      const goal = milestones.get(w.ids["M1"]!);
      const epic = w.a.store.getIssue(w.ids["Referenced epic"]!);
      const task = w.a.store.getIssue(w.ids["Referenced task"]!);
      milestones.addReferences(goal.milestone.id, [
        { ref: epic.identifier, issueId: epic.id, stream: "Library" },
        { ref: task.identifier, issueId: task.id },
      ], goal.revision, "alice");
      // Equality alone would also pass if replay erased the same batch on every device.
      await w.a.sync();
      const updated = milestones.get(goal.milestone.id);
      expect(updated.references?.map(row => row.issueId)).toEqual([epic.id, task.id]);
      expect(updated.streams).toContainEqual(expect.objectContaining({ name: "Library", members: [epic.identifier] }));
    },
  },
  {
    method: "MilestoneStore.editCheckpoint",
    name: "verify a ticket with a milestone checkpoint",
    run: (w) => void w.a.store.milestones().editCheckpoint(w.ids["M1"]!, { action: "add", checkpoint: 1, ticket: w.ids["Member two"]! }, "alice"),
  },
  { method: "MilestoneStore.moveMember", name: "move a member", run: (w) => void w.a.store.milestones().moveMember(w.ids["Member two"]!, { at: 1 }, "alice") },
  { method: "MilestoneStore.reorderMembers", name: "reorder members", run: (w) => void w.a.store.milestones().reorderMembers(w.ids["M1"]!, [w.ids["Member one"]!, w.ids["Member two"]!], {}, "alice") },
  { method: "MilestoneStore.removeMember", name: "remove a member", run: (w) => void w.a.store.milestones().removeMember(w.ids["M1"]!, w.ids["Member one"]!, {}, "alice") },
  {
    // The derived milestone status is its own journaled operation, like a derived parent's:
    // a member starting moves M1 on every device, and re-deriving again changes nothing.
    method: "WorkspaceStore.rederiveMilestones",
    name: "a member starting moves its milestone",
    run: (w) => {
      w.a.store.updateIssue(w.ids["Member two"]!, { assignee: "alice" }, "alice");
      w.a.store.updateIssue(w.ids["Member two"]!, { status: "in_progress" }, "alice");
      w.a.store.rederiveMilestones([w.ids["M1"]!], "Member two", "alice");
    },
  },
  {
    // The same derivation, asked for by the plan when a promotion puts epics under a new epic:
    // M1 reads `backlog` again, and re-deriving what holds its member moves it on every device.
    method: "WorkspaceStore.rederiveParents",
    name: "re-deriving what holds a member moves its milestone",
    prep: (w) => void w.a.store.updateIssue(w.ids["M1"]!, { status: "backlog" }, "alice"),
    run: (w) => void w.a.store.rederiveParents([w.ids["Member two"]!], "plan", "alice"),
  },
  {
    // The upgrade's one-shot repair travels like any derived move. M1 reads `backlog` while
    // its member is in progress, as a milestone did before this build; A owes the repair.
    method: "WorkspaceStore.rederiveEveryMilestone",
    name: "an upgrade re-derives a stale milestone",
    prep: (w) => void w.a.store.updateIssue(w.ids["M1"]!, { status: "backlog" }, "alice"),
    run: (w) => {
      w.a.db.prepare("DELETE FROM meta WHERE key = 'milestone_status_rederived'").run();
      const moved = w.a.store.rederiveEveryMilestone();
      if (moved !== 1 || w.a.store.getIssue(w.ids["M1"]!).status !== "in_progress") {
        throw new Error(`the repair did not move M1 (moved ${moved})`);
      }
    },
  },

  // ---- the plan
  {
    method: "QueueStore.enqueue",
    name: "queue work",
    prep: (w) => {
      issue(w, "Queued one");
      issue(w, "Queued two");
    },
    run: (w) => {
      w.a.store.queue().enqueue(w.ids["Queued one"]!, { note: "first" }, "alice");
      w.a.store.queue().enqueue(w.ids["Queued two"]!, {}, "alice");
    },
  },
  { method: "QueueStore.move", name: "move queued work", run: (w) => void w.a.store.queue().move(w.ids["Queued two"]!, { at: 1 }, "alice") },
  { method: "QueueStore.reorder", name: "reorder the plan", run: (w) => void w.a.store.queue().reorder([w.ids["Queued one"]!, w.ids["Queued two"]!], {}, "alice") },
  { method: "QueueStore.dequeue", name: "take work off the plan", run: (w) => void w.a.store.queue().dequeue(w.ids["Queued one"]!, {}, "alice") },
  {
    method: "QueueStore.prune",
    name: "prune finished work",
    prep: (w) => void w.a.store.updateIssue(w.ids["Queued two"]!, { status: "done" }, "alice"),
    run: (w) => void w.a.store.queue().prune({}, "alice"),
  },
  { method: "QueueStore.mutate", name: "a queue verb", prep: (w) => void issue(w, "Queued by verb"), run: (w) => void w.a.store.queue().mutate("add", { ref: w.ids["Queued by verb"]!, note: "verb" }, "alice") },

  // ---- projects
  { method: "ProjectStore.create", name: "create a project", run: (w) => void (w.ids["Docs"] = w.a.store.projects().create({ name: "Docs" }, "alice").id) },
  { method: "ProjectStore.update", name: "rename a project", run: (w) => void w.a.store.projects().update(w.ids["Docs"]!, { name: "Documentation" }, "alice") },
  { method: "ProjectStore.assign", name: "file an issue under a project", prep: (w) => void issue(w, "Filed"), run: (w) => void w.a.store.projects().assign(w.ids["Filed"]!, w.ids["Docs"]!, "alice") },
  { method: "ProjectStore.assign", name: "take an issue out of a project", run: (w) => void w.a.store.projects().assign(w.ids["Filed"]!, null, "alice") },
  {
    method: "ProjectStore.remove",
    name: "remove a project issues are filed under",
    prep: (w) => void w.a.store.projects().assign(w.ids["Filed"]!, w.ids["Docs"]!, "alice"),
    run: (w) => void w.a.store.projects().remove(w.ids["Docs"]!, "alice"),
  },

  // ---- files
  {
    method: "WorkspaceStore.attachFile",
    name: "attach a file",
    prep: (w) => void issue(w, "With a file"),
    run: (w) => {
      const meta = w.a.store.attachFile(w.ids["With a file"]!, {
        filename: "note.txt",
        bytes: Buffer.from("log\n"),
        caption: "a log",
        author: "alice",
      });
      w.ids["note"] = meta.id;
    },
  },
  {
    method: "WorkspaceStore.adoptDocumentFile",
    name: "adopt a base64 evidence document as a file",
    prep: (w) => {
      issue(w, "With evidence");
      const png = Buffer.from(EVIDENCE_PNG_B64, "base64");
      const body = `Media type: image/png\nSHA-256: ${sha256Hex(png)}\n\n![shot](data:image/png;base64,${EVIDENCE_PNG_B64})\n`;
      w.a.store.putDocument(w.ids["With evidence"]!, "evidence-png", body, { author: "alice" });
    },
    run: (w) => void w.a.store.adoptDocumentFile(w.ids["With evidence"]!, "evidence-png", { author: "alice" }),
  },
  {
    method: "WorkspaceStore.removeFile",
    name: "remove a file",
    run: (w) => void w.a.store.removeFile(w.ids["note"]!, "alice"),
  },

  // ---- voids: what each store gives up and takes back, driven by the one write that uses it
  {
    method: "VoidStore.void",
    name: "void an epic with its subtree, between two tickets that depend on it",
    prep: (w) => {
      w.a.store.setSetting("labs.retraction", true, "vp", PERSON.person);
      const epic = issue(w, "Mistaken epic", { kind: "epic" });
      const child = issue(w, "Mistaken child", { parent: epic, status: "todo", blockParentUntilDone: true });
      w.a.store.setBlockedBy(child, [issue(w, "Before the mistake")], "alice");
      w.a.store.setBlockedBy(issue(w, "After the mistake"), [child], "alice");
    },
    run: (w) => voidIt(w, "Mistaken epic"),
  },
  { method: "VoidStore.restore", name: "restore it", run: (w) => restoreIt(w, "Mistaken epic") },
  {
    method: "QueueStore.withdraw",
    name: "void queued work",
    prep: (w) => {
      for (const title of ["Queued before", "Queued mistake", "Queued after"]) w.a.store.queue().enqueue(issue(w, title), { note: title }, "alice");
    },
    run: (w) => voidIt(w, "Queued mistake"),
  },
  { method: "QueueStore.putBack", name: "restore queued work", run: (w) => restoreIt(w, "Queued mistake") },
  {
    method: "MilestoneStore.withdraw",
    name: "void a milestone member that is evidence",
    prep: (w) => {
      const milestones = w.a.store.milestones();
      const id = milestoneIdOf(w, milestones.create({ title: "Holds a mistake", acceptanceCriteria: ["It works"] }, "alice"));
      for (const title of ["Member before", "Mistaken member", "Member after"]) milestones.addMember(id, issue(w, title), { note: title }, "alice");
      milestones.markCriterion(id, 1, { verdict: "met", evidence: [w.a.store.getIssue(w.ids["Mistaken member"]!).identifier] }, "alice");
    },
    run: (w) => voidIt(w, "Mistaken member"),
  },
  { method: "MilestoneStore.putBack", name: "restore a milestone member that is evidence", run: (w) => restoreIt(w, "Mistaken member") },
  {
    method: "PlanStore.withdraw",
    name: "void an idea with links and idea blockers",
    prep: (w) => {
      const plan = w.a.store.plan();
      const [mistake, other] = ["Mistaken idea", "Idea it blocks"].map((title) => (w.ids[title] = plan.capture({ title }, "alice").id));
      plan.block(other!, mistake!, "alice");
      plan.adopt(mistake!, issue(w, "Research for a mistake"), "alice", { purpose: "exploration" });
    },
    run: (w) => voidIt(w, "Mistaken idea"),
  },
  { method: "PlanStore.putBack", name: "restore an idea with links and idea blockers", run: (w) => restoreIt(w, "Mistaken idea") },
  // Undoing a scaffold is one write in three stores: the epic's row, its tasks' voids and its plan document.
  ...(["UnscaffoldStore.unscaffold", "WorkspaceStore.undoScaffold", "VoidStore.write"] as const).map((method, index): Scenario => {
    const title = `Scaffolded by mistake ${index + 1}`;
    const confirm = (w: World): void => {
      const plan = w.a.store.plan();
      plan.scaffold(w.ids[title]!, plan.scaffoldPreview(w.ids[title]!).fingerprint, "vp", PERSON);
    };
    return {
      method,
      name: `undo a scaffold${["", " and scaffold it again", " whose epic was queued and waited on"][index]!}`,
      prep: (w) => {
        w.a.store.setSetting("labs.retraction", true, "vp", PERSON.person);
        w.ids[title] = w.a.store.plan().capture({ title, maturity: "shaped", plan: READY_PLAN }, "vp", PERSON).id;
        confirm(w);
        if (index < 2) return;
        w.a.store.queue().enqueue(w.ids[title]!, {}, "vp");
        w.a.store.setBlockedBy(issue(w, "Waits for the epic"), [w.ids[title]!], "vp");
      },
      run: (w) => {
        w.a.store.unscaffolds().unscaffold(w.ids[title]!, { reason: "a mistake" }, "vp", PERSON);
        if (index === 1) confirm(w);
      },
    };
  }),
  // The batch is made of the inverses above, in one mutation: the voids of several roots at once, and an undo inside it.
  ...(["ActorRetractionStore.retract", "VoidStore.writeEach", "UnscaffoldStore.within"] as const).map((method, index): Scenario => {
    const [bot, title] = [`stray-agent-${index}`, `Astray ${index}`];
    return {
      method,
      name: `take back everything an actor wrote${["", ", its records under several parents", ", its scaffold too"][index]!}`,
      prep: (w) => {
        const { store } = w.a;
        store.setSetting("labs.retraction", true, "vp", PERSON.person);
        const kept = issue(w, `Kept from ${bot}`);
        store.putDocument(kept, "notes", "right", { author: "vp" });
        store.putDocument(kept, "notes", "wrong", { author: bot });
        store.addComment(kept, "wrong", bot, "agent");
        store.createIssue({ title: `Stray of ${bot}`, createdBy: bot });
        if (index === 0) return;
        const under = store.createIssue({ title: `Stray child of ${bot}`, parent: kept, createdBy: bot });
        store.setBlockedBy(kept, [under.id], bot);
        if (index === 1) return;
        const plan = store.plan();
        const { id } = plan.capture({ title, maturity: "shaped", plan: READY_PLAN }, "vp", PERSON);
        plan.scaffold(id, plan.scaffoldPreview(id).fingerprint, bot, PERSON);
      },
      run: (w) => {
        const window = { actor: bot, since: "2020-01-01T00:00:00Z" };
        const retractions = w.a.store.actorRetractions();
        const shown = retractions.preview(window, "vp");
        expect([shown.records.length, shown.scaffolds.length, shown.comments.length, shown.documents.length, shown.blockers]).toEqual([index === 0 ? 1 : 2, index === 2 ? 1 : 0, 1, 1, []]);
        retractions.retract(window, { reason: "it went astray", expect: shown.fingerprint }, "vp", PERSON);
      },
    };
  }),
  {
    method: "PlanStore.settle",
    name: "rebuild a horizon's members after a restored idea",
    prep: (w) => {
      const plan = w.a.store.plan();
      const id = (w.ids["Mistaken plan"] = plan.capture({ title: "Mistaken plan", plan: READY_PLAN }, "alice").id);
      plan.update(id, { maturity: "shaped", horizon: plan.view().horizons[0]!.id }, "vp", PERSON);
      plan.adopt(id, issue(w, "Delivers a mistake"), "alice");
      voidIt(w, "Mistaken plan");
    },
    run: (w) => restoreIt(w, "Mistaken plan"),
  },

  // ---- a claim through the service's lease, which checks out and releases through the store
  {
    method: "lease.acquireClaim",
    name: "claim under a lease",
    prep: (w) => void issue(w, "Leased"),
    run: async (w) => {
      // The service's clock is not this device's: the lease is granted a minute "earlier".
      const clock = w.fleet.server.now;
      w.fleet.server.now = () => Date.now() - 60_000;
      try {
        await acquireClaim(w.a.store, REPO, w.ids["Leased"]!, "agent-a", { home: w.a.home, fetchImpl: w.fleet.server.fetch });
      } finally {
        w.fleet.server.now = clock;
      }
    },
  },
  {
    method: "lease.releaseClaim",
    name: "release a leased claim",
    run: async (w) => void (await releaseClaim(w.a.store, REPO, w.ids["Leased"]!, { home: w.a.home, fetchImpl: w.fleet.server.fetch })),
  },
];

// -------------------------------------------------------------------- the tests

describe("the mutation registry", () => {
  it("names every public mutation of every store, and nothing that is not one", () => {
    const problems: string[] = [];
    for (const store of Object.keys(SOURCES) as StoreName[]) {
      const declared = publicMethods(store);
      const reads = new Set(READS[store]);
      const mutations = new Set(SCENARIOS.filter((s) => s.method.startsWith(`${store}.`)).map((s) => s.method.slice(store.length + 1)));
      for (const name of declared) {
        if (!reads.has(name) && !mutations.has(name)) problems.push(`${store}.${name} is neither a listed read nor a mutation with a scenario`);
      }
      for (const name of [...reads, ...mutations]) {
        if (!declared.includes(name)) problems.push(`${store}.${name} is listed but not declared`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("every public mutation", () => {
  it("leaves every synchronized column the same on the writer, a tail device and a fresh device", async () => {
    fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
    const a = fleet.machine("a");
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    const world: World = { a, b, fleet, ids: {} };
    const failures: string[] = [];
    // A difference is reported against the scenario that made it, once.
    const seen = new Set<string>();
    const fresh = (lines: string[]): string[] =>
      lines.filter((line) => {
        const where = line.replace(/^.*\) (tail|fresh): /, "$1 ").replace(/ writer=.*$/, "");
        if (seen.has(where)) return false;
        seen.add(where);
        return true;
      });

    // And a restore at the end, to a backup taken half-way (`rewind.ts`).
    a.use();
    await setBackupConsent(a.home, REPO, true, { fetchImpl: fleet.server.fetch });
    let backupId: string | null = null;

    // Named, so a scenario added at either end does not move what the restore rewinds.
    const halfway = SCENARIOS.findIndex((scenario) => scenario.method === "PlanStore.noteDocumentWrite");
    for (const [index, scenario] of SCENARIOS.entries()) {
      const label = `${scenario.method} (${scenario.name})`;
      if (index === halfway) {
        a.use();
        backupId = (await createBackup(a.home, REPO, null, { fetchImpl: fleet.server.fetch })).backupId;
      }
      try {
        if (scenario.prep) {
          a.use();
          scenario.prep(world);
          await a.sync();
          await b.sync();
        }
        await tick();
        a.use();
        await scenario.run(world);
        await a.sync();
        await b.sync();
        await a.sync();
        const hydrated = fleet.machine(`fresh-${index}`);
        await hydrated.sync();
        const writer = stateOf(a.db);
        failures.push(...fresh(differences(`${label} tail`, writer, stateOf(b.db))));
        failures.push(...fresh(differences(`${label} fresh`, writer, stateOf(hydrated.db))));
      } catch (error) {
        failures.push(`${label} threw: ${(error as Error).message}`);
      }
    }

    /**
     * The restore step: everything after the half-way backup is rewound, B's unsent work
     * survives, and every device and a fresh one hold the same on every synchronized column —
     * the sentence "every device, and a fresh one, then holds the same" (`design/sync.md`, "A
     * restore rewinds") as a test.
     */
    try {
      b.use();
      const unsent = b.store.createIssue({ title: "B's, unsent across the restore" });
      b.store.addComment(unsent.id, "and its comment", "bob");
      b.store.updateIssue(world.ids["Everything"]!, { priority: "low" }, "bob");
      a.use();
      await restoreFromBackup(a.db, a.home, REPO, backupId!, { fetchImpl: fleet.server.fetch });
      for (const machine of [a, b, a, b]) {
        machine.use();
        await machine.sync();
      }
      const hydrated = fleet.machine("fresh-after-restore");
      await hydrated.sync();
      const want = stateOf(hydrated.db);
      failures.push(...differences("restore a", want, stateOf(a.db)), ...differences("restore b", want, stateOf(b.db)));
    } catch (error) {
      failures.push(`the restore threw: ${(error as Error).message}`);
    }
    expect(failures).toEqual([]);
  }, 120_000);
});

describe("an older build's milestone write, which says nothing of when", () => {
  it("is dated by its own time in the log, on a tail device and on a fresh one alike", async () => {
    const server = new FakeSyncServer({ repositoryId: REPO });
    fleet = new Fleet(server, REPO);
    const a = fleet.machine("a");
    const view = a.store.milestones().create({ title: "M", targetDate: "2026-11-01" }, "alice") as { milestone: { identifier: string } };
    const milestone = a.store.getIssue(view.milestone.identifier).id;
    await a.sync();
    const schema = Number((a.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value);
    const version = (a.db.prepare("SELECT version FROM sync_entity_versions WHERE entity = 'milestone' AND entity_id = ?").get(milestone) as { version: number }).version;
    await new OlderBuildDevice(server, REPO, "device-older", schema).push([
      { entity: "milestone", entityId: milestone, verb: "update", baseVersion: version, payload: { targetDate: "2027-01-01" }, createdAt: "2026-09-01T00:00:00.000Z" },
    ]);
    await a.sync();
    const fresh = fleet.machine("fresh");
    await fresh.sync();
    const meta = (db: DatabaseSync): unknown => db.prepare("SELECT target_date, updated_at FROM milestone_meta WHERE issue_id = ?").get(milestone);
    expect(meta(a.db)).toEqual({ target_date: "2027-01-01", updated_at: "2026-09-01T00:00:00.000Z" });
    expect(meta(fresh.db)).toEqual(meta(a.db));
  });
});

// ------------------------------------------------------------ conflict resolutions

interface ConflictKind {
  readonly name: string;
  readonly entity: string;
  readonly field: string;
  readonly setup: (a: Machine) => Record<string, string>;
  readonly edit: (machine: Machine, ids: Record<string, string>, which: "a" | "b") => void;
}

const CONFLICTS: readonly ConflictKind[] = [
  {
    name: "issue title",
    entity: "issue",
    field: "title",
    setup: (a) => ({ issue: a.store.createIssue({ title: "Before" }).id }),
    edit: (m, x, which) => void m.store.updateIssue(x.issue!, { title: `Title from ${which}` }, which),
  },
  {
    name: "issue status",
    entity: "issue",
    field: "status",
    setup: (a) => ({ issue: a.store.createIssue({ title: "Moved", assignee: "alice" }).id }),
    edit: (m, x, which) => void m.store.updateIssue(x.issue!, { status: which === "a" ? "in_progress" : "done" }, which),
  },
  {
    name: "the plan",
    entity: "queue",
    field: "order",
    setup: (a) => {
      const one = a.store.createIssue({ title: "One" }).id;
      a.store.queue().enqueue(one, { note: "first" }, "alice");
      return { one };
    },
    edit: (m, _x, which) => void m.store.queue().enqueue(m.store.createIssue({ title: `Queued on ${which}` }).id, { note: which }, which),
  },
  {
    name: "milestone members",
    entity: "milestone",
    field: "members",
    setup: (a) => {
      const milestone = a.store.getIssue(
        (a.store.milestones().create({ title: "M1" }, "alice") as { milestone: { identifier: string } }).milestone.identifier,
      ).id;
      return { milestone };
    },
    edit: (m, x, which) => void m.store.milestones().addMember(x.milestone!, m.store.createIssue({ title: `Member from ${which}` }).id, {}, which),
  },
  {
    name: "milestone target date",
    entity: "milestone",
    field: "target_date",
    setup: (a) => {
      const view = a.store.milestones().create({ title: "M2", targetDate: "2026-11-01" }, "alice") as { milestone: { identifier: string } };
      return { milestone: a.store.getIssue(view.milestone.identifier).id };
    },
    edit: (m, x, which) => void m.store.milestones().update(x.milestone!, { targetDate: which === "a" ? "2026-10-01" : "2026-12-01" }, which),
  },
  {
    // A criterion's mark is one milestone field: judged differently on two devices at once,
    // it is preserved as a conflict and settled by a decision, like any field.
    name: "milestone criterion mark",
    entity: "milestone",
    field: "criterion1",
    setup: (a) => {
      const view = a.store.milestones().create({ title: "M3", acceptanceCriteria: ["It ships"] }, "alice") as { milestone: { identifier: string } };
      return { milestone: a.store.getIssue(view.milestone.identifier).id };
    },
    edit: (m, x, which) =>
      void m.store.milestones().markCriterion(x.milestone!, 1, which === "a" ? { verdict: "met", evidence: ["a saw it ship"] } : { verdict: "unmet", evidence: ["b did not"] }, which),
  },
  {
    name: "status label",
    entity: "status",
    field: "label",
    setup: (a) => (a.store.addStatus({ id: "qa", category: "review", label: "QA" }), {}),
    edit: (m, _x, which) => void m.store.renameStatus("qa", `QA by ${which}`),
  },
  {
    name: "kind label",
    entity: "kind",
    field: "label",
    setup: (a) => (a.store.addKind({ id: "research" }), {}),
    edit: (m, _x, which) => void m.store.renameKind("research", `Research by ${which}`),
  },
  {
    name: "setting",
    entity: "setting",
    field: "value",
    setup: () => ({}),
    edit: (m, _x, which) => void m.store.setSetting("queue.policy", which === "a" ? "strict" : "advisory"),
  },
  {
    name: "project name",
    entity: "project",
    field: "name",
    setup: (a) => ({ project: a.store.projects().create({ name: "Web" }, "alice").id }),
    edit: (m, x, which) => void m.store.projects().update(x.project!, { name: `Web by ${which}` }, which),
  },
];

describe("every conflict resolution", () => {
  for (const kind of CONFLICTS) {
    for (const choice of ["local", "remote"] as const satisfies readonly ResolutionChoice[]) {
      it(`leaves every synchronized column the same everywhere: ${kind.name}, resolved ${choice}`, async () => {
        fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
        const a = fleet.machine("a");
        a.use();
        const x = kind.setup(a);
        await a.sync();
        const b = fleet.machine("b");
        await b.sync();

        await tick();
        a.use();
        kind.edit(a, x, "a");
        await tick();
        b.use();
        kind.edit(b, x, "b");
        await a.sync();
        await b.sync();
        await a.sync();
        const open = listConflicts(a.db).filter((c) => c.resolvedAt === null && c.entity === kind.entity && c.field === kind.field);
        expect(open.length, kind.name).toBeGreaterThan(0);

        await tick();
        a.use();
        for (const conflict of open) resolveConflict(a.db, { id: conflict.id, choice, actor: "alice" });
        await a.sync();
        await b.sync();
        await a.sync();
        const fresh = fleet.machine("fresh");
        await fresh.sync();
        const writer = stateOf(a.db);
        expect([...differences("tail", writer, stateOf(b.db)), ...differences("fresh", writer, stateOf(fresh.db))]).toEqual([]);
      });
    }
  }
});
