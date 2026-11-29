/**
 * "Statuses and Task types retain every current operation" — R6c (STA-178), rendered, and
 * the Settings redesign's grouped rows.
 *
 * `react-dom/server`, as settings-shell.test.tsx: what this pins is that every operation the
 * editors had is still reachable — a label field per row, a ⋯ menu per row whose items are
 * the pure `rowMenu` model (Radix renders menu content only when open, so the model is what
 * a static render can check), an add row inside every group, the usage that decides whether
 * a delete needs a migrate-to — and that nothing is written until Save. The draft arithmetic
 * behind those controls is form/vocabulary-draft.test.ts.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  defaultAfterRemoval,
  groupMove,
  idFromLabel,
  rowMenu,
  undoRemoval,
  usageText,
  VocabularyList,
} from "./VocabularyList";
import { effectiveDefaultKind } from "./CategoryContent";
import { kindRows, removeOp, renameOp, statusRows, type VocabularyRow } from "./settings-ops";
import { applyDraftOp, emptyDraft } from "./form/vocabulary-draft";
import { SEED_SETTINGS } from "@/lib/settings";
import { NO_GLYPHS } from "./glyph-picker/glyph-picker-model";

const write = async () => null;
const statusList = statusRows(SEED_SETTINGS.statuses);
const kindList = kindRows(SEED_SETTINGS.kinds);

const statuses = renderToStaticMarkup(
  <VocabularyList
    target="statuses"
    rows={statusList}
    usage={{ todo: 3, done: 0 }}
    categories={SEED_SETTINGS.categories}
    requiredCategories={SEED_SETTINGS.requiredCategories}
    write={write}
  />,
);

const kinds = renderToStaticMarkup(
  <VocabularyList
    target="kinds"
    rows={kindList}
    usage={{}}
    write={write}
    kindSettings={{ glyphs: NO_GLYPHS, defaultKind: "task", write, sanitize: async () => ({ ok: false, reason: "test" }) as never }}
  />,
);

/** The markup of one group, from its section to the next. */
function group(markup: string, key: string): string {
  const at = markup.indexOf(`data-vocabulary-group="${key}"`);
  if (at < 0) return "";
  const next = markup.indexOf("data-vocabulary-group=", at + 1);
  return markup.slice(at, next < 0 ? undefined : next);
}

/** The whole opening tag that carries `attr`, whatever order its attributes come in. */
function tagWith(markup: string, attr: string): string {
  const at = markup.indexOf(attr);
  if (at < 0) return "";
  return markup.slice(markup.lastIndexOf("<", at), markup.indexOf(">", at) + 1);
}

describe("the Statuses editor shows one row list per status group", () => {
  it("draws every status group in the served order, each with its title and what it does", () => {
    const order = SEED_SETTINGS.categories.map((category) => statuses.indexOf(`data-vocabulary-group="${category}"`));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(statuses).toContain("Not started");
    expect(statuses).toContain("Waiting for a person to approve");
  });

  it("puts each status in the group it belongs to", () => {
    expect(group(statuses, "ready")).toContain('data-vocabulary-row="todo"');
    expect(group(statuses, "active")).toContain('data-vocabulary-row="in_progress"');
    expect(group(statuses, "ready")).not.toContain('data-vocabulary-row="in_progress"');
  });
});

