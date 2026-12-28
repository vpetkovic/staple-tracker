/**
 * A ROW OF THE FULL RAIL THAT HOLDS A LIST, opened on demand: the row, a chevron at its right end,
 * and under it at most five lines (`RAIL_LIST_LIMIT`), the rest in a menu beside the rail, so the
 * rail never grows with what it lists. The caller draws the row, a line and a menu item; this file
 * holds what every list has in common.
 *
 *   the chevron   the tab stop after its row, always drawn. Right on the row opens, Left closes;
 *                 pressing the row itself still goes to its page.
 *   "n more"      opens the rest as a menu. It closes for good once nothing is left behind it.
 *   the order     holds while the pointer is in the list, the keyboard's focus is, or its menu is open
 *                 (`heldOrder`). The focus a click leaves behind holds nothing: that hand is gone.
 *   the focus     is never lost to a change in the data: it goes to what took the place of the
 *                 line it was on, or to the row when the list is gone.
 *   the place     a current line fills only while it is in view, and the row steps back then
 *                 (`childCurrent`). Folded away or behind "more", the row keeps the fill, and
 *                 "n more" and the menu's item say so.
 */
import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useBackToClose } from "@/lib/back-to-close";
import { cn } from "@/lib/utils";
import { FORCED_CURRENT_CLASS } from "./nav-shared";
import { heldOrder, railListLines } from "./rail-lists";

/** A line under a full-rail row: a live run, a feature or a project. 28px, 6px corners. */
export const SUBROW_CLASS = cn(
  "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left font-normal focus-ring-inset pointer-coarse:h-11",
  "text-sidebar-foreground/85 transition-colors duration-(--motion-duration-fast) hover:bg-surface-hover hover:text-foreground",
  "aria-[current]:bg-surface-selected aria-[current]:text-foreground",
  "[&_svg]:text-text-tertiary hover:[&_svg]:text-foreground aria-[current]:[&_svg]:text-foreground",
  FORCED_CURRENT_CLASS,
);

/** The list a row's lines hang in: a hairline spine dropping from the row icon's centre. */
export const SPINE_CLASS = "mt-px ml-4 flex flex-col gap-px border-l border-sidebar-border pl-1.5";

/** The 14px slot that leads a line, so a dot and a folder sit on one line. `mark`: what it holds is a mark (a run's state). */
export function LeadSlot({ children, mark = false }: { children?: ReactNode; mark?: boolean }) {
  return (
    <span data-nav-mark={mark || undefined} className="flex size-3.5 shrink-0 items-center justify-center">
      {children}
    </span>
  );
}

/** The chevron: 24px in the row's top right corner, 44px under a finger. */
const TOGGLE_CLASS = cn(
  "absolute top-0.5 right-1 flex size-6 items-center justify-center rounded-md text-text-tertiary focus-ring-inset",
  "transition-colors hover:bg-surface-active hover:text-foreground pointer-coarse:top-0 pointer-coarse:right-0 pointer-coarse:size-11",
);

/** A menu's row: 36px, 44px under a finger. What leads it (a dot's slot, an icon) is 16px wide on every one. */
const MENU_ROW_CLASS = "h-9 w-full gap-2.5 text-left text-body [&>:first-child]:size-4 aria-[current]:bg-surface-selected pointer-coarse:h-11";

/** What the caller's row is given: whether the list is under it, whether a line in view is the place, and the keys. */
export interface RailRowState {
  open: boolean;
  childCurrent: boolean;
  /** Room for the chevron and the actions at the row's right end. */
  className: string | undefined;
  onKeyDown: ((event: KeyboardEvent<HTMLElement>) => void) | undefined;
}

