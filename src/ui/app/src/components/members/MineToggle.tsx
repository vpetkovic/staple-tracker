/**
 * Mine / All, for a shared workspace's task list.
 *
 * Mine is everything not assigned to ANOTHER member: this machine's member's own work,
 * unassigned work, and work an agent's free-text handle holds. It is the same rule
 * `staple ls --mine` and `queue next` follow on this machine, so the list a person reads
 * and the work their agents pick up agree.
 *
 * Drawn only when Mine would leave something out (`mineHasReason`, lib/members.ts): a member
 * list, and at least one task held by another member. It leads the filter line at every
 * width: first in the desk's Toolbar, first in the phone's quick-filter strip (after Tasks'
 * lens), portalled there by the list (lib/filter-lead-slot.ts).
 *
 * What Mine hides is said twice, never silently: as "All +2" on the switch, in reach, and as
 * a sentence where the hidden rows would have been, under the list (`MineHiddenLine`).
 */
import { EyeOff } from "lucide-react";
import { cn } from "@/detail/parts/cn";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";

export type MineHidden = ReadonlyArray<{ memberId: string; name: string; count: number }>;

const LIST = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

/** "1 task" / "3 tasks". */
function tasks(count: number): string {
  return count === 1 ? "1 task" : `${count} tasks`;
}

/**
 * Whose tasks Mine hid, in words: "jon" for one teammate, "jon (2) and marko (1)" for more,
 * so a count is never repeated beside a total that already says it.
 */
function whose(hidden: MineHidden): string {
  return LIST.format(hidden.map((entry) => (hidden.length === 1 ? entry.name : `${entry.name} (${entry.count})`)));
}

/** How many rows Mine hid, over every other member. */
export function hiddenTotal(hidden: MineHidden): number {
  return hidden.reduce((sum, entry) => sum + entry.count, 0);
}

/**
 * The compact Mine | All switch, drawn as the List | Graph lens is: a 28px track, 24px segments
 * in 12px medium, reaching 44px under a finger through an invisible area. Under Mine, All carries
 * what Mine hides as a lens carries its count: "All +2", named "All, 2 assigned to jon hidden".
 */
export function MineSwitch({ mine, onChange, hidden }: { mine: boolean; onChange: (mine: boolean) => void; hidden: MineHidden }) {
  const shown = mine ? hidden : [];
  const count = hiddenTotal(shown);
  const said = shown.map((entry) => `${entry.count} assigned to ${entry.name}`).join(", ");
  const options = [
    { value: true, label: "Mine", title: "Yours to take: assigned to you, unassigned, or held by an agent" },
    { value: false, label: "All", title: "Everyone's tasks" },
  ] as const;
  return (
    <div
      role="group"
      aria-label="Whose work"
      data-mine-toggle={mine ? "mine" : "all"}
      data-mine-switch=""
      className={SEGMENT_TRACK}
    >
      {options.map((option) => {
        const hides = !option.value && count > 0;
        return (
          <button
            key={option.label}
            type="button"
            aria-pressed={mine === option.value}
            aria-label={hides ? `All, ${said} hidden` : undefined}
            title={hides ? `${said} hidden · show all` : option.title}
            data-mine-option={option.label.toLowerCase()}
            data-mine-hidden={hides ? String(count) : undefined}
            onClick={() => onChange(option.value)}
            // SEGMENT: 22px inside the border, and 11px above and below it, so 44px under a finger.
            className={cn(SEGMENT, mine === option.value ? SEGMENT_PRESSED : SEGMENT_IDLE)}
          >
            {option.label}
            {hides ? <span className="text-caption tabular-nums text-text-tertiary">+{count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * What Mine left out, as a sentence, under the list where the left-out rows would have been:
 * "2 tasks assigned to jon are hidden · Show all". Drawn only while Mine hides something.
 */
export function MineHiddenLine({ hidden, onShowAll }: { hidden: MineHidden; onShowAll: () => void }) {
  const total = hiddenTotal(hidden);
  if (total === 0) return null;
  return (
    <p
      data-mine-hidden-line=""
      className="flex items-center gap-1.5 px-page py-3 text-label text-text-tertiary max-md:px-4 max-md:text-body"
    >
      <EyeOff aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {tasks(total)} assigned to {whose(hidden)} {total === 1 ? "is" : "are"} hidden
      </span>
      <span aria-hidden>·</span>
      <button
        type="button"
        data-mine-show-all=""
        onClick={onShowAll}
        className={cn(
          "focus-ring relative min-h-0 shrink-0 rounded-sm font-medium text-text-secondary hover:text-foreground",
          // An invisible 44px reach: 16px line + 14px each way on a desk, 20px + 12px on a phone.
          "before:absolute before:-inset-x-2 before:-inset-y-[14px] before:content-[''] max-md:before:-inset-y-3",
        )}
      >
        Show all
      </button>
    </p>
  );
}
