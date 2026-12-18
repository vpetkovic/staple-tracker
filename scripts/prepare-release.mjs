import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NIGHTLY_VERSION_RE, STABLE_TAG_RE } from "./plan-nightly.mjs";

export function parseReleaseInput({ channel = "stable", tag = "", version = "" }) {
  if (channel !== "stable" && channel !== "nightly") {
    throw new Error(`Expected RELEASE_CHANNEL to be "stable" or "nightly", got ${JSON.stringify(channel)}`);
  }

  if (channel === "stable") {
    if (!STABLE_TAG_RE.test(tag)) {
      throw new Error("Expected RELEASE_TAG to be a stable version such as v0.3.0");
    }
    return { channel, version: tag.slice(1), sourceLabel: tag };
  }

  const fromTag = tag ? (tag.startsWith("v") ? tag.slice(1) : tag) : "";
  const candidate = version || fromTag;
  if (version && fromTag && version !== fromTag) {
    throw new Error(`RELEASE_VERSION (${version}) does not match RELEASE_TAG (${tag})`);
  }
  if (!NIGHTLY_VERSION_RE.test(candidate)) {
    throw new Error(
      "Expected nightly version such as 0.7.0-nightly.20261218.0 when RELEASE_CHANNEL=nightly",
    );
  }
  return { channel, version: candidate, sourceLabel: tag || candidate };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Release workflow owns published versions; never commit these workspace-only edits.
  const channel = process.env.RELEASE_CHANNEL || "stable";
  const tag = process.env.RELEASE_TAG ?? "";
  const explicitVersion = process.env.RELEASE_VERSION ?? "";
  const { version, sourceLabel } = parseReleaseInput({ channel, tag, version: explicitVersion });

  const source = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  source.version = version;
  lock.version = version;
  lock.packages[""].version = version;
  writeFileSync("package.json", `${JSON.stringify(source, null, 2)}\n`);
  writeFileSync("package-lock.json", `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`Prepared staple-cli ${version} (${channel}) from ${sourceLabel}`);
}
