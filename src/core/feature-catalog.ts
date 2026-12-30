/**
 * Canonical feature catalog for Staple's landing page (`Blend.tsx`) and `/features` matrix.
 *
 * Editorial rules (enforced by `test/feature-catalog.test.ts`):
 * - Every public entry is scored internally on three 1–3 axes:
 *     - `fundamentals`: direct fit with Staple's local-first agent execution thesis
 *     - `cohesion`: compounds existing primitives (tickets, deps, queue, gates, milestones, runs)
 *     - `importance`: pre-install leverage when someone evaluates Staple
 * - Total 8–9 = `core` (featured on the landing page's "What's in staple" band).
 * - Total 6–7 = `capability` (shown on `/features` alongside Core).
 * - Total <= 5 = excluded from the public matrix (recorded in `EXCLUDED_FEATURES` so
 *   plumbing, telemetry, and distribution hygiene never silently creep onto the site).
 * - Every active flag in `src/core/labs-registry.ts` must appear either in `FEATURES`
 *   (with matching `labFlag` and `status: 'labs'`) or in `EXCLUDED_FEATURES`.
 */

export type PillarId = 'execution' | 'control' | 'planning' | 'ecosystem';
export type FeatureStatus = 'shipped' | 'labs' | 'next';
export type Surface = 'CLI' | 'MCP' | 'UI' | 'Sync';
export type ScoreValue = 1 | 2 | 3;

export interface FeatureScores {
  /** Direct fit with Staple's core thesis (durable, local-first execution layer). */
  fundamentals: ScoreValue;
  /** Compounds existing primitives (tickets, deps, queue, gates, milestones, runs). */
  cohesion: ScoreValue;
  /** Pre-install adoption leverage (why someone chooses Staple). */
  importance: ScoreValue;
}

export interface PillarSpec {
  id: PillarId;
  num: string;
  name: string;
  subtitle: string;
}

export interface FeatureEntry {
  id: string;
  pillar: PillarId;
  name: string;
  summary: string;
  status: FeatureStatus;
  surfaces: Surface[];
  doc: string;
  docLabel: string;
  /** Optional internal ticket or idea reference (e.g. `I-STA-9`, `STA-713`). */
  ref?: string;
  /** Must match an active id in `src/core/labs-registry.ts` when `status === 'labs'`. */
  labFlag?: string;
  /** Internal ranking metadata — never rendered in public visitor UI. */
  scores: FeatureScores;
}

export interface ExcludedEntry {
  ref: string;
  name: string;
  labFlag?: string;
  scores: {fundamentals: number; cohesion: number; importance: number};
  reason: string;
}

export const MAX_FEATURES_PER_PILLAR = 6;
export const LANDING_ITEMS_PER_PILLAR = 3;

export const PILLARS: PillarSpec[] = [
  {
    id: 'execution',
    num: '01',
    name: 'Core execution',
    subtitle: 'Plans become durable, resumable agent work',
  },
  {
    id: 'control',
    num: '02',
    name: 'Control and safety',
    subtitle: 'Stay in the loop without babysitting',
  },
  {
    id: 'planning',
    num: '03',
    name: 'Planning and coordination',
    subtitle: 'From an idea to multi-repo releases',
  },
  {
    id: 'ecosystem',
    num: '04',
    name: 'Visibility and ecosystem',
    subtitle: 'Cost, impact, and your team’s tracker',
  },
];

