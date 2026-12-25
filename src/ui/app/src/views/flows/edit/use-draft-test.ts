/**
 * Testing the draft that is being edited: run it against finished tickets, keep the ticket whose way is
 * looked at, and say how much of the draft changed since. The server tests what is saved, so what is not
 * is saved first, as publishing does. The last result is this computer's (`core/flow-test.ts`).
 */
import { useCallback, useMemo, useState } from "react";
import { flowChanges } from "../../../../../../core/flow-changes";
import type { LastTest, TestedTicket } from "../../../../../../core/flow-test";
import { serializeFlow } from "../../../../../../core/flows/stored-form";
import { readFlow } from "@/components/flows/flow-words";
import { getLastFlowTest, testFlowDraft, type AuthError } from "@/lib/api";
import { useResource } from "@/lib/useStaple";
import type { FlowEditor } from "./use-flow-editor";

export const TEST_SPANS = [{ since: "7d", label: "last 7 days" }, { since: "30d", label: "last 30 days" }, { since: "90d", label: "last 90 days" }, { since: "365d", label: "last year" }] as const;

export interface DraftTest {
  readonly last: LastTest | null;
  readonly since: string;
  readonly running: boolean;
  readonly refusal: string | null;
  /** The ticket whose way the canvas draws. */
  readonly picked: TestedTicket | null;
  /** With `since`, over another span from now on. */
  run(since?: string): void;
  pick(ref: string | null): void;
}

/** How many changes the draft has had since a test of it. */
export function changedSince(last: LastTest, stored: string): number {
  return last.stored === stored ? 0 : flowChanges(readFlow(last.stored) ?? "unread", readFlow(stored)).changes.length;
}

export function useDraftTest({ workspace, id, version, active, editor, onAuthError }: {
  workspace: string;
  id: string;
  version: unknown;
  /** While a draft is edited, or about to be published. */
  active: boolean;
  editor: FlowEditor | null;
  onAuthError: (error: AuthError) => void;
}): DraftTest {
  const held = useResource((signal) => getLastFlowTest(workspace, id, signal), [workspace, id, version], onAuthError, id, !active || !id, { stable: true });
  const [ran, setRan] = useState<LastTest | null>(null);
  const [since, setSince] = useState("30d");
  const [running, setRunning] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [ref, pick] = useState<string | null>(null);

  const mine = ran?.test.flow.id === id ? ran : null;
  const read = held.data?.last ?? null;
  const last = mine && (!read || read.test.testedAt <= mine.test.testedAt) ? mine : read;

  const run = useCallback(async (next = since) => {
    if (!editor) return;
    setSince(next);
    setRunning(true);
    setRefusal(null);
    try {
      const saved = await editor.save();
      if (saved === null) return;
      const test = await testFlowDraft(workspace, editor.id, next);
      setRan({ test, stored: serializeFlow(saved.flow) });
      pick(null);
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
    }
  }, [workspace, editor, since]);

  return useMemo(() => ({
    last, since, running, refusal, picked: last?.test.tickets.find((ticket) => ticket.ref === ref) ?? null, run: (next) => void run(next), pick,
  }), [last, since, running, refusal, ref, run]);
}
