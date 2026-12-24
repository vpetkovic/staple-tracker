import { readFileSync } from "node:fs";
import { parseReleaseNotes, renderReleaseNotes } from "../src/core/updates/release-notes.mjs";
import { STABLE_VERSION_RE } from "./plan-nightly.mjs";

const [version, mode] = process.argv.slice(2);
try {
  if (!STABLE_VERSION_RE.test(version) || (mode && mode !== "--render")) {
    throw new Error("Usage: node scripts/validate-release-notes.mjs X.Y.Z [--render]");
  }
  const notes = parseReleaseNotes(readFileSync(`release-notes/${version}.md`, "utf8"), version);
  if (mode) process.stdout.write(renderReleaseNotes(notes));
} catch (error) {
  console.error(`Release notes for ${version}: ${error.message}`);
  process.exitCode = 1;
}
