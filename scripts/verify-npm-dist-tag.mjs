import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PACKAGE_NAME = "staple-cli";
export const DEFAULT_REGISTRY_URL = "https://registry.npmjs.org";
export const DEFAULT_INTERVAL_MS = 10_000;
export const DEFAULT_MAX_ATTEMPTS = 90;
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export function validateExpectations({ version, channel, distTag }) {
  const normalizedVersion = typeof version === "string" ? version.trim() : "";
  if (!normalizedVersion) {
    throw new Error("Expected a non-empty published version to verify.");
  }

  const normalizedChannel = typeof channel === "string" ? channel.trim() : "";
  if (normalizedChannel !== "stable" && normalizedChannel !== "nightly") {
    throw new Error(`Unsupported release channel '${normalizedChannel}' (expected 'stable' or 'nightly').`);
  }

  const resolvedDistTag =
    typeof distTag === "string" && distTag.trim()
      ? distTag.trim()
      : normalizedChannel === "nightly"
        ? "nightly"
        : "latest";

  if (normalizedChannel === "nightly") {
    if (resolvedDistTag !== "nightly" || !normalizedVersion.includes("-nightly.")) {
      throw new Error(
        `Nightly verification guard tripped (distTag=${resolvedDistTag}, version=${normalizedVersion}).`,
      );
    }
  } else if (resolvedDistTag !== "latest" || normalizedVersion.includes("-")) {
    throw new Error(
      `Stable verification guard tripped (distTag=${resolvedDistTag}, version=${normalizedVersion}).`,
    );
  }

  return {
    version: normalizedVersion,
    channel: normalizedChannel,
    distTag: resolvedDistTag,
  };
}

export function buildRegistryUrls(
  registryUrl = DEFAULT_REGISTRY_URL,
  packageName = DEFAULT_PACKAGE_NAME,
  version,
) {
  const base = registryUrl.replace(/\/+$/, "");
  const encodedPkg = encodeURIComponent(packageName);
  const encodedVersion = encodeURIComponent(version);
  return {
    distTagsUrl: `${base}/-/package/${encodedPkg}/dist-tags`,
    manifestUrl: `${base}/${encodedPkg}/${encodedVersion}`,
  };
}

async function fetchJson(url, { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}) {
  try {
    const init = {
      headers: {
        accept: "application/json",
        "cache-control": "no-cache",
      },
    };
    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && typeof AbortSignal?.timeout === "function") {
      init.signal = AbortSignal.timeout(timeoutMs);
    }
    const response = await fetchImpl(url, init);
    if (!response.ok) {
      return { ok: false, status: response.status, error: `HTTP ${response.status}` };
    }
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, status: response.status, error: "invalid JSON response" };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: response.status, error: "unexpected non-object JSON payload" };
    }
    return { ok: true, status: response.status, data: parsed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, status: null, error: message };
  }
}

export async function resolveCurrentDistTagVersion({
  channel = "nightly",
  distTag,
  packageName = DEFAULT_PACKAGE_NAME,
  registryUrl = DEFAULT_REGISTRY_URL,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
} = {}) {
  const normalizedChannel = typeof channel === "string" ? channel.trim() : "";
  if (normalizedChannel !== "stable" && normalizedChannel !== "nightly") {
    throw new Error(`Unsupported release channel '${normalizedChannel}' (expected 'stable' or 'nightly').`);
  }
  const resolvedDistTag =
    typeof distTag === "string" && distTag.trim()
      ? distTag.trim()
      : normalizedChannel === "nightly"
        ? "nightly"
        : "latest";
  const base = registryUrl.replace(/\/+$/, "");
  const distTagsUrl = `${base}/-/package/${encodeURIComponent(packageName)}/dist-tags`;
  const res = await fetchJson(distTagsUrl, { fetchImpl, timeoutMs: requestTimeoutMs });
  if (!res.ok) {
    throw new Error(`Failed to resolve current '${resolvedDistTag}' dist-tag from ${distTagsUrl}: ${res.error}`);
  }
  const current = typeof res.data[resolvedDistTag] === "string" ? res.data[resolvedDistTag].trim() : "";
  if (!current) {
    throw new Error(`npm dist-tag '${resolvedDistTag}' is missing for ${packageName}.`);
  }
  return current;
}