export const FEATURES: FeatureEntry[] = [
  // 01 Core execution
  {
    id: 'plans-tickets',
    pillar: 'execution',
    name: 'Plans become epics and tickets',
    summary: 'Store the plan on the epic; each step becomes a ticket with dependencies and full context.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/plans-to-tickets',
    docLabel: 'Plans become tickets',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },
  {
    id: 'handoff',
    pillar: 'execution',
    name: 'Atomic claims and handoff',
    summary: 'Two agents never take the same ticket; worklogs let a new session resume where a dead one stopped.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/handoff',
    docLabel: 'Handoff and resume',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },
  {
    id: 'one-store',
    pillar: 'execution',
    name: 'Local-first SQLite store',
    summary: 'One file per repository shared by the CLI, MCP server, and the live local web UI.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/why-staple',
    docLabel: 'Why staple',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },
  {
    id: 'pickup-queue',
    pillar: 'execution',
    name: 'Dependency-aware pickup queue',
    summary: 'Set the order agents take work in. Blockers hold pickup. An agreed contract lets an agent start speculative work while the producer finishes.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/queue',
    docLabel: 'The pickup queue',
    scores: {fundamentals: 3, cohesion: 3, importance: 2},
  },
  {
    id: 'file-overlaps',
    pillar: 'execution',
    name: 'File overlaps',
    summary: 'Warn or hold at pickup when two tickets may change the same files. During work, see shared files and choose Defer or Proceed anyway.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/queue#file-overlaps',
    docLabel: 'Check file overlaps',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },
  {
    id: 'mcp-apps',
    pillar: 'execution',
    name: 'In-thread views (MCP Apps)',
    summary: 'Inspect ticket cards, live milestone progress, and the pickup queue right inside the agent chat.',
    status: 'shipped',
    surfaces: ['MCP'],
    doc: '/docs/mcp-apps',
    docLabel: 'Views in the thread',
    ref: 'STA-713',
    scores: {fundamentals: 2, cohesion: 3, importance: 2},
  },

  // 02 Control and safety
  {
    id: 'approval-gates',
    pillar: 'control',
    name: 'Approval gates',
    summary: 'Hold an epic on a named person; no agent can start gated work until you approve or send it back.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/approval-gates',
    docLabel: 'Approval gates',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },
  {
    id: 'autopilot',
    pillar: 'control',
    name: 'Autopilot runs and budgets',
    summary: 'One agent works a scope ticket after ticket within count, time, and rate-limit caps. You merge, unless a flow you publish lets the agent.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/runs',
    docLabel: 'Autopilot runs',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },
  {
    id: 'agent-hooks',
    pillar: 'control',
    name: 'Agent session and stop hooks',
    summary: 'Link coding sessions to claimed tickets, verify stop events, and catch missed handoffs.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP'],
    doc: '/docs/agent-hooks',
    docLabel: 'Agent hooks',
    ref: 'STA-730',
    scores: {fundamentals: 2, cohesion: 3, importance: 2},
  },
  {
    id: 'agent-flows',
    pillar: 'control',
    name: 'Configurable agent flows',
    summary: 'Draw the stages a ticket goes through, such as build, review and your approval. Staple refuses to move a ticket on until the stage’s gates are met. An independent review gate catches an agent that reviews its own work by accident. Staple itself never merges.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/flows',
    docLabel: 'Agent flows',
    ref: 'I-STA-3',
    scores: {fundamentals: 2, cohesion: 3, importance: 3},
  },
  {
    id: 'retract-output',
    pillar: 'control',
    name: 'Retract mistaken agent output',
    summary: 'Take back a mistaken comment, document, ticket or scaffold, or one actor’s work in a time window. Agents stop reading it, the history stays, and comments, documents and tickets can be restored.',
    status: 'labs',
    labFlag: 'retraction',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/working-a-ticket#correcting-a-mistake',
    docLabel: 'Correcting a mistake',
    ref: 'I-STA-10',
    scores: {fundamentals: 2, cohesion: 3, importance: 2},
  },
  {
    id: 'pages',
    pillar: 'control',
    name: 'Pages',
    summary: 'Keep workspace documents current on this computer. Link work to the latest text or pin the revision it relied on.',
    status: 'labs',
    labFlag: 'pages',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/configuration#labs-experiments',
    docLabel: 'Labs experiments',
    scores: {fundamentals: 2, cohesion: 3, importance: 2},
  },

  // 03 Planning and coordination
  {
    id: 'milestones',
    pillar: 'planning',
    name: 'Milestones and evidence goals',
    summary: 'Gather epics and tickets under a target date with acceptance criteria judged by evidence.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/milestones',
    docLabel: 'Milestones and goals',
    scores: {fundamentals: 3, cohesion: 3, importance: 2},
  },
  {
    id: 'idea-planning',
    pillar: 'planning',
    name: 'Idea-to-shipped planning',
    summary: 'Capture ideas, shape plans on Now and Next horizons, and scaffold directly into epics and tasks.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/plan',
    docLabel: 'Planning',
    scores: {fundamentals: 3, cohesion: 3, importance: 2},
  },
  {
    id: 'coordination',
    pillar: 'planning',
    name: 'Cross-workspace coordination',
    summary: 'Connect milestone streams across repos with typed dependencies. Start on contract agreement. Flow gates check sources, verification and checkpoints due for re-verification.',
    status: 'labs',
    labFlag: 'coordination',
    surfaces: ['CLI', 'MCP', 'UI', 'Sync'],
    doc: '/docs/milestones',
    docLabel: 'Milestones and goals',
    ref: 'I-STA-9',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },
  {
    id: 'unified-workflow',
    pillar: 'planning',
    name: 'Tasks, Features and Milestones view',
    summary: 'Organise the web app around Tasks, Features, and Milestones with Graph, Roadmap, and Timeline lenses.',
    status: 'labs',
    labFlag: 'unifiedWorkflow',
    surfaces: ['UI'],
    doc: '/docs/unified-workflow',
    docLabel: 'Tasks, Features and Milestones',
    ref: 'STA-694',
    scores: {fundamentals: 2, cohesion: 3, importance: 2},
  },
  {
    id: 'coord-drift',
    pillar: 'planning',
    name: 'Source reviews and follow-ups',
    summary: 'Track source revisions from repository paths, release tags, ticket outcomes or manual bumps. Drafts show “May be behind”. Confirmed changes to watched paths show “Behind” and prompt the claimant or queue a review. Verify, file a follow-up or mark “Not affected”. Protocol 6 sync carries pins and verdicts.',
    status: 'labs',
    labFlag: 'coordination',
    surfaces: ['CLI', 'MCP', 'UI', 'Sync'],
    doc: '/docs/milestones#review-watched-paths',
    docLabel: 'Review watched paths',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },
  {
    id: 'coord-orchestration',
    pillar: 'planning',
    name: 'Grouped milestone runs',
    summary: 'Run each workspace’s part of a shared milestone. Watch the streams together in Autopilot, pause or stop them all, and check the goal in the owning workspace.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/runs#run-a-milestone-across-workspaces',
    docLabel: 'Run a milestone across workspaces',
    ref: 'I-STA-9',
    scores: {fundamentals: 3, cohesion: 3, importance: 3},
  },

  // 04 Visibility and ecosystem
  {
    id: 'integrations',
    pillar: 'ecosystem',
    name: 'Tracker links and inbox triage',
    summary: 'Read-only links and triage for GitHub, Linear, Azure DevOps, ClickUp, monday.com, and Jira.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/integrations',
    docLabel: 'Provider integrations',
    ref: 'STA-743',
    scores: {fundamentals: 3, cohesion: 2, importance: 3},
  },
  {
    id: 'plugins',
    pillar: 'ecosystem',
    name: 'Plugins',
    summary: 'Add commands, send notifications when tasks change and connect read-only issue services. Choose which workspace access to grant.',
    status: 'shipped',
    surfaces: ['CLI', 'MCP', 'UI'],
    doc: '/docs/plugins',
    docLabel: 'Use a plugin',
    scores: {fundamentals: 2, cohesion: 2, importance: 2},
  },
  {
    id: 'budget-analytics',
    pillar: 'ecosystem',
    name: 'Estimates, budget and ROI analytics',
    summary: 'Measure agent hours and calibration, watch provider rate limits, and model return on AI spend.',
    status: 'shipped',
    surfaces: ['CLI', 'UI'],
    doc: '/docs/analytics',
    docLabel: 'Analytics',
    scores: {fundamentals: 2, cohesion: 3, importance: 3},
  },
  {
    id: 'hub-sync',
    pillar: 'ecosystem',
    name: 'Multi-repo hub and optional sync',
    summary: 'Manage repositories in one place. Connect computers to a sync service you trust, including one you host yourself.',
    status: 'shipped',
    surfaces: ['CLI', 'UI', 'Sync'],
    doc: '/docs/cloud-sync',
    docLabel: 'Cloud sync',
    scores: {fundamentals: 2, cohesion: 3, importance: 2},
  },
  {
    id: 'self-hosted-sync',
    pillar: 'ecosystem',
    name: 'Self-hosted sync',
    summary: 'Run sync and remote backups on your own server with Docker or Node. Move from Cloudflare without re-enrolling devices.',
    status: 'shipped',
    surfaces: ['CLI', 'Sync'],
    doc: '/docs/self-hosting',
    docLabel: 'Self-hosting sync',
    scores: {fundamentals: 2, cohesion: 2, importance: 3},
  },
  {
    id: 'tracker-writeback',
    pillar: 'ecosystem',
    name: 'Tracker write-back',
    summary: 'Send updates from staple back to your team’s issue tracker.',
    status: 'next',
    surfaces: ['CLI'],
    doc: '/docs/integrations',
    docLabel: 'Provider integrations',
    scores: {fundamentals: 2, cohesion: 2, importance: 3},
  },
];

