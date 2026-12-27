/**
 * A REGISTRY-DRIVEN CATEGORY, EDITABLE — R6c (STA-178), on the page blocks.
 *
 * A `fields` category is nothing but its definitions. Each becomes a `FieldRow` whose control is
 * chosen by the definition's value schema: a switch for a boolean, a number field (with its unit)
 * for an integer, a text field for a string, and for an enum either a menu or, when every value
 * has a sentence of its own, a described choice laid out under the label. The words come from
 * `field-copy.ts` (display only; the registry's text stays the CLI's), and so do the groups.
 * Nothing here names a setting or a category.
 *
 * Two ways a value is written:
 *
 *   - a WORKSPACE setting is drafted: edits collect, the pinned footer appears while there is
 *     something to save ("N unsaved changes", Discard, Save), and Save posts the draft as one
 *     batch, exactly as before;
 *   - a GLOBAL setting the page may write (`ui.browserWritable`) applies at once through
 *     `writeGlobal`, with its feedback on its own row: a spinner, then Saved, or the refusal.
 *     Any other global setting is a read-only fact with the command that changes it.
 *
 * A row whose value differs from the default says Changed and offers its own Reset; a row at its
 * default shows neither.
 *
 * The page is editable wherever it is open: the server takes a write from any page that holds
 * the UI token (a phone on the tailnet included), so there is no read-only "another device" state.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Refusal } from "@/lib/refusal";
import {
  settingValueIn,
  type SettingDefinitionView,
  type SettingOp,
  type SettingValueView,
  type WorkspaceSettingsEnvelope,
} from "@/lib/settings";
import { cn } from "@/lib/utils";
import { fieldCopy, fieldWords, groupDefinitions, READ_ONLY_NOTE, valueWords } from "./field-copy";
import {
  fieldsDraftErrors,
  fieldsDraftOps,
  fieldsRefusalTargets,
  isFieldsDraftDirty,
  isResettable,
  resetField,
  setFieldValue,
  shownValue,
  type FieldsDraft,
} from "./form/fields-draft";
import {
  actionBarState,
  attributeRefusal,
  type ActionBarState,
  parseFieldInput,
  sameValue,
  snapshotSignature,
  validateFieldValue,
} from "./form/form-model";
import { ConflictBanner, type FieldAria } from "./form/primitives";
import { useDraft } from "./form/useDraft";
import { CONTROL, EmptyState, FieldRow, ICON_BUTTON, Notice, PageFooter, PageGroup, Rows, Switch, TAP } from "./page/blocks";

export interface FieldsFormProps {
  definitions: readonly SettingDefinitionView[];
  settings: WorkspaceSettingsEnvelope;
  /** Posts a workspace draft. */
  write: (ops: SettingOp[]) => Promise<Refusal | null>;
  /** Posts one global setting at once (`ui.browserWritable` only). Without it, global rows are read-only. */
  writeGlobal?: (ops: SettingOp[]) => Promise<Refusal | null>;
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * A definition's own row (a `FieldRow`) in place of the generic one, or undefined for the
   * generic one. The Inbox notification's toggle (AttentionNotificationsField) is the one so far:
   * it asks the browser for permission, which no generic row does. `disabled` is the page's
   * answer to "can anything be changed here".
   */
  renderField?: (definition: SettingDefinitionView) => ReactNode | undefined;
  /**
   * Something under a group's rows that follows its unsaved values as they are typed: the
   * follow-up group's live preview is the one so far. Keyed on the group's stable `id`.
   */
  renderGroupFooter?: (group: FieldsGroupContext) => ReactNode;
}

/** What a group footer sees: the group, and its values as the page shows them now. */
export interface FieldsGroupContext {
  /** Stable (`field-copy.ts`), unlike the title. */
  id: string;
  title: string;
  /** A row of this group has an unsaved edit. */
  dirty: boolean;
  /** No row of this group holds a value Save would refuse. */
  valid: boolean;
  /**
   * A setting's value as its row shows it now: the unsaved draft's, else the saved one. A number
   * field being typed can hold something that is not a number yet ("" or "1.5"); `valid` says so.
   */
  read: (key: string) => unknown;
  /** A setting's saved value (its default when nothing is stored): the fallback for a value being typed. */
  saved: (key: string) => unknown;
}

