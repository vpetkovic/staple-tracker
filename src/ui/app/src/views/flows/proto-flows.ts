/**
 * PROTOTYPE DATA for the Flows page. Nothing here is read from the tracker: the flows, the
 * tickets on them and each ticket's trail are a stand-in, shaped the way the tracker would have
 * to answer if flows were built.
 *
 * The model the page proposes:
 *
 *   A FLOW is the process an agent must follow on a ticket. Staple never runs it: whichever agent
 *   claims the ticket is given the flow that applies, and Staple holds it to it. Each STAGE
 *   carries INSTRUCTIONS (what the agent does there) and a GATE (the evidence Staple checks
 *   before the ticket may leave the stage). EDGES are the outcomes the agent records: pass,
 *   changes, fail, needs info, reject, escalate. A round cap bounds every loop back; past it the
 *   ticket waits on a person.
 *
 *   How many tickets run at once, which provider or session does a stage, and worktrees are the
 *   calling agent's business. A stage can SUGGEST a provider and model; a review stage can
 *   REQUIRE independence (a new session by default, or a different provider).
 *
 *   A flow attaches to a scope the way instruction documents do (a ticket, its epic, its
 *   milestone, its kind, the workspace), nearest first. Every workspace has a DEFAULT flow that
 *   is today's protocol, unchanged.
 */

export type StageKind = "start" | "agent" | "review" | "check" | "person" | "end";
export type Provider = "claude" | "codex" | "custom";
export type Outcome = "next" | "pass" | "changes" | "fail" | "needs_info" | "reject" | "escalate";

/** Evidence Staple can verify from the tracker before a ticket may leave a stage. */
export type GateKind =
  | "worklog"
  | "branch"
  | "plan"
  | "check-evidence"
  | "review-comment"
  | "independent-review"
  | "findings-classified"
  | "pr-linked"
  | "checks-passing"
  | "criteria-marked"
  | "approval";

export const GATE_WORDS: Record<GateKind, { label: string; hint: string }> = {
  worklog: { label: "Worklog current", hint: "Done, Next and Files touched written in this tenure" },
  branch: { label: "Branch recorded", hint: "The ticket names its branch and base commit" },
  plan: { label: "Plan document", hint: "A plan document on the ticket" },
  "check-evidence": { label: "Check output recorded", hint: "The command, its exit code and counts as evidence" },
  "review-comment": { label: "Review recorded", hint: "A review: comment since the stage began" },
  "independent-review": { label: "Review by another session", hint: "Recorded by a session that did not do the build (or another provider)" },
  "findings-classified": { label: "Findings classified", hint: "Each finding has one of the five dispositions" },
  "pr-linked": { label: "Pull request linked", hint: "An open or draft pull request on the ticket's branch" },
  "checks-passing": { label: "Pull request checks pass", hint: "Every check on the head commit passes" },
  "criteria-marked": { label: "Acceptance criteria marked", hint: "Every criterion marked met with evidence" },
  approval: { label: "A person approved", hint: "Approve, send back or allow another round" },
};

export type Independence = "session" | "provider";

export interface Reviewer {
  id: string;
  name: string;
  /** When this reviewer is required. "always", or a condition on the ticket. */
  when: string;
  suggest?: { provider: Provider; model: string };
}

export interface Stage {
  id: string;
  name: string;
  kind: StageKind;
  /** A one-line purpose, shown under the name. */
  summary: string;
  /** What the agent is told to do at this stage. */
  instructions?: string;
  /** What Staple checks before the ticket may leave the stage. */
  gates: GateKind[];
  /** A check stage's command: the agent runs it and records the output. */
  command?: string;
  /** A person stage's owner. */
  owner?: string;
  /** Optional: who should do the stage. The calling agent decides. */
  suggest?: { provider: Provider; model: string };
  /** A review stage's required independence from the build. */
  independence?: Independence;
  /** A review stage asks for these reviews; any `changes` sends the ticket back. */
  reviewers?: Reviewer[];
  /** Where the node sits on the canvas. */
  x: number;
  y: number;
}

