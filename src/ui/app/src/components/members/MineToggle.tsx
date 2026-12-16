/**
 * Mine / All, for a shared workspace's task list.
 *
 * Mine is everything not assigned to ANOTHER member: this machine's member's own work,
 * unassigned work, and work an agent's free-text handle holds. It is the same rule
 * `staple ls --mine` and `queue next` follow on this machine, so the list a person reads
 * and the work their agents pick up agree. What Mine hides is said, never silent:
 * "4 assigned to marko hidden · show".
 *
 * Drawn only when the workspace has a member list on this machine; without one the list
 * is the single-person list it always was.
 */
import { cn } from "@/detail/parts/cn";

export function MineToggle({
  mine,
  onChange,
  hidden,
}: {
  mine: boolean;
  onChange: (mine: boolean) => void;
  /** What Mine left out, per other member. Empty under All. */
  hidden: ReadonlyArray<{ memberId: string; name: string; count: number }>;
}) {
  const options = [
    { value: true, label: "Mine" },
    { value: false, label: "All" },
  ] as const;
  return (
    <div data-mine-toggle={mine ? "mine" : "all"} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 pt-3">
      <div role="group" aria-label="Whose work" className="inline-flex shrink-0 rounded-lg bg-surface-sunken p-0.5">
        {options.map((option) => (
          <button
            key={option.label}
            type="button"
            aria-pressed={mine === option.value}
            data-mine-option={option.label.toLowerCase()}
            onClick={() => onChange(option.value)}
            className={cn(
              "text-body focus-ring inline-flex h-8 items-center rounded-md px-3 transition-colors duration-150 max-sm:h-9",
              mine === option.value
                ? "bg-surface-raised text-foreground shadow-[0_0_0_1px_var(--border)]"
                : "text-text-secondary hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      {mine && hidden.length > 0 ? (
        <p data-mine-hidden="" className="text-body text-text-secondary">
          {hidden.map((entry) => `${entry.count} assigned to ${entry.name}`).join(", ")} hidden ·{" "}
          <button type="button" className="focus-ring rounded-sm text-foreground underline underline-offset-2" onClick={() => onChange(false)}>
            show
          </button>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Mine | All in the phone's quick-filter strip (unified workflow), after the page's lens: the same
 * choice as `MineToggle`, drawn as the lens control is (a 28px track, 24px segments in 12px
 * medium), reaching 44px under a finger through an invisible area. What Mine hides stays said, in
 * the list (`MineHiddenNote`).
 */
export function MineSwitch({ mine, onChange }: { mine: boolean; onChange: (mine: boolean) => void }) {
  const options = [
    { value: true, label: "Mine" },
    { value: false, label: "All" },
  ] as const;
  return (
    <div
      role="group"
      aria-label="Whose work"
      data-mine-toggle={mine ? "mine" : "all"}
      data-mine-switch=""
      className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-lg bg-segment-track p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.label}
          type="button"
          aria-pressed={mine === option.value}
          data-mine-option={option.label.toLowerCase()}
          onClick={() => onChange(option.value)}
          className={cn(
            "relative inline-flex h-6 items-center rounded-[6.4px] border border-transparent px-2.5 text-label font-medium whitespace-nowrap",
            "focus-ring transition-colors",
            mine === option.value ? "border-border bg-segment-thumb text-foreground shadow-xs" : "text-text-secondary hover:text-foreground",
            // 22px inside the border, and 11px above and below it: 44px.
            "min-h-0 before:absolute before:-inset-y-[11px] before:inset-x-0 before:content-['']",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** What Mine left out, said in the list while Mine | All is in the strip: "2 assigned to jon hidden · show". */
export function MineHiddenNote({ mine, onChange, hidden }: { mine: boolean; onChange: (mine: boolean) => void; hidden: ReadonlyArray<{ memberId: string; name: string; count: number }> }) {
  if (!mine || hidden.length === 0) return null;
  return (
    <p data-mine-hidden="" className="px-4 pt-3 text-body text-text-secondary">
      {hidden.map((entry) => `${entry.count} assigned to ${entry.name}`).join(", ")} hidden ·{" "}
      <button type="button" className="focus-ring relative rounded-sm text-foreground underline underline-offset-2 before:absolute before:-inset-x-2 before:-inset-y-3 before:content-['']" onClick={() => onChange(false)}>
        show
      </button>
    </p>
  );
}
