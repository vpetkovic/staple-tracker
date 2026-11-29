/**
 * ONE editable list — used for Statuses and for Task types. O7b (STA-141) built it; R6c
 * (STA-178) moved it onto a draft; the Settings redesign drew it as the page system's rows.
 *
 * ── WHY ONE COMPONENT AND NOT TWO ─────────────────────────────────────────────────────
 *
 * Statuses and task types differ in their grouping (a status belongs to one of the fixed
 * status groups, a type to none) and in what a row carries (a status icon, a type's glyph
 * and the default marker). Everything else is the same: rename in place, move within the
 * group, delete with a migrate-to, add inside the group, the same refusal surface. Two
 * components that are ninety per cent identical drift, and they drift in the half nobody
 * opened recently.
 *
 * ── GROUP BY GROUP ────────────────────────────────────────────────────────────────────
 *
 * Lists show statuses group by group in a fixed order, then in configured order inside each
 * group, so the editor shows them the same way: one `PageGroup` per status group, a new
 * status is added inside the group it belongs to, and "Move up" means up among its group.
 * The draft still holds the ONE flat order the store keeps (form/vocabulary-draft.ts):
 * moving within a group is a move to the flat index of the neighbouring row of the same
 * group, which swaps the two and leaves every other group's order as it was.
 *
 * ── A DRAFT, SAVED AS ONE BATCH ───────────────────────────────────────────────────────
 *
 * Every operation is still the op settings-ops.ts builds for it, accumulated in a
 * `VocabularyDraft`; Save posts the ordered batch through the dialog's `applyTo`, the same
 * all-or-nothing store call the MCP tools make. Discard drops the draft. A refusal keeps it,
 * and the store's sentence lands on the row it names (`attributeRefusal`) and above the
 * footer. While a draft is dirty, the served vocabulary moving underneath is a notice with
 * Reload and Keep, never a silent overwrite. A row deleted in the draft stays on screen,
 * struck through, with Undo: Undo replays the draft's ops without that removal.
 *
 * ── TASK TYPES ALSO SAVE TWO SETTINGS (R5d, STA-184; the default type) ────────────────
 *
 * A type's glyph (`kinds.appearance`) and the default type (`kinds.default`) are registered
 * settings, posted to `target: "settings"` and held as a SECOND draft beside the vocabulary
 * ops, because the store lets both name only CONFIGURED kinds: a glyph or a default for a
 * type the same draft is adding can only be written after the kinds batch lands. Save posts
 * the kinds ops first and then ONE settings batch (`kindSettingsOps`); a refusal of the
 * second leaves the vocabulary saved and the settings half dirty.
 *
 * The person sees ONE form all the same: one dirty state (the union), one footer counting
 * both, one Discard that drops both, one guard, one conflict notice for either half.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, CornerDownRight, Ellipsis, Loader2, Palette, Plus, Star, Trash2 } from "lucide-react";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useBackToClose } from "@/lib/back-to-close";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { Refusal } from "@/lib/refusal";
import type { SettingOp } from "@/lib/settings";
import { STATUS_CATEGORIES, type StatusCategory, type VocabularyOp } from "@/lib/types";
import { useViewedFromAnotherDevice } from "./another-device";
import { actionBarState, attributeRefusal, snapshotSignature } from "./form/form-model";
import { GlyphPicker, type SanitizeSvg } from "./glyph-picker/GlyphPicker";
import { GlyphPreview, PREVIEW_SIZES } from "./glyph-picker/GlyphPreview";
import {
  changedGlyphs,
  draftAppearance,
  isGlyphMapDirty,
  kindSettingsOps,
  NO_GLYPHS,
  toStoredGlyph,
  withGlyph,
  type GlyphMap,
} from "./glyph-picker/glyph-picker-model";
import { useDraft } from "./form/useDraft";
import {
  applyDraftOp,
  draftRefusalTargets,
  emptyDraft,
  isDraftDirty,
  moveDraftRow,
  type VocabularyDraft,
} from "./form/vocabulary-draft";
import {
  addOp,
  labelChanged,
  migrateCandidates,
  recategorizeOp,
  removeOp,
  renameOp,
  validateVocabularyId,
  type VocabularyRow,
} from "./settings-ops";
import { CONTROL, ICON_BUTTON, Notice, PageFooter, PageGroup, Row, Rows, StateChip, TAP } from "./page/blocks";

/**
 * The Task types editor's second half: the glyph map and the default type. Absent for
 * Statuses, which have neither, so the whole of it is one optional prop.
 */