export interface FlowEdge {
  id: string;
  from: string;
  to: string;
  outcome: Outcome;
  /** Overrides the outcome's own words on the canvas. */
  label?: string;
  /** Drawn as a loop under the stages, this many pixels down: work going back to an earlier stage. */
  loop?: number;
  /** Drawn over or under the stages: a side exit (needs info, not built, escalation). */
  side?: "up" | "down";
}

export type ScopeKind = "workspace" | "epic" | "milestone" | "kind";

export interface Flow {
  id: string;
  name: string;
  description: string;
  scope: { kind: ScopeKind; label: string };
  /** The workspace's default: today's protocol. */
  builtIn?: boolean;
  roundCap: number;
  merge: "person" | "agent";
  stages: Stage[];
  edges: FlowEdge[];
}

export type FindingDisposition = "fix here" | "blocker" | "follow-up" | "independent" | "note only";

export interface Finding {
  text: string;
  disposition: FindingDisposition;
  /** Fixed in a later round (fix here), or the ticket it was filed as. */
  resolution?: string;
}

export interface TrailStep {
  round: number;
  stageId: string;
  /** The stage's name, or the reviewer's within a review stage. */
  label: string;
  /** The agent or person, and the session the tracker saw. */
  actor: string;
  model?: string;
  outcome: Outcome | "running" | "waiting" | "refused";
  at: string;
  /** How long the step took, or has been going. */
  duration: string;
  note?: string;
  /** The gates checked when the agent recorded the outcome. */
  gates?: { kind: GateKind; ok: boolean }[];
  findings?: Finding[];
}

export type TicketState = "working" | "waiting" | "needs_you" | "done";

export interface FlowTicket {
  ref: string;
  title: string;
  flowId: string;
  stageId: string;
  state: TicketState;
  round: number;
  /** Who holds it now: the claiming agent, or the person it waits on. */
  holder: string;
  since: string;
  pr?: { number: number; state: "draft" | "open" | "merged"; checks: "passing" | "failing" | "pending" };
  surfaces?: string[];
  trail: TrailStep[];
}

const DEFAULT_FLOW: Flow = {
  id: "default",
  name: "Default",
  description: "Today's protocol, as a flow. Every ticket follows it unless a nearer flow applies.",
  scope: { kind: "workspace", label: "Workspace default" },
  builtIn: true,
  roundCap: 3,
  merge: "person",
  stages: [
    { id: "start", name: "Claimed", kind: "start", summary: "An agent checks it out", gates: [], x: 0, y: 92 },
    {
      id: "build",
      name: "Work",
      kind: "agent",
      summary: "Branch, plan, worklog, checks",
      instructions: "Work on the ticket's own branch. Store a plan, keep the worklog current, run the repository's checks and read the counts.",
      gates: ["branch", "plan", "worklog"],
      x: 170,
      y: 70,
    },
    {
      id: "review",
      name: "Adversarial review",
      kind: "review",
      summary: "Find where it fails",
      instructions: "Review the change as a skeptic whose job is to find where it fails the acceptance criteria. Reproduce, do not read. Record the findings and what you did about each.",
      gates: ["review-comment", "findings-classified"],
      independence: "session",
      reviewers: [{ id: "adversarial", name: "Adversarial", when: "always" }],
      x: 400,
      y: 70,
    },
    { id: "approve", name: "In review", kind: "person", summary: "A person closes it", owner: "a person", gates: ["approval"], x: 640, y: 70 },
    { id: "done", name: "Done", kind: "end", summary: "Ticket done", gates: [], x: 870, y: 92 },
  ],
  edges: [
    { id: "d1", from: "start", to: "build", outcome: "next" },
    { id: "d2", from: "build", to: "review", outcome: "next" },
    { id: "d3", from: "review", to: "build", outcome: "changes", loop: 40 },
    { id: "d4", from: "review", to: "approve", outcome: "pass" },
    { id: "d5", from: "approve", to: "done", outcome: "pass" },
    { id: "d6", from: "approve", to: "build", outcome: "changes", label: "send back", loop: 70 },
  ],
};

