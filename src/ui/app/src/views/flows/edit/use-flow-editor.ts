/**
 * A flow's draft while it is edited: what it says now, how it got there, what is wrong with it, and what
 * was last saved. Nothing here reaches an agent. A save names the revision it was made from, and one the
 * flow has moved on from is refused and asked about, never written over. It also names the version the text
 * was made from: a draft an older version began stays older, and says so, until it takes the newer one in.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FlowDetail } from "../../../../../../core/flow-actions";
import type { FlowEditorContext } from "../../../../../../core/flow-editor";
import { flowChanges } from "../../../../../../core/flow-changes";
import { mergeFlows, type MergeClash } from "../../../../../../core/flow-merge";
import type { Flow } from "../../../../../../core/flows/model";
import { flowNameProblem } from "../../../../../../core/flows/names";
import { serializeFlow } from "../../../../../../core/flows/stored-form";
import { validateFlow, type FlowProblem } from "../../../../../../core/flows/validate";
import { readFlow } from "@/components/flows/flow-words";
import { ApiError, discardFlowDraft, duplicateFlow, isRevisionConflict, removeFlow, saveFlowDraft } from "@/lib/api";
import { openIds, overlayEntryIsOpen, popOverlay, pushOverlayEntry, replaceUrl, traversalKind, whenHistoryIsFree } from "@/lib/back-to-close";
import { NOTHING_OPEN, setFlowsPlace } from "@/lib/flows-place";
import { holdLeaving, leaving } from "@/lib/leave-guard";
import { FLOWS_PARAMS } from "@/lib/session-url";
import { flowName } from "../flows-model";
import { renameFlow, type Selection } from "./flow-edits";

/** The text, and the published version it was made from: both are undone together. */
interface Text {
  readonly flow: Flow;
  /** Null: from no version. */
  readonly base: string | null;
}
interface Draft {
  readonly id: string;
  readonly now: Text;
  readonly past: readonly Text[];
  readonly future: readonly Text[];
  /** What the last edit was of. The next letter typed in one field is the same step. */
  readonly step: string | null;
  /** As it was last read or saved. */
  readonly saved: Text;
  readonly revision: string;
  /** When the server's draft was saved, as this one was made from it; null for none. Another time is another writer. */
  readonly savedAt: string | null;
  /** The last revision the page was told of, so an answer older than a save does not undo it. */
  readonly told: string;
}

/** What is asked before something is lost. */
export type EditorQuestion =
  | { readonly kind: "leave"; readonly go: () => void }
  | { readonly kind: "discard" }
  /** The flow is another than the one edited: its draft was saved (`draft`), or published or dropped, somewhere else. */
  | { readonly kind: "conflict"; readonly draft: boolean }
  /** It was removed somewhere else, and there is work on it here. */
  | { readonly kind: "gone" };

export type EditorTab = "inspect" | "flow" | "test" | "definition";

export interface FlowEditor {
  readonly id: string;
  readonly flow: Flow;
  /** What agents follow. Null before the first version. */
  readonly published: Flow | null;
  readonly version: number | null;
  /** The version the draft was made from, when another was published since. */
  readonly olderThan: { readonly base: string | null } | null;
  /** What the draft and the version it took in both changed, until it is looked at. */
  readonly clashes: readonly MergeClash[];
  /** A draft is saved, and not only the published version taken up to change. */
  readonly kept: boolean;
  /** Who proposed a version that waits on an answer. */
  readonly proposers: readonly string[];
  readonly context: FlowEditorContext;
  readonly problems: readonly FlowProblem[];
  /** The stages the published version does not have. */
  readonly added: ReadonlySet<string>;
  /** It can be published: nothing is wrong with it, it is on the version in effect, and says something else. */
  readonly ready: boolean;
  /** Why it is not. */
  readonly waits: string | null;
  /** Changes since the draft was saved. */
  readonly unsaved: number;
  readonly busy: boolean;
  /** Being published: it takes no edit until that is done with. */
  readonly locked: boolean;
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
  /** Take the published version in: the draft's own changes since `base`, on top of it. */
  update(base: Flow | null): void;
  settle(): void;
  /** What it was saved as, or null when it was not: a refusal is shown, and a conflict asked about. */
  save(): Promise<{ readonly revision: string; readonly flow: Flow } | null>;
  lock(locked: boolean): void;
  /** Leave, once what is unsaved is saved or given up. */
  leave(): void;
  askDiscard(): void;
  /** What is unsaved is given up, and the next draft the page is told of is taken up whole. */
  forget(): void;
  answer(answer: "save" | "drop" | "keep" | "discard" | "reload" | "copy"): void;
}

const stopEditing = () => setFlowsPlace({ mode: null });

/** The text to edit: the draft, or the published version where there is none. Null for a flow nobody can edit here. */
export function editable(detail: FlowDetail | undefined): Flow | null {
  return !detail || detail.protected || detail.retired ? null : readFlow(detail.draft?.stored ?? detail.stored);
}

