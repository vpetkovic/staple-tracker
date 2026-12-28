/**
 * THE EDITOR OF THE NAVIGATION'S ORDER, one for its two places: Settings › Navigation, and the
 * phone's More › Edit. The workspace's pages in one list with the divider between the rail's two
 * groups; each row drags by its handle, moves by its buttons and by Alt with the arrows, and wears
 * a pill while it is one of the phone's tabs. A page not offered now (Graph while it is a lens of
 * Tasks) is not listed and stays with the page above it.
 *
 * Every move is on the page at once and saved for this computer once the moves stop
 * (`lib/navigation-store.ts`), or when the editor closes.
 */
import { useEffect } from "react";
import { useLabs } from "@/lib/labs";
import { NAV_DIVIDER, isDefaultNavOrder, moveInNav, navPlace, navRows } from "@/lib/nav-order";
import { navigationStore, useNavigation } from "@/lib/navigation-store";
import type { ViewName } from "@/lib/session";
import { tasksLensOf, viewLabelFor } from "@/lib/unified-views";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { cn } from "@/lib/utils";
import { ReorderList } from "@/settings/form/ReorderList";
import { viewIcon } from "./nav-model";
import { phoneTabs } from "./top-nav-model";

/** What the two places say differently. */
const WORDS = {
  settings: {
    pill: "Phone tab",
    divider: "the rail's second group starts here",
    byDefault: "This is the default order. It is the phone's too.",
    changed: "Saved for this computer; the phone follows.",
  },
  sheet: {
    pill: "Tab",
    divider: "the desk rail's second group starts here",
    byDefault: "The same order as the desk's rail.",
    changed: "Saved for this computer; the desk's rail follows.",
  },
} as const;

/** 36px rows under a mouse; 44px on a phone and under a finger, the buttons as large. */
const LOOK = {
  row: "h-9 justify-center px-1 py-0 max-md:h-11 pointer-coarse:h-11",
  fixed: "flex h-6 items-center gap-2 px-1 text-caption text-text-tertiary before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border",
  handle: "relative flex h-8 min-h-0 w-7 items-center justify-center p-0 focus-ring before:absolute before:-inset-y-1.5 before:-inset-x-2",
  control: "min-h-0 text-text-secondary max-md:size-11 pointer-coarse:size-11",
  arrows: true,
} as const;

export function NavOrderEditor({ place }: { place: keyof typeof WORDS }) {
  const { value, saving, problem } = useNavigation();
  const unified = useUnifiedWorkflow();
  const hidden = useLabs().hiddenViews;
  const words = WORDS[place];
  const rows = navRows(value, (view) => !hidden.has(view) && tasksLensOf(view, unified) === null);
  const tabs = phoneTabs(hidden, unified);
  const name = (row: string) => viewLabelFor(row as ViewName, unified);

  // The last moves are saved as the editor closes, and as the page is left.
  useEffect(() => {
    const leave = navigationStore.attend();
    const save = () => void navigationStore.flush();
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", save);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", save);
      leave();
    };
  }, []);

  return (
    <div data-nav-order-editor={place}>
      <ReorderList
        items={rows}
        getId={(row) => row}
        getLabel={name}
        isFixed={(row) => row === NAV_DIVIDER}
        onMove={(from, to) => navigationStore.change(moveInNav(value, rows, rows[from]!, rows[to]!))}
        announce={(row) => `${name(row)}, ${navPlace(rows, row)}`}
        look={LOOK}
        renderItem={(row) => {
          if (row === NAV_DIVIDER) return <span>{words.divider}</span>;
          const Icon = viewIcon(row as ViewName, unified);
          return (
            <>
              <Icon aria-hidden className={cn("shrink-0 text-text-tertiary", place === "sheet" ? "size-5" : "size-4")} />
              <span className={cn("min-w-0 flex-1 truncate", place === "sheet" ? "text-[15px]" : "text-body")}>{name(row)}</span>
              {tabs.includes(row as ViewName) ? (
                <span data-nav-order-tab className="shrink-0 rounded-full border px-1.5 text-caption leading-[1.125rem] text-text-secondary">
                  {words.pill}
                </span>
              ) : null}
            </>
          );
        }}
      />
      <p className={cn("text-text-tertiary", place === "sheet" ? "px-2 pt-1 text-[13px]" : "pt-1.5 text-label")}>
        {problem === null ? null : (
          <span role="alert" className="text-[var(--plain-risk-fg)]">
            Not saved. {problem}{" "}
          </span>
        )}
        {/* Not spoken while it is on its way: the move itself was, and the outcome is next. */}
        {saving ? <span aria-hidden>Saving…</span> : null}
        <span role="status">{saving || problem !== null ? "" : isDefaultNavOrder(value) ? words.byDefault : words.changed}</span>
        {unified ? " Graph is a lens of Tasks while the unified workflow is on." : null}
      </p>
    </div>
  );
}