/** A group's footer context from the form's draft: pure, so a test can call it without a DOM. */
export function groupFooterContext(
  group: { id: string; title: string; definitions: readonly SettingDefinitionView[] },
  draft: FieldsDraft,
  served: Readonly<Record<string, SettingValueView | undefined>>,
  errors: Readonly<Record<string, string>>,
  all: readonly SettingDefinitionView[] = group.definitions,
): FieldsGroupContext {
  const byKey = new Map(all.map((definition) => [definition.key, definition]));
  return {
    id: group.id,
    title: group.title,
    dirty: group.definitions.some((definition) => definition.key in draft),
    valid: group.definitions.every((definition) => !errors[definition.key]),
    read: (key) => {
      const definition = byKey.get(key);
      return definition ? shownValue(draft, definition, served[key]) : undefined;
    },
    saved: (key) => {
      const definition = byKey.get(key);
      return definition ? (served[key]?.value ?? definition.default) : undefined;
    },
  };
}

/** With `TAP` on a 24px (`xs`) button: its touch area reaches 44px. */
export const SMALL_TAP = "pointer-coarse:before:-inset-y-2.5";

/** Text with `code` spans. */
function withCode(text: string): ReactNode {
  const parts = text.split("`");
  if (parts.length < 3) return text;
  return parts.map((part, index) => (index % 2 === 1 ? <code key={index} className="font-mono text-[0.95em] whitespace-nowrap">{part}</code> : part));
}

function ariaFor(id: string, hasError: boolean): FieldAria {
  return {
    id,
    "aria-describedby": [`${id}-description`, hasError ? `${id}-error` : null].filter(Boolean).join(" "),
    "aria-invalid": hasError ? true : undefined,
  };
}

/** Every value has a sentence of its own: shown as a described choice under the label. */
function isDescribedChoice(definition: SettingDefinitionView): boolean {
  if (definition.schema.type !== "enum") return false;
  const options = fieldCopy(definition.key).options;
  return definition.schema.values.every((value) => options?.[value]?.description);
}

export function ResetButton({ label, disabled, onReset }: { label: string; disabled: boolean; onReset: () => void }) {
  return (
    <button type="button" className={ICON_BUTTON} title="Reset to default" aria-label={`Reset ${label} to default`} disabled={disabled} onClick={onReset}>
      <RotateCcw aria-hidden className="size-3.5" />
    </button>
  );
}