export interface RailListRowProps<T> {
  /** The row's `NavItem.id`. */
  id: string;
  /** What the list holds: "Live runs". */
  name: string;
  /** None: the row alone, with no chevron. */
  items: readonly T[];
  /** How many more there are than `items` holds: counted, and found on the page the menu ends in. */
  beyond?: number;
  keyOf: (item: T) => string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isCurrent: (item: T) => boolean;
  /** Said of "n more" while the place is behind it: "with the run that is open". */
  currentWords: string;
  row: (state: RailRowState) => ReactNode;
  /** A row's own buttons, left of the chevron and before it in the tab order (`ROW_ACTION_CLASS`). */
  actions?: ReactNode;
  line: (item: T, current: boolean) => ReactNode;
  /** One element, a link or a button: the menu's item is that element. */
  menuItem: (item: T, current: boolean) => ReactElement;
  /** The menu's last item, to the page that has them all. */
  menuEnd: () => ReactElement;
}

/** The parts of a list the focus can be in, as `data-rail-part` on the element. The row and the chevron are not in it. */
type Part = "line" | "more" | "menu" | "item";

export function RailListRow<T>({ id, name, items, beyond = 0, keyOf, open, onOpenChange, isCurrent, currentWords, row, actions, line, menuItem, menuEnd }: RailListRowProps<T>) {
  const root = useRef<HTMLLIElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  const [pointerIn, setPointerIn] = useState(false);
  /** The keyboard is in the list: a focus the browser would not ring is a click's. */
  const [focusIn, setFocusIn] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const listed = open && items.length > 0;
  const order = useRef<readonly string[]>([]);
  const held = listed && (pointerIn || focusIn || menuOpen);
  const ordered = held ? heldOrder(items, order.current, keyOf) : items;
  order.current = ordered.map(keyOf);
  const { shown, more } = railListLines(ordered);
  const behindMore = more.length + beyond;
  // Closed for good: more items later do not bring back a menu nobody asked for.
  if (menuOpen && !(listed && more.length > 0)) setMenuOpen(false);
  useBackToClose(menuOpen, () => setMenuOpen(false));

  /** Where the focus is in this row and its list: null outside it, `part` null on the row and the chevron. */
  const focused = useRef<{ part: Part | null; key: string | null } | null>(null);
  const onFocus = (event: FocusEvent) => {
    const at = (event.target as Element).closest<HTMLElement>("[data-rail-part]");
    focused.current = { part: (at?.dataset.railPart as Part | undefined) ?? null, key: at?.dataset.railKey ?? null };
    setFocusIn(at !== null && event.target.matches(":focus-visible"));
  };
  const onBlur = (event: FocusEvent) => {
    const to = event.relatedTarget;
    // Another window took the focus: it comes back to the same line.
    if (to === null && document.activeElement === event.target) return;
    if (to !== null && (root.current?.contains(to) || menuBox.current?.contains(to))) return;
    focused.current = null;
    setFocusIn(false);
  };

  const drawn = useRef<{ shown: readonly string[]; more: readonly string[] }>({ shown: [], more: [] });
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = { shown: shown.map(keyOf), more: more.map(keyOf) };
    // A line can leave from under the pointer without the pointer leaving the list.
    if (pointerIn && !list.current?.matches(":hover")) setPointerIn(false);

    // What had the focus was taken off the page by this change.
    const at = focused.current;
    if (at === null || document.activeElement !== document.body) return;
    const parts = (part: Part) => [...((part === "item" ? menuBox : root).current?.querySelectorAll<HTMLElement>(`[data-rail-part="${part}"]`) ?? [])];
    // The one that took its place, else the one before it.
    const instead = (part: "line" | "item", keys: readonly string[]) => {
      const now = parts(part);
      return now[Math.min(keys.indexOf(at.key ?? ""), now.length - 1)];
    };
    let to: HTMLElement | undefined;
    if (at.part === "line" && !drawn.current.more.includes(at.key ?? "")) to = instead("line", before.shown);
    else if (at.part === "item" && menuOpen) to = instead("item", before.more);
    else if (at.part !== null) to = parts("more")[0] ?? parts("line").at(-1);
    const control = to?.matches("a, button") ? to : to?.querySelector<HTMLElement>("a, button");
    (control ?? root.current?.querySelector<HTMLElement>("[data-nav-item]"))?.focus();
  });

  const current = shown.some(isCurrent);
  const behind = more.some(isCurrent);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const wanted = event.key === "ArrowRight" ? true : event.key === "ArrowLeft" ? false : null;
    if (wanted === null || wanted === open || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    onOpenChange(wanted);
  };
  const has = items.length > 0;
  const verb = `${open ? "Hide" : "Show"} ${name.toLowerCase()}`;
  return (
    <li ref={root} onFocus={onFocus} onBlur={onBlur}>
      <div className="group/row relative">
        {row({ open: listed, childCurrent: listed && current, className: has ? cn("pr-8", actions ? "pointer-coarse:pr-22" : "pointer-coarse:pr-12") : actions ? "pr-8 pointer-coarse:pr-12" : undefined, onKeyDown: has ? onKeyDown : undefined })}
        {actions}
        {has ? (
          <button
            type="button"
            aria-label={`${name}, ${items.length + beyond}`}
            aria-expanded={open}
            aria-controls={`${id}-list`}
            title={verb}
            data-nav-list-toggle={id}
            onClick={() => onOpenChange(!open)}
            className={TOGGLE_CLASS}
          >
            <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-(--motion-duration-fast) motion-reduce:transition-none", open && "rotate-90")} />
          </button>
        ) : null}
      </div>
      {listed ? (
        <ul
          ref={list}
          role="list"
          id={`${id}-list`}
          data-nav-list={id}
          aria-label={name}
          // The menu is this list's child in React, not on the page: its own pointer is not in here.
          onPointerEnter={(event) => event.currentTarget.contains(event.target as Node) && setPointerIn(true)}
          onPointerLeave={() => setPointerIn(false)}
          className={SPINE_CLASS}
        >
          {shown.map((item) => (
            <li key={keyOf(item)} data-rail-part="line" data-rail-key={keyOf(item)}>
              {line(item, isCurrent(item))}
            </li>
          ))}
          {more.length > 0 ? (
            <li key="more">
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    data-nav-list-more={id}
                    data-rail-part="more"
                    aria-label={behind ? `${behindMore} more, ${currentWords}` : undefined}
                    className={cn(SUBROW_CLASS, "text-label data-[state=open]:bg-surface-hover", behind && "font-medium text-foreground")}
                  >
                    <LeadSlot />
                    <span className="min-w-0 flex-1 truncate">{behindMore} more</span>
                    <ChevronRight aria-hidden className="size-3.5 shrink-0" />
                  </button>
                </DropdownMenuTrigger>
                {/* 4px from the rail: its padding is the 12px before that. */}
                <DropdownMenuContent
                  ref={menuBox}
                  side="right"
                  align="start"
                  sideOffset={16}
                  collisionPadding={8}
                  data-nav-list-menu={id}
                  data-rail-part="menu"
                  className="flex w-80 flex-col"
                >
                  <DropdownMenuLabel className="shrink-0 text-label font-normal tracking-normal normal-case">
                    {behindMore} more {name.toLowerCase()}
                  </DropdownMenuLabel>
                  {/* Eight rows, then it scrolls in itself: the last item stays in view. */}
                  <DropdownMenuGroup className="max-h-72 min-h-0 overflow-y-auto overscroll-contain pointer-coarse:max-h-88">
                    {more.map((item) => (
                      <DropdownMenuItem
                        key={keyOf(item)}
                        asChild
                        data-rail-part="item"
                        data-rail-key={keyOf(item)}
                        // A link that navigates in the page prevents the click's default, which is also what closes a menu.
                        onClick={() => setMenuOpen(false)}
                        className={MENU_ROW_CLASS}
                      >
                        {menuItem(item, isCurrent(item))}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator className="shrink-0" />
                  <DropdownMenuItem asChild data-rail-part="menu" onClick={() => setMenuOpen(false)} className={cn(MENU_ROW_CLASS, "shrink-0")}>
                    {menuEnd()}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}
