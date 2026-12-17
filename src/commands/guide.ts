import { resolve } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { createGuideFile } from "../core/agents-template.js";
import { compareWorkspaceGuide } from "../core/guide-check.js";
import { StapleError } from "../core/types.js";
import { findLaunchWorkspace } from "../core/workspace.js";

/** Compare the repository guide without opening the store or running migrations. */
export function runGuideCommand(args: string[]): void {
  const { values } = parseArgs({ args, options: { export: { type: "string" }, json: { type: "boolean" } } });
  const workspace = findLaunchWorkspace(process.cwd());
  if (!workspace) throw new StapleError("not_found", "Run staple guide inside an initialized repository workspace.");
  const { guidePath, slug, prefix, status, diff, candidate } = compareWorkspaceGuide(workspace);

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
