/**
 * THE ROADMAP'S LAST LINE (Features, unified workflow): finished horizons leave the Roadmap, and
 * one 36px line says so: `✓ 3 finished horizons · Archive all · View in History ›`. Archive all
 * sends exactly the horizons it counts (`horizon-archive` with `refs`): while a filter is on, the
 * ones shown ("Archive 2 shown"); a queued one is left out, the server's reason beside it
 * ("Archive 2 of 3"). With nothing finished, `History · 4 archived ›` while History holds anything.
 */
import { Archive, ChevronRight } from "lucide-react";
import { ShippedCheck } from "@/detail/ShippedMark";
import type { HorizonData } from "@/lib/plan-types";
import type { FeaturesKit } from "./plan-board";

/** What Archive all says and sends: the finished horizons shown, less the queued ones. */
export function archiveAllOf(finished: readonly HorizonData[], filtering: boolean): { refs: string[]; label: string; held: string | null } {
  const free = finished.filter((horizon) => !horizon.queued && !horizon.actions.find((action) => action.id === "archive")?.disabledReason);
  const held = finished.find((horizon) => horizon.queued)?.actions.find((action) => action.id === "archive")?.disabledReason ?? null;
  const label = free.length < finished.length ? `Archive ${free.length} of ${finished.length}` : filtering ? `Archive ${finished.length} shown` : "Archive all";
  return { refs: free.map((horizon) => horizon.id), label, held: free.length < finished.length ? held : null };
}

/** Archive the horizons named and say what happened, with each refusal by name. */
export async function archiveHorizons(kit: Pick<FeaturesKit, "send" | "notify" | "onSub" | "plan">, refs: readonly string[]) {
  if (refs.length === 0) return;
  const result = await kit.send("horizon-archive", { refs });
  if (result === null) return;
  const done = result.archived ?? [];
  const nameOf = new Map(kit.plan.horizons.map((horizon) => [horizon.id, horizon.name]));
  kit.notify({
    key: `archived:${Date.now()}`,
    text: done.length === 1 ? `Archived ${nameOf.get(done[0]!) ?? "the milestone"}.` : `Archived ${done.length} milestones.`,
    actions: [{ id: "history", label: "View in History", run: () => { kit.notify(null); kit.onSub("history"); } }],
    detail: (result.refused ?? []).map((refusal) => `${nameOf.get(refusal.ref) ?? refusal.ref}: ${refusal.message}`),
  });
}

export function FinishedLine({ kit, finished, history, any = history > 0 }: { kit: FeaturesKit; finished: readonly HorizonData[]; /** Archived horizons. */ history: number; /** History holds anything: archived horizons, or work shipped without one. */ any?: boolean }) {
  if (finished.length === 0 && !any) return null;
  const line = "mt-5 flex min-h-9 flex-wrap items-center gap-x-2 border-y py-1 pr-4 pl-[22px] text-label text-text-tertiary @max-[740px]/plan:pl-3";
  const link = "focus-ring inline-flex h-7 min-h-0 items-center gap-1.5 rounded-md px-2 font-medium text-text-secondary hover:bg-surface-hover hover:text-foreground";
  if (finished.length === 0) {
    return (
      <div className={line} data-plan-finished-line="">
        <button type="button" className={`${link} -ms-2`} onClick={() => kit.onSub("history")} data-plan-history-link="">
          {history > 0 ? `History · ${history} archived` : "History"}
          <ChevronRight aria-hidden className="size-3.5" />
        </button>
      </div>
    );
  }
  const all = archiveAllOf(finished, kit.filtering);
  return (
    <div className={line} data-plan-finished-line="">
      <ShippedCheck label="" className="size-3.5 shrink-0 [&_svg]:size-2.5" />
      <span data-plan-finished-count={finished.length}>
        {finished.length} finished milestone{finished.length === 1 ? "" : "s"}
      </span>
      <button type="button" className={link} disabled={all.refs.length === 0} title={all.held ?? undefined} onClick={() => void archiveHorizons(kit, all.refs)} data-plan-archive-all={all.refs.length}>
        <Archive aria-hidden className="size-3.5" />
        {all.label}
      </button>
      {all.held ? <span className="text-caption" data-plan-archive-held="">{all.held}</span> : null}
      <button type="button" className={`${link} -ms-1`} onClick={() => kit.onSub("history")} data-plan-history-link="">
        View in History
        <ChevronRight aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
