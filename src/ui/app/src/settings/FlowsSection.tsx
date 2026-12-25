/**
 * SETTINGS → FLOWS: which flow applies in a workspace, and the rules every flow keeps. Nine
 * settings, each a person's. They are drafted and saved together, as the other workspace sections
 * are; what may be chosen comes from `GET /api/flow-settings`, and the store judges what is saved.
 * Its refusal is shown on the row it is about.
 *
 * Fields hold 16px text on a phone: a browser zooms the page into a smaller one.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, Lock, RefreshCw, Workflow } from "lucide-react";
import { KindGlyph } from "@/components/task-list/KindGlyph";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AuthError, getFlowSettings } from "@/lib/api";
import type { Refusal } from "@/lib/refusal";
import { settingValueIn, type SettingOp, type SettingValueView, type WorkspaceSettingsEnvelope } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { LoadingState } from "@/views/ViewChrome";
import type { FlowSettingChoices } from "../../../../core/flow-settings";
import { fieldWords, valueWords } from "./field-copy";
import { Choice, ResetButton, UnsavedFooter } from "./FieldsForm";
import {
  alwaysOn, floorGates, flowLabel, flowsHref, goneKinds, hasOwnFlows, isDrawn, kindRow, namesIn, newFlowProblem, publishersProblem, refusedRow, sameSetting, saysOfNewFlow,
  withChosen, withFloorGate, withKindFlow, type FlowChoice, type FlowsByKind, type GateFloor, type NewFlowField,
} from "./flows-settings";
import { fieldsDraftOps, isFieldsDraftDirty, isResettable, resetField, setFieldValue, shownValue, type FieldsDraft } from "./form/fields-draft";
import { actionBarState, parseFieldInput, sameValue, snapshotSignature } from "./form/form-model";
import { ConflictBanner } from "./form/primitives";
import { useDraft } from "./form/useDraft";
import { whenWords } from "./labs/labs-model";
import { CONTROL, EmptyState, FieldRow, Notice, PageGroup, Rows, Switch, TAP } from "./page/blocks";

const FIELD = cn(CONTROL, TAP, "text-base md:text-body");
const SELECT = cn(FIELD, "w-full min-w-0 flex-1 px-2.5");
/** A menu beside its label on a phone too: as wide as its longest usual answer. */
const beside = (width: string) => cn("flex-none @min-[34rem]:w-full @min-[34rem]:flex-1", width);
const LINK = "relative inline-flex min-h-0 rounded text-label text-text-secondary underline underline-offset-2 before:absolute before:-inset-2 pointer-coarse:before:-inset-3 hover:text-foreground focus-ring";

/** The choice of a task type with no flow of its own. No flow has this id. */
const WORKSPACE_DEFAULT = "workspace-default";
const NO_DRAFT: FieldsDraft = {};

export interface FlowsSectionProps {
  ws?: string;
  settings: WorkspaceSettingsEnvelope;
  write: (ops: SettingOp[]) => Promise<Refusal | null>;
  onDirtyChange?: (dirty: boolean) => void;
}

export function FlowsSection({ ws, settings, ...form }: FlowsSectionProps) {
  const [choices, setChoices] = useState<FlowSettingChoices | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  // `settings` is a new object after every write and every change elsewhere.
  useEffect(() => {
    const read = new AbortController();
    getFlowSettings(ws, read.signal)
      .then((next) => { setChoices(next); setError(null); })
      .catch((caught: unknown) => {
        if (read.signal.aborted || caught instanceof AuthError) return;
        setError(caught instanceof Error ? caught : new Error(String(caught)));
      });
    return () => read.abort();
  }, [ws, settings, attempt]);

  if (!choices && !error) return <LoadingState rows={4} />;
  return (
    <>
      {error ? (
        <Notice tone={choices ? "warn" : "danger"} icon={choices ? RefreshCw : AlertTriangle} className="mb-3" action={<Button type="button" variant="outline" size="xs" className={cn("min-h-0", TAP)} onClick={() => setAttempt((n) => n + 1)}>Retry</Button>}>
          {choices ? "Couldn't refresh the flows you can choose. " : "The flows of this workspace couldn't be loaded. "}{error.message}
        </Notice>
      ) : null}
      {choices ? <FlowsForm ws={ws} settings={settings} choices={choices} {...form} /> : null}
    </>
  );
}

