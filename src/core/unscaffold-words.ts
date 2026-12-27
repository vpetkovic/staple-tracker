/** How undoing a scaffold reads as text: on the terminal, and over MCP where a host draws no view. */
import { nameOf, type UnscaffoldPreview, type UnscaffoldResult } from "./unscaffold.js";
import { countRecords, recordLines } from "./void-words.js";

const tasks = (records: readonly unknown[]): string => `${records.length} ${records.length === 1 ? "task" : "tasks"}`;

/** What becomes of each record, as sentences: `APP-5 "Checkout" is the idea I-APP-3 again`. */
export function becomes(result: Pick<UnscaffoldPreview, "root" | "subIdeas">, again = "is"): string[] {
  return [result.root, ...result.subIdeas]
    .filter((record) => record.becomesIdea)
    .map((record) => `${nameOf(record)} "${record.title}" ${again} the idea ${record.number} again`);
}

/** A preview as the terminal prints it, and as an agent's thread reads it where no view is drawn. */
export function unscaffoldPreviewText(preview: UnscaffoldPreview): string {
  const { root, records, blockers, removes, keeps } = preview;
  const subject = `${nameOf(root)} "${root.title}"`;
  if (blockers.length > 0) {
    return [
      `The scaffold of ${subject} cannot be undone:`,
      ...blockers.map((entry) => `  ${entry.identifier.padEnd(9)} ${entry.title}: ${entry.problems.join(", ")}`),
      "Nothing was written.",
    ].join("\n");
  }
  return [
    `Undoing the scaffold of ${subject} would void ${tasks(records)}:`,
    ...recordLines(records),
    ...[...becomes(preview, "would be"), ...removes, ...keeps].map((line) => `  ${line}`),
    "The plan stays as it is. The voided tasks do not come back: scaffolding again makes them afresh from the breakdown.",
    `Nothing was written. Only a person undoes it: staple idea unscaffold ${nameOf(root)} --reason "what was wrong with it" --person`,
  ].join("\n");
}

export function unscaffoldedText(result: UnscaffoldResult): string {
  const { root, records, keeps, warnings } = result;
  const now = root.becomesIdea ? root.number : nameOf(root);
  return [
    `undid the scaffold of ${nameOf(root)} "${root.title}" · ${countRecords(records)} voided`,
    ...recordLines(records),
    ...[...becomes(result), ...keeps].map((line) => `  ${line}`),
    ...warnings.map((line) => `  warning ${line}`),
    `Correct its plan, then scaffold it again: staple idea scaffold ${now}`,
  ].join("\n");
}