const FEATURE_STAGES: Stage[] = [
  { id: "start", name: "Claimed", kind: "start", summary: "An agent checks it out", gates: [], x: 0, y: 92 },
  {
    id: "intake",
    name: "Intake",
    kind: "agent",
    summary: "Accept, rescope or ask",
    instructions: "Decide whether the ticket is worth building and at what scope. Rate its risk and name the surfaces it touches (ui, security, data). Write the acceptance criteria onto the ticket. Ask the author when the outcome is unclear.",
    gates: ["criteria-marked"],
    suggest: { provider: "claude", model: "Fable 5.2" },
    x: 170,
    y: 70,
  },
  {
    id: "build",
    name: "Build",
    kind: "agent",
    summary: "Branch, plan, implement",
    instructions: "Work on the ticket's own branch: plan, worklog, implementation. Open a draft pull request. On a later round, fix every finding marked fix here, and nothing else.",
    gates: ["branch", "plan", "worklog", "pr-linked"],
    suggest: { provider: "claude", model: "Opus 5.5" },
    x: 400,
    y: 70,
  },
  {
    id: "checks",
    name: "Checks",
    kind: "check",
    summary: "Build, typecheck, tests",
    instructions: "Run the command in the ticket's worktree and record its exit code and counts. A failure goes back to Build; no reviewer runs on a failing build.",
    command: "npm run build:package && npm run typecheck && npm test",
    gates: ["check-evidence"],
    x: 630,
    y: 70,
  },
  {
    id: "review",
    name: "Review",
    kind: "review",
    summary: "Independent, in parallel",
    instructions: "Each review runs in a session that did not write the code. Reproduce, do not read. Record every finding; the ticket's owner classifies each one.",
    gates: ["independent-review", "findings-classified"],
    independence: "session",
    reviewers: [
      { id: "code", name: "Code", when: "always", suggest: { provider: "codex", model: "default" } },
      { id: "ui", name: "UI", when: "surface: ui", suggest: { provider: "claude", model: "Sonnet 5.5" } },
      { id: "security", name: "Security", when: "risk ≥ high", suggest: { provider: "claude", model: "Opus 5.5" } },
    ],
    x: 860,
    y: 46,
  },
  { id: "approve", name: "Approve", kind: "person", summary: "You merge", owner: "VP", gates: ["checks-passing", "approval"], x: 1120, y: 70 },
  { id: "merged", name: "Merged", kind: "end", summary: "Ticket done", gates: [], x: 1350, y: 92 },
  { id: "author", name: "Ticket author", kind: "person", summary: "Answers the question", owner: "author", gates: [], x: 170, y: 290 },
  { id: "rejected", name: "Not built", kind: "end", summary: "Reason on the ticket", gates: [], x: 190, y: -90 },
];

const FEATURE_EDGES: FlowEdge[] = [
  { id: "e1", from: "start", to: "intake", outcome: "next" },
  { id: "e2", from: "intake", to: "build", outcome: "pass" },
  { id: "e3", from: "intake", to: "author", outcome: "needs_info", side: "down" },
  { id: "e3b", from: "author", to: "intake", outcome: "next", label: "answered", side: "down" },
  { id: "e4", from: "intake", to: "rejected", outcome: "reject", side: "up" },
  { id: "e5", from: "build", to: "checks", outcome: "next" },
  { id: "e6", from: "checks", to: "review", outcome: "pass" },
  { id: "e7", from: "checks", to: "build", outcome: "fail", loop: 34 },
  { id: "e8", from: "review", to: "build", outcome: "changes", loop: 64 },
  { id: "e9", from: "review", to: "approve", outcome: "pass" },
  { id: "e10", from: "review", to: "approve", outcome: "escalate", label: "round cap", side: "up" },
  { id: "e11", from: "approve", to: "merged", outcome: "pass" },
  { id: "e12", from: "approve", to: "build", outcome: "changes", label: "send back", loop: 94 },
];

