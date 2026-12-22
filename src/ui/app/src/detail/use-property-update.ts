import { useState } from "react";
import { action, assignProject, planWrite } from "@/lib/api";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import type { ActionPayload, Issue } from "@/lib/types";
import { personActor } from "./parts/person";

/** Where a field edit goes, and whose it is: the person's name when set, else the server's "ui". */
export function fieldTarget(ws: string, ref: string): { ws: string; ref: string; actor?: string } {
  const actor = personActor();
  return actor ? { ws, ref, actor } : { ws, ref };
}

/**
 * The write half of the action-based editors: POST, refetch on success, keep the refusal on
 * failure. Returns whether it succeeded, so a caller can decide what to close.
 */
export function useUpdate(issue: Issue, workspace: string, refresh: () => void) {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);

  const update = async (
    patch: Extract<ActionPayload, { type: "update" }> | Extract<ActionPayload, { type: "assignee" }>,
  ): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setRefusal(null);
    try {
      // Signed like a status change: the person's name when they have given it, else "ui".
      await action(fieldTarget(workspace, issue.id), patch);
      refresh();
      return true;
    } catch (caught) {
      setRefusal(describeRefusal(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { update, busy, refusal, dismiss: () => setRefusal(null) };
}

export function useProjectAssignment(issue: Issue, workspace: string, refresh: () => void) {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);

  const assign = async (project: string | null) => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      // The project route takes the actor in its body; passed as a value, the name rides
      // along without widening the declared shape in lib/.
      const body = { ...fieldTarget(workspace, issue.id), project };
      await assignProject(body);
      refresh();
    } catch (caught) {
      setRefusal(describeRefusal(caught));
    } finally {
      setBusy(false);
    }
  };

  return { assign, busy, refusal, dismiss: () => setRefusal(null) };
}

export function useHorizonSchedule(issue: Issue, workspace: string, refresh: () => void) {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);

  const schedule = async (horizon: string | null) => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      await planWrite("epic-horizon", { ...fieldTarget(workspace, issue.id), horizon });
      refresh();
    } catch (caught) {
      setRefusal(describeRefusal(caught));
    } finally {
      setBusy(false);
    }
  };

  return { schedule, busy, refusal, dismiss: () => setRefusal(null) };
}
