import { createHash } from "node:crypto";

export function pairKeyOf(repoA: string, issueIdA: string, repoB: string, issueIdB: string, files: readonly string[]) {
  const pair = [[repoA, issueIdA], [repoB, issueIdB]].map(value => JSON.stringify(value)).sort();
  const digest = createHash("sha256").update(JSON.stringify([...new Set(files)].sort())).digest("hex");
  return pair.join(":") + ":" + digest;
}
