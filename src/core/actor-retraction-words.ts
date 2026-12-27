/** How taking an actor's work back reads as text: on the terminal, and over MCP where a host draws no view. */
import { countItems, windowWords, type ActorChange, type ActorRetractionPreview, type ActorRetractionResult, type HiddenItem, type RetractedDocumentItem } from "./actor-retraction.js";
import { becomes } from "./unscaffold-words.js";
import { recordLines } from "./void-words.js";

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** `1 comment and 2 documents`, without the one there is none of. */
const both = ({ comments, documents }: { comments: number; documents: number }): string =>
  [...(comments > 0 ? [plural(comments, "comment")] : []), ...(documents > 0 ? [plural(documents, "document")] : [])].join(" and ");

/** What an event kind says somebody did, where its own name would not. */
const CHANGE_WORDS: Record<string, string> = {
  status_changed: "status moves",
  checkout: "claims",
  release: "releases",
  claim_stolen: "claims taken over",
  blockers_changed: "dependencies",
  issue_edited: "edits",
  criteria_changed: "acceptance criteria",
  estimate_changed: "estimates",
  parent_changed: "moves to another parent",
  file_attached: "files attached",
  file_removed: "files removed",
  idea_breakdown_updated: "breakdown edits",
};
export const changeWords = (kind: string): string => CHANGE_WORDS[kind] ?? kind.replace(/_/g, " ");

/** `status moves: APP-3 ×2, APP-4`, one line per kind of change. */
export function changeLines(items: readonly ActorChange[]): string[] {
  const kinds = new Map<string, string[]>();
  for (const item of items) kinds.set(item.kind, [...(kinds.get(item.kind) ?? []), `${item.identifier ?? "the workspace"}${item.count > 1 ? ` ×${item.count}` : ""}`]);
  return [...kinds].map(([kind, on]) => `${changeWords(kind)}: ${on.join(", ")}`);
}

/** What a document goes back to: `reverts to revision 2 by Mira Lane`. */
export const documentInverse = (doc: Pick<RetractedDocumentItem, "to" | "toAuthor">): string => (doc.to === null ? "retracted" : `reverted to revision ${doc.to}${doc.toAuthor === null ? "" : ` by ${doc.toAuthor}`}`);

/** A heading over its lines; nothing without any, and no more of them than `listed`. */
function section(title: string, lines: readonly string[], listed = Infinity): string[] {
  if (lines.length === 0) return [];
  return [title, ...lines.slice(0, listed).map((line) => `  ${line}`), ...(lines.length > listed ? [`  … and ${lines.length - listed} more`] : [])];
}

/** Everything taken back, by kind, each with its inverse; and, once done, how each comes back. */
function itemLines(preview: Omit<ActorRetractionPreview, "blockers" | "fingerprint">, done: boolean, listed?: number): string[] {
  const back = (restore: string): string => (done ? `  · back with ${restore}` : "");
  const records = preview.records.reduce((sum, item) => sum + item.records.length, 0);
  return [
    ...section(
      `Voided: ${plural(records, "record")}${records > preview.records.length ? ` in ${plural(preview.records.length, "void")}` : ""}`,
      preview.records.flatMap((item) => [
            ...recordLines(item.records).map((line, at) => (at === 0 ? `${line.trimStart()}${back(item.restore)}` : line)),
            ...item.others.map((other) => `  ${other.identifier} is ${other.createdBy ?? "somebody"}'s, and goes with it`),
          ]),
      listed,
    ),
    ...preview.scaffolds.flatMap((item) => [
      ...section(`Scaffold undone: ${item.identifier} "${item.title}", ${plural(item.records.length, "task")} voided`, [
        ...item.records.map((record) => `${record.identifier.padEnd(9)} ${record.title}`),
        ...becomes(item, done ? "is" : "would be"),
        ...item.removes,
        ...item.keeps,
        `The tasks do not come back; scaffolding again makes them afresh: ${item.restore}`,
      ], listed),
    ]),
    ...section(
      `Retracted: ${plural(preview.comments.length, "comment")}`,
      preview.comments.map((item) => `${item.identifier.padEnd(9)} ${item.at.slice(0, 16)}  ${oneLine(item.excerpt)}${item.warning === null ? "" : `  (${item.warning})`}${back(item.restore)}`),
      listed,
    ),
    ...section(
      `Taken back: ${plural(preview.documents.length, "document")}`,
      preview.documents.map((item) => `${item.identifier.padEnd(9)} ${item.key}@r${item.revision} ${documentInverse(item)}${back(item.restore)}`),
      listed,
    ),
    ...(preview.covered.comments + preview.covered.documents > 0
      ? [`${both(preview.covered)} of theirs on what is voided ${done ? "went" : "go"} out of sight with it, and come back with it.`]
      : []),
    ...(preview.onTasks.comments + preview.onTasks.documents > 0
      ? [`${both(preview.onTasks)} of theirs on the scaffold's tasks ${done ? "went" : "go"} with them and do not come back: scaffolding again makes the tasks and their context afresh.`]
      : []),
    ...section(`Also hidden with it, and not theirs from this window: ${plural(preview.hidden.length, "thing")}`, preview.hidden.map((item) => `${item.identifier.padEnd(9)} ${hiddenWords(item)}`), listed),
    ...section("From the rest of the workspace, until each is restored:", preview.removes, listed),
  ];
}