export const FLOWS: Flow[] = [
  DEFAULT_FLOW,
  {
    id: "feature",
    name: "Feature",
    description: "Tasks under the Collaboration epic: intake, checks, independent reviewers, you merge.",
    scope: { kind: "epic", label: "Epic APP-30 Collaboration" },
    roundCap: 3,
    merge: "person",
    stages: FEATURE_STAGES,
    edges: FEATURE_EDGES,
  },
  {
    id: "bugfix",
    name: "Bug fix",
    description: "Tickets of kind bug: reproduce first, one reviewer. The agent may merge once every gate passes.",
    scope: { kind: "kind", label: "Kind: bug" },
    roundCap: 2,
    merge: "agent",
    stages: [
      { id: "start", name: "Claimed", kind: "start", summary: "An agent checks it out", gates: [], x: 0, y: 92 },
      {
        id: "repro",
        name: "Reproduce",
        kind: "agent",
        summary: "Failing test first",
        instructions: "Reproduce the defect as a failing test on the ticket's branch. Record the failing output. Do not fix it.",
        gates: ["branch", "check-evidence"],
        x: 170,
        y: 70,
      },
      { id: "build", name: "Fix", kind: "agent", summary: "Make the test pass", instructions: "Fix the defect the failing test shows. Mutation-check: revert the fix and name the test that fails.", gates: ["worklog", "pr-linked"], x: 400, y: 70 },
      { id: "checks", name: "Checks", kind: "check", summary: "Typecheck, tests", command: "npm run typecheck && npm test", instructions: "Run it and record the exit code and counts.", gates: ["check-evidence"], x: 630, y: 70 },
      { id: "review", name: "Review", kind: "review", summary: "One reviewer", instructions: "Review in a new session.", gates: ["independent-review", "findings-classified", "checks-passing"], independence: "session", reviewers: [{ id: "code", name: "Code", when: "always" }], x: 860, y: 70 },
      { id: "merged", name: "Merged", kind: "end", summary: "Agent merges", gates: [], x: 1090, y: 92 },
    ],
    edges: [
      { id: "b1", from: "start", to: "repro", outcome: "next" },
      { id: "b2", from: "repro", to: "build", outcome: "pass" },
      { id: "b3", from: "build", to: "checks", outcome: "next" },
      { id: "b4", from: "checks", to: "review", outcome: "pass" },
      { id: "b5", from: "checks", to: "build", outcome: "fail", loop: 34 },
      { id: "b6", from: "review", to: "build", outcome: "changes", loop: 64 },
      { id: "b7", from: "review", to: "merged", outcome: "pass", label: "agent merges" },
    ],
  },
];

const ok = (...kinds: GateKind[]) => kinds.map((kind) => ({ kind, ok: true }));

const LOG_EXPORT_TRAIL: TrailStep[] = [
  { round: 1, stageId: "intake", label: "Intake", actor: "claude · session 7c1e", model: "Fable 5.2", outcome: "pass", at: "09:02", duration: "3m", note: "Accepted as filed. Risk medium; surfaces: ui, data. Three acceptance criteria written.", gates: ok("criteria-marked") },
  { round: 1, stageId: "build", label: "Build", actor: "claude · session 9f3a", model: "Opus 5.5", outcome: "next", at: "09:05", duration: "41m", note: "Branch feat/audit-csv, draft PR #214.", gates: ok("branch", "plan", "worklog", "pr-linked") },
  { round: 1, stageId: "checks", label: "Checks", actor: "claude · session 9f3a", outcome: "pass", at: "09:46", duration: "2m", note: "build:package, typecheck, 1,912 tests passed.", gates: ok("check-evidence") },
  { round: 1, stageId: "review", label: "Review refused", actor: "claude · session 9f3a", outcome: "refused", at: "09:48", duration: "", note: "The builder's own session tried to record the review. Staple refused: this stage needs a review by another session.", gates: [{ kind: "independent-review", ok: false }] },
  {
    round: 1,
    stageId: "review",
    label: "Code review",
    actor: "codex · session 41b0",
    model: "default",
    outcome: "changes",
    at: "09:50",
    duration: "6m",
    findings: [
      { text: "CSV export streams the whole log into memory; a 200k-row workspace runs out", disposition: "fix here", resolution: "round 2" },
      { text: "Quoted commas in comment bodies split the column", disposition: "fix here", resolution: "round 2" },
      { text: "The export button has no keyboard focus ring", disposition: "follow-up", resolution: "APP-52" },
    ],
    gates: ok("independent-review", "findings-classified"),
  },
  { round: 1, stageId: "review", label: "UI review", actor: "claude · session 2d88", model: "Sonnet 5.5", outcome: "pass", at: "09:50", duration: "4m", note: "Phone, tablet and desk captures attached.", gates: ok("independent-review") },
  { round: 2, stageId: "build", label: "Build", actor: "claude · session 9f3a", model: "Opus 5.5", outcome: "running", at: "09:57", duration: "18m so far", note: "Fixing the two findings marked fix here; Staple handed them over with the stage's instructions." },
];

