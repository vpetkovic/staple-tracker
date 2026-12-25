/**
 * What was retracted on the ticket: each document with who retracted it, when and why, and
 * Restore while the experiment is on. Drawn only on a card read with `retracted`. Read
 * defensively, like every list on the card: it may come from another version of the server.
 */
import { h } from "../shared/runtime.js";

export interface RetractedRow {
  key: string;
  /** The revision that retracted it: what a restore says it read. */
  revision: number;
  by: string | null;
  at: string;
  reason: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

function rows(retracted: unknown): RetractedRow[] {
  if (!isRecord(retracted) || !Array.isArray(retracted.documents)) return [];
  return retracted.documents.flatMap((entry) =>
    isRecord(entry) && typeof entry.key === "string" && typeof entry.revision === "number" && typeof entry.at === "string"
      ? [{ key: entry.key, revision: entry.revision, by: text(entry.by), at: entry.at, reason: text(entry.reason) }]
      : [],
  );
}

export function retractedSection(
  retracted: unknown,
  options: { when: (iso: string) => string; busy: boolean; onRestore: (row: RetractedRow) => void },
): HTMLElement | null {
  if (!isRecord(retracted)) return null;
  const documents = rows(retracted);
  const list = documents.map((row) => {
    const restore = h(
      "button",
      { class: "view-button", type: "button", "data-action": "restore-document", "data-focus-key": `restore-${row.key}`, "aria-label": `Restore ${row.key}`, title: `Bring ${row.key} back as it last read. The host asks first.` },
      "Restore",
    );
    restore.disabled = options.busy;
    restore.addEventListener("click", () => options.onRestore(row));
    return h(
      "li",
      { "data-retracted": row.key },
      h(
        "div",
        { class: "ticket-retracted-what" },
        h("p", { class: "ticket-retracted-line" }, h("span", { class: "view-mono" }, row.key), h("span", { class: "view-muted" }, ` · ${row.by ?? "unsigned"} · ${options.when(row.at)}`)),
        row.reason ? h("p", { class: "ticket-retracted-reason" }, row.reason) : null,
      ),
      retracted.restore === true ? restore : null,
    );
  });
  return h(
    "section",
    { class: "view-group ticket-retracted", "aria-label": "Retracted" },
    h("h2", { class: "view-group-head" }, "Retracted", h("span", { class: "view-count" }, documents.length === 0 ? "nothing" : String(documents.length))),
    documents.length > 0 ? h("ul", { class: "ticket-retracted-list" }, ...list) : null,
  );
}
