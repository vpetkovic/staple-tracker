import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STABLE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const STABLE_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const NIGHTLY_VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-nightly\.(\d{8})\.(0|[1-9]\d*)$/;

export function parseStableVersion(version) {
  const match = STABLE_VERSION_RE.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function parseStableTag(tag) {
  const match = STABLE_TAG_RE.exec(tag);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function findLatestStableTag(tags) {
  let best = null;
  let bestTuple = null;
  for (const tag of tags) {
    const tuple = parseStableTag(tag);
    if (!tuple) continue;
    if (bestTuple === null || compareSemver(tuple, bestTuple) > 0) {
      best = tag;
      bestTuple = tuple;
    }
  }
  return best;
}

export function nextMinorBase(latestStableTag, fallbackVersion = "0.0.0") {
  const tuple = latestStableTag
    ? parseStableTag(latestStableTag)
    : parseStableVersion(fallbackVersion);
  if (!tuple) {
    throw new Error(
      `Cannot compute next minor version from tag ${JSON.stringify(latestStableTag)} or fallback ${JSON.stringify(fallbackVersion)}`,
    );
  }
  return `${tuple.major}.${tuple.minor + 1}.0`;
}

export function formatUtcDate(now = new Date()) {
  const year = String(now.getUTCFullYear()).padStart(4, "0");
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

export function computeNextNightlyVersion({ baseVersion, dateStamp, publishedVersions = [] }) {
  if (!STABLE_VERSION_RE.test(baseVersion)) {
    throw new Error(`Invalid baseVersion for nightly: ${JSON.stringify(baseVersion)}`);
  }
  if (!/^\d{8}$/.test(dateStamp)) {
    throw new Error(`Invalid UTC dateStamp for nightly: ${JSON.stringify(dateStamp)}`);
  }
  const prefix = `${baseVersion}-nightly.${dateStamp}.`;
  let maxSeq = -1;
  for (const published of publishedVersions) {
    if (typeof published !== "string" || !published.startsWith(prefix)) continue;
    const suffix = published.slice(prefix.length);
    if (!/^(0|[1-9]\d*)$/.test(suffix)) continue;
    const seq = Number(suffix);
    if (seq > maxSeq) maxSeq = seq;
  }
  return `${prefix}${maxSeq + 1}`;
}

export function resolveNightlyPreviousRef({
  headSha,
  latestStableTag = null,
  latestStableSha = null,
  lastNightlyCommit = null,
  isAncestor,
}) {
  const normalizedHead = typeof headSha === "string" ? headSha.toLowerCase() : null;
  const normalizedStable = typeof latestStableSha === "string" ? latestStableSha.toLowerCase() : null;
  const normalizedNightly = typeof lastNightlyCommit === "string" ? lastNightlyCommit.toLowerCase() : null;

  if (normalizedNightly && normalizedHead) {
    const reachableFromHead = isAncestor ? isAncestor(normalizedNightly, normalizedHead) : true;
    const subsumedByStable = normalizedStable
      ? normalizedNightly === normalizedStable ||
        (isAncestor ? isAncestor(normalizedNightly, normalizedStable) : false)
      : false;
    if (reachableFromHead && !subsumedByStable) {
      return normalizedNightly;
    }
  }

  return latestStableTag || normalizedStable || null;
}

export function planNightly({
  headSha,
  latestStableTag = null,
  latestStableSha = null,
  fallbackVersion = "0.0.0",
  lastNightlyCommit = null,
  isAncestor,
  publishedVersions = [],
  now = new Date(),
  force = false,
}) {
  if (typeof headSha !== "string" || !/^[0-9a-f]{40}$/i.test(headSha)) {
    throw new Error(`Expected 40-character git commit SHA, got ${JSON.stringify(headSha)}`);
  }
  const normalizedHead = headSha.toLowerCase();
  const normalizedStable = typeof latestStableSha === "string" ? latestStableSha.toLowerCase() : null;
  const normalizedNightly = typeof lastNightlyCommit === "string" ? lastNightlyCommit.toLowerCase() : null;
  const previousRef = resolveNightlyPreviousRef({
    headSha: normalizedHead,
    latestStableTag,
    latestStableSha: normalizedStable,
    lastNightlyCommit: normalizedNightly,
    isAncestor,
  });

  if (!force) {
    if (normalizedNightly && normalizedHead === normalizedNightly) {
      return {
        shouldPublish: false,
        reason: "already-published-nightly",
        channel: "nightly",
        distTag: "nightly",
        version: null,
        tag: null,
        commit: normalizedHead,
        latestStableTag,
        lastNightlyCommit: normalizedNightly,
        previousRef,
      };
    }
    if (normalizedStable && normalizedHead === normalizedStable) {
      return {
        shouldPublish: false,
        reason: "no-commits-since-stable",
        channel: "nightly",
        distTag: "nightly",
        version: null,
        tag: null,
        commit: normalizedHead,
        latestStableTag,
        lastNightlyCommit: normalizedNightly,
        previousRef,
      };
    }
  }

  const baseVersion = nextMinorBase(latestStableTag, fallbackVersion);
  const dateStamp = formatUtcDate(now);
  const version = computeNextNightlyVersion({ baseVersion, dateStamp, publishedVersions });

  return {
    shouldPublish: true,
    reason: force ? "forced" : "new-commits",
    channel: "nightly",
    distTag: "nightly",
    version,
    tag: `v${version}`,
    commit: normalizedHead,
    latestStableTag,
    lastNightlyCommit: normalizedNightly,
    previousRef,
  };
}

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function isGitAncestor(ancestor, descendant) {
  if (!ancestor || !descendant) return false;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function npmViewJson(spec, field, { allowNotFound = false } = {}) {
  try {
    const out = execFileSync("npm", ["view", spec, field, "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (!out) return null;
    return JSON.parse(out);
  } catch (error) {
    const stderr = typeof error?.stderr === "string" ? error.stderr : "";
    if (allowNotFound && /\bE404\b/.test(stderr)) return null;
    throw new Error(`npm view ${spec} ${field} failed: ${stderr.trim() || error.message}`);
  }
}

function queryPublishedRegistryState(packageName) {
  const rawVersions = npmViewJson(packageName, "versions", { allowNotFound: true });
  const publishedVersions = Array.isArray(rawVersions)
    ? rawVersions
    : typeof rawVersions === "string"
      ? [rawVersions]
      : [];

  const distTags = npmViewJson(packageName, "dist-tags", { allowNotFound: true });
  const nightlyVersion =
    distTags && typeof distTags === "object" && typeof distTags.nightly === "string"
      ? distTags.nightly
      : null;

  let lastNightlyCommit = null;
  if (nightlyVersion) {
    const commit = npmViewJson(`${packageName}@${nightlyVersion}`, "staple.commit", {
      allowNotFound: true,
    });
    if (typeof commit === "string" && /^[0-9a-f]{40}$/i.test(commit.trim())) {
      lastNightlyCommit = commit.trim().toLowerCase();
    }
  }

  return { publishedVersions, lastNightlyCommit };
}

function writeGithubOutput(plan) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const lines = [
    `should_publish=${plan.shouldPublish ? "true" : "false"}`,
    `channel=${plan.channel}`,
    `dist_tag=${plan.distTag}`,
    `version=${plan.version ?? ""}`,
    `tag=${plan.tag ?? ""}`,
    `commit=${plan.commit}`,
    `reason=${plan.reason}`,
    `latest_stable_tag=${plan.latestStableTag ?? ""}`,
    `previous_ref=${plan.previousRef ?? ""}`,
  ];
  appendFileSync(outputPath, `${lines.join("\n")}\n`, "utf8");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const force = process.env.FORCE_NIGHTLY === "true" || process.argv.includes("--force");
  const packageName = process.env.STAPLE_PACKAGE_NAME || "staple-cli";

  const headSha = runGit(["rev-parse", "HEAD"]);
  const mergedTagsRaw = runGit(["tag", "--merged", "HEAD", "--list", "v*.*.*"]);
  const mergedTags = mergedTagsRaw ? mergedTagsRaw.split(/\r?\n/).filter(Boolean) : [];
  const latestStableTag = findLatestStableTag(mergedTags);
  const latestStableSha = latestStableTag ? runGit(["rev-list", "-n", "1", latestStableTag]) : null;
  const fallbackVersion = JSON.parse(readFileSync("package.json", "utf8")).version;

  const { publishedVersions, lastNightlyCommit } = queryPublishedRegistryState(packageName);
  const plan = planNightly({
    headSha,
    latestStableTag,
    latestStableSha,
    fallbackVersion,
    lastNightlyCommit,
    isAncestor: isGitAncestor,
    publishedVersions,
    now: new Date(),
    force,
  });

  writeGithubOutput(plan);
  console.log(JSON.stringify(plan, null, 2));
}
