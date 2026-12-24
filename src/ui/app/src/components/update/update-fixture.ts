/** One storyline for the update suites: MacBook Pro on v0.3.0, two releases behind, three workspaces to upgrade, two live runs. */
import type { UpdateView } from "@/lib/update";
import type { ComputersSnapshot, ReleaseNotes, RuntimePoll, UpdatePlan, UpdateStatus } from "@/lib/update-types";

export const NOW = Date.parse("2026-12-10T09:12:00.000Z");
export const OLD_COMMIT = "7662b59".padEnd(40, "0");
export const NEW_COMMIT = "9ccb3ce".padEnd(40, "0");

export const release = (version: string, date: string, titles: readonly [string, string, string][], over: Partial<ReleaseNotes> = {}): ReleaseNotes => ({
  version,
  date,
  highlights: titles.map(([area, title, summary]) => ({ area, title, summary })),
  manualActions: [],
  ...over,
});

export const RELEASES: ReleaseNotes[] = [
  {
    ...release("0.4.0", "2026-12-09", [
      ["Autopilot", "Runs resume after a restart", "A run that was working when Staple restarted picks its ticket up again instead of ending."],
      ["Plan", "Horizons on a timeline", "See every idea against its horizon's dates, and drag one to move it."],
      ["Sync", "Conflicts you can read", "A conflict shows both versions side by side with the fields that differ marked."],
      ["CLI", "Faster next on long queues", "Picking the next task reads one index instead of the whole queue."],
    ]),
  },
  release("0.3.1", "2026-12-01", [
    ["Sync", "Offline edits merge field by field", "Two computers that changed different fields of one task while apart no longer conflict."],
    ["Web UI", "The task list opens sooner", "The first screen of a large workspace draws before the full read returns."],
  ]),
];
RELEASES[0]!.highlights[1]!.docsPath = "/docs/plan";

const databases = ["staple", "exercises-api", "pinecone"].map((slug) => ({ kind: "workspace" as const, slug, fromSchema: 30, toSchema: 31 }));
const liveRuns = [
  { workspace: "staple", runId: "r1", ticket: "APP-412" },
  { workspace: "exercises-api", runId: "r2", ticket: "EXA-98" },
];
const servers = [{ pid: 71, port: 4440, mode: "hub" as const, version: "0.3.0" }];

export const preflight = { schemaRises: true, requiredBytes: 9e7, availableBytes: 9e10, liveRuns, isHostIdle: false, databases, servers, workers: [] };

export function updateStatus(over: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    state: "available",
    running: { version: "0.3.0", commit: OLD_COMMIT, channel: "stable", workspaceSchema: 30 },
    selected: { version: "0.3.0", commit: OLD_COMMIT, channel: "stable" },
    externalSwap: null,
    installMode: "managed",
    canSelfUpdate: true,
    manualCommand: null,
    hostName: "MacBook Pro",
    nodeVersion: "22.11.0",
    config: {
      check: true, checkAnsweredAt: "2026-11-02T08:00:00.000Z", checkConsentedAt: "2026-11-02T08:00:00.000Z", channel: "stable", mode: "download_then_ask",
      idleWindow: { start: "02:00", end: "05:00" }, followHub: false, retainVersions: 5, registry: "https://registry.npmjs.org", requireSignatures: true,
    },
    consent: "on",
    latest: { version: "0.4.0", commit: NEW_COMMIT, channel: "stable", dist: { unpackedSize: 4.8 * 1024 * 1024, integrity: "sha512-x" }, derived: { skillSha256: "new" } },
    releases: RELEASES,
    installedReleases: [],
    docsOrigin: "https://docs.example/staple",
    available: true,
    progress: null,
    lock: null,
    lastRollback: null,
    skippedVersion: null,
    snoozedUntil: null,
    dismissedNoticeVersion: null,
    updatedBannerUntil: null,
    downloadedRelease: null,
    lastCheckedAt: "2026-12-10T09:12:00.000Z",
    checkFailed: false,
    preflightSummary: preflight,
    blockers: [],
    warnings: [],
    skills: {
      bundled: { version: "0.3.0" },
      skills: [
        { harness: "claude", path: "/Users/vp/.claude/skills/staple", classification: "managed", reason: "installed by Staple", version: "0.3.0", sha256: "old", current: true },
        { harness: "codex", path: "/Users/vp/.codex/skills/staple", classification: "modified", reason: "changed since Staple installed it", version: "0.3.0", sha256: "mine", current: false },
        { harness: "agents", path: "/Users/vp/.agents/skills/staple", classification: "foreign", reason: "a link", version: null, sha256: "x", current: false },
      ],
      repoLocal: [{ workspace: "exercises-api", harness: "claude", path: "/Users/vp/code/exercises-api/.claude/skills/staple", current: false }],
    },
    installedVersions: [
      { version: "0.3.0", installedAt: "2026-11-24T16:58:00.000Z", isCurrent: true, isPrevious: false, commit: OLD_COMMIT, schema: 30, sizeBytes: 22e6 },
      { version: "0.2.4", installedAt: "2026-11-12T02:14:00.000Z", isCurrent: false, isPrevious: true, commit: "3c5c44c".padEnd(40, "0"), schema: 29, sizeBytes: 21e6 },
      ...["0.2.3", "0.2.2", "0.2.1", "0.2.0", "0.1.9", "0.1.8", "0.1.7"].map((version, at) => ({
        version, installedAt: `2026-10-${20 - at}T10:00:00.000Z`, isCurrent: false, isPrevious: false, commit: null, schema: 28, sizeBytes: 21e6,
      })),
    ],
    history: [
      { id: "h1", at: "2026-11-24T16:58:00.000Z", trigger: "settings", fromVersion: "0.2.4", toVersion: "0.3.0", durationMs: 41_000, outcome: "installed", migratedWorkspaces: ["staple", "exercises-api", "pinecone"], skillsUpdated: [] },
      { id: "h2", at: "2026-11-12T02:14:00.000Z", trigger: "policy", fromVersion: "0.2.3", toVersion: "0.2.4", durationMs: 29_000, outcome: "installed", migratedWorkspaces: [], skillsUpdated: [] },
      { id: "h3", at: "2026-11-03T20:52:00.000Z", trigger: "settings", fromVersion: "0.2.2", toVersion: "0.2.3", durationMs: 33_000, outcome: "installed", migratedWorkspaces: [], skillsUpdated: [] },
      { id: "h4", at: "2026-11-03T20:40:00.000Z", trigger: "settings", fromVersion: "0.2.2", toVersion: "0.2.3", durationMs: 52_000, outcome: "rolled_back", migratedWorkspaces: [], skillsUpdated: [], error: "timed out" },
      { id: "h5", at: "2026-10-20T10:00:00.000Z", trigger: "cli", fromVersion: "0.2.1", toVersion: "0.2.2", durationMs: 30_000, outcome: "failed", migratedWorkspaces: [], skillsUpdated: [], error: "Tarball sha512 integrity mismatch." },
    ],
    ...over,
  };
}

