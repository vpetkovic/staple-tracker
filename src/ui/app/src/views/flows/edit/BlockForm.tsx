/**
 * The settings of one block as a form, from what the registry says of each (`editor-model.ts`): a new kind
 * of block, or a new setting on one, is drawn here with no change. What a newer Staple wrote is shown as it
 * is and cannot be changed. Every field is 16px on a phone, so putting a finger in one never zooms the page.
 */
import { Plus, X } from "lucide-react";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import type { FieldOption } from "../../../../../../core/flows/fields";
import { defaultFields } from "../../../../../../core/flows/fields";
import { paletteEntries, type InspectorField } from "../../../../../../core/flows/editor-model";
import type { Block, ConditionBlock, FieldValue, ListItem } from "../../../../../../core/flows/model";
import { TAP } from "@/components/flows/ticket-words";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { kindLabel } from "@/lib/settings";
import { Switch } from "@/settings/page/blocks";
import { replaced, spliced, type ProblemsAt } from "./flow-edits";

export const FIELD = "text-base font-normal md:text-body";
const LABEL = "text-body font-medium";
export const HELP = "m-0 text-label text-muted-foreground";

export function Problem({ id, children }: { id?: string; children: ReactNode }) {
  return children ? <p id={id} data-field-problem="" className="m-0 text-label wrap-anywhere text-[var(--plain-risk-fg)]">{children}</p> : null;
}

/** What a newer Staple wrote, as it wrote it. */
export function Kept({ label, raw }: { label: string; raw: string }) {
  return (
    <div className="flex flex-col gap-1.5" data-kept="">
      <span className={LABEL}>{label}</span>
      <pre className="m-0 max-h-32 overflow-auto rounded-md border bg-surface-sunken px-2.5 py-2 font-mono text-[11px] leading-4 whitespace-pre-wrap wrap-anywhere">{raw}</pre>
      <p className={HELP}>A newer Staple wrote this. It is kept as written and cannot be edited here.</p>
    </div>
  );
}

const rawOf = (value: unknown): string => (typeof value === "object" && value !== null && "$raw" in value ? String(value.$raw) : typeof value === "string" ? value : JSON.stringify(value));

export type SetField = (key: string, value: FieldValue) => void;

export function BlockForm({ fields, at, set, path = "", inline = false }: {
  fields: readonly InspectorField[];
  at: ProblemsAt;
  set: SetField;
  /** Where the block is in what its problems are named by: `reviewers.0.`. */
  path?: string;
  /** Beside one another, their labels read out only: the settings of a condition. */
  inline?: boolean;
}) {
  return <>{fields.map((field) => <Field key={field.field.key} {...field} at={at} path={path + field.field.key} set={(value) => set(field.field.key, value)} inline={inline} />)}</>;
}

