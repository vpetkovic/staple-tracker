/**
 * A flow's draft while it is edited: what it says now, how it got there, what is wrong with it, and what
 * was last saved. Nothing here reaches an agent. A save names the revision it was made from, and one the
 * flow has moved on from is refused and asked about, never written over.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FlowDetail } from "../../../../../../core/flow-actions";
import type { FlowEditorContext } from "../../../../../../core/flow-editor";
import { flowChanges } from "../../../../../../core/flow-changes";
import type { Flow } from "../../../../../../core/flows/model";
import { serializeFlow } from "../../../../../../core/flows/stored-form";
import { validateFlow, type FlowProblem } from "../../../../../../core/flows/validate";
import { readFlow } from "@/components/flows/flow-words";
import { ApiError, discardFlowDraft, duplicateFlow, isRevisionConflict, removeFlow, saveFlowDraft } from "@/lib/api";
import { openIds, overlayEntryIsOpen, popOverlay, pushOverlayEntry, replaceUrl, traversalKind, whenHistoryIsFree } from "@/lib/back-to-close";
import { NOTHING_OPEN, setFlowsPlace } from "@/lib/flows-place";
import { holdLeaving } from "@/lib/leave-guard";
import { FLOWS_PARAMS } from "@/lib/session-url";
import { flowName } from "../flows-model";
import { renameFlow, type Selection } from "./flow-edits";

interface Draft {
  readonly id: string;
  readonly flow: Flow;
  readonly past: readonly Flow[];
  readonly future: readonly Flow[];
  /** What the last edit was of. The next letter typed in one field is the same step. */
  readonly step: string | null;
  /** As it was last read or saved. */
  readonly saved: Flow;
  readonly revision: string;
  /** The last revision the page was told of, so an answer older than a save does not undo it. */
  readonly told: string;
}

/** What is asked before something is lost. */
export type EditorQuestion =
  | { readonly kind: "leave"; readonly go: () => void }
  | { readonly kind: "discard" }
  /** The flow is another than the one edited: its draft was saved (`draft`), or published or dropped, somewhere else. */
  | { readonly kind: "conflict"; readonly draft: boolean };

export type EditorTab = "inspect" | "flow" | "test" | "definition";

export interface FlowEditor {
  readonly id: string;
  readonly flow: Flow;
  /** What agents follow. Null before the first version. */
  readonly published: Flow | null;
  readonly version: number | null;
  /** A draft is saved, and not only the published version taken up to change. */
  readonly kept: boolean;
  readonly context: FlowEditorContext;
  readonly problems: readonly FlowProblem[];
  /** The stages the published version does not have. */
  readonly added: ReadonlySet<string>;
  /** It says something the published version does not. */
  readonly differs: boolean;
  /** Changes since the draft was saved. */
  readonly unsaved: number;
  readonly busy: boolean;
  readonly refusal: string | null;
  readonly question: EditorQuestion | null;
  readonly selection: Selection | null;
  readonly tab: EditorTab;
  /** Counts the times the problems were asked for, for the panel to go to the first of them. */
  readonly sought: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** `step` names a field: letters typed one after another in it are undone together. */
  edit(next: Flow, step?: string): void;
  undo(): void;
  redo(): void;
  select(selection: Selection | null): void;
  openTab(tab: EditorTab): void;
  seekProblem(): void;
  /** The revision it is saved at, or null when it was not: a refusal is shown, and a conflict asked about. */
  save(): Promise<string | null>;
  /** Leave, once what is unsaved is saved or given up. */
  leave(go?: () => void): void;
  askDiscard(): void;
  answer(answer: "save" | "drop" | "keep" | "discard" | "reload" | "copy"): void;
}

const stopEditing = () => setFlowsPlace({ mode: null });

/** The text to edit: the draft, or the published version where there is none. Null for a flow nobody can edit here. */
export function editable(detail: FlowDetail | undefined): Flow | null {
  return !detail || detail.protected || detail.retired ? null : readFlow(detail.draft?.stored ?? detail.stored);
}

const fresh = (detail: FlowDetail, flow: Flow): Draft => ({ id: detail.id, flow, past: [], future: [], step: null, saved: flow, revision: detail.revision, told: detail.revision });