export async function verifyPublishedDistTag({
  version,
  channel,
  distTag,
  packageName = DEFAULT_PACKAGE_NAME,
  registryUrl = DEFAULT_REGISTRY_URL,
  commit = null,
  publishedAt = null,
  intervalMs = DEFAULT_INTERVAL_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  now = () => new Date(),
  log = (message) => console.log(message),
}) {
  const expected = validateExpectations({ version, channel, distTag });

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`maxAttempts must be a positive integer (got ${maxAttempts}).`);
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new Error(`intervalMs must be a non-negative finite number (got ${intervalMs}).`);
  }

  const { distTagsUrl, manifestUrl } = buildRegistryUrls(registryUrl, packageName, expected.version);
  const startedAt = now();
  let lastDetail = "no attempts completed";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const distTagsRes = await fetchJson(distTagsUrl, { fetchImpl, timeoutMs: requestTimeoutMs });
    if (!distTagsRes.ok) {
      lastDetail = `dist-tags request failed (${distTagsRes.error})`;
      log(`attempt ${attempt}/${maxAttempts}: ${lastDetail}; waiting...`);
    } else {
      const tags = distTagsRes.data;
      const actual = typeof tags[expected.distTag] === "string" ? tags[expected.distTag] : "";
      const latest = typeof tags.latest === "string" ? tags.latest : "";

      if (expected.channel === "nightly" && latest === expected.version) {
        throw new Error(
          `FAIL: nightly version ${expected.version} unexpectedly moved npm dist-tag 'latest' (dist-tags: ${JSON.stringify(tags)})`,
        );
      }

      if (actual !== expected.version) {
        lastDetail = `dist-tag '${expected.distTag}' reports '${actual || "(empty)"}', want '${expected.version}'`;
        log(`attempt ${attempt}/${maxAttempts}: ${lastDetail}; waiting...`);
      } else {
        const manifestRes = await fetchJson(manifestUrl, { fetchImpl, timeoutMs: requestTimeoutMs });
        if (!manifestRes.ok) {
          lastDetail = `dist-tag '${expected.distTag}' matched ${expected.version}, but version manifest check failed (${manifestRes.error})`;
          log(`attempt ${attempt}/${maxAttempts}: ${lastDetail}; waiting...`);
        } else if (manifestRes.data.version !== expected.version) {
          lastDetail = `version manifest reported '${String(manifestRes.data.version ?? "")}', want '${expected.version}'`;
          log(`attempt ${attempt}/${maxAttempts}: ${lastDetail}; waiting...`);
        } else {
          const verifiedDate = now();
          const verifiedAt = verifiedDate.toISOString();
          const elapsedMs = Math.max(0, verifiedDate.getTime() - startedAt.getTime());
          const publishedTs = typeof publishedAt === "string" && publishedAt.trim() ? Date.parse(publishedAt) : Number.NaN;
          const propagationLagMs = Number.isFinite(publishedTs)
            ? Math.max(0, verifiedDate.getTime() - publishedTs)
            : null;

          log(
            `OK: npm dist-tag '${expected.distTag}' = ${actual} (latest = ${latest || "(none)"}), manifest HTTP ${manifestRes.status} verified on attempt ${attempt}/${maxAttempts}`,
          );

          return {
            ok: true,
            packageName,
            version: expected.version,
            channel: expected.channel,
            distTag: expected.distTag,
            latest: latest || null,
            commit: typeof commit === "string" && commit.trim() ? commit.trim() : null,
            publishedAt: Number.isFinite(publishedTs) ? new Date(publishedTs).toISOString() : null,
            verifiedAt,
            propagationLagMs,
            attempts: attempt,
            elapsedMs,
          };
        }
      }
    }

    if (attempt < maxAttempts) {
      await sleep(intervalMs);
    }
  }

  throw new Error(
    `FAIL: npm dist-tag '${expected.distTag}' did not verify ${packageName}@${expected.version} after ${maxAttempts} attempt(s) (last status: ${lastDetail})`,
  );
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "n/a";
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = Math.round(totalSeconds - minutes * 60);
  if (remainingSeconds === 60) {
    return `${minutes + 1}m 0s (${totalSeconds.toFixed(1)}s)`;
  }
  return `${minutes}m ${remainingSeconds}s (${totalSeconds.toFixed(1)}s)`;
}

