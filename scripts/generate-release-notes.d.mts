export const DEFAULT_ANTHROPIC_MODEL: string;
export const DEFAULT_ANTHROPIC_EFFORT: string;
export const SUMMARY_INSTRUCTIONS: string;
export const STRUCTURED_SUMMARY_INSTRUCTIONS: string;

export interface ReleaseCommit {
  subject: string;
  mergeTitle?: string;
  body?: string;
  authorName: string;
}

export interface PullRequestAuthor {
  __typename: string;
  login: string;
  name?: string | null;
}

export interface PullRequestInfo {
  title?: string;
  body: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  author: PullRequestAuthor | null;
}

export interface ReleaseHighlight {
  label: string;
  detail: string;
  commits: number[];
}

export interface StructuredHighlightInput {
  area: string;
  title: string;
  summary: string;
}

export function extractPullRequestNumber(subject: string): number | undefined;
export function isMergePullRequestSubject(subject: string): boolean;
export function effectiveCommitTitle(
  commit: ReleaseCommit,
  pullRequests: ReadonlyMap<number, PullRequestInfo>,
): string;
export function findPreviousStableTag(tags: readonly string[], currentTag: string): string | null;
export function trimPullRequestBody(body: string, limit?: number): string;
export function buildSummaryInput(
  commits: readonly ReleaseCommit[],
  pullRequests: ReadonlyMap<number, PullRequestInfo>,
): string;
export function countContributors(
  commits: readonly ReleaseCommit[],
  pullRequests: ReadonlyMap<number, PullRequestInfo>,
): number;
export function buildReleaseHeader(version: string, changes: number, contributors: number): string;
export function formatReleaseSummary(
  commits: readonly ReleaseCommit[],
  selected: readonly ReleaseHighlight[] | null | undefined,
  pullRequests?: ReadonlyMap<number, PullRequestInfo>,
): string | null;
export function assembleReleaseNotes(
  header: string,
  summary: string,
  fullChangelog: string,
): string;
export function parseAnthropicHighlights(response: unknown): ReleaseHighlight[] | null;
export function parseAnthropicStructuredHighlights(
  response: unknown,
): StructuredHighlightInput[] | null;
export function formatStructuredReleaseNotes(
  version: string,
  selected: readonly StructuredHighlightInput[] | null | undefined,
  options?: { date?: string },
): string | null;
export function draftReleaseNotes(
  version: string,
  commits: readonly ReleaseCommit[],
  pullRequests?: ReadonlyMap<number, PullRequestInfo>,
  options?: { date?: string; commit?: string },
): string;
export function generateStructuredReleaseNotes(options: {
  version: string;
  commits: readonly ReleaseCommit[];
  pullRequests?: ReadonlyMap<number, PullRequestInfo>;
  date?: string;
  commit?: string;
  useAi?: boolean;
  apiKey?: string;
  model?: string;
  effort?: string;
  summarize?: (
    input: string,
    opts: { apiKey: string; model: string; effort: string },
  ) => Promise<StructuredHighlightInput[] | null>;
  log?: (message: string) => void;
}): Promise<{ markdown: string; source: "ai" | "fallback" | "fallback-empty" }>;