export function useFlowEditor({ active, workspace, detail, context, stage, onChanged }: {
  active: boolean;
  workspace: string;
  detail: FlowDetail | undefined;
  context: FlowEditorContext | undefined;
  /** The stage selected, which the address keeps. */
  stage: string | null;
  onChanged: () => void;
}): FlowEditor | null {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [outcome, setOutcome] = useState<Selection | null>(null);
  const [tab, setTab] = useState<EditorTab>("inspect");
  const [sought, setSought] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [question, setQuestion] = useState<EditorQuestion | null>(null);

  const on = active && detail !== undefined && context !== undefined;
  const text = useMemo(() => (on ? editable(detail) : null), [on, detail]);
  // Taken up as it arrives, and dropped with the mode.
  if (!on || !text) {
    if (draft && !active) setDraft(null);
  } else if (!draft || draft.id !== detail.id) {
    setDraft(fresh(detail, text));
    setOutcome(null);
    setQuestion(null);
    setRefusal(null);
  } else if (detail.revision !== draft.told) {
    // Saved somewhere else. With nothing unsaved here it is taken up; otherwise the next save asks.
    const mine = detail.revision === draft.revision || serializeFlow(draft.flow) !== serializeFlow(draft.saved);
    setDraft(mine ? { ...draft, told: detail.revision } : fresh(detail, text));
  }
  const current = on && draft?.id === detail.id ? draft : null;
  const latest = useRef(current);
  latest.current = current;

  const write = useCallback((next: Draft) => {
    latest.current = next;
    setDraft(next);
  }, []);

  const published = useMemo(() => readFlow(detail?.stored), [detail?.stored]);
  const flow = current?.flow;
  const saved = current?.saved;
  const problems = useMemo(() => (flow && context ? validateFlow(flow, context) : []), [flow, context]);
  const added = useMemo(() => new Set(published && flow ? flow.stages.filter(({ id }) => !published.stages.some((other) => other.id === id)).map(({ id }) => id) : []), [published, flow]);
  const differs = useMemo(() => !published || !flow || serializeFlow(published) !== serializeFlow(flow), [published, flow]);
  const unsaved = useMemo(() => (flow && saved && serializeFlow(flow) !== serializeFlow(saved) ? flowChanges(saved, flow).changes.length : 0), [flow, saved]);

  const save = useCallback(async (): Promise<string | null> => {
    const held = latest.current;
    if (!held) return null;
    if (serializeFlow(held.flow) === serializeFlow(held.saved)) return held.revision;
    setBusy(true);
    setRefusal(null);
    try {
      const { flow: now } = await saveFlowDraft({ ws: workspace, flow: held.id, stored: serializeFlow(held.flow), baseRevision: held.revision });
      // What was typed while it was on its way is still unsaved.
      if (latest.current?.id === held.id) write({ ...latest.current, saved: held.flow, revision: now.revision, step: null });
      onChanged();
      return now.revision;
    } catch (error) {
      if (isRevisionConflict(error)) setQuestion({ kind: "conflict", draft: (error as ApiError).detail?.draft != null });
      else setRefusal(said(error));
      return null;
    } finally {
      setBusy(false);
    }
  }, [workspace, onChanged, write]);

  const leave = useCallback((go: () => void = stopEditing) => {
    const held = latest.current;
    if (held && serializeFlow(held.flow) !== serializeFlow(held.saved)) setQuestion({ kind: "leave", go });
    else go();
  }, []);

  useEditEntry(current !== null, leave);
  useEffect(() => {
    if (unsaved === 0) return;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    const release = holdLeaving((go) => setQuestion({ kind: "leave", go }));
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      release();
    };
  }, [unsaved > 0]);

  return useMemo((): FlowEditor | null => {
    if (!current || !context || !detail) return null;
    const step = (from: "past" | "future") => {
      const to = from === "past" ? "future" : "past";
      const held = latest.current!;
      const next = held[from].at(-1);
      if (next) write({ ...held, flow: next, [from]: held[from].slice(0, -1), [to]: [...held[to], held.flow], step: null });
    };
    const act = async (run: () => Promise<unknown>) => {
      setBusy(true);
      setRefusal(null);
      try {
        await run();
      } catch (error) {
        setRefusal(said(error));
      } finally {
        setQuestion(null);
        setBusy(false);
      }
    };
    const { id } = current;
    /** The draft as it is is the one kept, so nothing asks about it as the page goes on. */
    const forget = () => write({ ...latest.current!, flow: latest.current!.saved, past: [], future: [] });
    const chosen = stage !== null && current.flow.stages.some((each) => each.id === stage) ? stage : null;
    const at = chosen !== null && outcome?.stage === chosen && outcome.outcome !== null && current.flow.stages.find((each) => each.id === chosen)!.outcomes[outcome.outcome] ? outcome.outcome : null;
    const select = (next: Selection | null) => {
      setFlowsPlace({ stage: next?.stage ?? null });
      setOutcome(next);
      setTab("inspect");
    };
    return {
      id, flow: current.flow, published, version: detail.published?.number ?? null, kept: detail.draft !== null, context, problems, added, differs, unsaved, busy, refusal, question, tab, sought,
      selection: chosen === null ? null : { stage: chosen, outcome: at },
      canUndo: current.past.length > 0, canRedo: current.future.length > 0,
      edit(next, name = "") {
        const held = latest.current!;
        if (next === held.flow) return;
        const same = name !== "" && name === held.step;
        write({ ...held, flow: next, past: same ? held.past : [...held.past, held.flow], future: [], step: name || null });
      },
      undo: () => step("past"), redo: () => step("future"), select, openTab: setTab, save, leave,
      seekProblem() {
        const first = problems.find((problem) => problem.stage !== undefined) ?? problems[0];
        if (!first) return;
        if (first.stage === undefined) setTab("flow");
        else select({ stage: first.stage, outcome: first.outcome ?? null });
        setSought((count) => count + 1);
      },
      askDiscard: () => (detail.draft || unsaved ? setQuestion({ kind: "discard" }) : stopEditing()),
      answer(answer) {
        const go = question?.kind === "leave" ? question.go : stopEditing;
        if (answer === "keep") setQuestion(null);
        else if (answer === "save") void save().then((done) => { if (done !== null) { setQuestion(null); go(); } });
        else if (answer === "drop") { forget(); setQuestion(null); go(); }
        else if (answer === "discard") void act(async () => {
          const only = detail.published === null;
          if (only) await removeFlow({ ws: workspace, flow: id });
          else if (detail.draft) await discardFlowDraft({ ws: workspace, flow: id, baseRevision: latest.current!.revision });
          forget();
          setFlowsPlace({ ...NOTHING_OPEN, ...(only ? { flow: null } : {}) });
          onChanged();
        });
        else if (answer === "reload") {
          // The next answer the page is given is taken up whole.
          write({ ...latest.current!, flow: latest.current!.saved, past: [], future: [], told: "", revision: "" });
          setQuestion(null);
          onChanged();
        } else void act(async () => {
          const mine = latest.current!.flow;
          const name = `${mine.name} copy`;
          const copy = await duplicateFlow({ ws: workspace, flow: id, name });
          await saveFlowDraft({ ws: workspace, flow: copy.flow.id, stored: serializeFlow(renameFlow(mine, name)), baseRevision: copy.flow.revision });
          forget();
          onChanged();
          setFlowsPlace({ flow: copy.flow.id });
        });
      },
    };
  }, [current, context, detail, published, problems, added, differs, unsaved, busy, refusal, question, tab, sought, stage, outcome, save, leave, workspace, onChanged, write]);
}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What the question is called where a flow has no name yet. */
export const editedName = (editor: Pick<FlowEditor, "flow" | "id">): string => flowName({ id: editor.id, name: editor.flow.name.trim() || null });