export function FlowsForm({ ws, settings, choices: offered, write, onDirtyChange }: FlowsSectionProps & { choices: FlowSettingChoices }) {
  const definitions = useMemo(() => settings.registry.definitions.filter(({ category }) => category === "flows"), [settings]);
  const served = (key: string): SettingValueView | undefined => settingValueIn(settings, key);
  const draft = useDraft<FieldsDraft>({
    served: NO_DRAFT,
    signature: snapshotSignature(definitions.map(({ key }) => served(key) ?? null)),
    isDirty: isFieldsDraftDirty,
    write: (next) => write(fieldsDraftOps(next, definitions)),
    onDirtyChange,
  });
  const locked = draft.status === "pending";
  const definitionOf = (key: string) => definitions.find((definition) => definition.key === key)!;
  const read = <T,>(key: string) => shownValue(draft.value, definitionOf(key), served(key)) as T;
  /** Task types that went while a flow was being chosen for them. Said until the next change. */
  const [dropped, setDropped] = useState<readonly string[]>([]);
  /** A value back at its default is a reset, so nothing is left stored for it. */
  const put = (key: string, value: unknown) => {
    const definition = definitionOf(key);
    const held = served(key)?.value ?? definition.default;
    const back = !sameSetting(value, held) && sameSetting(value, definition.default);
    draft.set(back ? resetField(draft.value, definition, served(key)) : setFieldValue(draft.value, definition, served(key), sameSetting(value, held) ? held : value));
  };
  const set = (key: string, value: unknown) => {
    setDropped([]);
    put(key, value);
  };

  const byKind = read<FlowsByKind>("flows.byKind");
  const workspaceFlow = read<string>("flows.default");
  /** Every flow offered since the page opened: one chosen here may be removed before it is saved. */
  const heldByKind = (served("flows.byKind")?.value ?? {}) as FlowsByKind;
  const gone = goneKinds(byKind, heldByKind, settings.kinds);
  useEffect(() => {
    // One save is one batch: a type that is not there would refuse every other change with it.
    if (locked || gone.length === 0) return;
    setDropped((before) => [...new Set([...before, ...gone])]);
    put("flows.byKind", gone.reduce((left, kind) => withKindFlow(left, kind, null), byKind));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, gone.join()]);
  const seen = useRef(new Map<string, FlowChoice>()).current;
  for (const flow of offered.flows) seen.set(flow.flowId, flow);
  const choices = { ...offered, flows: withChosen(offered.flows, [workspaceFlow, ...Object.values(byKind)], seen) };
  const floor = read<GateFloor>("flows.floor");
  const newFlow = read<Readonly<Record<string, unknown>>>("flows.defaultsForNew");
  const publishers = read<readonly string[]>("flows.publishers");

  /** Judged and saved by what it says beyond the defaults: a value stored in full is the same one. */
  const setNewFlow = (field: NewFlowField, value: unknown) => {
    const { default: unset } = definitionOf("flows.defaultsForNew");
    const held = (served("flows.defaultsForNew")?.value ?? unset) as Readonly<Record<string, unknown>>;
    const next = saysOfNewFlow(choices.newFlow, { ...newFlow, [field.key]: value });
    set("flows.defaultsForNew", sameSetting(next, saysOfNewFlow(choices.newFlow, held)) ? held : Object.keys(next).length > 0 ? next : unset);
  };
  const newFlowValue = (field: NewFlowField) => newFlow[field.key] ?? field.default;
  const problems: Record<string, string | null> = Object.fromEntries([
    ...choices.newFlow.map((field) => [`new:${field.key}`, newFlowProblem(field, newFlowValue(field))]),
    ["flows.publishers", publishersProblem(publishers)],
  ]);
  const blocked = draft.conflict || Object.values(problems).some((problem) => problem !== null);
  const refusedAt = draft.refusal && refusedRow(draft.refusal.message, fieldsDraftOps(draft.value, definitions), choices, { byKind: heldByKind });
  const kinds = settings.kinds.filter(({ id }) => !choices.flowlessKinds.includes(id));
  /** Only a row on the page can say why; else the page does. */
  const refused = refusedAt !== null && isDrawn(refusedAt, hasOwnFlows(choices.flows) ? kinds : null) ? refusedAt : null;
  const errorOf = (row: string) => problems[row] ?? (draft.refusal && refused === row ? draft.refusal.message : null);

  /** Who saved a value, until it is edited here. */
  const recorded = (key: string, what?: string) => {
    const change = key in draft.value ? undefined : choices.changes[key];
    return change ? <Recorded what={what} {...change} /> : null;
  };
  const reset = (key: string, label: string) => (isResettable(draft.value, definitionOf(key), served(key))
    ? <ResetButton label={label} disabled={locked} onReset={() => draft.set(resetField(draft.value, definitionOf(key), served(key)))} /> : undefined);

  /** A row that is a setting of its own. */
  const row = (key: string, control: (aria: Aria) => ReactNode, more: Partial<Omit<Parameters<typeof FieldRow>[0], "control">> = {}) => {
    const { label, description } = fieldWords(definitionOf(key));
    return <SettingRow id={`setting-${key}`} label={label} description={description} error={errorOf(key)} changed={recorded(key) ?? !sameValue(read(key), definitionOf(key).default)} actions={reset(key, label)} control={control} {...more} />;
  };
  const menu = (key: string) => (aria: Aria) => (
    <Menu aria={aria} value={read<string>(key)} disabled={locked} onChange={(next) => set(key, next)} options={(definitionOf(key).schema as { values: string[] }).values.map((option) => ({ value: option, label: valueWords(definitionOf(key), option) }))} />
  );
  const toggle = (key: string) => ({ id, ...aria }: Aria) => <Switch id={id} {...aria} checked={read<boolean>(key)} disabled={locked} onCheckedChange={(next) => set(key, next)} />;

  const flowOptions = (current: string | undefined) => choices.flows.filter(({ flowId, reason }) => reason === null || flowId === current).map((flow) => ({ value: flow.flowId, label: flowLabel(flow) }));
  const passedOver = (flowId: string | undefined, next: string) => (choices.flows.some((flow) => flow.flowId === flowId && flow.reason) ? `Tickets follow ${next} until you choose another.` : undefined);
  const href = flowsHref(ws);
  const openFlows = href ? <a href={href} className={LINK}>Open Flows</a> : undefined;
  const reviews = definitionOf("flows.unverifiedSessions");

  return (
    <div data-settings-flows="" className="space-y-6">
      {draft.conflict ? <ConflictBanner what="settings" onReload={draft.cancel} onKeep={draft.keep} /> : null}
      {draft.refusal && !refused ? <Notice tone="danger">{draft.refusal.message}</Notice> : null}
      {dropped.length > 0 ? (
        <Notice tone="warn" icon={AlertTriangle} data-flow-settings-dropped={dropped.join(" ")}>
          {listed(dropped.map((kind) => `"${kind}"`))} {dropped.length === 1 ? "is no longer a task type here. The flow you chose for it was" : "are no longer task types here. The flows you chose for them were"} left out.
        </Notice>
      ) : null}

      <PageGroup title="Which flow applies" data-flow-settings="applies" action={hasOwnFlows(choices.flows) ? openFlows : undefined}>
        {hasOwnFlows(choices.flows) ? (
          <>
            <Rows>
              {row("flows.default", (aria) => (
                <Menu aria={aria} value={workspaceFlow} disabled={locked} options={flowOptions(workspaceFlow)} onChange={(next) => set("flows.default", next)} />
              ), { note: passedOver(workspaceFlow, "Staple default") })}
              {kinds.map(({ id, label, appearance }) => (
                <SettingRow
                  key={id}
                  id={`setting-${kindRow(id)}`}
                  label={<span className="flex items-center gap-2"><KindGlyph kind={id} appearance={appearance} labelled={false} className="text-text-tertiary" />{label}</span>}
                  error={errorOf(kindRow(id))}
                  note={passedOver(byKind[id], "the workspace default")}
                  inline
                  className="py-1.5"
                  control={(aria) => (
                    <Menu
                      aria={aria}
                      value={byKind[id] ?? WORKSPACE_DEFAULT}
                      disabled={locked}
                      className={beside("w-48")}
                      options={[{ value: WORKSPACE_DEFAULT, label: "Workspace default" }, ...flowOptions(byKind[id])]}
                      onChange={(next) => set("flows.byKind", withKindFlow(byKind, id, next === WORKSPACE_DEFAULT ? null : next))}
                    />
                  )}
                />
              ))}
            </Rows>
            <Foot error={errorOf("flows.byKind")}>{recorded("flows.byKind", "Task types")}</Foot>
          </>
        ) : (
          <EmptyState icon={Workflow} title="No flows yet" action={openFlows}>
            Every ticket follows Staple&apos;s own flow. Publish a flow, and choose here which tickets follow it.
          </EmptyState>
        )}
      </PageGroup>

      <PageGroup title="New flows start with" hint="A copy of Staple's own flow. A copy of yours keeps what it copied." data-flow-settings="new">
        <Rows>
          {NEW_FLOW_ROWS.flatMap(({ key, label, description }) => choices.newFlow.filter((field) => field.key === key).map((field) => (
            <SettingRow
              key={key}
              id={`setting-flows.defaultsForNew:${key}`}
              label={label}
              description={description ?? field.help}
              error={errorOf(`new:${key}`)}
              inline={field.type === "integer"}
              control={(aria) => (field.type === "select" ? (
                <Menu aria={aria} value={String(newFlowValue(field))} disabled={locked} options={field.options} onChange={(next) => setNewFlow(field, next)} />
              ) : field.type === "integer" ? (
                <label className={TAP}>
                  <Input
                    {...aria}
                    type="number"
                    inputMode="numeric"
                    min={field.min}
                    max={field.max}
                    value={String(newFlowValue(field))}
                    disabled={locked}
                    onChange={(event) => setNewFlow(field, parseFieldInput(field, event.target.value))}
                    className={cn(FIELD, "w-[72px] px-2 tabular-nums")}
                  />
                </label>
              ) : null)}
            />
          )))}
        </Rows>
        <Foot error={errorOf("flows.defaultsForNew")}>
          {newFlow.escalationOwner ? <span>At the round cap a ticket waits on {String(newFlow.escalationOwner)}.</span> : null}
          {recorded("flows.defaultsForNew")}
        </Foot>
      </PageGroup>

      <PageGroup title="Gates every flow keeps" hint="A flow cannot drop these" data-flow-settings="floor">
        <Rows>
          {alwaysOn(choices.stages).map(({ gate, stages }) => (
            <SettingRow
              key={gate.id}
              id={`setting-flows.floor:always:${gate.id}`}
              htmlFor={undefined}
              label={gate.label}
              description={`${listed(stages)} stages.`}
              inline
              control={() => (
                <span className="flex min-h-6 items-center gap-1.5 text-label text-text-tertiary"><Lock aria-hidden className="size-3.5" />Always on</span>
              )}
            />
          ))}
          {choices.stages.map((stage) => {
            const { gates, kept } = floorGates(stage, floor[stage.id] ?? []);
            return (
              <SettingRow
                key={stage.id}
                id={`setting-flows.floor:${stage.id}`}
                label={`${stage.label} stages`}
                description={kept.map(({ label }) => label).join(", ")}
                inline
                control={(aria) => (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" {...aria} aria-label={`${stage.label} stages, ${gateCount(kept.length)}`} disabled={locked} className={cn(MENU_BUTTON, beside("w-28"))}>
                        {gateCount(kept.length)}
                        <ChevronDown aria-hidden className="size-4 opacity-50" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-2rem)]">
                      {gates.map((gate) => (
                        <DropdownMenuCheckboxItem
                          key={gate.id}
                          checked={kept.includes(gate)}
                          onSelect={(event) => event.preventDefault()}
                          onCheckedChange={(next) => set("flows.floor", withFloorGate(floor, stage.id, gate.id, next))}
                        >
                          <span className="min-w-0">
                            {gate.label}
                            <span className="block text-label text-text-tertiary">{gate.description}</span>
                          </span>
                        </DropdownMenuCheckboxItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              />
            );
          })}
        </Rows>
        <Foot error={errorOf("flows.floor")}>{recorded("flows.floor")}</Foot>
      </PageGroup>

      <PageGroup title="Reviews without a session" data-flow-settings="sessions">
        <Rows>
          {row(reviews.key, ({ id }) => (
            <Choice definition={reviews} value={read(reviews.key)} disabled={locked} describedBy={`${id}-description`} onChange={(next) => set(reviews.key, next)} />
          ), { stacked: true, htmlFor: undefined, label: <span id={`setting-${reviews.key}-label`}>{fieldWords(reviews).label}</span> })}
        </Rows>
      </PageGroup>

      <PageGroup title="Ticket rows" data-flow-settings="rows">
        <Rows>{row("flows.rowCue", menu("flows.rowCue"))}</Rows>
      </PageGroup>

      <PageGroup title="Publishing" data-flow-settings="publishing">
        <Rows>
          {row("flows.publishers", (aria) => (
            <Menu
              aria={{ ...aria, "aria-invalid": undefined }}
              value={publishers.length > 0 ? "named" : "people"}
              disabled={locked}
              options={[{ value: "people", label: "Every person" }, { value: "named", label: "Only people you name" }]}
              onChange={(next) => set("flows.publishers", next === "people" ? [] : publishers.length > 0 ? publishers : namesIn(""))}
            />
          ), {
            note: publishers.length > 0 ? (
              <NamesField names={publishers} invalid={errorOf("flows.publishers") !== null} disabled={locked} onChange={(names) => set("flows.publishers", names)} />
            ) : undefined,
          })}
          {row("flows.agentProposals", toggle("flows.agentProposals"), { inline: true })}
          {row("flows.offerBulkMove", toggle("flows.offerBulkMove"), { inline: true })}
        </Rows>
      </PageGroup>

      {draft.dirty ? (
        <UnsavedFooter
          count={Object.keys(draft.value).length}
          state={actionBarState({ dirty: draft.dirty, status: draft.status, blocked, resettable: false })}
          onDiscard={() => {
            setDropped([]);
            draft.cancel();
          }}
          onSave={() => {
            setDropped([]);
            void draft.save();
          }}
        />
      ) : null}
    </div>
  );
}

const MENU_BUTTON = cn(SELECT, "inline-flex items-center justify-between gap-2 rounded-md border border-input bg-field shadow-xs hover:border-border-strong focus-ring disabled:opacity-50");

/** The round cap's person is set on the command line; the page only says who it is. */
const NEW_FLOW_ROWS: readonly { key: string; label: string; description?: string }[] = [{ key: "roundCap", label: "Round cap" }, { key: "independence", label: "Reviewer independence", description: "Who may review the work. Unless it is Anyone, a new flow gets the Independent review gate too." }, { key: "merge", label: "Merging" }];

interface Aria {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

const gateCount = (count: number): string => (count === 0 ? "None" : count === 1 ? "1 gate" : `${count} gates`);
const listed = (names: readonly string[]): string => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

function SettingRow({ id, description, error, control, ...rest }: Omit<Parameters<typeof FieldRow>[0], "control"> & { id: string; control: (aria: Aria) => ReactNode }) {
  const aria: Aria = {
    id,
    "aria-describedby": [description && `${id}-description`, error && `${id}-error`].filter(Boolean).join(" ") || undefined,
    "aria-invalid": error ? true : undefined,
  };
  return (
    <FieldRow
      data-settings-field={id}
      htmlFor={id}
      description={description ? <span id={`${id}-description`}>{description}</span> : undefined}
      error={error ? <span id={`${id}-error`}>{error}</span> : null}
      control={control(aria)}
      {...rest}
    />
  );
}

function Menu({ aria, value, options, disabled, onChange, className }: { className?: string; aria: Aria; value: string; options: readonly { value: string; label: string }[]; disabled: boolean; onChange: (next: string) => void }) {
  return (
    <Select value={value} disabled={disabled} onValueChange={onChange}>
      <SelectTrigger {...aria} size="sm" className={cn(SELECT, className)}><SelectValue /></SelectTrigger>
      <SelectContent position="popper" align="end">
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/** The names as they are typed while the field is being edited, and tidied once it is left. */
function NamesField({ names, invalid, disabled, onChange }: { names: readonly string[]; invalid: boolean; disabled: boolean; onChange: (names: string[]) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    // A label around the field carries the touch area an <input> cannot draw itself.
    <label className={cn(TAP, "flex w-full")}>
      <Input
        aria-label="People who may publish, separated by commas"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? "setting-flows.publishers-error" : undefined}
        placeholder="sam, kim"
        value={text ?? names.join(", ")}
        disabled={disabled}
        onChange={(event) => {
          setText(event.target.value);
          onChange(namesIn(event.target.value));
        }}
        onBlur={() => setText(null)}
        className={cn(SELECT, "text-foreground")}
      />
    </label>
  );
}

/** "Changed by sam · 2 hours ago", as the workspace recorded it. */
function Recorded({ what, by, at }: { what?: string; by: string | null; at: string }) {
  return <span title={new Date(at).toLocaleString()}>{what ? `${what} changed` : "Changed"}{by ? ` by ${by}` : ""} · {whenWords(at, new Date())}</span>;
}

/** Under a group whose rows are one setting: what holds for all of them. */
function Foot({ children, error }: { children?: ReactNode; error?: string | null }) {
  return (
    <div className="flex flex-wrap gap-x-4 px-0.5 pt-1.5 text-label text-text-tertiary empty:hidden">
      {error ? <p role="alert" className="w-full text-destructive">{error}</p> : null}
      {children}
    </div>
  );
}
