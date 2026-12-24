/**
 * What `/api/update*` answers, as the page reads it. The browser cannot import `src/core`, so
 * these are written out here; `components/update/updates-ui.test.tsx` holds them to the server's
 * own types, so a field the server drops or renames stops the type check.
 *
 * Everything that came from the package registry (a highlight's title and summary, an action's
 * detail) is UNTRUSTED TEXT: it is rendered as text and never as markup, and its docs path is
 * resolved only by `docsHref` (lib/update-text.ts).
 */

export type UpdateChannel = "stable" | "nightly";
export type UpdateMode = "notify" | "download_then_ask" | "auto_idle";

export type UpdateState =
  | "unmanaged"
  | "unasked"
  | "off"
  | "on"
  | "current"
  | "available"
  | "blocked"
  | "skipped"
  | "downloading"
  | "preparing"
  | "ready"
  | "waiting"
  | "switching"
  | "restarting"
  | "checking_health"
  | "updated"
  | "failed"
  | "rolled_back"
  | "check_failed";

export interface BuildIdentity {
  channel: UpdateChannel | "dev";
  version: string;
  commit?: string | null;
  workspaceSchema?: number;
  hubSchema?: number;
}

/** What the server says before it goes away for a new runtime. */
export interface RestartAnnouncement {
  targetVersion: string;
  targetCommit: string | null;
  startedAt: string;
}

/** `GET /api/poll` `runtime`: the build that answered, and where an update is. */
export interface RuntimePoll {
  version: string;
  commit: string | null;
  channel: BuildIdentity["channel"];
  selectedVersion: string | null;
  selectedCommit: string | null;
  state: UpdateState;
  restartAnnounced: RestartAnnouncement | null;
}

export interface ReleaseHighlight {
  area: string;
  title: string;
  summary: string;
  docsPath?: string;
}

export interface ReleaseNotes {
  version: string;
  date: string;
  highlights: ReleaseHighlight[];
  manualActions: { title: string; detail: string; command?: string }[];
}

export interface RegistryRelease extends BuildIdentity {
  channel: UpdateChannel;
  dist: { unpackedSize?: number; integrity?: string; signatures?: unknown[]; attestations?: unknown };
  engines?: { node?: string };
  derived?: { skillSha256?: string };
}

export interface UpdateConfig {
  check: boolean;
  checkAnsweredAt: string | null;
  checkConsentedAt: string | null;
  channel: UpdateChannel;
  mode: UpdateMode;
  idleWindow: { start: string; end: string } | null;
  followHub: boolean;
  retainVersions: number;
  registry: string;
  requireSignatures: boolean;
}

export type UpdateConfigPatch = Partial<Pick<UpdateConfig, "check" | "channel" | "mode" | "idleWindow" | "followHub" | "retainVersions">>;

export interface LiveRun {
  workspace: string;
  runId: string;
  ticket: string | null;
}

export type UpdatePhase = "preflight" | "download" | "verify" | "stage" | "rehearse" | "switch" | "skills" | "restart";

/** `<home>/updates/progress.json`. The phase's own facts are optional: not every phase has them. */
export interface UpdateProgress {
  id: string;
  targetVersion: string;
  phase: UpdatePhase;
  /** `running`, `waiting`, `downloaded`, or how it ended: `installed`, `failed`, `cancelled`, `rolled_back`. */
  state: string;
  warnings?: string[];
  error?: string;
  rolledBackTo?: string;
  waitingOnRuns?: LiveRun[];
  checkingHealth?: boolean;
  receivedBytes?: number;
  totalBytes?: number | null;
}

export interface SchemaDelta {
  kind: "hub" | "workspace";
  slug: string;
  fromSchema: number;
  toSchema: number;
}

export interface RunningServer {
  pid: number;
  port: number;
  mode: "hub" | "workspace";
  version: string;
}

export interface WorkerNeed {
  repositoryId: string;
  protocol: number;
  workerProtocolMin: number;
  missing: string[];
}

export type Harness = "claude" | "codex" | "agents";
export type SkillClassification = "managed" | "modified" | "adoptable" | "foreign" | "conflict";

export interface SkillLocation {
  harness: Harness;
  path: string;
  classification: SkillClassification;
  reason: string;
  version: string | null;
  sha256: string;
  current: boolean;
}

export interface SkillDiscovery {
  bundled: { version: string };
  skills: SkillLocation[];
  repoLocal: { workspace: string; harness: Harness; path: string; current: boolean }[];
}

export interface SkillPlanItem {
  action: "will_update" | "will_install" | "already_current" | "kept_modified" | "untouched_foreign" | "blocked_conflict";
  harness: Harness;
  path: string;
  classification: SkillClassification | null;
  reason: string;
}

