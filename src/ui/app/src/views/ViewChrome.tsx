/**
 * The three states every view shares: loading, failed, empty. Shared so a view never
 * has to decide what a spinner looks like.
 */
import type { ReactNode } from "react";
import { ProblemState, StaleLine } from "@/components/plain/States";
import { Skeleton } from "@/components/ui/skeleton";
import { readState } from "@/lib/page-state";
import { cn } from "@/lib/utils";

export function SectionHeading({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h2
      className={cn(
        // `--tracking-eyebrow` came down from 0.14em to 0.04em in the Geist layer,
        // so this heading calms without the component changing. What it needed on
        // top of that was the tertiary register: a group label is scaffolding, and
        // at the old weight it competed with the rows it was labelling.
        "mt-5 mb-2 text-[11px] font-medium tracking-[var(--tracking-eyebrow)] text-text-tertiary uppercase first:mt-0",
        className,
      )}
    >
      {children}
    </h2>
  );
}

export function ErrorState({ error }: { error: Error }) {
  return <ProblemState message={error.message} />;
}

export function LoadingState({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2 py-2">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

/**
 * One wrapper for the loading/error ladder so views stay a single return. `data` is handed to
 * the child once it exists, and stays on screen when a later refetch fails (`readState`), under
 * the stale line; whether it is empty is the child's question.
 */
export function ViewState<T>({
  resource,
  children,
  skeletonRows,
  staleClassName,
}: {
  resource: { data: T | undefined; error: Error | undefined };
  skeletonRows?: number;
  /** For a padded region: what takes the stale line out to its edges. */
  staleClassName?: string;
  children: (data: T) => ReactNode;
}) {
  const state = readState(resource);
  if (state.kind === "error") return <ErrorState error={state.error} />;
  if (state.kind === "loading") return <LoadingState rows={skeletonRows} />;
  return (
    <>
      {state.stale ? <StaleLine message={state.stale.message} className={staleClassName} /> : null}
      {children(state.data)}
    </>
  );
}