const INVITES_TRAIL: TrailStep[] = [
  { round: 1, stageId: "intake", label: "Intake", actor: "claude · session a0c2", model: "Fable 5.2", outcome: "pass", at: "Yesterday 16:10", duration: "2m", note: "Rescoped: resend is out of scope, filed as APP-50.", gates: ok("criteria-marked") },
  { round: 1, stageId: "build", label: "Build", actor: "claude · session 5e19", model: "Opus 5.5", outcome: "next", at: "16:12", duration: "55m", note: "Draft PR #212.", gates: ok("branch", "plan", "worklog", "pr-linked") },
  { round: 1, stageId: "checks", label: "Checks", actor: "claude · session 5e19", outcome: "fail", at: "17:07", duration: "2m", note: "typecheck: 2 errors in invite-mail.ts. No reviewer ran.", gates: ok("check-evidence") },
  { round: 2, stageId: "build", label: "Build", actor: "claude · session 5e19", model: "Opus 5.5", outcome: "next", at: "17:09", duration: "9m", gates: ok("worklog", "pr-linked") },
  { round: 2, stageId: "checks", label: "Checks", actor: "claude · session 5e19", outcome: "pass", at: "17:18", duration: "2m", note: "1,904 tests passed.", gates: ok("check-evidence") },
  { round: 2, stageId: "review", label: "Code review", actor: "codex · session c7d4", model: "default", outcome: "changes", at: "17:20", duration: "5m", findings: [{ text: "Invite token compared with === instead of a constant-time compare", disposition: "fix here", resolution: "round 3" }], gates: ok("independent-review", "findings-classified") },
  { round: 2, stageId: "review", label: "Security review", actor: "claude · session 0b6e", model: "Opus 5.5", outcome: "changes", at: "17:20", duration: "9m", findings: [{ text: "Same token comparison finding", disposition: "fix here", resolution: "round 3" }, { text: "Invite links never expire", disposition: "blocker", resolution: "APP-51" }], gates: ok("independent-review", "findings-classified") },
  { round: 3, stageId: "build", label: "Build", actor: "claude · session 5e19", model: "Opus 5.5", outcome: "next", at: "17:31", duration: "14m", gates: ok("worklog") },
  { round: 3, stageId: "checks", label: "Checks", actor: "claude · session 5e19", outcome: "pass", at: "17:45", duration: "2m", gates: ok("check-evidence") },
  { round: 3, stageId: "review", label: "Delta check", actor: "codex · session c7d4", model: "default", outcome: "pass", at: "17:47", duration: "3m", note: "Verified only the round 2 fixes.", gates: ok("independent-review", "findings-classified") },
  { round: 3, stageId: "approve", label: "Approve", actor: "VP", outcome: "waiting", at: "17:50", duration: "16h", note: "PR #212 ready, checks passing. APP-51 blocks the merge until invite links expire.", gates: [{ kind: "checks-passing", ok: true }, { kind: "approval", ok: false }] },
];