export const runtimePoll = (over: Partial<RuntimePoll> = {}): RuntimePoll => ({
  version: "0.3.0", commit: OLD_COMMIT, channel: "stable", selectedVersion: "0.3.0", selectedCommit: OLD_COMMIT, state: "available", restartAnnounced: null, ...over,
});

export const TICKET = { id: "ticket-1", digest: "digest-1", expiresAt: "2026-12-10T09:17:00.000Z" };

export function updatePlan(over: Partial<UpdatePlan> = {}): UpdatePlan {
  const status = updateStatus();
  return {
    ...preflight,
    operation: "install",
    targetVersion: "0.4.0",
    current: status.running,
    release: status.latest!,
    config: status.config,
    blockers: [],
    warnings: [],
    skillPlan: {
      items: [
        { action: "will_update", harness: "claude", path: "/Users/vp/.claude/skills/staple", classification: "managed", reason: "installed by Staple" },
        { action: "kept_modified", harness: "codex", path: "/Users/vp/.codex/skills/staple", classification: "modified", reason: "changed since Staple installed it" },
        { action: "untouched_foreign", harness: "agents", path: "/Users/vp/.agents/skills/staple", classification: "foreign", reason: "a link" },
      ],
    },
    ...over,
  };
}

/** A page's update view standing in `state`. */
export function updateViewOf(over: Partial<UpdateView> & { status?: UpdateStatus | null } = {}): UpdateView {
  const status = over.status === undefined ? updateStatus(over.state ? { state: over.state } : {}) : over.status;
  return {
    runtime: null, progress: status?.progress ?? null, state: status?.state ?? null, restart: null, startedHere: null, jobStartedAt: null, checking: false, checkProblem: null,
    ...over,
    status,
  };
}

const runtime = {
  channel: "stable" as const, installMode: "managed" as const, nodeMajor: 22, workspaceSchema: 30, following: true, schemaAheadWorkspaces: null,
  targetVersion: null, errorCode: null, reportedAt: "2026-12-10T09:00:00.000Z",
};
const ago = (minutes: number) => NOW - minutes * 60_000;

/** Five computers: this one, one whose sync is paused, one updating, one switched off, one that shares nothing. */
export const COMPUTERS: ComputersSnapshot = {
  policy: {
    mode: "auto", channel: "stable", target: "0.4.0", installWindow: { start: "02:00", end: "05:00" }, priorityDeviceId: null, triggerNonce: 3, revision: 7,
    updatedAt: "2026-12-09T09:00:00.000Z", updatedByDeviceId: "mac",
  },
  devices: [
    { deviceId: "box", label: "Work box", lastSeenAt: ago(30), runtime: null },
    { deviceId: "node", label: "vpnode01", lastSeenAt: ago(1), runtime: { ...runtime, version: "0.3.0", platformFamily: "linux", updateState: "preparing", targetVersion: "0.4.0" } },
    { deviceId: "travel", label: "Travel laptop", lastSeenAt: ago(3 * 24 * 60), runtime: { ...runtime, version: "0.3.0", platformFamily: "macos", updateState: "current" } },
    { deviceId: "home", label: "Home desktop", lastSeenAt: ago(12), runtime: { ...runtime, version: "0.3.0", platformFamily: "macos", updateState: "waiting", targetVersion: "0.4.0", schemaAheadWorkspaces: [{ slug: "staple" }, { slug: "exercises-api" }] } },
    { deviceId: "mac", label: "MacBook Pro", lastSeenAt: ago(2), runtime: { ...runtime, version: "0.4.0", platformFamily: "macos", updateState: "current" } },
    { deviceId: "tower", label: "Attic tower", lastSeenAt: ago(5), runtime: { ...runtime, version: "0.4.0", platformFamily: "windows", updateState: "current" } },
  ],
  status: "ok",
  fetchedAt: "2026-12-10T09:10:00.000Z",
  selfDeviceId: "mac",
};
