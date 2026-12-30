export const DEFAULT_PACKAGE_NAME: string;
export const DEFAULT_REGISTRY_URL: string;
export const DEFAULT_INTERVAL_MS: number;
export const DEFAULT_MAX_ATTEMPTS: number;
export const DEFAULT_REQUEST_TIMEOUT_MS: number;

export type ReleaseChannel = "stable" | "nightly";

export interface ValidatedExpectations {
  version: string;
  channel: ReleaseChannel;
  distTag: string;
}

export interface VerifyPublishedDistTagOptions {
  version: string;
  channel: ReleaseChannel | string;
  distTag?: string;
  packageName?: string;
  registryUrl?: string;
  commit?: string | null;
  publishedAt?: string | null;
  intervalMs?: number;
  maxAttempts?: number;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  log?: (message: string) => void;
}

export interface VerifyPublishedDistTagResult {
  ok: true;
  packageName: string;
  version: string;
  channel: ReleaseChannel;
  distTag: string;
  latest: string | null;
  commit: string | null;
  publishedAt: string | null;
  verifiedAt: string;
  propagationLagMs: number | null;
  attempts: number;
  elapsedMs: number;
}

export interface ReleaseManifest {
  version: string;
  channel: string;
  distTag: string;
  commit: string | null;
  publishedAt: string | null;
}

export interface ParsedVerifyCliArgs {
  manifestPath: string;
  version: string;
  channel: string;
  distTag: string;
  commit: string;
  publishedAt: string;
  packageName: string;
  registryUrl: string;
  intervalMs: number;
  maxAttempts: number;
  requestTimeoutMs: number;
  summaryPath: string;
}

export function validateExpectations(options: {
  version: string;
  channel: string;
  distTag?: string;
}): ValidatedExpectations;

export function buildRegistryUrls(
  registryUrl: string | undefined,
  packageName: string | undefined,
  version: string,
): { distTagsUrl: string; manifestUrl: string };

export function resolveCurrentDistTagVersion(options?: {
  channel?: string;
  distTag?: string;
  packageName?: string;
  registryUrl?: string;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<string>;

export function verifyPublishedDistTag(
  options: VerifyPublishedDistTagOptions,
): Promise<VerifyPublishedDistTagResult>;

export function formatDuration(ms: number): string;
export function formatStepSummary(result: VerifyPublishedDistTagResult): string;
export function loadReleaseManifest(manifestPath: string): ReleaseManifest;
export function parseCliArgs(
  argv?: readonly string[],
  env?: Record<string, string | undefined>,
): ParsedVerifyCliArgs;