/** `mira's comment "I need this"`. */
const hiddenWords = ({ kind, what, by }: HiddenItem): string => `${by === null ? "somebody" : by}'s ${kind} ${kind === "comment" ? `"${oneLine(what)}"` : what}`;

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** What this does not take back, and how far it could look. */
function leftLines({ left, changes }: Pick<ActorRetractionPreview, "left" | "changes">, listed?: number): string[] {
  return [
    ...section("Not taken back:", left.map((item) => `${item.identifier.padEnd(9)} ${oneLine(item.what)}: ${item.why}`), listed),
    ...section(`Changed on work that stands, which nothing here reverses (${plural(changes.total, "change")}${changes.groups > changes.items.length ? `, the newest ${changes.items.length} of ${changes.groups} listed` : ""}):`, changeLines(changes.items)),
    changes.disclosure,
  ];
}

/** What gets past what is in the way: what must happen first, and the command that leaves standing what may be. */
function waysPast(preview: ActorRetractionPreview): string[] {
  const { blockers, except } = preview;
  const stuck = blockers.filter((entry) => entry.needs !== null);
  const free = blockers.filter((entry) => entry.leave).map((entry) => entry.identifier);
  const leave = `staple retract ${windowWords({ ...preview, except: [...new Set([...except, ...free])] })}`;
  return [
    ...section("Leaving these standing would not do. They need:", stuck.map((entry) => `${entry.identifier.padEnd(9)} ${entry.needs}`)),
    `Nothing was written.${free.length === 0 ? "" : stuck.length === 0 ? ` Settle these, or leave them standing: ${leave}` : ` Settle the others, or leave them standing: ${leave}`}`,
  ];
}

/**
 * A preview as the terminal prints it, and as an agent's thread reads it where no view is drawn:
 * there with no more than `listed` lines under a heading, each heading still counting them all.
 */
export function actorPreviewText(preview: ActorRetractionPreview, listed?: number): string {
  const { actor, since, until, blockers, fingerprint } = preview;
  const window = `from ${since} ${until === null ? "on" : `to ${until}`}`;
  if (countItems(preview) === 0) return [`${actor} wrote nothing ${window} that can be taken back.`, ...leftLines(preview, listed), "Nothing was written."].join("\n");
  return [
    `Taking back what ${actor} wrote ${window}:`,
    ...itemLines(preview, false, listed),
    ...leftLines(preview, listed),
    ...(blockers.length > 0
      ? [
          "It cannot be taken back yet. It is all or none, and these are in the way:",
          ...blockers.map((entry) => `  ${entry.identifier.padEnd(9)} ${entry.title}: ${entry.problems.join(", ")}`),
          ...waysPast(preview),
        ]
      : [`Nothing was written. Only a person takes it back: staple retract ${windowWords(preview)} --confirm ${fingerprint} --reason "what was wrong with it" --person`]),
  ].join("\n");
}

export function actorRetractedText(result: ActorRetractionResult): string {
  return [`took back what ${result.actor} wrote from ${result.since} ${result.until === null ? "on" : `to ${result.until}`}`, ...itemLines(result, true), ...leftLines(result), ...result.warnings.map((line) => `warning ${line}`)].join("\n");
}
