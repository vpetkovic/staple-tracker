import { readFileSync } from "node:fs";
import { parseReleaseNotes, renderReleaseNotes } from "../src/core/updates/release-notes.mjs";
import { NIGHTLY_VERSION_RE, STABLE_VERSION_RE } from "./plan-nightly.mjs";

const args = process.argv.slice(2);
const version = args[0];
let render = false;
let filePath = null;

try {
  if (!version || (!STABLE_VERSION_RE.test(version) && !NIGHTLY_VERSION_RE.test(version))) {
    throw new Error(
      "Usage: node scripts/validate-release-notes.mjs <X.Y.Z|X.Y.Z-nightly.YYYYMMDD.N> [--file <path>] [--render]",
    );
  }
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--render") {
      render = true;
    } else if (arg === "--file") {
      const value = args[i + 1];
      if (!value || value.startsWith("--")) throw new Error("Missing path after --file");
      filePath = value;
      i += 1;
    } else {
      throw new Error(
        "Usage: node scripts/validate-release-notes.mjs <X.Y.Z|X.Y.Z-nightly.YYYYMMDD.N> [--file <path>] [--render]",
      );
    }
  }
  const source = readFileSync(filePath ?? `release-notes/${version}.md`, "utf8");
  const notes = parseReleaseNotes(source, version);
  if (render) process.stdout.write(renderReleaseNotes(notes));
} catch (error) {
  console.error(`Release notes for ${version}: ${error.message}`);
  process.exitCode = 1;
}