export interface SkillDiffLine {
  kind: "same" | "add" | "remove";
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

export interface SkillDiff {
  path: string;
  identical: boolean;
  added: number;
  removed: number;
  lines: SkillDiffLine[];
}

export interface InstalledVersion {
  version: string;
  installedAt: string;
  isCurrent: boolean;
  isPrevious: boolean;
  commit: string | null;
  schema: number | null;
  sizeBytes: number;
}

export interface UpdateHistoryEntry {
  id: string;
  at: string;
  trigger: "settings" | "rail" | "cli" | "policy" | "rollback" | "auto";
  fromVersion: string;
  toVersion: string;
  durationMs: number;
  outcome: "installed" | "failed" | "cancelled" | "rolled_back";
  phaseFailed?: UpdatePhase;
  error?: string;
  migratedWorkspaces: string[];
  skillsUpdated: string[];
  rolledBackTo?: string;
}

export interface UpdateRollback {
  updateId: string;
  at: string;
  failedVersion: string;
  rolledBackTo: string;
  error: string;
  migratedWorkspaces: string[];
}

/** What a preview found on this computer, in the short form `GET /api/update` carries. */
export interface PreflightSummary {
  schemaRises: boolean;
  requiredBytes: number;
  availableBytes: number;
  liveRuns: LiveRun[];
  isHostIdle: boolean;
  databases: SchemaDelta[];
  servers: RunningServer[];
  workers: WorkerNeed[];
}

/** `GET /api/update`: local files only, never the network. */
export interface UpdateStatus {
  state: UpdateState;
  running: BuildIdentity;
  selected: BuildIdentity | null;
  /** Another runtime was selected while this one runs: only a restart is missing. */
  externalSwap: { selected: BuildIdentity } | null;
  installMode: "managed" | "npx" | "source";
  canSelfUpdate: boolean;
  manualCommand: string | null;
  hostName: string;
  nodeVersion: string;
  config: UpdateConfig;
  consent: "on" | "off" | "unasked";
  latest: RegistryRelease | null;
  releases: ReleaseNotes[];
  installedReleases: ReleaseNotes[];
  docsOrigin: string;
  available: boolean;
  progress: UpdateProgress | null;
  lock: { startedAt: string; operation: string; targetVersion: string | null } | null;
  lastRollback: UpdateRollback | null;
  skippedVersion: string | null;
  snoozedUntil: string | null;
  dismissedNoticeVersion: string | null;
  updatedBannerUntil: string | null;
  downloadedRelease: { version: string } | null;
  lastCheckedAt: string | null;
  checkFailed: boolean;
  preflightSummary: PreflightSummary | null;
  blockers: string[];
  warnings: string[];
  skills: SkillDiscovery;
  installedVersions: InstalledVersion[];
  history: UpdateHistoryEntry[];
}

/** What applying redeems. It carries no version: the server installs what it previewed. */
export interface UpdateTicket {
  id: string;
  digest: string;
  expiresAt: string;
}

export interface UpdatePlan extends PreflightSummary {
  operation: "install";
  targetVersion: string;
  current: BuildIdentity;
  release: RegistryRelease;
  config: UpdateConfig;
  blockers: string[];
  warnings: string[];
  skillPlan: { items: SkillPlanItem[] } | null;
}

export interface RollbackPlan {
  operation: "rollback";
  current: BuildIdentity;
  targetVersion: string | null;
  previous?: BuildIdentity;
  blockers: string[];
  warnings: string[];
  databases?: SchemaDelta[];
  liveRuns?: LiveRun[];
  servers?: RunningServer[];
}

export interface UpdateApplyRequest {
  ticket: UpdateTicket;
  when?: "now" | "idle";
  skillChoices?: { replaceModified?: string[] };
}

// ---------------------------------------------------------------- your computers

export interface ComputerPolicyInput {
  mode: "off" | "notify" | "auto";
  channel: UpdateChannel;
  /** `latest`, or the one version every computer should run. */
  target: string;
  installWindow?: { start: string; end: string } | null;
  priorityDeviceId?: string | null;
  triggerNonce?: number;
}

export interface ComputerPolicy extends ComputerPolicyInput {
  revision: number;
  triggerNonce: number;
  updatedAt: string;
  updatedByDeviceId: string;
}

export type ComputerUpdateState =
  | "current"
  | "available"
  | "downloading"
  | "preparing"
  | "ready"
  | "waiting"
  | "updating"
  | "updated"
  | "failed"
  | "rolled_back"
  | "blocked"
  | "newer_than_target"
  | "check_failed"
  | "off"
  | "unmanaged";

export interface ComputerRuntime {
  version: string;
  channel: BuildIdentity["channel"];
  installMode: "managed" | "npx" | "source";
  platformFamily: "linux" | "macos" | "windows" | "other";
  nodeMajor: number;
  workspaceSchema: number;
  following: boolean;
  schemaAheadWorkspaces: { slug: string; count?: number }[] | null;
  updateState: ComputerUpdateState;
  targetVersion: string | null;
  errorCode: string | null;
  reportedAt: string;
}

export interface Computer {
  deviceId: string;
  label: string | null;
  lastSeenAt: number | null;
  /** Null when it shares nothing: it does not follow the policy, or is too old to. */
  runtime: ComputerRuntime | null;
}

/** The last answer from the sync service, as this computer kept it. Reading it asks nobody. */
export interface ComputersSnapshot {
  policy: ComputerPolicy | null;
  devices: Computer[];
  status: "ok" | "offline" | "revoked";
  fetchedAt: string | null;
  selfDeviceId: string | null;
}

export type ComputersRefusal = { supported: false; reason: "disconnected" | "worker_lacks_fleet" | "offline" | "revoked" };
export type ComputersAnswer = ({ supported: true } & ComputersSnapshot) | ComputersRefusal;
export type ComputerPolicyAnswer = { supported: true; policy: ComputerPolicy } | ComputersRefusal;