const headOf = (detail: FlowDetail): string | null => detail.published?.versionId ?? null;
const textIn = (detail: FlowDetail, flow: Flow): Text => ({ flow, base: detail.draft ? detail.draft.baseVersionId : headOf(detail) });
const same = (one: Text, other: Text): boolean => one.base === other.base && (one.flow === other.flow || serializeFlow(one.flow) === serializeFlow(other.flow));

const fresh = (detail: FlowDetail, flow: Flow): Draft => {
  const now = textIn(detail, flow);
  return { id: detail.id, now, past: [], future: [], step: null, saved: now, revision: detail.revision, savedAt: detail.draft?.savedAt ?? null, told: detail.revision };
};

/** What the page is told of the flow since: taken up with nothing unsaved here. */
function toldOf(draft: Draft, detail: FlowDetail, flow: Flow): Draft {
  if (detail.revision === draft.revision) return { ...draft, told: detail.revision };
  if (same(draft.now, draft.saved)) return fresh(detail, flow);
  // Only another version was published: nobody touched the draft, so the next save is still made from it.
  return { ...draft, told: detail.revision, ...((detail.draft?.savedAt ?? null) === draft.savedAt ? { revision: detail.revision } : {}) };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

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
  const [locked, setLocked] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [question, setQuestion] = useState<EditorQuestion | null>(null);
  const [clashes, setClashes] = useState<readonly MergeClash[]>([]);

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
    setClashes([]);
    setLocked(false);
  } else if (detail.revision !== draft.told) setDraft(toldOf(draft, detail, text));
  const current = on && draft?.id === detail.id ? draft : null;
  const latest = useRef(current);
  latest.current = current;
  const held = useRef(false);
  held.current = locked;

  const write = useCallback((next: Draft) => {
    latest.current = next;
    setDraft(next);
  }, []);
  const isDirty = useCallback(() => latest.current !== null && !same(latest.current.now, latest.current.saved), []);

  const published = useMemo(() => readFlow(detail?.stored), [detail?.stored]);
  const flow = current?.now.flow;
  const saved = current?.saved;
  const problems = useMemo((): FlowProblem[] => {
    if (!flow || !context) return [];
    const name = flowNameProblem(flow.name, context.prefix);
    return [...(name ? [{ field: "name", message: name }] : []), ...validateFlow(flow, context)];
  }, [flow, context]);
  const added = useMemo(() => new Set(published && flow ? flow.stages.filter(({ id }) => !published.stages.some((other) => other.id === id)).map(({ id }) => id) : []), [published, flow]);
  const differs = useMemo(() => !published || !flow || serializeFlow(published) !== serializeFlow(flow), [published, flow]);
  const unsaved = useMemo(() => (current && saved && !same(current.now, saved) ? Math.max(1, flowChanges(saved.flow, current.now.flow).changes.length) : 0), [current, saved]);

  const save = useCallback(async () => {
    const from = latest.current;
    if (!from) return null;
    if (same(from.now, from.saved)) return { revision: from.revision, flow: from.now.flow };
    const send = async (baseRevision: string): ReturnType<typeof saveFlowDraft> => {
      try {
        return await saveFlowDraft({ ws: workspace, flow: from.id, stored: serializeFlow(from.now.flow), baseRevision, baseVersion: from.now.base ?? "none" });
      } catch (error) {
        // A version was published and nobody touched the draft: the text goes in on the version it was made from.
        const detail = isRevisionConflict(error) ? (error as ApiError).detail : undefined;
        const revision = detail?.revision;
        if (typeof revision !== "string" || revision === baseRevision || ((detail?.draft as { savedAt?: string } | null)?.savedAt ?? null) !== from.savedAt) throw error;
        return send(revision);
      }
    };
    setBusy(true);
    setRefusal(null);
    try {
      const { flow: now } = await send(from.revision);
      // What was typed while it was on its way is still unsaved.
      if (latest.current?.id === from.id) write({ ...latest.current, saved: from.now, revision: now.revision, savedAt: now.draft?.savedAt ?? null, step: null });
      onChanged();
      return { revision: now.revision, flow: from.now.flow };
    } catch (error) {
      if (isRevisionConflict(error)) setQuestion({ kind: "conflict", draft: (error as ApiError).detail?.draft != null });
      else setRefusal(said(error));
      return null;
    } finally {
      setBusy(false);
    }
  }, [workspace, onChanged, write]);

  const leave = useCallback(() => leaving(stopEditing), []);
  useEditEntry(current !== null, leave);
  const editing = current?.id;
  useEffect(() => {
    if (editing === undefined) return;
    // The address names the flow, so that any other one is a step away from it.
    setFlowsPlace({ flow: editing });
    const onUnload = (event: BeforeUnloadEvent) => {
      if (isDirty()) event.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    const release = holdLeaving((go) => (isDirty() ? setQuestion({ kind: "leave", go }) : go()));
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      release();
    };
  }, [editing, isDirty]);

  // Removed somewhere else. Work on it is asked about; with none there is nothing to stay for.
  const gone = current !== null && detail?.retired === true;
  useEffect(() => {
    if (!gone) return;
    if (isDirty()) setQuestion({ kind: "gone" });
    else setFlowsPlace({ ...NOTHING_OPEN, flow: null });
  }, [gone, isDirty]);

  return useMemo((): FlowEditor | null => {
    if (!current || !context || !detail) return null;
    const step = (from: "past" | "future") => {
      const to = from === "past" ? "future" : "past";
      const was = latest.current!;
      const next = was[from].at(-1);
      if (next && !held.current) write({ ...was, now: next, [from]: was[from].slice(0, -1), [to]: [...was[to], was.now], step: null });
    };
    const act = async (run: () => Promise<unknown>) => {
      setBusy(true);
      setRefusal(null);
      try {
        await run();
        setQuestion(null);
      } catch (error) {
        if (isRevisionConflict(error)) setQuestion({ kind: "conflict", draft: (error as ApiError).detail?.draft != null });
        else {
          setQuestion(null);
          setRefusal(said(error));
        }
      } finally {
        setBusy(false);
      }
    };
    const { id, now } = current;
    const forget = () => {
      write({ ...latest.current!, now: latest.current!.saved, past: [], future: [], step: null });
      setClashes([]);
    };
    const chosen = stage !== null && now.flow.stages.some((each) => each.id === stage) ? stage : null;
    const at = chosen !== null && outcome?.stage === chosen && outcome.outcome !== null && now.flow.stages.find((each) => each.id === chosen)!.outcomes[outcome.outcome] ? outcome.outcome : null;
    const select = (next: Selection | null) => {
      setFlowsPlace({ stage: next?.stage ?? null });
      setOutcome(next);
      setTab("inspect");
    };
    const version = detail.published?.number ?? null;
    const older = now.base !== headOf(detail);
    const waits = older ? "Take the published version in first" : problems.length ? "Fix what is wrong with the draft first" : differs ? null : `It says what v${version} says`;
    return {
      id, flow: now.flow, published, version, olderThan: older ? { base: now.base } : null, clashes, kept: detail.draft !== null, context, problems, added, ready: waits === null, waits, unsaved, busy, locked, refusal, question, tab, sought,
      proposers: [...new Set(detail.proposals.filter(({ decision }) => decision === null).map(({ proposedBy }) => proposedBy))],
      selection: chosen === null ? null : { stage: chosen, outcome: at },
      canUndo: current.past.length > 0, canRedo: current.future.length > 0,
      edit(next, name = "") {
        const was = latest.current!;
        if (next === was.now.flow || held.current) return;
        const again = name !== "" && name === was.step;
        write({ ...was, now: { ...was.now, flow: next }, past: again ? was.past : [...was.past, was.now], future: [], step: name || null });
      },
      undo: () => step("past"), redo: () => step("future"), select, openTab: setTab, save, leave, forget,
      lock(next) {
        held.current = next;
        setLocked(next);
      },
      update(base) {
        const was = latest.current!;
        const merged = mergeFlows(base ?? { ...was.now.flow, stages: [], fields: {} }, was.now.flow, published!, context.stageIds);
        write({ ...was, now: { flow: merged.flow, base: headOf(detail) }, past: [...was.past, was.now], future: [], step: null });
        setClashes(merged.clashes);
      },
      settle: () => setClashes([]),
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
        else if (answer === "save") void save().then((done) => { if (done) { setQuestion(null); go(); } });
        else if (answer === "drop") {
          forget();
          setQuestion(null);
          if (question?.kind === "gone") setFlowsPlace({ ...NOTHING_OPEN, flow: null });
          else go();
        } else if (answer === "discard") void act(async () => {
          const only = detail.published === null;
          if (only) await removeFlow({ ws: workspace, flow: id, baseRevision: latest.current!.revision, note: "Its draft was discarded, and the flow was never published." });
          else if (detail.draft) await discardFlowDraft({ ws: workspace, flow: id, baseRevision: latest.current!.revision });
          forget();
          setFlowsPlace({ ...NOTHING_OPEN, ...(only ? { flow: null } : {}) });
          onChanged();
        });
        else if (answer === "reload") {
          forget();
          write({ ...latest.current!, told: "", revision: "" });
          setQuestion(null);
          onChanged();
        } else void act(async () => {
          const mine = latest.current!.now.flow;
          // One that is gone has left its name.
          const name = question?.kind === "gone" ? mine.name : `${mine.name} copy`;
          const copy = await duplicateFlow({ ws: workspace, flow: id, name });
          await saveFlowDraft({ ws: workspace, flow: copy.flow.id, stored: serializeFlow(renameFlow(mine, name)), baseRevision: copy.flow.revision });
          forget();
          onChanged();
          setFlowsPlace({ flow: copy.flow.id, stage: null });
        });
      },
    };
  }, [current, context, detail, published, problems, added, differs, unsaved, busy, locked, refusal, question, clashes, tab, sought, stage, outcome, save, leave, workspace, onChanged, write]);
}

/** "3 changes": what is said of a draft in a question. */
export const changesWords = (count: number): string => plural(count, "change");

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