function Field({ field, value, readOnly, options, items, conditions, at, path, set, inline }: InspectorField & { at: ProblemsAt; path: string; set: (value: FieldValue) => void; inline: boolean }) {
  const id = useId();
  // A number half typed is not wrong yet.
  const [typing, setTyping] = useState(false);
  const problem = typing ? undefined : at(path);
  if (readOnly) return <div className="flex flex-col gap-1.5"><Kept label={field.label} raw={rawOf(value)} /><Problem>{problem}</Problem></div>;
  const described = [field.help && !inline && `${id}-help`, problem && `${id}-problem`].filter(Boolean).join(" ") || undefined;
  const common = { id, "aria-invalid": problem ? true : undefined, "aria-describedby": described, ...(inline ? { "aria-label": field.label } : {}) };
  const help = field.help && !inline ? <p id={`${id}-help`} className={HELP}>{field.help}</p> : null;
  const wrong = <Problem id={`${id}-problem`}>{problem}</Problem>;

  if (field.type === "toggle") {
    return (
      <div className="flex flex-col gap-1 rounded-lg border px-3 py-2.5" data-field={path}>
        <span className="flex items-center justify-between gap-3"><label htmlFor={id} className={LABEL}>{field.label}</label><Switch id={id} checked={value === true} onCheckedChange={set} aria-describedby={described} /></span>
        {help}{wrong}
      </div>
    );
  }
  if (field.type === "conditions") return <Conditions id={id} title={field.label} help={field.help} value={value as readonly ConditionBlock[]} blocks={conditions ?? []} at={at} path={path} set={set} />;
  if (field.type === "list") {
    const list = value as readonly ListItem[];
    const name = field.itemLabel;
    return (
      <Group title={field.label} help={field.help} problem={problem} path={path}>
        {items?.map((item, index) => (
          <div key={item.id} role="group" aria-label={`${capital(name)} ${index + 1}`} className="flex flex-col gap-4 rounded-lg border p-3">
            <div className="-mb-2 flex items-center justify-between gap-2"><span className="text-label font-medium text-text-tertiary">{capital(name)} {index + 1}</span><Remove label={`Remove ${name} ${index + 1}`} onClick={() => set(spliced(list, index, 1))} /></div>
            <Problem>{at(`${path}.${index}.id`)}</Problem>
            <BlockForm fields={item.fields} at={at} path={`${path}.${index}.`} set={(key, next) => set(replaced(list, index, { ...list[index]!, fields: { ...list[index]!.fields, [key]: next } }))} />
          </div>
        ))}
        <Button type="button" variant="ghost" size="sm" className={ADD} onClick={() => set([...list, { id: freeId(name, list), fields: defaultFields(field.fields) }])}><Plus aria-hidden />Add {name}</Button>
      </Group>
    );
  }
  if (field.type === "choices") {
    const chosen = value as readonly string[];
    const all = [...(options ?? []), ...chosen.filter((each) => !options?.some((option) => option.value === each)).map((each) => ({ value: each, label: each }))];
    return (
      <div role="group" aria-label={field.label} aria-describedby={described} className="flex min-w-0 basis-full flex-col gap-1.5" data-field={path}>
        {inline ? null : <span className={LABEL}>{field.label}</span>}
        <div className="flex flex-wrap gap-1.5">
          {all.map((option, index) => (
            <button key={option.value} type="button" aria-pressed={chosen.includes(option.value)} aria-invalid={problem && index === 0 ? true : undefined} onClick={() => set(chosen.includes(option.value) ? chosen.filter((each) => each !== option.value) : [...chosen, option.value])} className={cn(TAP, "focus-ring inline-flex h-7 items-center rounded-full border px-2.5 text-label aria-pressed:border-foreground aria-pressed:bg-surface-selected aria-pressed:font-medium")}>{labelOf(field.options, option)}</button>
          ))}
        </div>
        {help}{wrong}
      </div>
    );
  }
  const text = String(value);
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", inline && "flex-[1_1_7rem]")} data-field={path}>
      {inline ? null : <label htmlFor={id} className={LABEL}>{field.label}</label>}
      {field.type === "select" ? (
        <Select value={text} onValueChange={set}>
          <SelectTrigger {...common} className={cn(FIELD, "w-full")}><SelectValue /></SelectTrigger>
          <SelectContent>{options?.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
        </Select>
      ) : field.type === "integer" ? (
        <Whole {...common} min={field.min} max={field.max} value={value as number} onChange={set} onTyping={setTyping} className={cn(FIELD, "w-24")} />
      ) : field.multiline ? (
        <Textarea {...common} rows={3} value={text} onChange={(event) => set(event.target.value)} className={cn(FIELD, "max-h-80")} />
      ) : (
        <>
          <Input {...common} type="text" autoComplete="off" list={options?.length ? `${id}-list` : undefined} placeholder={inline ? field.label : undefined} value={text} onChange={(event) => set(event.target.value)} className={cn(FIELD, "[&::-webkit-calendar-picker-indicator]:hidden!")} />
          {options?.length ? <datalist id={`${id}-list`}>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</datalist> : null}
        </>
      )}
      {help}{wrong}
    </div>
  );
}

/**
 * A whole number as it is typed: empty, or part of one, changes nothing until it is a number the flow can
 * hold. Left empty, it says again what the flow does.
 */
