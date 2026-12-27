/**
 * Testing the draft that is being edited: run it against finished tickets, keep the ticket whose way is
 * looked at, and say how much of the draft changed since. The server tests what is saved, so what is not
 * is saved first, as publishing does. The last results are this computer's (`core/flow-test.ts`), one for
 * each text the draft had: a person who undoes a change is back at the one of the text they are back at.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { flowChanges } from "../../../../../../core/flow-changes";
import type { FlowTest, LastTest, TestedTicket } from "../../../../../../core/flow-test";
import { serializeFlow } from "../../../../../../core/flows/stored-form";
import { readFlow } from "@/components/flows/flow-words";
import { getLastFlowTests, testFlowDraft, type AuthError } from "@/lib/api";
import { useResource } from "@/lib/useStaple";
import { formatRowDate } from "@/components/task-list/row-date";
import type { FlowEditor } from "./use-flow-editor";

export const TEST_SPANS = [{ days: 7, label: "last 7 days" }, { days: 30, label: "last 30 days" }, { days: 90, label: "last 90 days" }, { days: 365, label: "last year" }] as const;

export interface DraftTest {
  /** Of the draft as it is, else the newest of any it was before. */
  readonly last: LastTest | null;
  /** What is kept of exactly this text, which is the fullest test of it. */
  readonly of: (stored: string) => LastTest | null;
  readonly running: boolean;
  /** The run that is on, or the last one here, saved the draft first. */
  readonly savedFirst: boolean;
  readonly refusal: string | null;
  /** The ticket whose way the canvas draws. */
  readonly picked: TestedTicket | null;
  /** Over the tickets finished in as many days: those of the last test, unless it is told others. */
  run(days?: number): void;
  pick(ref: string | null): void;
}

/** Which tickets a test took, in a few words. */
export function scopeWords({ days, since, tickets }: FlowTest["scope"], now?: Date): string {
  if (tickets) return tickets.length === 1 ? `only ${tickets[0]}` : `${tickets.length} chosen tickets`;
  return TEST_SPANS.find((span) => span.days === days)?.label ?? (days === null ? `since ${formatRowDate(since!, now)}` : `last ${days} days`);
}

/** How many changes the draft has had since a test of it. */
export function changedSince(last: LastTest, stored: string): number {
  return last.stored === stored ? 0 : flowChanges(readFlow(last.stored) ?? "unread", readFlow(stored)).changes.length;
}

/** The result to show for a text: its own, the newest where there are two, else the newest there is. */
export function resultFor(tests: readonly LastTest[], stored: string | null): LastTest | null {
  const newest = [...tests].sort((a, b) => (a.test.testedAt < b.test.testedAt ? 1 : -1));
  return newest.find((each) => each.stored === stored) ?? newest[0] ?? null;
}

/** What the tests of one flow have come to here. Another flow begins with none of it. */
interface Runs {
  readonly flow: string;
  readonly ran: LastTest | null;
  readonly running: boolean;
  readonly savedFirst: boolean;
  readonly refusal: string | null;
  readonly picked: string | null;
}
const none = (flow: string): Runs => ({ flow, ran: null, running: false, savedFirst: false, refusal: null, picked: null });

export function useDraftTest({ workspace, id, version, active, editor, onAuthError }: {
  workspace: string;
  id: string;
  version: unknown;
  /** While a draft is edited, or a version is about to be published. */
  active: boolean;
  editor: FlowEditor | null;
  onAuthError: (error: AuthError) => void;
}): DraftTest {
  const held = useResource((signal) => getLastFlowTests(workspace, id, signal), [workspace, id, version], onAuthError, id, !active || !id, { stable: true });
  const [runs, setRuns] = useState<Runs>(none(id));
  const mine = runs.flow === id ? runs : none(id);
  const change = useCallback((flow: string, next: Partial<Runs>) => setRuns((now) => (now.flow === flow ? { ...now, ...next } : now)), []);

  const { reload } = held;
  const kept = held.data?.tests;
  const tests = useMemo(() => [...(mine.ran ? [mine.ran] : []), ...(kept ?? []).filter(({ test }) => test.flow.id === id)], [mine.ran, kept, id]);
  const stored = useMemo(() => (editor ? serializeFlow(editor.flow) : null), [editor?.flow]);
  const last = useMemo(() => resultFor(tests, stored), [tests, stored]);

  const latest = useRef({ editor, last });
  latest.current = { editor, last };
  const run = useCallback(async (days?: number) => {
    const { editor, last } = latest.current;
    if (!editor || editor.locked || editor.busy) return;
    const flow = editor.id;
    // One that was told its tickets, or a date, is run again over the span there is a choice of.
    const span = days ?? last?.test.scope.days ?? 30;
    setRuns((now) => ({ ...(now.flow === flow ? now : none(flow)), running: true, savedFirst: editor.unsaved > 0, refusal: null }));
    try {
      const saved = await editor.save();
      if (saved === null) return change(flow, { savedFirst: false });
      const test = await testFlowDraft(workspace, flow, `${span}d`);
      change(flow, { ran: { test, stored: serializeFlow(saved.flow) }, picked: null });
      reload();
    } catch (error) {
      change(flow, { refusal: error instanceof Error ? error.message : String(error) });
    } finally {
      change(flow, { running: false });
    }
  }, [workspace, change, reload]);
  const pick = useCallback((picked: string | null) => setRuns((now) => ({ ...(now.flow === id ? now : none(id)), picked })), [id]);

  const { running, savedFirst, refusal, picked } = mine;
  return useMemo(() => ({
    last, of: (text) => kept?.find((each) => each.stored === text) ?? tests.find((each) => each.stored === text) ?? null, running, savedFirst, refusal,
    picked: last?.test.tickets.find((ticket) => ticket.ref === picked) ?? null, run: (days) => void run(days), pick,
  }), [last, kept, tests, running, savedFirst, refusal, picked, run, pick]);
}
