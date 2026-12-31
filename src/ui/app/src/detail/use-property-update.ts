import { useRef, useState } from "react";
import { action, assignProject, planWrite } from "@/lib/api";
import { stayedNotes } from "@/lib/plan-placement";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import type { ActionPayload, Issue } from "@/lib/types";
import { personActor } from "./parts/person";

/** Where a field edit goes, and whose it is: the person's name when set, else the server's "ui". */
export function fieldTarget(ws: string, ref: string): { ws: string; ref: string; actor?: string } {
  const actor = personActor();
  return actor ? { ws, ref, actor } : { ws, ref };
}

type Refresh = () => void | Promise<void>;

/** Lock synchronously, including a second event before React renders the disabled editor. */
export function usePropertyWrite(refresh: Refresh) {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const submit = async (write: () => Promise<unknown>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await write();
      await refresh();
      return true;
    } catch (caught) {
      setRefusal(describeRefusal(caught));
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return { submit, busy, pending: busy, refusal, dismiss: () => setRefusal(null) };
}

export function useUpdate(issue: Issue, workspace: string, refresh: Refresh) {
  const { submit, ...state } = usePropertyWrite(refresh);
  const update = (patch: Extract<ActionPayload, { type: "update" | "assignee" }>) =>
    submit(() => action(fieldTarget(workspace, issue.id), patch));
  return { update, ...state };
}

export function useProjectAssignment(issue: Issue, workspace: string, refresh: Refresh) {
  const { submit, ...state } = usePropertyWrite(refresh);
  const assign = async (project: string | null) => {
    await submit(() => assignProject({ ...fieldTarget(workspace, issue.id), project }));
  };
  return { assign, ...state };
}

export function useHorizonSchedule(issue: Issue, workspace: string, refresh: Refresh, reportPlacement: (notice: string) => void) {
  const { submit, ...state } = usePropertyWrite(refresh);
  const schedule = async (horizon: string | null) => {
    await submit(async () => {
      reportPlacement("");
      const result = await planWrite("epic-horizon", { ...fieldTarget(workspace, issue.id), horizon });
      reportPlacement(stayedNotes(result).join(" "));
    });
  };
  return { schedule, ...state };
}