export interface KindSettingsEditing {
  /** The served `kinds.appearance` map. `servedGlyphMap(envelope)` produces it. */
  glyphs: GlyphMap;
  /** The served `kinds.default`: the type a new task gets when none is named. */
  defaultKind: string;
  /** Post the settings batch to `target: "settings"`. Same `applyTo` as every other write. */
  write: (ops: SettingOp[]) => Promise<Refusal | null>;
  /** `POST /api/glyph/sanitize`, injected so a test needs no fetch. */
  sanitize: SanitizeSvg;
}

export interface VocabularyListProps {
  /** Which list this is — also the POST target and the `usage` bucket key. */
  target: "statuses" | "kinds";
  rows: VocabularyRow[];
  /** How many issues carry each id. A missing entry means "not known"; see `needsMigrate`. */
  usage: Record<string, number>;
  /** Statuses only: the status groups, in the order lists show them. */
  categories?: readonly StatusCategory[];
  /** Groups that must keep at least one status: their last one cannot be deleted. */
  requiredCategories?: readonly string[];
  /** Post the ordered batch. Resolves null when the store accepted it, else its refusal. */
  write: (ops: VocabularyOp[]) => Promise<Refusal | null>;
  /** Task types only: the glyph and default-type half of this editor. */
  kindSettings?: KindSettingsEditing;
  /** The shell's unsaved-changes guard listens here. */
  onDirtyChange?: (dirty: boolean) => void;
}

/** What each status group is called on this page, and what it does, in a few words. */
export const STATUS_GROUPS: Record<StatusCategory, { title: string; hint: string }> = {
  unstarted: { title: "Not started", hint: "Not ready to pick up" },
  ready: { title: "Ready", hint: "Can be picked up" },
  active: { title: "In progress", hint: "Being worked on" },
  review: { title: "In review", hint: "Waiting for a review" },
  gated: { title: "Awaiting approval", hint: "Waiting for a person to approve" },
  blocked: { title: "Blocked", hint: "Waiting on something else" },
  done: { title: "Done", hint: "Finished" },
  cancelled: { title: "Cancelled", hint: "Dropped" },
};

// ---------------------------------------------------------------- pure helpers (tested)

/** "63 tasks", "1 task", "Not used"; nothing when the count is not known. */
export function usageText(count: number | null): string | null {
  if (count === null) return null;
  if (count === 0) return "Not used";
  return count === 1 ? "1 task" : `${count} tasks`;
}

/**
 * The id a new entry gets from its label until the person edits the id themselves:
 * "Awaiting QA" -> `awaiting_qa`. Only a suggestion; `validateVocabularyId` still judges it.
 */
export function idFromLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, 32)
    .replace(/_+$/, "");
}

/**
 * The flat indexes for moving `id` one step within its group, or null at the group's end.
 * Rows of other groups between the two are stepped over and keep their order.
 */
export function groupMove(rows: readonly VocabularyRow[], id: string, direction: "up" | "down"): [number, number] | null {
  const from = rows.findIndex((row) => row.id === id);
  if (from === -1) return null;
  const category = rows[from]!.category;
  const step = direction === "up" ? -1 : 1;
  for (let to = from + step; to >= 0 && to < rows.length; to += step) {
    if (rows[to]!.category === category) return [from, to];
  }
  return null;
}

export interface RowMenuModel {
  moveUp: boolean;
  moveDown: boolean;
  /** Statuses: the other groups this one can move to, in list order. */
  moveTo: StatusCategory[];
  /** Why Delete cannot be chosen, or null when it can. */
  deleteBlocked: string | null;
  /** Task types: "Set as default" is offered (not on the default itself). */
  setDefault: boolean;
  /** Task types: "Change icon" is offered. */
  changeIcon: boolean;
}

/** What a row's ⋯ menu offers, and what it refuses with which reason. */
export function rowMenu(input: {
  row: VocabularyRow;
  rows: readonly VocabularyRow[];
  categories?: readonly StatusCategory[];
  requiredCategories?: readonly string[];
  isDefault?: boolean;
  glyphs?: boolean;
}): RowMenuModel {
  const { row, rows, categories, requiredCategories } = input;
  const category = row.category;
  const lastOfRequired =
    category !== undefined &&
    (requiredCategories ?? []).includes(category) &&
    rows.filter((other) => other.category === category).length <= 1;
  return {
    moveUp: groupMove(rows, row.id, "up") !== null,
    moveDown: groupMove(rows, row.id, "down") !== null,
    moveTo: category && categories ? categories.filter((other) => other !== category) : [],
    deleteBlocked: lastOfRequired
      ? `Every workspace needs a status in "${STATUS_GROUPS[category!]?.title ?? category}", so the last one stays.`
      : null,
    setDefault: input.isDefault === false,
    changeIcon: input.glyphs === true,
  };
}