describe("the Statuses editor keeps every operation", () => {
  it("rename — a label field per row, at the desk's size", () => {
    expect(statuses).toContain('aria-label="Label for todo"');
    expect(statuses).toContain('aria-label="Label for in_progress"');
    expect(tagWith(statuses, 'aria-label="Label for todo"')).toMatch(/\bmin-h-0\b/);
  });

  // DELIBERATELY CHANGED: the group is chosen from the row's menu ("Move to group") and a new
  // status takes the group it is added in, instead of a category select per row and in the form.
  it("category change — every row can move to any other group, and every group has its own add row", () => {
    const todo = statusList.find((row) => row.id === "todo")!;
    const menu = rowMenu({ row: todo, rows: statusList, categories: SEED_SETTINGS.categories });
    expect(menu.moveTo).toHaveLength(SEED_SETTINGS.categories.length - 1);
    expect(menu.moveTo).not.toContain("ready");
    for (const category of SEED_SETTINGS.categories) expect(statuses).toContain(`data-vocabulary-add="${category}"`);
  });

  // DELIBERATELY CHANGED: Move up and Move down live in the row's ⋯ menu (and alt+arrow on the
  // row) and move WITHIN the group; the drag handle and the always-on arrow buttons are gone.
  it("reorder — a ⋯ menu per row, moving within the group, disabled at the group's ends", () => {
    expect(statuses).toContain('aria-label="More for Todo"');
    expect(statuses).toContain('data-vocabulary-more="todo"');
    const rows: VocabularyRow[] = [
      { id: "a", label: "A", isBuiltin: false, category: "active" },
      { id: "x", label: "X", isBuiltin: false, category: "done" },
      { id: "b", label: "B", isBuiltin: false, category: "active" },
    ];
    expect(groupMove(rows, "b", "up")).toEqual([2, 0]);
    expect(groupMove(rows, "a", "down")).toEqual([0, 2]);
    expect(groupMove(rows, "a", "up")).toBeNull();
    expect(groupMove(rows, "x", "down")).toBeNull();
    const menuA = rowMenu({ row: rows[0]!, rows });
    expect(menuA.moveUp).toBe(false);
    expect(menuA.moveDown).toBe(true);
  });

  // DELIBERATELY CHANGED: Delete is in the ⋯ menu, and the last status of a required group says
  // why it cannot go instead of waiting for the store to refuse.
  it("remove — every row can be deleted except the last status of a required group", () => {
    const todo = statusList.find((row) => row.id === "todo")!;
    const inReview = statusList.find((row) => row.id === "in_review")!;
    const required = SEED_SETTINGS.requiredCategories;
    expect(rowMenu({ row: todo, rows: statusList, requiredCategories: required }).deleteBlocked).toMatch(/Ready/);
    // `review` is not required, so its only status can go.
    expect(rowMenu({ row: inReview, rows: statusList, requiredCategories: required }).deleteBlocked).toBeNull();
    // With a second status in Ready, the first one can go too.
    const two = [...statusList, { id: "queued", label: "Queued", isBuiltin: false, category: "ready" as const }];
    expect(rowMenu({ row: todo, rows: two, requiredCategories: required }).deleteBlocked).toBeNull();
  });

  // DELIBERATELY CHANGED: one "Add status" row per group opens an inline editor (name, then the
  // id derived from it), instead of one id/label/category form under the whole list.
  it("add — an add row in every group, and an id derived from the name", () => {
    expect(group(statuses, "review")).toContain("Add status");
    expect(idFromLabel("Awaiting QA")).toBe("awaiting_qa");
    expect(idFromLabel("  2nd look! ")).toBe("nd_look");
    expect(idFromLabel("")).toBe("");
  });

  it("shows the usage count that decides whether a removal needs a migrate-to", () => {
    expect(statuses).toMatch(/data-vocabulary-row="todo"[\s\S]*?>3 tasks</);
    expect(statuses).toMatch(/data-vocabulary-row="done"[\s\S]*?>Not used</);
    expect(usageText(1)).toBe("1 task");
    expect(usageText(null)).toBeNull();
  });

  // DELIBERATELY CHANGED: the pinned footer appears only while there is something to save.
  it("starts clean: no footer, no conflict notice, no refusal, nothing written until Save", () => {
    expect(statuses).toContain('data-vocabulary-page="statuses"');
    expect(statuses).not.toContain("data-page-footer");
    expect(statuses).not.toContain("data-conflict-banner");
    expect(statuses).not.toContain("data-section-error");
  });

  // DELIBERATELY CHANGED: each group's hint says what the group does, where it is read; the
  // footnote after Save is gone.
  it("explains what each group does beside the group, not in a footnote", () => {
    expect(group(statuses, "ready")).toContain("Can be picked up");
    expect(statuses).not.toContain("A status behaves like the group it belongs to");
    expect(statuses).not.toContain("CATEGORY");
  });

  // DELIBERATELY CHANGED: no card per entry at any width; every control keeps the desk's size
  // and grows its tap area instead (no h-11 / size-11 controls).
  it("draws the same rows on a phone: no cards, no 44px controls", () => {
    expect(statuses).not.toContain("data-vocabulary-card");
    expect(statuses).not.toMatch(/\b(h-11|size-11)\b/);
    expect(tagWith(statuses, 'data-vocabulary-more="todo"')).toMatch(/\bmin-h-0\b/);
  });
});

