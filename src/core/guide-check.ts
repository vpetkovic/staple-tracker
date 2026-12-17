import { lstatSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createTwoFilesPatch } from "diff";
import { AGENTS_GUIDE_FILENAME, renderAgentsGuide } from "./agents-template.js";
import { readWorkspaceIdentity } from "./discovery.js";
import { isHomeResidentWorkspace } from "./repo-identity.js";
import { StapleError } from "./types.js";

export type GuideStatus = "current" | "different" | "missing";

export interface GuideComparison {
  guidePath: string;
  slug: string;
  prefix: string;
  status: GuideStatus;
  diff: string;
}

/**
 * Compare a repository workspace's AGENTS.md against the installed template without
 * opening the store or running migrations. Global workspaces have no guide file.
 */
export function compareWorkspaceGuide(target: {
  dbPath: string;
  worktreeRoot?: string;
}): GuideComparison & { candidate: string } {
  if (isHomeResidentWorkspace(target.dbPath)) {
    throw new StapleError("validation", "Global workspaces have no AGENTS.md guide. Use a repository workspace.");
  }
  const { slug, prefix, readError } = readWorkspaceIdentity(target.dbPath);
  if (!slug || !prefix) {
    throw new StapleError(
      "validation",
      readError ?? "Missing workspace slug or prefix. Run staple doctor to check the workspace.",
    );
  }

  const dataDir = dirname(target.dbPath);
  const branchGuide = target.worktreeRoot && join(target.worktreeRoot, basename(dataDir), AGENTS_GUIDE_FILENAME);
  const guidePath =
    branchGuide && lstatSync(branchGuide, { throwIfNoEntry: false })
      ? branchGuide
      : join(dataDir, AGENTS_GUIDE_FILENAME);
  const file = lstatSync(guidePath, { throwIfNoEntry: false });
  if (file && !file.isFile()) {
    throw new StapleError("validation", `Expected a regular file at ${guidePath}.`);
  }
  const local = file ? readFileSync(guidePath, "utf8").replaceAll("\r\n", "\n") : "";
  const candidate = renderAgentsGuide({ slug, prefix });
  const status: GuideStatus = !file ? "missing" : local === candidate ? "current" : "different";
  const diff =
    status === "current"
      ? ""
      : createTwoFilesPatch(file ? guidePath : "/dev/null", "AGENTS.md (installed template)", local, candidate);
  return { guidePath, slug, prefix, status, diff, candidate };
}
