import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STABLE_TAG_RE } from "./plan-nightly.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const historyFile = resolve(root, "release-notes/history.json");
export const skillPath = "skills/staple/SKILL.md";

interface ReleaseSnapshot {
  workspaceSchema: number;
  hubSchema: number;
  skillSha256: string;
}

function atTag(tag: string, path: string): Buffer {
  return execFileSync("git", ["show", `refs/tags/${tag}:${path}`], { cwd: root });
}

// Read data only. Never execute a migration or any other code from an old tag.
function schemaAt(tag: string, kind: "workspace" | "hub"): number {
  const source = atTag(tag, `src/core/migrations/${kind}/index.ts`).toString();
  const list = /migrations:\s*\[([^\]]+)\]/.exec(source)?.[1];
  const versions = list?.match(/\bm\d+\b/g);
  if (!versions?.length || versions.some((name, i) => Number(name.slice(1)) !== i + 1)) {
    throw new Error(`Cannot determine ${kind} schema for ${tag}`);
  }
  return versions.length;
}

// The checked-in snapshots keep builds from shallow clones and source archives
// useful. Release jobs fetch full history so the first build after a new tag
// already includes that tag, even before the next pre-tag snapshot refresh.
export function releaseHistory(): Record<string, ReleaseSnapshot> {
  const history = JSON.parse(readFileSync(historyFile, "utf8")) as Record<string, ReleaseSnapshot>;
  const tags = spawnSync("git", ["tag", "--merged", "HEAD", "--sort=v:refname"], { cwd: root, encoding: "utf8" });
  if (tags.status !== 0) return history;
  for (const tag of tags.stdout.split("\n")) {
    // The portable skill first shipped in 0.2.0.
    if (!STABLE_TAG_RE.test(tag) || tag === "v0.1.0" || history[tag]) continue;
    history[tag] = {
      workspaceSchema: schemaAt(tag, "workspace"),
      hubSchema: schemaAt(tag, "hub"),
      skillSha256: createHash("sha256").update(atTag(tag, skillPath)).digest("hex"),
    };
  }
  return history;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(historyFile, JSON.stringify(releaseHistory(), null, 2) + "\n");
}