/**
 * The draft without the removal of `id`: every other op replayed, in order, onto the served
 * rows. Null when nothing is left, which is a clean form.
 */
export function undoRemoval(served: VocabularyDraft, ops: readonly VocabularyOp[], id: string): VocabularyDraft | null {
  const kept = ops.filter((op) => !(op.op === "remove" && op.id === id));
  if (kept.length === 0) return null;
  return kept.reduce(applyDraftOp, served);
}

/** Where a type that is no longer there leaves the default: the served one if it stays, else the first left. */
export function defaultAfterRemoval(input: { removing: string; draftDefault: string; servedDefault: string; rows: readonly VocabularyRow[] }): string {
  if (input.removing !== input.draftDefault) return input.draftDefault;
  const left = input.rows.filter((row) => row.id !== input.removing);
  if (left.some((row) => row.id === input.servedDefault)) return input.servedDefault;
  return left[0]?.id ?? "";
}

// ---------------------------------------------------------------- the page

const NO_MIGRATE = "__none__";

/**
 * 44px touch targets for the controls this page composes itself, drawn at 24px and 28px: the
 * invisible area grows on a coarse pointer, never the control (the blocks' `TAP` is for 32px).
 */
const TAP_24 = "relative before:absolute before:inset-x-0 before:-inset-y-1 pointer-coarse:before:-inset-y-2.5";
const TAP_28 = "relative before:absolute before:inset-x-0 before:-inset-y-1 pointer-coarse:before:-inset-y-2";

interface KindSettingsDraft {
  glyphs: GlyphMap;
  defaultKind: string;
}

const NO_KIND_SETTINGS: KindSettingsDraft = { glyphs: NO_GLYPHS, defaultKind: "" };