/**
 * Editing is an entry of its own in the history: Back stops it, and the page stays. With changes nobody
 * saved, the entry goes back on and the person is asked first. A reload, or Forward onto the entry, is on
 * it already.
 */
function useEditEntry(editing: boolean, leave: () => void): void {
  const ask = useRef(leave);
  ask.current = leave;
  useEffect(() => {
    if (!editing) return;
    let id: string | null = null;
    let done = false;
    const enter = () => whenHistoryIsFree(() => {
      if (done) return;
      const held = openIds(window.history.state).at(-1);
      const here = new URL(window.location.href);
      if (held !== undefined && here.searchParams.get(FLOWS_PARAMS.mode) === "edit") {
        id = held;
        return;
      }
      // The page beneath is the flow as it is read, whatever the link that opened this said.
      here.searchParams.delete(FLOWS_PARAMS.mode);
      replaceUrl(here.toString());
      here.searchParams.set(FLOWS_PARAMS.mode, "edit");
      id = pushOverlayEntry(here.toString());
    });
    const onPop = () => {
      if (id === null || overlayEntryIsOpen(id)) return;
      const back = traversalKind() === "overlay-back";
      id = null;
      // Whoever steps past it to go somewhere has asked already; if the page stays after all, so does this.
      enter();
      if (back) ask.current();
    };
    enter();
    window.addEventListener("popstate", onPop);
    return () => {
      done = true;
      window.removeEventListener("popstate", onPop);
      if (id !== null) popOverlay(id);
    };
  }, [editing]);
}