export const EXCLUDED_FEATURES: ExcludedEntry[] = [
  {
    ref: 'I-STA-17',
    name: 'In-app auto updates and release highlights',
    scores: {fundamentals: 1, cohesion: 1, importance: 1},
    reason: 'Distribution hygiene users expect to work quietly; highlighting it adds noise.',
  },
  {
    ref: 'I-STA-8',
    name: 'PostHog walkthrough analytics',
    scores: {fundamentals: 1, cohesion: 1, importance: 0},
    reason: 'Internal product telemetry with no user-facing capability.',
  },
  {
    ref: 'STA-671',
    name: 'Labs feature flag registry',
    scores: {fundamentals: 1, cohesion: 2, importance: 1},
    reason: 'Rollout mechanism — shown as the Labs badge on experiments rather than its own row.',
  },
  {
    ref: 'I-STA-7',
    name: 'Guided interactive missions (/demo)',
    scores: {fundamentals: 1, cohesion: 2, importance: 2},
    reason: 'Onboarding playground rather than a tracker capability; already linked via Try Staple.',
  },
];

export const ALL_SURFACES: Surface[] = ['CLI', 'MCP', 'UI', 'Sync'];

export function featureScore(scores: {fundamentals: number; cohesion: number; importance: number}): number {
  return scores.fundamentals + scores.cohesion + scores.importance;
}

export type FeatureTier = 'core' | 'capability' | 'excluded';

export function featureTier(scores: {fundamentals: number; cohesion: number; importance: number}): FeatureTier {
  const total = featureScore(scores);
  if (total >= 8) return 'core';
  if (total >= 6) return 'capability';
  return 'excluded';
}

export function sortFeatures(list: FeatureEntry[]): FeatureEntry[] {
  return [...list].sort(
    (a, b) =>
      featureScore(b.scores) - featureScore(a.scores) ||
      b.scores.fundamentals - a.scores.fundamentals ||
      b.scores.cohesion - a.scores.cohesion,
  );
}