export function formatStepSummary(result) {
  const lines = [
    `### Verified \`${result.packageName}@${result.version}\` on npm`,
    "",
    `- **Channel:** \`${result.channel}\` (npm dist-tag \`@${result.distTag}\`)`,
    `- **Observed \`latest\` dist-tag:** \`${result.latest ?? "none"}\``,
  ];
  if (result.commit) {
    lines.push(`- **Commit:** \`${result.commit}\``);
  }
  if (result.publishedAt) {
    lines.push(`- **Published at:** \`${result.publishedAt}\``);
  }
  lines.push(`- **Verified at:** \`${result.verifiedAt}\``);
  if (result.propagationLagMs !== null) {
    lines.push(`- **Registry propagation lag:** ${formatDuration(result.propagationLagMs)}`);
  }
  lines.push(`- **Verification polling:** ${result.attempts} attempt(s) in ${formatDuration(result.elapsedMs)}`);
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function loadReleaseManifest(manifestPath) {
  const raw = readFileSync(manifestPath, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid release manifest JSON at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Release manifest at ${manifestPath} must be a JSON object.`);
  }
  return {
    version: typeof parsed.version === "string" ? parsed.version : "",
    channel: typeof parsed.channel === "string" ? parsed.channel : "",
    distTag: typeof parsed.distTag === "string" ? parsed.distTag : "",
    commit: typeof parsed.commit === "string" ? parsed.commit : null,
    publishedAt: typeof parsed.publishedAt === "string" ? parsed.publishedAt : null,
  };
}

export function parseCliArgs(argv = process.argv.slice(2), env = process.env) {
  const opts = {
    manifestPath: env.RELEASE_MANIFEST_PATH || "",
    version: env.EXPECTED_VERSION || "",
    channel: env.RELEASE_CHANNEL || "",
    distTag: env.DIST_TAG || "",
    commit: env.EXPECTED_COMMIT || "",
    publishedAt: env.PUBLISHED_AT || "",
    packageName: env.STAPLE_PACKAGE_NAME || DEFAULT_PACKAGE_NAME,
    registryUrl: env.NPM_REGISTRY_URL || DEFAULT_REGISTRY_URL,
    intervalMs: env.VERIFY_INTERVAL_MS ? Number(env.VERIFY_INTERVAL_MS) : DEFAULT_INTERVAL_MS,
    maxAttempts: env.VERIFY_MAX_ATTEMPTS ? Number(env.VERIFY_MAX_ATTEMPTS) : DEFAULT_MAX_ATTEMPTS,
    requestTimeoutMs: env.VERIFY_REQUEST_TIMEOUT_MS
      ? Number(env.VERIFY_REQUEST_TIMEOUT_MS)
      : DEFAULT_REQUEST_TIMEOUT_MS,
    summaryPath: env.GITHUB_STEP_SUMMARY || "",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case "--manifest":
        opts.manifestPath = next();
        break;
      case "--version":
        opts.version = next();
        break;
      case "--channel":
        opts.channel = next();
        break;
      case "--dist-tag":
        opts.distTag = next();
        break;
      case "--commit":
        opts.commit = next();
        break;
      case "--published-at":
        opts.publishedAt = next();
        break;
      case "--package":
        opts.packageName = next();
        break;
      case "--registry":
        opts.registryUrl = next();
        break;
      case "--interval-ms":
        opts.intervalMs = Number(next());
        break;
      case "--max-attempts":
        opts.maxAttempts = Number(next());
        break;
      case "--request-timeout-ms":
        opts.requestTimeoutMs = Number(next());
        break;
      case "--summary-file":
        opts.summaryPath = next();
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2), process.env);
  let manifest = null;
  if (opts.manifestPath) {
    manifest = loadReleaseManifest(opts.manifestPath);
  }

  let version = opts.version || manifest?.version || "";
  let channel = opts.channel || manifest?.channel || "";
  const distTag = opts.distTag || manifest?.distTag || "";
  const commit = opts.commit || manifest?.commit || null;
  const publishedAt = opts.publishedAt || manifest?.publishedAt || null;

  if (!channel && version) {
    channel = version.includes("-nightly.") ? "nightly" : "stable";
  }
  if (!channel) {
    channel = "nightly";
  }
  if (!version) {
    version = await resolveCurrentDistTagVersion({
      channel,
      distTag,
      packageName: opts.packageName,
      registryUrl: opts.registryUrl,
      requestTimeoutMs: opts.requestTimeoutMs,
    });
    console.log(`Resolved current '${channel}' version from npm registry: ${version}`);
  }

  const result = await verifyPublishedDistTag({
    version,
    channel,
    distTag,
    packageName: opts.packageName,
    registryUrl: opts.registryUrl,
    commit,
    publishedAt,
    intervalMs: opts.intervalMs,
    maxAttempts: opts.maxAttempts,
    requestTimeoutMs: opts.requestTimeoutMs,
  });

  if (opts.summaryPath) {
    appendFileSync(opts.summaryPath, formatStepSummary(result), "utf8");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
