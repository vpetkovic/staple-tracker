/** Whether two writers are one agent, from what their harnesses said of themselves. Pure: a gate judges its snapshot with it (`gates.ts`). */

/** The stamp independence is judged by (`SessionStamp`). */
export interface WriterStamp {
  readonly session: string | null;
  readonly sharedSession: boolean;
  readonly process: string | null;
}

export type Independence = "independent" | "same" | "unverified";

/**
 * Two writers. One session is one agent. Two sessions are two agents where the harness shares a
 * session among all of an agent's own (Codex), even when one program runs both. Anywhere else an
 * agent's session id can change under it (Claude Code's `/clear`), so one program is one agent too,
 * and telling two apart needs the program on both sides.
 */
function compared(one: WriterStamp, other: WriterStamp): Independence {
  if (one.session !== null && one.session === other.session) return "same";
  if (one.sharedSession && other.sharedSession) return "independent";
  if (one.process !== null && one.process === other.process) return "same";
  return [one, other].every(({ session, process }) => session !== null && process !== null) ? "independent" : "unverified";
}

/**
 * Whether a review was written apart from the work. `worked` holds the stamp of everyone who did
 * it: `same` when the review matches any of them, `independent` only when it is told apart from
 * all of them, and `unverified` otherwise. It rests on what each harness reported about itself, so
 * it catches an accident, not a lie.
 */
export function sessionIndependence(review: WriterStamp, worked: readonly WriterStamp[]): Independence {
  return overall(worked.map((each) => compared(review, each)));
}

/** The same, for a review that has to come from another provider than the work. */
export function providerIndependence(review: string | null, worked: readonly (string | null)[]): Independence {
  return overall(worked.map((each) => (review === null || each === null ? "unverified" : each === review ? "same" : "independent")));
}

function overall(found: readonly Independence[]): Independence {
  if (found.includes("same")) return "same";
  return found.length === 0 || found.includes("unverified") ? "unverified" : "independent";
}