export function VocabularyList({
  target,
  rows,
  usage,
  categories,
  requiredCategories,
  write,
  kindSettings,
  onDirtyChange,
}: VocabularyListProps) {
  const served = useMemo(() => emptyDraft(rows, usage), [rows, usage]);
  const draft = useDraft<VocabularyDraft>({
    served,
    signature: snapshotSignature(rows),
    isDirty: isDraftDirty,
    write: (next) => write(next.ops),
  });
  const { value, dirty, status, refusal, conflict } = draft;
  const painted = value.rows;

  // The settings half. Always a hook — hooks cannot be conditional — but with no
  // `kindSettings` it is a draft that nothing can ever make dirty.
  const servedGlyphs = kindSettings?.glyphs;
  const servedDefault = kindSettings?.defaultKind;
  const settingsServed = useMemo<KindSettingsDraft>(
    () => (servedGlyphs === undefined ? NO_KIND_SETTINGS : { glyphs: servedGlyphs, defaultKind: servedDefault ?? "" }),
    [servedGlyphs, servedDefault],
  );
  const settingsWrite = kindSettings?.write;
  const settingsDraft = useDraft<KindSettingsDraft>({
    served: settingsServed,
    signature: snapshotSignature([settingsServed.glyphs, settingsServed.defaultKind]),
    isDirty: (next) =>
      isGlyphMapDirty(next.glyphs, settingsServed.glyphs) || next.defaultKind !== settingsServed.defaultKind,
    write: async (next) => {
      const ops = kindSettingsOps({
        glyphs: { served: settingsServed.glyphs, draft: next.glyphs },
        defaultKind: { served: settingsServed.defaultKind, draft: next.defaultKind },
        configured: painted.map((row) => row.id),
      });
      // A draft that came back to what the server holds posts nothing: the store refuses
      // an empty batch, and it would be right to.
      return ops.length === 0 || !settingsWrite ? null : settingsWrite(ops);
    },
  });
  const settings = settingsDraft.value;

  const remote = useViewedFromAnotherDevice();
  const pending = status === "pending" || settingsDraft.status === "pending";
  const disabled = pending || remote;
  const anyDirty = dirty || settingsDraft.dirty;
  const anyConflict = conflict || settingsDraft.conflict;

  // ONE dirty state reaches the shell's guard, because the person made one form's worth of
  // changes. `useDraft`'s own reporting is left unused for exactly that reason.
  useEffect(() => {
    onDirtyChange?.(anyDirty);
  }, [anyDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const edit = useCallback((op: VocabularyOp) => draft.set(applyDraftOp(draft.value, op)), [draft]);

  /** Where focus goes once a keyboard move has re-rendered the list. */
  const pendingFocus = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const moveInGroup = useCallback(
    (id: string, direction: "up" | "down", focus?: string) => {
      const move = groupMove(draft.value.rows, id, direction);
      if (!move) return;
      if (focus) pendingFocus.current = focus;
      draft.set(moveDraftRow(draft.value, move[0], move[1]));
    },
    [draft],
  );
  useEffect(() => {
    const selector = pendingFocus.current;
    if (!selector) return;
    pendingFocus.current = null;
    root.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: false });
  });

  /** Kinds ops first, then the settings batch: the store lets it name only configured kinds. */
  const saveAll = useCallback(async () => {
    if (dirty && !(await draft.save())) return;
    if (settingsDraft.dirty) await settingsDraft.save();
  }, [dirty, draft, settingsDraft]);

  const discardAll = useCallback(() => {
    draft.cancel();
    settingsDraft.cancel();
    setPicking(null);
    setConfirming(null);
  }, [draft, settingsDraft]);

  const keepAll = useCallback(() => {
    draft.keep();
    settingsDraft.keep();
  }, [draft, settingsDraft]);

  const [picking, setPicking] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  const remove = useCallback(
    (id: string, migrateTo: string | null) => {
      edit(removeOp(id, migrateTo));
      setConfirming(null);
      if (picking === id) setPicking(null);
      if (kindSettings) {
        const nextDefault = defaultAfterRemoval({
          removing: id,
          draftDefault: settings.defaultKind,
          servedDefault: settingsServed.defaultKind,
          rows: painted,
        });
        if (nextDefault !== settings.defaultKind) settingsDraft.set({ ...settings, defaultKind: nextDefault });
      }
    },
    [edit, kindSettings, painted, picking, settings, settingsDraft, settingsServed.defaultKind],
  );

  const undo = useCallback(
    (id: string) => {
      const next = undoRemoval(served, value.ops, id);
      if (next) draft.set(next);
      else draft.cancel();
      // Bringing back the served default brings back the default with it.
      if (kindSettings && id === settingsServed.defaultKind && settings.defaultKind !== id) {
        settingsDraft.set({ ...settings, defaultKind: id });
      }
    },
    [draft, kindSettings, served, settings, settingsDraft, settingsServed.defaultKind, value.ops],
  );

  /**
   * The row the store's refusal is about, or null when it is about the batch. Either half can
   * refuse — a duplicate id, a glyph the store's validator rejected, a default it will not take
   * — and both sentences are attributed the same way, to the same rows.
   */
  const refused = refusal ?? settingsDraft.refusal;
  const refusedRow = refused ? attributeRefusal(refused.message, draftRefusalTargets(value)) : null;

  const servedById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const paintedIds = useMemo(() => new Set(painted.map((row) => row.id)), [painted]);
  const deleted = rows.filter((row) => !paintedIds.has(row.id));

  const noun = target === "statuses" ? "status" : "type";
  const defaultChanged = settings.defaultKind !== settingsServed.defaultKind ? 1 : 0;
  const changes = value.ops.length + changedGlyphs(settingsServed.glyphs, settings.glyphs) + defaultChanged;
  const bar = actionBarState({
    dirty: anyDirty,
    status: status === "idle" ? settingsDraft.status : status,
    blocked: anyConflict,
  });

  const servedDefaultGone = kindSettings !== undefined && servedById.has(settingsServed.defaultKind) && !paintedIds.has(settingsServed.defaultKind);
  const labelOf = (id: string) => painted.find((row) => row.id === id)?.label ?? servedById.get(id)?.label ?? id;

  const renderRow = (row: VocabularyRow) => {
    const before = servedById.get(row.id);
    const mark = !before ? "New" : before.label !== row.label || before.category !== row.category ? "Edited" : null;
    const isDefault = kindSettings ? settings.defaultKind === row.id : undefined;
    const menu = rowMenu({ row, rows: painted, categories, requiredCategories, isDefault, glyphs: kindSettings !== undefined });
    const usageCount = value.usage[row.id] ?? null;
    const onKeyDown = (focus: string) => (event: KeyboardEvent) => {
      // alt+arrow, not bare arrow: bare arrows belong to the label field.
      if (!event.altKey || disabled || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      moveInGroup(row.id, event.key === "ArrowUp" ? "up" : "down", `[data-vocabulary-row="${row.id}"] ${focus}`);
    };
    return (
      <Row
        key={row.id}
        data-vocabulary-row={row.id}
        data-invalid={refusedRow === row.id ? "" : undefined}
        className={cn(
          // The title's own clipping would cut the label field's touch area to its line.
          "hover:bg-surface-hover [&_span:has(>label[data-tap])]:overflow-visible",
          refusedRow === row.id && "bg-[var(--plain-risk-bg)]",
        )}
        icon={
          kindSettings ? (
            <button
              type="button"
              data-glyph-change={row.id}
              aria-label={`Change icon for ${row.label}`}
              aria-expanded={picking === row.id}
              aria-controls={`glyph-panel-row-${row.id}`}
              title="Change icon"
              disabled={disabled}
              onClick={() => setPicking((open) => (open === row.id ? null : row.id))}
              className={cn(ICON_BUTTON, "text-foreground")}
            >
              <GlyphPreview kind={row.id} appearance={draftAppearance(settings.glyphs, row)} size={PREVIEW_SIZES.row} />
            </button>
          ) : row.category ? (
            <StatusIcon status={row.id} category={row.category} />
          ) : undefined
        }
        title={
          <LabelField
            // The label, not just the id: a committed rename, Discard and Reload each re-seed
            // the field without a controlled input fighting the caret.
            key={`${row.id}:${row.label}`}
            row={row}
            disabled={disabled}
            onRename={(label) => edit(renameOp(row.id, label))}
            onKeyDown={onKeyDown("[data-vocabulary-label]")}
          />
        }
        aside={<code className="font-mono">{row.id}</code>}
        trailing={
          <>
            {mark ? <span className="text-label text-text-tertiary">{mark}</span> : null}
            {isDefault ? <StateChip tone="ok">Default</StateChip> : null}
            {usageCount === null ? null : (
              <span data-vocabulary-usage className="text-label whitespace-nowrap text-text-tertiary tabular-nums">
                {usageText(usageCount)}
              </span>
            )}
            <RowMenu
              row={row}
              menu={menu}
              disabled={disabled}
              onKeyDown={onKeyDown("[data-vocabulary-more]")}
              onMove={(direction) => moveInGroup(row.id, direction, `[data-vocabulary-row="${row.id}"] [data-vocabulary-more]`)}
              onMoveTo={(category) => edit(recategorizeOp(row.id, category))}
              onSetDefault={() => settingsDraft.set({ ...settings, defaultKind: row.id })}
              onChangeIcon={() => setPicking(row.id)}
              onDelete={() => setConfirming(row.id)}
            />
          </>
        }
        below={
          refusedRow === row.id || picking === row.id || confirming === row.id ? (
            <div className="space-y-2">
              {refusedRow === row.id && refused ? (
                <p role="alert" className="text-label text-[var(--plain-risk-fg)]">
                  {refused.message}
                </p>
              ) : null}
              {kindSettings && picking === row.id ? (
                <div id={`glyph-panel-row-${row.id}`}>
                  <GlyphPicker
                    kind={row}
                    appearance={draftAppearance(settings.glyphs, row)}
                    isDefault={settings.glyphs[row.id] === undefined}
                    disabled={disabled}
                    sanitize={kindSettings.sanitize}
                    onChoose={(choice) =>
                      settingsDraft.set({ ...settings, glyphs: withGlyph(settings.glyphs, row.id, toStoredGlyph(choice, row.label)) })
                    }
                    onReset={() => settingsDraft.set({ ...settings, glyphs: withGlyph(settings.glyphs, row.id, null) })}
                    onClose={() => setPicking(null)}
                  />
                </div>
              ) : null}
              {confirming === row.id ? (
                <RemoveConfirm
                  row={row}
                  noun={noun}
                  // Not known -> ask anyway. See `requiresMigrateTo` in lib/settings.ts.
                  needsMigrate={(value.usage[row.id] ?? 1) > 0}
                  usageCount={value.usage[row.id] ?? null}
                  candidates={migrateCandidates(painted, row.id)}
                  disabled={disabled}
                  onRemove={(migrateTo) => remove(row.id, migrateTo)}
                  onCancel={() => setConfirming(null)}
                />
              ) : null}
            </div>
          ) : undefined
        }
      />
    );
  };

  const renderDeleted = (row: VocabularyRow) => (
    <Row
      key={`deleted:${row.id}`}
      data-vocabulary-deleted={row.id}
      icon={
        kindSettings ? (
          <GlyphPreview kind={row.id} appearance={draftAppearance(settingsServed.glyphs, row)} size={PREVIEW_SIZES.row} className="opacity-50" />
        ) : row.category ? (
          <StatusIcon status={row.id} category={row.category} className="opacity-50" />
        ) : undefined
      }
      title={<s className="text-text-tertiary">{row.label}</s>}
      aside={<code className="font-mono">{row.id}</code>}
      trailing={
        <>
          <span className="text-label text-text-tertiary">Deleted</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => undo(row.id)}
            aria-label={`Undo deleting ${row.label}`}
            className={cn("h-6 min-h-0 rounded-md px-2 text-label text-foreground hover:bg-surface-active focus-ring", TAP_24)}
          >
            Undo
          </button>
        </>
      }
    />
  );

  /** The groups: one per status group, or the one "Types" group. */
  const groups: { key: string; title: string; hint: string; category?: StatusCategory }[] =
    target === "statuses"
      ? (categories ?? STATUS_CATEGORIES).map((category) => ({ key: category, category, ...(STATUS_GROUPS[category] ?? { title: category, hint: "" }) }))
      : [{ key: "types", title: "Types", hint: "A new task gets the default type" }];

  return (
    <div ref={root} data-vocabulary-page={target} className="@container space-y-4">
      {remote ? <Notice>You're viewing this from another device, so changes are off here.</Notice> : null}
      {anyConflict ? (
        <Notice
          tone="warn"
          data-conflict-banner=""
          action={
            <>
              <Button type="button" variant="ghost" size="sm" className={cn(CONTROL, "min-h-0")} onClick={keepAll}>
                Keep my changes
              </Button>
              <Button type="button" variant="outline" size="sm" className={cn(CONTROL, "min-h-0")} onClick={discardAll}>
                Reload
              </Button>
            </>
          }
        >
          The {target === "statuses" ? "statuses" : "task types"} changed elsewhere while you were editing.
        </Notice>
      ) : null}

      <div className={cn("grid gap-x-6 gap-y-6", target === "statuses" && "@min-[48rem]:grid-cols-2")}>
        {groups.map((group) => {
          const inGroup = group.category ? painted.filter((row) => row.category === group.category) : painted;
          const gone = group.category ? deleted.filter((row) => row.category === group.category) : deleted;
          return (
            <PageGroup key={group.key} data-vocabulary-group={group.key} title={group.title} hint={group.hint}>
              <Rows>
                {inGroup.map(renderRow)}
                {gone.map(renderDeleted)}
                <AddRow
                  key={`add:${group.key}`}
                  open={adding === group.key}
                  noun={noun}
                  groupKey={group.key}
                  empty={inGroup.length === 0}
                  existing={painted}
                  disabled={disabled}
                  onOpen={() => setAdding(group.key)}
                  onCancel={() => setAdding(null)}
                  onAdd={(id, label) => {
                    const last = group.category ? inGroup.at(-1) ?? painted.at(-1) : painted.at(-1);
                    edit(addOp({ id, label, category: group.category, after: last?.id ?? null }));
                    setAdding(null);
                  }}
                />
              </Rows>
            </PageGroup>
          );
        })}
      </div>

      {anyDirty ? (
        <>
          {servedDefaultGone ? (
            <Notice data-default-moved="">
              {labelOf(settingsServed.defaultKind)} is deleted, so new tasks will get{" "}
              {settings.defaultKind ? labelOf(settings.defaultKind) : "no type"}.
            </Notice>
          ) : null}
          {refused ? (
            <Notice tone="danger" data-section-error="">
              {refused.message}
            </Notice>
          ) : null}
          <PageFooter data-page-footer="">
            <span data-dirty-summary aria-live="polite" className="text-label text-text-secondary">
              {changes} unsaved {changes === 1 ? "change" : "changes"}
            </span>
            <span className="ml-auto flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" className={cn(CONTROL, TAP)} disabled={!bar.canCancel} onClick={discardAll}>
                Discard
              </Button>
              <Button
                type="button"
                size="sm"
                className={cn(CONTROL, TAP)}
                disabled={!bar.canSave || remote}
                aria-busy={bar.saving}
                onClick={() => void saveAll()}
              >
                {bar.saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                {bar.saving ? "Saving…" : "Save"}
              </Button>
            </span>
          </PageFooter>
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- row pieces

/**
 * ESCAPE BELONGS TO THE INLINE EDITOR FIRST. The Settings sheet is a Radix dialog, which
 * listens for Escape on the document in the capture phase, so a handler on the field would
 * run only after the whole sheet had closed. While `owns(focused)` says the Escape is this
 * editor's (an uncommitted label, an open add row), it is taken at the window, before the
 * document hears it, and only the editor is put back.
 */
function useEscapeFirst(owns: (focused: Element | null) => boolean, onEscape: () => void) {
  const latest = useRef({ owns, onEscape });
  latest.current = { owns, onEscape };
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || !latest.current.owns(document.activeElement)) return;
      event.stopPropagation();
      event.preventDefault();
      latest.current.onEscape();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

/** The label, editable where it stands: reads as text until pointed at or focused. */
function LabelField({
  row,
  disabled,
  onRename,
  onKeyDown,
}: {
  row: VocabularyRow;
  disabled: boolean;
  onRename: (label: string) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const [label, setLabel] = useState(row.label);
  const field = useRef<HTMLInputElement>(null);
  useEscapeFirst(
    (focused) => focused === field.current && label !== row.label,
    () => setLabel(row.label),
  );
  const commit = () => {
    if (labelChanged(row, label)) onRename(label.trim());
    else setLabel(row.label);
  };
  return (
    // The label element carries the touch area: a press on it focuses the field inside.
    <label data-tap="" className={cn("inline-flex max-w-full", TAP_24)}>
      <input
        ref={field}
        value={label}
        data-vocabulary-label
        aria-label={`Label for ${row.id}`}
        disabled={disabled}
        size={Math.max(label.length, 4)}
        onChange={(event) => setLabel(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          onKeyDown(event);
          if (event.defaultPrevented) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
        className="h-6 min-h-0 max-w-full min-w-0 text-ellipsis rounded-md border border-transparent bg-transparent px-1 text-body text-foreground [field-sizing:content] outline-none hover:border-input focus:border-ring focus:bg-background disabled:opacity-100"
      />
    </label>
  );
}

/** A row's ⋯ menu. Controlled so phone Back closes it (lib/back-to-close.ts) instead of the section. */
function RowMenu({
  row,
  menu,
  disabled,
  onKeyDown,
  onMove,
  onMoveTo,
  onSetDefault,
  onChangeIcon,
  onDelete,
}: {
  row: VocabularyRow;
  menu: RowMenuModel;
  disabled: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  onMove: (direction: "up" | "down") => void;
  onMoveTo: (category: StatusCategory) => void;
  onSetDefault: () => void;
  onChangeIcon: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  useBackToClose(open, () => setOpen(false));
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More for ${row.label}`}
          title="Move, delete and more"
          data-vocabulary-more={row.id}
          disabled={disabled}
          onKeyDown={onKeyDown}
          className={ICON_BUTTON}
        >
          <Ellipsis className="size-4" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {menu.setDefault ? (
          <DropdownMenuItem onSelect={onSetDefault}>
            <Star aria-hidden />
            Set as default
          </DropdownMenuItem>
        ) : null}
        {menu.changeIcon ? (
          <DropdownMenuItem onSelect={onChangeIcon}>
            <Palette aria-hidden />
            Change icon
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem disabled={!menu.moveUp} onSelect={() => onMove("up")}>
          <ArrowUp aria-hidden />
          Move up
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!menu.moveDown} onSelect={() => onMove("down")}>
          <ArrowDown aria-hidden />
          Move down
        </DropdownMenuItem>
        {menu.moveTo.length > 0 ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <CornerDownRight aria-hidden className="mr-2" />
              Move to group
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {menu.moveTo.map((category) => (
                <DropdownMenuItem key={category} onSelect={() => onMoveTo(category)}>
                  {STATUS_GROUPS[category]?.title ?? category}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={menu.deleteBlocked !== null}
          reason={menu.deleteBlocked ?? undefined}
          onSelect={onDelete}
        >
          <Trash2 aria-hidden />
          Delete…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The delete confirmation, under the row it is about. The migrate-to choice is REQUIRED when
 * anything still carries this entry, and absent when nothing does.
 */
function RemoveConfirm({
  row,
  noun,
  needsMigrate,
  usageCount,
  candidates,
  disabled,
  onRemove,
  onCancel,
}: {
  row: VocabularyRow;
  noun: string;
  needsMigrate: boolean;
  usageCount: number | null;
  candidates: VocabularyRow[];
  disabled: boolean;
  onRemove: (migrateTo: string | null) => void;
  onCancel: () => void;
}) {
  const [migrateTo, setMigrateTo] = useState<string>(NO_MIGRATE);
  const message = needsMigrate
    ? `${usageCount === null ? "Some" : usageCount} ${usageCount === 1 ? "task uses" : "tasks use"} "${row.label}". Move ${usageCount === 1 ? "it" : "them"} to:`
    : `Delete the ${noun} "${row.label}"?`;
  return (
    <div role="group" data-destructive-confirm aria-label={message} className="flex flex-wrap items-center gap-2">
      <span className="text-label text-text-secondary">{message}</span>
      {needsMigrate ? (
        <Select value={migrateTo} onValueChange={setMigrateTo} disabled={disabled}>
          <SelectTrigger size="sm" aria-label={`Move tasks from ${row.id} to`} className={cn("h-7 min-h-0 w-[11rem] text-body", TAP_28)}>
            <SelectValue placeholder="Choose one" />
          </SelectTrigger>
          <SelectContent>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <span className="ml-auto flex items-center gap-1.5">
        <Button type="button" variant="ghost" size="sm" className={cn("h-7 min-h-0 text-body", TAP_28)} onClick={onCancel} disabled={disabled}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className={cn("h-7 min-h-0 text-body", TAP_28)}
          disabled={disabled || (needsMigrate && migrateTo === NO_MIGRATE)}
          onClick={() => onRemove(migrateTo === NO_MIGRATE ? null : migrateTo)}
        >
          Delete
        </Button>
      </span>
    </div>
  );
}

/**
 * The last row of a group: "Add status", which becomes the editor in place. The label comes
 * first and the id follows it as typed, until the person edits the id themselves.
 */
function AddRow({
  open,
  noun,
  groupKey,
  empty,
  existing,
  disabled,
  onOpen,
  onCancel,
  onAdd,
}: {
  open: boolean;
  noun: string;
  groupKey: string;
  empty: boolean;
  existing: readonly VocabularyRow[];
  disabled: boolean;
  onOpen: () => void;
  onCancel: () => void;
  onAdd: (id: string, label: string) => void;
}) {
  const [label, setLabel] = useState("");
  const [id, setId] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const effectiveId = idEdited ? id : idFromLabel(label);
  const idError = effectiveId.trim() === "" ? null : validateVocabularyId(effectiveId, existing);
  const reset = () => {
    setLabel("");
    setId("");
    setIdEdited(false);
  };
  const form = useRef<HTMLFormElement>(null);
  // Closing the editor (Add, Cancel, Escape) puts focus back on the row that opened it.
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  useEscapeFirst(
    (focused) => open && !!focused && !!form.current?.contains(focused),
    () => {
      reset();
      onCancel();
    },
  );

  if (!open) {
    return (
      <li data-vocabulary-add={groupKey}>
        <button
          ref={opener}
          type="button"
          disabled={disabled}
          onClick={onOpen}
          // A 36px list row: the row is its own touch target.
          className="flex h-9 min-h-0 w-full items-center gap-2.5 px-3 text-left text-body text-text-tertiary hover:bg-surface-hover hover:text-foreground focus-ring disabled:opacity-50"
        >
          <Plus aria-hidden className="size-4" />
          {empty ? `No ${noun} in this group yet. Add one` : `Add ${noun}`}
        </button>
      </li>
    );
  }

  const submit = () => {
    if (idError || effectiveId.trim() === "") return;
    onAdd(effectiveId, label);
    reset();
  };
  const fieldClass = "h-7 min-h-0 w-full min-w-0 rounded-md border bg-background px-2 text-body focus-ring outline-none";
  return (
    <li data-vocabulary-add={groupKey} data-open="" className="px-3 py-2">
      <form
        ref={form}
        // gap-y-4: when the editor wraps on a narrow pane, each line's 44px touch areas fit
        // in the gap between them instead of covering each other.
        className="flex flex-wrap items-center gap-x-2 gap-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Plus aria-hidden className="size-4 shrink-0 text-text-tertiary" />
        <label className={cn("min-w-0 flex-1 basis-32", TAP_28)}>
          <input
            // A deliberate press on "Add" opened this; the field it opened is where typing goes.
            autoFocus
            aria-label={`New ${noun} name`}
            placeholder="Name"
            value={label}
            disabled={disabled}
            onChange={(event) => setLabel(event.target.value)}
            className={fieldClass}
          />
        </label>
        <label className={cn("w-36 basis-28", TAP_28)}>
          <input
            aria-label={`New ${noun} id`}
            aria-invalid={idError ? true : undefined}
            placeholder="id"
            value={effectiveId}
            disabled={disabled}
            onChange={(event) => {
              setIdEdited(true);
              setId(event.target.value);
            }}
            className={cn(fieldClass, "font-mono text-label text-text-secondary")}
          />
        </label>
        <span className="ml-auto flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn("h-7 min-h-0 text-body", TAP_28)}
            onClick={() => {
              reset();
              onCancel();
            }}
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" className={cn("h-7 min-h-0 text-body", TAP_28)} disabled={disabled || effectiveId.trim() === "" || idError !== null}>
            Add
          </Button>
        </span>
        {idError ? (
          <p role="alert" className="basis-full pl-6 text-label text-[var(--plain-risk-fg)]">
            {idError}
          </p>
        ) : null}
      </form>
    </li>
  );
}

