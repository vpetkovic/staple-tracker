/**
 * WHAT A PAGE'S READ LETS IT SHOW, decided in one place.
 *
 * `useResource` holds the last answer and the last failure side by side: a poll's refetch that
 * fails leaves the rows it already had. A page that asked "is there an error?" first swapped a
 * loaded list for the error on one failed refetch, and kept it there until the data next
 * changed, because the poll only refetches on a new fingerprint. So the order is fixed here:
 *
 *   ready    there is an answer. Shown, with `stale` set when the latest refetch failed.
 *   error    nothing has loaded and the read failed.
 *   loading  nothing has loaded yet (for this scope: see `readFor` in useStaple.ts).
 *
 * Whether a ready answer is empty, filtered to nothing or content is the page's own question,
 * asked of `data` only once it is ready.
 */
export type ReadState<T> =
  | { kind: "loading" }
  | { kind: "error"; error: Error }
  | { kind: "ready"; data: T; stale: Error | undefined };

export function readState<T>(read: { data: T | undefined; error: Error | undefined }): ReadState<T> {
  if (read.data !== undefined) return { kind: "ready", data: read.data, stale: read.error };
  if (read.error) return { kind: "error", error: read.error };
  return { kind: "loading" };
}