const ESCALATED_TRAIL: TrailStep[] = [
  { round: 1, stageId: "build", label: "Build", actor: "claude · session 31aa", model: "Opus 5.5", outcome: "next", at: "Mon 10:00", duration: "1h 12m", gates: ok("branch", "plan", "worklog", "pr-linked") },
  { round: 1, stageId: "checks", label: "Checks", actor: "claude · session 31aa", outcome: "pass", at: "11:12", duration: "2m", gates: ok("check-evidence") },
  { round: 1, stageId: "review", label: "Code review", actor: "codex · session 77e2", model: "default", outcome: "changes", at: "11:14", duration: "7m", findings: [{ text: "Sync conflict on renamed workspaces drops the newer title", disposition: "fix here" }] },
  { round: 2, stageId: "build", label: "Build", actor: "claude · session 31aa", model: "Opus 5.5", outcome: "next", at: "11:21", duration: "38m" },
  { round: 2, stageId: "checks", label: "Checks", actor: "claude · session 31aa", outcome: "pass", at: "11:59", duration: "2m" },
  { round: 2, stageId: "review", label: "Code review", actor: "codex · session 77e2", model: "default", outcome: "changes", at: "12:01", duration: "6m", findings: [{ text: "Still drops the title when both devices renamed", disposition: "fix here" }] },
  { round: 3, stageId: "build", label: "Build", actor: "claude · session 31aa", model: "Opus 5.5", outcome: "next", at: "12:07", duration: "44m" },
  { round: 3, stageId: "checks", label: "Checks", actor: "claude · session 31aa", outcome: "pass", at: "12:51", duration: "2m" },
  { round: 3, stageId: "review", label: "Code review", actor: "codex · session 77e2", model: "default", outcome: "changes", at: "12:53", duration: "6m", findings: [{ text: "A three-way rename needs a product decision: which title wins", disposition: "fix here" }] },
  { round: 3, stageId: "approve", label: "Escalated", actor: "Staple", outcome: "escalate", at: "12:59", duration: "", note: "Round cap 3 reached with a finding still open. Staple blocked the ticket on you: decide which title wins, send it back, or allow one more round." },
];

function step(round: number, stageId: string, label: string, actor: string, model: string | undefined, outcome: TrailStep["outcome"], at: string, duration: string, note?: string): TrailStep {
  return { round, stageId, label, actor, model, outcome, at, duration, note };
}