/** A control for a value, chosen by its schema. Integers and strings report each keystroke. */
function Control({
  definition,
  value,
  aria,
  disabled,
  onChange,
  onCommit,
}: {
  definition: SettingDefinitionView;
  value: unknown;
  aria: FieldAria;
  disabled: boolean;
  onChange: (value: unknown) => void;
  /** Enter or leaving the field: the at-once rows write here. */
  onCommit?: () => void;
}) {
  const schema = definition.schema;
  const typing = {
    onBlur: onCommit,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") onCommit?.();
    },
  };
  switch (schema.type) {
    case "boolean":
      return <Switch id={aria.id} aria-describedby={aria["aria-describedby"]} aria-invalid={aria["aria-invalid"]} checked={value === true} disabled={disabled} onCheckedChange={onChange} />;
    case "integer": {
      const unit = fieldCopy(definition.key).unit;
      return (
        <label className={cn(TAP, "flex items-center gap-2")}>
          <Input
            {...aria}
            {...typing}
            type="number"
            inputMode="numeric"
            min={schema.min}
            max={schema.max}
            step={1}
            value={typeof value === "number" || typeof value === "string" ? value : ""}
            disabled={disabled}
            onChange={(event) => onChange(parseFieldInput(schema, event.target.value))}
            className={cn(CONTROL, "w-20 px-2 font-mono tabular-nums md:text-body")}
          />
          {unit ? <span className="text-label text-muted-foreground">{unit}</span> : null}
        </label>
      );
    }
    case "string":
      return (
        // A label around the field carries the touch area an <input> cannot draw itself.
        <label className={cn(TAP, "block w-full")}>
          <Input
          {...aria}
          {...typing}
          type="text"
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className={cn(CONTROL, "w-full px-2.5 md:text-body")}
        />
        </label>
      );
    case "enum":
      return (
        <Select value={typeof value === "string" ? value : ""} disabled={disabled} onValueChange={onChange}>
          <SelectTrigger
            id={aria.id}
            aria-describedby={aria["aria-describedby"]}
            aria-invalid={aria["aria-invalid"]}
            size="sm"
            className={cn(CONTROL, TAP, "w-full px-2.5 md:text-body")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {schema.values.map((option) => (
              <SelectItem key={option} value={option}>
                {valueWords(definition, option)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case "kindAppearance":
    case "json":
      // Edited on its own page (Task types, Flows); never a `fields` row.
      return null;
  }
}

/** The described choice: one radio per value, each its label and its sentence. */
export function Choice({
  definition,
  value,
  disabled,
  describedBy,
  onChange,
}: {
  definition: SettingDefinitionView;
  value: unknown;
  disabled: boolean;
  describedBy: string;
  onChange: (value: string) => void;
}) {
  if (definition.schema.type !== "enum") return null;
  const id = `setting-${definition.key}`;
  const copy = fieldCopy(definition.key);
  return (
    <div id={id} role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={describedBy} className="min-w-0 flex-1 space-y-0.5">
      {definition.schema.values.map((option) => {
        const words = copy.options?.[option];
        return (
          <label
            key={option}
            className={cn("flex items-baseline gap-2 rounded-md py-1 text-body pointer-coarse:py-3", disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer")}
          >
            <input
              type="radio"
              name={id}
              value={option}
              checked={value === option}
              disabled={disabled}
              onChange={() => onChange(option)}
              className="relative top-0.5 size-3.5 min-h-0 shrink-0 accent-primary focus-ring"
            />
            <span className="min-w-0">
              <span className="font-medium">{words?.label ?? option}</span>
              {words?.description ? <span className="text-label text-muted-foreground"> {words.description}</span> : null}
            </span>
          </label>
        );
      })}
      {copy.optionsNote ? <p className="pt-1 text-label text-text-tertiary">{copy.optionsNote}</p> : null}
    </div>
  );
}

/** A global setting this page may write: applies at once, says how it went on its own row. */
function AtOnceRow({
  definition,
  served,
  write,
}: {
  definition: SettingDefinitionView;
  served: SettingValueView | undefined;
  write: (ops: SettingOp[]) => Promise<Refusal | null>;
}) {
  const id = `setting-${definition.key}`;
  const words = fieldWords(definition);
  /** What is typed and not yet written (a text or number field). */
  const [typed, setTyped] = useState<unknown>(undefined);
  /** What was written and is not yet served back. */
  const [pending, setPending] = useState<{ value: unknown } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What was typed while a write was in flight: written next, never dropped. */
  const queued = useRef<{ value: unknown } | null>(null);
  /** The last value the store refused: not posted again until the field changes. */
  const refused = useRef<{ value: unknown } | null>(null);

  // The served value catches up after the write; the written one stands until then.
  useEffect(() => setPending(null), [served?.value]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [saved]);

  const current = pending ? pending.value : (served?.value ?? definition.default);
  const shown = typed !== undefined ? typed : current;

  const commit = async (next: unknown) => {
    if (busy) {
      queued.current = { value: next };
      return;
    }
    if (refused.current && sameValue(next, refused.current.value)) return;
    if (sameValue(next, current)) {
      setTyped(undefined);
      setError(null);
      return;
    }
    const problem = validateFieldValue(definition.schema, next);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setSaved(false);
    setBusy(true);
    setPending({ value: next });
    try {
      const refusal = await write([{ op: "set", key: definition.key, value: next }]);
      if (refusal) {
        setPending(null);
        setError(refusal.message);
        refused.current = { value: next };
        return;
      }
      // Only what was written is cleared: text typed since stays in the field.
      setTyped((now: unknown) => (now === undefined || sameValue(now, next) ? undefined : now));
      setSaved(true);
    } finally {
      setBusy(false);
    }
  };
  // A write that finished with something typed meanwhile: write that too.
  useEffect(() => {
    if (busy || !queued.current) return;
    const next = queued.current.value;
    queued.current = null;
    void commit(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const typing = definition.schema.type === "string" || definition.schema.type === "integer";
  const changed = !sameValue(current, definition.default);
  const control = (
    <Control
      definition={definition}
      value={served?.redacted ? "" : shown}
      aria={ariaFor(id, error !== null)}
      disabled={false}
      onChange={(next) => {
        if (!typing) return void commit(next);
        refused.current = null;
        setTyped(next);
      }}
      onCommit={typing ? () => typed !== undefined && void commit(typed) : undefined}
    />
  );
  const status = busy ? (
    <Loader2 aria-label="Saving" className="size-3.5 animate-spin text-text-tertiary" />
  ) : saved ? (
    <span className="flex items-center gap-1 text-label text-[var(--plain-ok-fg)]">
      <Check aria-hidden className="size-3.5" />
      Saved
    </span>
  ) : changed && definition.ui.resettable !== false ? (
    <ResetButton label={words.label} disabled={false} onReset={() => void commit(definition.default)} />
  ) : null;

  return (
    <FieldRow
      data-settings-field={id}
      data-invalid={error ? "" : undefined}
      label={words.label}
      htmlFor={id}
      description={<span id={`${id}-description`}>{withCode(words.description)}</span>}
      control={control}
      note={words.note ? withCode(words.note) : undefined}
      error={error ? <span id={`${id}-error`}>{error}</span> : null}
      changed={changed}
      actions={<span aria-live="polite" className="contents">{status}</span>}
    />
  );
}

/** A global setting only the CLI writes: its value, and the command that changes it. */
function ReadOnlyRow({ definition, served }: { definition: SettingDefinitionView; served: SettingValueView | undefined }) {
  const id = `setting-${definition.key}`;
  const words = fieldWords(definition);
  const value = served?.redacted ? "Hidden" : valueWords(definition, served?.value ?? definition.default);
  return (
    <FieldRow
      data-settings-field={id}
      data-read-only=""
      label={words.label}
      description={<span id={`${id}-description`}>{withCode(words.description)}</span>}
      control={
        <span id={id} aria-describedby={`${id}-description`} className="font-mono text-body tabular-nums text-text-secondary">
          {value}
        </span>
      }
      note={withCode(words.note ?? READ_ONLY_NOTE)}
    />
  );
}

/** The pinned bar, while a draft has something to save: how many changes, Discard, Save. */
export function UnsavedFooter({
  count,
  state,
  onDiscard,
  onSave,
}: {
  count: number;
  state: Pick<ActionBarState, "canSave" | "canCancel" | "saving">;
  onDiscard: () => void;
  onSave: () => void;
}) {
  return (
    <PageFooter data-settings-footer="">
      <span data-dirty-summary aria-live="polite" className="text-label text-muted-foreground">
        {count} unsaved {count === 1 ? "change" : "changes"}
      </span>
      <span className="ml-auto flex items-center gap-2">
        <Button type="button" variant="ghost" size="sm" className={cn("min-h-0", TAP)} disabled={!state.canCancel} onClick={onDiscard}>
          Discard
        </Button>
        <Button type="button" size="sm" className={cn("min-h-0", TAP)} disabled={!state.canSave} aria-busy={state.saving} onClick={onSave}>
          {state.saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          {state.saving ? "Saving…" : "Save"}
        </Button>
      </span>
    </PageFooter>
  );
}

export function FieldsForm({ definitions, settings, write, writeGlobal, onDirtyChange, renderField, renderGroupFooter }: FieldsFormProps) {
  const served = useMemo(
    () => Object.fromEntries(definitions.map((d) => [d.key, settingValueIn(settings, d.key)])),
    [definitions, settings],
  ) as Record<string, SettingValueView | undefined>;
  const empty = useMemo<FieldsDraft>(() => ({}), []);
  const draft = useDraft<FieldsDraft>({
    served: empty,
    signature: snapshotSignature(definitions.map((d) => served[d.key] ?? null)),
    isDirty: isFieldsDraftDirty,
    write: (next) => write(fieldsDraftOps(next, definitions)),
    onDirtyChange,
  });
  const { value, dirty, status, refusal, conflict } = draft;
  const locked = status === "pending";

  const errors = fieldsDraftErrors(value, definitions);
  const refusedKey = refusal ? attributeRefusal(refusal.message, fieldsRefusalTargets(definitions)) : null;
  if (refusal && refusedKey) errors[refusedKey] = refusal.message;
  const pageError = refusal && !refusedKey ? refusal.message : null;

  const bar = actionBarState({
    dirty,
    status,
    blocked: conflict || Object.keys(fieldsDraftErrors(value, definitions)).length > 0,
    resettable: false,
  });

  if (definitions.length === 0) {
    return <EmptyState title="Nothing is registered in this category yet." />;
  }

  const drafted = (definition: SettingDefinitionView) => definition.scope === "workspace";
  const differs = (definition: SettingDefinitionView) =>
    !sameValue(shownValue(value, definition, served[definition.key]), definition.default);
  const resetRows = (rows: readonly SettingDefinitionView[]) => {
    let next = value;
    for (const d of rows) if (drafted(d)) next = resetField(next, d, served[d.key]);
    draft.set(next);
  };
  const unsaved = Object.keys(value).length;

  const draftedRow = (definition: SettingDefinitionView) => {
    const id = `setting-${definition.key}`;
    const current = served[definition.key];
    const shown = current?.redacted ? "" : shownValue(value, definition, current);
    const words = fieldWords(definition);
    const error = errors[definition.key] ?? null;
    const changed = differs(definition);
    const onChange = (next: unknown) => draft.set(setFieldValue(value, definition, current, next));
    const actions =
      changed && isResettable(value, definition, current) ? (
        <ResetButton label={words.label} disabled={locked} onReset={() => draft.set(resetField(value, definition, current))} />
      ) : undefined;
    const description = <span id={`${id}-description`}>{withCode(words.description)}</span>;
    const errorLine = error ? <span id={`${id}-error`}>{error}</span> : null;
    const marks = {
      "data-settings-field": id,
      "data-dirty": definition.key in value ? "" : undefined,
      "data-invalid": error ? "" : undefined,
    };
    if (isDescribedChoice(definition)) {
      return (
        <FieldRow
          key={definition.key}
          {...marks}
          stacked
          label={<span id={`${id}-label`}>{words.label}</span>}
          description={description}
          control={
            <Choice
              definition={definition}
              value={shown}
              disabled={locked}
              describedBy={`${id}-description${error ? ` ${id}-error` : ""}`}
              onChange={onChange}
            />
          }
          error={errorLine}
          changed={changed}
          actions={actions}
        />
      );
    }
    return (
      <FieldRow
        key={definition.key}
        {...marks}
        label={words.label}
        htmlFor={id}
        description={description}
        control={
          <Control definition={definition} value={shown} aria={ariaFor(id, error !== null)} disabled={locked} onChange={onChange} />
        }
        note={words.note ? withCode(words.note) : undefined}
        error={errorLine}
        changed={changed}
        actions={actions}
      />
    );
  };

  const row = (definition: SettingDefinitionView) => {
    const own = renderField?.(definition);
    if (own !== undefined) return <Fragment key={definition.key}>{own}</Fragment>;
    if (drafted(definition)) return draftedRow(definition);
    if (definition.ui.browserWritable && writeGlobal) {
      return <AtOnceRow key={definition.key} definition={definition} served={served[definition.key]} write={writeGlobal} />;
    }
    return <ReadOnlyRow key={definition.key} definition={definition} served={served[definition.key]} />;
  };

  return (
    <div data-settings-fields className="space-y-6">
      {conflict ? <ConflictBanner what="settings" onReload={draft.cancel} onKeep={draft.keep} /> : null}
      {pageError ? <Notice tone="danger">{pageError}</Notice> : null}

      {groupDefinitions(definitions).map((group) => {
        const resettable = group.definitions.filter((d) => drafted(d) && d.ui.resettable !== false && differs(d));
        return (
          <PageGroup
            key={group.id}
            data-settings-group={group.id}
            title={group.title}
            action={
              resettable.length > 0 ? (
                <Button type="button" variant="ghost" size="xs" className={cn("min-h-0", TAP, SMALL_TAP)} disabled={locked} onClick={() => resetRows(group.definitions)}>
                  Reset all to defaults
                </Button>
              ) : undefined
            }
          >
            <Rows>{group.definitions.map(row)}</Rows>
            {renderGroupFooter?.(groupFooterContext(group, value, served, errors, definitions))}
          </PageGroup>
        );
      })}

      {dirty ? <UnsavedFooter count={unsaved} state={bar} onDiscard={draft.cancel} onSave={() => void draft.save()} /> : null}
    </div>
  );
}
