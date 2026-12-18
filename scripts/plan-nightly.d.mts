export const STABLE_TAG_RE: RegExp;
export const STABLE_VERSION_RE: RegExp;
export const NIGHTLY_VERSION_RE: RegExp;

export interface SemverTuple {
  major: number;
  minor: number;
  patch: number;
}

export interface NightlyPlan {
  shouldPublish: boolean;
  reason: "already-published-nightly" | "no-commits-since-stable" | "forced" | "new-commits";
  channel: "nightly";
  distTag: "nightly";
  version: string | null;
  tag: string | null;
  commit: string;
  latestStableTag: string | null;
  lastNightlyCommit: string | null;
}

export function parseStableVersion(version: string): SemverTuple | null;
export function parseStableTag(tag: string): SemverTuple | null;
export function compareSemver(a: SemverTuple, b: SemverTuple): number;
export function findLatestStableTag(tags: readonly string[]): string | null;
export function nextMinorBase(latestStableTag: string | null, fallbackVersion?: string): string;
export function formatUtcDate(now?: Date): string;
export function computeNextNightlyVersion(options: {
  baseVersion: string;
  dateStamp: string;
  publishedVersions?: readonly string[];
}): string;
export function planNightly(options: {
  headSha: string;
  latestStableTag?: string | null;
  latestStableSha?: string | null;
  fallbackVersion?: string;
  lastNightlyCommit?: string | null;
  publishedVersions?: readonly string[];
  now?: Date;
  force?: boolean;
}): NightlyPlan;