export const TICKETS: FlowTicket[] = [
  // The default flow: what every workspace has today, drawn.
  { ref: "APP-60", title: "Rename the Settings sections", flowId: "default", stageId: "build", state: "working", round: 1, holder: "claude", since: "22m", pr: { number: 220, state: "draft", checks: "pending" }, trail: [step(1, "build", "Work", "claude · session 1a2b", "Opus 5.5", "running", "09:48", "22m so far")] },
  { ref: "APP-58", title: "Document the queue policy", flowId: "default", stageId: "review", state: "working", round: 1, holder: "codex", since: "4m", trail: [step(1, "build", "Work", "claude · session 8e8e", "Sonnet 5.5", "next", "09:10", "40m"), step(1, "review", "Adversarial review", "codex · session 3c3c", undefined, "running", "10:06", "4m so far")] },
  { ref: "APP-57", title: "Show the branch under the status", flowId: "default", stageId: "approve", state: "needs_you", round: 1, holder: "VP", since: "2h", pr: { number: 218, state: "open", checks: "passing" }, trail: [step(1, "build", "Work", "claude · session 6f6f", "Opus 5.5", "next", "07:40", "52m"), step(1, "review", "Adversarial review", "claude · session 9a9a", "Opus 5.5", "pass", "08:32", "8m", "No findings."), step(1, "approve", "In review", "VP", undefined, "waiting", "08:40", "2h", "Ready for you: PR #218, checks passing.")] },
  // The Feature flow.
  { ref: "APP-48", title: "Archive a workspace from Settings", flowId: "feature", stageId: "intake", state: "working", round: 1, holder: "claude", since: "4m", trail: [step(1, "intake", "Intake", "claude · session e1e1", "Fable 5.2", "running", "10:09", "4m so far")] },
  { ref: "APP-47", title: "Weekly digest email", flowId: "feature", stageId: "author", state: "waiting", round: 1, holder: "ticket author", since: "2h", trail: [step(1, "intake", "Intake", "claude · session b2b2", "Fable 5.2", "needs_info", "08:11", "2m", "Asked on the ticket: daily or weekly, and to whom?"), step(1, "author", "Ticket author", "author", undefined, "waiting", "08:13", "2h")] },
  { ref: "APP-41", title: "Export the audit log as CSV", flowId: "feature", stageId: "build", state: "working", round: 2, holder: "claude", since: "18m", pr: { number: 214, state: "draft", checks: "pending" }, surfaces: ["ui", "data"], trail: LOG_EXPORT_TRAIL },
  { ref: "APP-42", title: "Filter the queue by label", flowId: "feature", stageId: "checks", state: "working", round: 1, holder: "claude", since: "1m", pr: { number: 215, state: "draft", checks: "pending" }, trail: [step(1, "intake", "Intake", "claude · session d4d4", "Fable 5.2", "pass", "09:20", "2m"), step(1, "build", "Build", "claude · session f5f5", "Opus 5.5", "next", "09:22", "47m"), step(1, "checks", "Checks", "claude · session f5f5", undefined, "running", "10:09", "1m so far")] },
  { ref: "APP-44", title: "Rate-limit password reset requests", flowId: "feature", stageId: "review", state: "working", round: 1, holder: "claude", since: "7m", pr: { number: 213, state: "draft", checks: "passing" }, surfaces: ["security"], trail: [step(1, "intake", "Intake", "claude · session 1f1f", "Fable 5.2", "pass", "08:40", "2m", "Risk high: the security review is required."), step(1, "build", "Build", "claude · session 2e2e", "Opus 5.5", "next", "08:42", "1h 4m"), step(1, "checks", "Checks", "claude · session 2e2e", undefined, "pass", "09:46", "2m"), step(1, "review", "Code review", "codex · session 3d3d", "default", "pass", "09:48", "5m"), step(1, "review", "Security review", "claude · session 4c4c", "Opus 5.5", "running", "10:06", "7m so far")] },
  { ref: "APP-38", title: "Team invite emails", flowId: "feature", stageId: "approve", state: "needs_you", round: 3, holder: "VP", since: "16h", pr: { number: 212, state: "open", checks: "passing" }, surfaces: ["security"], trail: INVITES_TRAIL },
  { ref: "APP-39", title: "Keep the newer title when two devices rename a workspace", flowId: "feature", stageId: "approve", state: "needs_you", round: 3, holder: "VP", since: "1d", pr: { number: 209, state: "draft", checks: "passing" }, trail: ESCALATED_TRAIL },
  { ref: "APP-36", title: "Show the sync state in the sidebar", flowId: "feature", stageId: "merged", state: "done", round: 1, holder: "VP", since: "3h", pr: { number: 207, state: "merged", checks: "passing" }, trail: [step(1, "intake", "Intake", "claude · session 5b5b", "Fable 5.2", "pass", "Sat 14:00", "2m"), step(1, "build", "Build", "claude · session 6a6a", "Opus 5.5", "next", "14:02", "39m"), step(1, "checks", "Checks", "claude · session 6a6a", undefined, "pass", "14:41", "2m"), step(1, "review", "Code review", "codex · session 7979", "default", "pass", "14:43", "5m"), step(1, "approve", "Approve", "VP", undefined, "pass", "Sun 07:12", "16h", "Merged PR #207.")] },
  { ref: "APP-45", title: "Two-column layout for the settings dialog", flowId: "feature", stageId: "review", state: "working", round: 1, holder: "claude", since: "3m", pr: { number: 216, state: "draft", checks: "passing" }, surfaces: ["ui"], trail: [step(1, "intake", "Intake", "claude · session 8888", "Fable 5.2", "pass", "09:10", "2m"), step(1, "build", "Build", "claude · session 9797", "Opus 5.5", "next", "09:12", "51m"), step(1, "checks", "Checks", "claude · session 9797", undefined, "pass", "10:03", "2m"), step(1, "review", "Code review", "codex · session a6a6", "default", "pass", "10:05", "4m"), step(1, "review", "UI review", "claude · session b5b5", "Sonnet 5.5", "running", "10:10", "3m so far")] },
  // The Bug fix flow.
  { ref: "APP-49", title: "Crash when a milestone has no target date", flowId: "bugfix", stageId: "build", state: "working", round: 1, holder: "claude", since: "12m", trail: [step(1, "repro", "Reproduce", "codex · session c4c4", "default", "pass", "09:40", "9m", "Failing test: milestone-dates.test.ts › no target."), step(1, "build", "Fix", "claude · session d3d3", "Opus 5.5", "running", "09:58", "12m so far")] },
];

