import { lstatSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { createTwoFilesPatch } from "diff";
import { AGENTS_GUIDE_FILENAME, createGuideFile, renderAgentsGuide } from "../core/agents-template.js";
import { readWorkspaceIdentity } from "../core/discovery.js";
import { StapleError } from "../core/types.js";
import { findLaunchWorkspace } from "../core/workspace.js";

/** Compare the repository guide without opening the store or running migrations. */
export function runGuideCommand(args: string[]): void {
  const { values } = parseArgs({ args, options: { export: { type: "string" }, json: { type: "boolean" } } });
  const workspace = findLaunchWorkspace(process.cwd());
  if (!workspace) throw new StapleError("not_found", "Run staple guide inside an initialized repository workspace.");
  const { slug, prefix, readError } = readWorkspaceIdentity(workspace.dbPath);
  if (!slug || !prefix) {
    throw new StapleError("validation", readError ?? "Missing workspace slug or prefix. Run staple doctor to check the workspace.");
  }

  const dataDir = dirname(workspace.dbPath);
  const branchGuide = workspace.worktreeRoot && join(workspace.worktreeRoot, basename(dataDir), AGENTS_GUIDE_FILENAME);
  const guidePath = branchGuide && lstatSync(branchGuide, { throwIfNoEntry: false })
    ? branchGuide : join(dataDir, AGENTS_GUIDE_FILENAME);
  const file = lstatSync(guidePath, { throwIfNoEntry: false });
  if (file && !file.isFile()) throw new StapleError("validation", `Expected a regular file at ${guidePath}.`);
  const local = file ? readFileSync(guidePath, "utf8").replaceAll("\r\n", "\n") : "";
  const candidate = renderAgentsGuide({ slug, prefix });
  const status = !file ? "missing" : local === candidate ? "current" : "different";
  const diff = status === "current" ? "" : createTwoFilesPatch(
    file ? guidePath : "/dev/null", "AGENTS.md (installed template)", local, candidate,
  );

  // Older guides have no common ancestor recorded. A removed line may be a local rule.
  const exportedTo = values.export === undefined ? null : resolve(values.export);
  if (exportedTo && !createGuideFile(exportedTo, candidate)) {
    throw new StapleError("conflict", `${exportedTo} already exists. Choose a new file for --export.`);
  }
  if (values.json) {
    console.log(JSON.stringify({ guidePath, slug, prefix, status, diff, exportedTo }));
    return;
  }
  if (exportedTo) console.log(`Saved the template for ${slug} to ${exportedTo}. Review it alongside ${guidePath}.`);
  else if (status === "current") console.log(`${guidePath} matches the installed template.`);
  else {
    console.log(`Review the changes for ${guidePath}. Keep local rules. Use staple guide --export <new-file> for a separate copy.`);
    process.stdout.write(stripVTControlCharacters(diff));
  }
}