function Whole({ value, onChange, onTyping, ...rest }: Omit<ComponentProps<typeof Input>, "value" | "onChange"> & { value: number; onChange: (value: number) => void; onTyping: (typing: boolean) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <Input
      {...rest} type="number" inputMode="numeric" value={typed ?? String(value)}
      onChange={(event) => {
        setTyped(event.target.value);
        onTyping(true);
        const next = Math.trunc(event.target.valueAsNumber);
        if (Number.isSafeInteger(next)) onChange(next);
      }}
      onBlur={() => {
        setTyped(null);
        onTyping(false);
      }}
    />
  );
}

/** Condition blocks, all of which must hold. Another kind of condition starts over: no two have the same settings. */
function Conditions({ id, title, help, value, blocks, at, path, set }: { id: string; title: string; help?: string; value: readonly ConditionBlock[]; blocks: NonNullable<InspectorField["conditions"]>; at: ProblemsAt; path: string; set: (value: readonly ConditionBlock[]) => void }) {
  const kinds = paletteEntries("condition");
  return (
    <Group title={title} help={help} problem={at(path)} path={path} id={id}>
      {value.map((block, index) => {
        const { label, description, fields, raw } = blocks[index]!;
        return (
          <div key={index} role="group" aria-label={label} className="flex flex-col gap-2 rounded-lg border py-2 pr-2 pl-3">
            <div className="flex items-center justify-between gap-2"><span className="text-label font-medium" title={description}>{raw === undefined ? label : "Condition"}</span><Remove label={`Remove the condition ${label}`} onClick={() => set(spliced(value, index, 1))} /></div>
            {raw === undefined ? null : <Kept label={label} raw={raw} />}
            <Problem>{at(`${path}.${index}`)}</Problem>
            {block.unknown || !fields.length ? null : (
              <div className="flex flex-wrap items-start gap-2 pr-1">
                <BlockForm inline fields={fields} at={at} path={`${path}.${index}.`} set={(key, next) => set(replaced(value, index, { ...block, fields: { ...block.fields, [key]: next } } satisfies Block))} />
              </div>
            )}
          </div>
        );
      })}
      <AddMenu label="Add condition" entries={kinds} onAdd={(entry) => set([...value, entry.block])} />
    </Group>
  );
}

export const ADD = "-ml-2 self-start text-text-secondary hover:text-foreground";

/** A button for what the registry offers here, each with what it does. */
export function AddMenu({ label, entries, onAdd }: { label: string; entries: ReturnType<typeof paletteEntries>; onAdd: (entry: ReturnType<typeof paletteEntries>[number]) => void }) {
  if (!entries.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="sm" className={cn(TAP, ADD)}><Plus aria-hidden />{label}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[60dvh] w-72 max-w-[calc(100vw-32px)]">
        {entries.map((entry) => <DropdownMenuItem key={entry.id} data-add-entry={entry.id} className="flex-col items-start gap-0 text-body" onSelect={() => onAdd(entry)}>{entry.label}<span className="text-label text-text-tertiary">{entry.description}</span></DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Several of something under one name. */
export function Group({ title, help, problem, path, id, children }: { title: string; help?: string; problem?: string; path?: string; id?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} id={id} data-field={path} {...(problem ? { tabIndex: -1, "aria-invalid": true } : {})} className="flex min-w-0 flex-col gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-card">
      <span className={LABEL}>{title}</span>
      {help ? <p className={cn(HELP, "-mt-1.5")}>{help}</p> : null}
      <Problem>{problem}</Problem>
      {children}
    </div>
  );
}

export const Remove = ({ label, onClick }: { label: string; onClick: () => void }) => <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={onClick} className={cn(TAP, "text-text-tertiary hover:text-foreground")}><X aria-hidden /></Button>;

const capital = (word: string): string => word[0]!.toUpperCase() + word.slice(1);
/** The workspace's own words for what it named itself. */
const labelOf = (source: unknown, option: FieldOption): string => (source === "kinds" ? kindLabel(option.value) : option.label);

function freeId(name: string, list: readonly ListItem[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  for (let n = list.length + 1; ; n++) if (!list.some(({ id }) => id === (n === 1 ? base : `${base}-${n}`))) return n === 1 ? base : `${base}-${n}`;
}