export const OUTCOME_WORDS: Record<Outcome, string> = {
  next: "",
  pass: "pass",
  changes: "changes",
  fail: "fail",
  needs_info: "needs info",
  reject: "reject",
  escalate: "escalate",
};

export const PROVIDER_WORDS: Record<Provider, string> = { claude: "Claude", codex: "Codex", custom: "Custom" };

/**
 * What the claiming agent is handed at a stage: the text `staple checkout` / `get_task` would
 * print. This is the whole interface between a flow and the agent.
 */
export function agentBrief(flow: Flow, ticket: FlowTicket): string {
  const stage = flow.stages.find((entry) => entry.id === ticket.stageId);
  if (!stage) return "";
  const out = flow.edges.filter((edge) => edge.from === stage.id);
  const open = ticket.trail.flatMap((entry) => entry.findings ?? []).filter((finding) => finding.disposition === "fix here" && finding.resolution === `round ${ticket.round}`);
  const lines = [
    `$ staple checkout ${ticket.ref}`,
    `flow      ${flow.name} (${flow.scope.label}) · stage ${stage.name} · round ${ticket.round} of ${flow.roundCap}`,
  ];
  if (stage.instructions) lines.push(`do        ${stage.instructions}`);
  if (open.length) lines.push(`findings  ${open.length} to fix: ${open.map((finding) => finding.text).join("; ")}`);
  if (stage.command) lines.push(`run       ${stage.command}`);
  if (stage.suggest) lines.push(`suggested ${PROVIDER_WORDS[stage.suggest.provider]} · ${stage.suggest.model} (your call)`);
  if (stage.independence) lines.push(`review    by ${stage.independence === "session" ? "a new session, not the one that built it" : "another provider than the builder's"}`);
  if (stage.gates.length) lines.push(`to leave  ${stage.gates.map((gate) => GATE_WORDS[gate].label.toLowerCase()).join(" · ")}`);
  if (out.length) lines.push(`record    ${out.map((edge) => `staple flow ${edge.outcome === "next" ? "done" : edge.outcome.replace("_", "-")} ${ticket.ref}`).join("  |  ")}`);
  return lines.join("\n");
}

/** The definition as text: the document a flow is stored and edited as. */
export function flowToYaml(flow: Flow): string {
  const lines: string[] = [];
  lines.push(`flow: ${flow.id}`);
  lines.push(`name: ${flow.name}`);
  lines.push(`applies-to: ${flow.scope.kind === "workspace" ? "workspace" : `${flow.scope.kind} ${flow.scope.label.replace(/^(Kind|Epic|Milestone):? ?/i, "")}`}`);
  lines.push(`round-cap: ${flow.roundCap}`);
  lines.push(`merge: ${flow.merge === "person" ? "person" : "agent-when-gates-pass"}`);
  lines.push("stages:");
  for (const stage of flow.stages) {
    if (stage.kind === "start") continue;
    lines.push(`  - id: ${stage.id}`);
    lines.push(`    kind: ${stage.kind}`);
    lines.push(`    name: ${stage.name}`);
    if (stage.instructions) lines.push(`    instructions: >\n      ${stage.instructions}`);
    if (stage.command) lines.push(`    run: ${stage.command}`);
    if (stage.owner) lines.push(`    owner: ${stage.owner}`);
    if (stage.suggest) lines.push(`    suggest: { provider: ${stage.suggest.provider}, model: ${stage.suggest.model} }`);
    if (stage.independence) lines.push(`    independent-of-build: ${stage.independence === "session" ? "new-session" : "other-provider"}`);
    if (stage.reviewers) {
      lines.push("    reviews:");
      for (const reviewer of stage.reviewers) lines.push(`      - { name: ${reviewer.name}, when: "${reviewer.when}"${reviewer.suggest ? `, suggest: ${reviewer.suggest.provider}` : ""} }`);
    }
    if (stage.gates.length) lines.push(`    gate: [${stage.gates.join(", ")}]`);
    const out = flow.edges.filter((edge) => edge.from === stage.id);
    if (out.length > 0) {
      lines.push("    on:");
      for (const edge of out) lines.push(`      ${edge.outcome === "next" ? "done" : edge.outcome.replace("_", "-")}: ${edge.to}`);
    }
  }
  return lines.join("\n");
}