describe("the Task types editor is the same rows in one group, with the default type", () => {
  it("has rename, the ⋯ menu and add", () => {
    expect(kinds).toContain('aria-label="Label for epic"');
    expect(kinds).toContain('aria-label="More for Epic"');
    // DELIBERATELY CHANGED: the page says "type", as its name does.
    expect(kinds).toContain("Add type");
  });

  it("is one group, whose hint says what the default is", () => {
    expect([...kinds.matchAll(/data-vocabulary-group=/g)]).toHaveLength(1);
    expect(kinds).toContain("A new task gets the default type");
  });

  it("offers no group to move to", () => {
    const epic = kindList.find((row) => row.id === "epic")!;
    expect(rowMenu({ row: epic, rows: kindList }).moveTo).toEqual([]);
    expect(kinds).not.toContain("Move to group");
  });

  it("marks the default type, and offers Set as default on every other one", () => {
    expect(kinds).toMatch(/data-vocabulary-row="task"[\s\S]*?>Default</);
    expect([...kinds.matchAll(/>Default</g)]).toHaveLength(1);
    const task = kindList.find((row) => row.id === "task")!;
    const bug = kindList.find((row) => row.id === "bug")!;
    expect(rowMenu({ row: task, rows: kindList, isDefault: true, glyphs: true }).setDefault).toBe(false);
    expect(rowMenu({ row: bug, rows: kindList, isDefault: false, glyphs: true }).setDefault).toBe(true);
    expect(rowMenu({ row: bug, rows: kindList, isDefault: false, glyphs: true }).changeIcon).toBe(true);
  });

  it("with no usage known, the count is blank rather than zero", () => {
    expect(kinds).not.toMatch(/data-vocabulary-row="epic"[\s\S]*?data-vocabulary-usage/);
  });
});

describe("the type marked Default is the one a new task really gets", () => {
  it("is the stored choice while it names a configured type, else task, else the first type", () => {
    const kinds = [{ id: "feature" }, { id: "bug" }];
    expect(effectiveDefaultKind("bug", kinds)).toBe("bug");
    // The registry's default is `task`; a workspace without it falls back to its first type,
    // exactly as the store does when it creates a task, so one row is always marked.
    expect(effectiveDefaultKind("task", kinds)).toBe("feature");
    expect(effectiveDefaultKind("", [{ id: "bug" }, { id: "task" }])).toBe("task");
    expect(effectiveDefaultKind("task", [])).toBe("");
  });
});

describe("deleting the default type moves the default", () => {
  const rows: VocabularyRow[] = [
    { id: "task", label: "Task", isBuiltin: true },
    { id: "bug", label: "Bug", isBuiltin: true },
    { id: "chore", label: "Chore", isBuiltin: true },
  ];

  it("back to the served default when the draft default goes and the served one stays", () => {
    // The served default is not the first type, so "first left" would answer differently.
    expect(defaultAfterRemoval({ removing: "bug", draftDefault: "bug", servedDefault: "chore", rows })).toBe("chore");
  });

  it("to the first type left when the served default itself goes", () => {
    expect(defaultAfterRemoval({ removing: "task", draftDefault: "task", servedDefault: "task", rows })).toBe("bug");
  });

  it("nowhere when another type goes", () => {
    expect(defaultAfterRemoval({ removing: "chore", draftDefault: "task", servedDefault: "task", rows })).toBe("task");
  });
});

describe("Undo brings a deleted row back by replaying every other edit", () => {
  const served = emptyDraft(statusRows(SEED_SETTINGS.statuses), { todo: 3 });

  it("keeps the edits made around the deletion", () => {
    let draft = applyDraftOp(served, renameOp("done", "Shipped"));
    draft = applyDraftOp(draft, removeOp("in_review"));
    const undone = undoRemoval(served, draft.ops, "in_review")!;
    expect(undone.ops).toEqual([renameOp("done", "Shipped")]);
    expect(undone.rows.map((row) => row.id)).toEqual(served.rows.map((row) => row.id));
    expect(undone.rows.find((row) => row.id === "done")!.label).toBe("Shipped");
  });

  it("is a clean form when the deletion was the only edit", () => {
    const draft = applyDraftOp(served, removeOp("in_review"));
    expect(undoRemoval(served, draft.ops, "in_review")).toBeNull();
  });
});
