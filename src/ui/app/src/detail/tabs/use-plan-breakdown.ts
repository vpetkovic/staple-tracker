import { useState } from "react";
import type { BreakdownRow } from "@/lib/plan-types";
import { deepEqual } from "@/lib/useStaple";

function withCell(row: BreakdownRow, field: keyof BreakdownRow, value: string): BreakdownRow {
  if (field === "dependsOn") return { ...row, dependsOn: value.split(/\s*[,;]\s*/).map((item) => item.trim()).filter(Boolean) };
  return { ...row, [field]: field === "key" || field === "title" ? value : value.trim() ? value : null };
}

function nextKey(rows: readonly BreakdownRow[]): string {
  const numbers = rows.map((row) => /^(\d+)\.(\d+)$/.exec(row.key)).filter((match): match is RegExpExecArray => match !== null);
  if (numbers.length === 0) return String(rows.length + 1);
  const last = numbers.at(-1)!;
  return `${last[1]}.${Number(last[2]) + 1}`;
}

const EMPTY_ROW = (rows: readonly BreakdownRow[]): BreakdownRow => ({ key: nextKey(rows), title: "", estimate: null, dependsOn: [], acceptance: null, owner: null, notes: null });

export interface PlanBreakdownProps {
  rows: BreakdownRow[];
  revision: string;
  editable: boolean;
  onSave: (rows: BreakdownRow[], revision: string) => void;
  opened?: boolean;
  onClose?: () => void;
}

interface BreakdownState {
  base: BreakdownRow[];
  revision: string;
  draft: BreakdownRow[];
  open: number | null;
  submitted?: BreakdownRow[];
}

// A new row gets its id from the server. Acknowledging that save must not remount
// the focused input, or discard typing that began after the previous field blurred.
function matchesSave(rows: BreakdownRow[], submitted: BreakdownRow[]) {
  return rows.length === submitted.length && submitted.every((row, i) =>
    deepEqual(row.id || !rows[i]?.id ? row : { ...row, id: rows[i].id }, rows[i]),
  );
}

export function reconcileBreakdown(state: BreakdownState, rows: BreakdownRow[], revision: string): BreakdownState {
  if (deepEqual(state.base, rows)) return state;
  const saved = state.submitted && matchesSave(rows, state.submitted);
  if (saved && state.open !== null) {
    return { ...state, base: rows, revision, submitted: undefined };
  }
  if (state.open !== null) return state;
  const dirty = !matchesSave(state.base, state.draft);
  if (dirty && !saved && !matchesSave(rows, state.draft)) return state;
  return { base: rows, revision, draft: rows, open: null };
}

export function usePlanBreakdown({ rows, revision, editable, onSave, opened, onClose }: PlanBreakdownProps) {
  const [state, setState] = useState<BreakdownState>({ base: rows, revision, draft: rows, open: null });
  const [wasOpened, setWasOpened] = useState(false);
  const { draft, open } = state;
  const add = () => setState(current => ({
    ...current, open: current.draft.length, draft: [...current.draft, EMPTY_ROW(current.draft)],
  }));
  // Keep the section mounted even if another writer removes the last saved row.
  if (wasOpened !== !!opened) {
    setWasOpened(!!opened);
    if (opened && editable && !draft.length) add();
  }
  const next = reconcileBreakdown(state, rows, revision);
  if (next !== state) setState(next);

  const commit = (values: BreakdownRow[]) => {
    const submitted = values.map(row => {
      const id = row.id ?? state.base.find(item => item.key === row.key)?.id;
      return id ? { ...row, id } : row;
    });
    setState(current => ({ ...current, draft: values, submitted }));
    if (!deepEqual(submitted, state.base)) onSave(submitted, state.revision);
  };
  const edit = (index: number, field: keyof BreakdownRow, value: string) =>
    setState(current => ({ ...current, draft: current.draft.map((row, at) => at === index ? withCell(row, field, value) : row) }));
  const savePaths = (index: number, paths: string[]) => {
    const nextRows = draft.map((row, at) => {
      if (at !== index) return row;
      const { paths: _ignored, ...rest } = row;
      return paths.length ? { ...rest, paths } : rest;
    });
    commit(nextRows.filter(row => row.key.trim() || row.title.trim()));
  };
  const save = () => commit(draft.filter(row => row.key.trim() || row.title.trim()));
  const close = () => {
    setState(current => ({ ...current, open: null }));
    if (rows.length === 0 && draft.every(row => !row.key.trim() && !row.title.trim())) onClose?.();
  };
  const toggle = (index: number) => setState(current => ({ ...current, open: current.open === index ? null : index }));
  const remove = (index: number) => {
    commit(draft.filter((_, at) => at !== index));
    setState(current => ({ ...current, open: null }));
  };
  return { draft, open, toggle, add, edit, save, savePaths, close, remove };
}
