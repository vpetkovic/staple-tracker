/**
 * REVIEW TICKETS IN THE TASKS LIST (DESIGN-SPEC §0.1 ruling 2, §4.11): the tasks Staple files to
 * check a ticket against a source's new revision are listed like any task, and a person may hide
 * them. The switch shows only where coordination is on and review tickets exist, so a workspace
 * without coordination never sees it. The choice is this browser's, per workspace.
 */
import { useCallback, useState } from "react";
import type { IssueRow } from "@/lib/types";
import { isReviewTask } from "./review-task";

const key = (ws: string) => `staple:tasks:hide-review:${ws || "all"}`;

function read(ws: string): boolean {
  try {
    return localStorage.getItem(key(ws)) === "1";
  } catch {
    return false;
  }
}

/** Whether this browser hides review tickets on this workspace's Tasks list, and the setter. */
export function useHideReviewTasks(ws: string): [boolean, (hide: boolean) => void] {
  const [held, setHeld] = useState<{ ws: string; hide: boolean }>(() => ({ ws, hide: read(ws) }));
  const hide = held.ws === ws ? held.hide : read(ws);
  const set = useCallback((next: boolean) => {
    try {
      if (next) localStorage.setItem(key(ws), "1");
      else localStorage.removeItem(key(ws));
    } catch {
      // private mode: the switch still holds for this page
    }
    setHeld({ ws, hide: next });
  }, [ws]);
  return [hide, set];
}

/** The rows with review tickets left out when hidden, and how many were. */
export function withoutReviewTasks<Row extends Pick<IssueRow, "issue">>(rows: readonly Row[], hide: boolean): { rows: Row[]; hidden: number } {
  if (!hide) return { rows: [...rows], hidden: 0 };
  const kept = rows.filter((row) => !isReviewTask(row.issue));
  return { rows: kept, hidden: rows.length - kept.length };
}

/** `3 review tasks · Hide review tasks`, or `3 review tasks hidden · Include review tasks`. */
export function ReviewTasksToggle({ count, hide, onChange }: { count: number; hide: boolean; onChange: (hide: boolean) => void }) {
  if (count === 0) return null;
  const noun = count === 1 ? "review task" : "review tasks";
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 px-4 pt-3 text-label text-text-secondary" data-review-tasks={hide ? "hidden" : "shown"}>
      <span>{count} {noun}{hide ? " hidden" : ""}</span>
      <span aria-hidden>·</span>
      <button type="button" className="focus-ring rounded-sm text-foreground underline underline-offset-2" onClick={() => onChange(!hide)} data-review-tasks-toggle="">
        {hide ? "Include review tasks" : "Hide review tasks"}
      </button>
    </p>
  );
}
