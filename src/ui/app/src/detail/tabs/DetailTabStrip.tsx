import { ChevronDown } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useTabOverflow } from "./use-tab-overflow";
import "./tabs.css";

type StripItem = { id: string; label: string; count?: number | null };

/**
 * The strip for a drawer's tabs, a record page's tabs and the Plan and Analytics lenses.
 *
 * `compact` is the lens switch beside a page name and is unchanged by the drawer redesign.
 * Every other strip is the underlined line at every width (STA-810 §3, decision 7): the tabs
 * that fit on one line, and a More menu holding the rest. The active tab is always on the line.
 */
export function DetailTabStrip({ sheet, compact = false, label, items, active, marker }: {
  sheet: boolean;
  /** The segmented control at 36px (the Plan lenses beside a page name), not a drawer's 40px. */
  compact?: boolean;
  label: string;
  items: readonly StripItem[];
  active?: string;
  marker?: "data-plan-lens";
}) {
  if (compact) return <LensStrip sheet={sheet} label={label} items={items} active={active} marker={marker} />;
  return <UnderlinedStrip label={label} items={items} active={active} />;
}

const countLabel = (item: StripItem) => (item.count ? `${item.label}, ${item.count}` : undefined);

/**
 * One tab's box, shared by the trigger and its invisible twin in the measuring row, so the
 * widths `useTabOverflow` reads are the widths drawn.
 */
const TAB_BOX = "detail-tab focus-ring-inset";

/**
 * The underlined strip. Every tab stays a real trigger in the tablist so each panel keeps its
 * label; a tab moved into More is `hidden` there, so arrow keys rove over the tabs on the line
 * only. More is a menu button after the tablist: Right from the last tab reaches it, Left from
 * it goes back. Choosing from More activates the tab's own trigger, so whoever owns the Tabs
 * (the drawer, a record page) handles the switch exactly as a click on the line.
 */
function UnderlinedStrip({ label, items, active }: { label: string; items: readonly StripItem[]; active?: string }) {
  const { containerRef, measureRef, visibleIds, overflowIds } = useTabOverflow(items, active);
  const listRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const focusAfterSelect = useRef<string | null>(null);
  const overflow = items.filter((item) => overflowIds.includes(item.id));
  const lastVisible = visibleIds[visibleIds.length - 1];

  const triggerOf = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-tab-trigger="${CSS.escape(id)}"]`) ?? null;

  const choose = (id: string) => {
    // Radix activates a trigger on a primary-button mousedown; the hidden trigger is the tab's own.
    triggerOf(id)?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    focusAfterSelect.current = id;
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" || !overflow.length || !moreRef.current) return;
    const target = event.target as HTMLElement;
    if (target.getAttribute("data-tab-trigger") !== lastVisible) return;
    event.preventDefault();
    event.stopPropagation();
    moreRef.current.focus();
  };

  return (
    <div ref={containerRef} className="detail-tabstrip staple-detail-tabs" data-overflow={overflow.length ? "" : undefined}>
      <TabsList ref={listRef} aria-label={label} variant="line" className="detail-tablist" onKeyDownCapture={onListKeyDown}>
        {items.map((item) => (
          <TabsTrigger
            key={item.id}
            value={item.id}
            data-tab-trigger={item.id}
            hidden={overflowIds.includes(item.id) || undefined}
            className={TAB_BOX}
            aria-label={countLabel(item)}
          >
            {item.label}
            {item.count ? <span className="detail-tab-count">{item.count}</span> : null}
          </TabsTrigger>
        ))}
      </TabsList>

      {overflow.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              ref={moreRef}
              type="button"
              data-tab-more=""
              aria-label={`More tabs, ${overflow.length}`}
              className={cn(TAB_BOX, "detail-tab-more")}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" || !lastVisible) return;
                event.preventDefault();
                triggerOf(lastVisible)?.focus();
              }}
            >
              More
              <span className="detail-tab-count">{overflow.length}</span>
              <ChevronDown aria-hidden className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="min-w-[12.5rem] p-1"
            onCloseAutoFocus={(event) => {
              // A chosen tab takes the focus, once it is back on the line; a dismissed menu gives it back to More.
              const id = focusAfterSelect.current;
              if (!id) return;
              event.preventDefault();
              focusAfterSelect.current = null;
              requestAnimationFrame(() => triggerOf(id)?.focus());
            }}
          >
            {overflow.map((item) => (
              <DropdownMenuItem key={item.id} data-tab-more-item={item.id} className="h-9 min-h-0 px-2.5 text-body pointer-coarse:min-h-9" onSelect={() => choose(item.id)}>
                {item.label}
                {item.count ? <span className="ml-auto pl-3 text-label text-text-tertiary tabular-nums">{item.count}</span> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      {/* What the line would need: every tab unshrunk, then More, in the same boxes. */}
      <div ref={measureRef} aria-hidden inert className="detail-tabstrip-measure">
        {items.map((item) => (
          <span key={item.id} className={TAB_BOX}>
            {item.label}
            {item.count ? <span className="detail-tab-count">{item.count}</span> : null}
          </span>
        ))}
        <span className={cn(TAB_BOX, "detail-tab-more")}>
          More
          <span className="detail-tab-count">{Math.max(1, items.length)}</span>
          <ChevronDown aria-hidden className="size-3.5" />
        </span>
      </div>
    </div>
  );
}

/** The lens switch: a segmented control on a phone or in a narrow pane, a line beside a page name. Unchanged. */
function LensStrip({ sheet, label, items, active, marker }: {
  sheet: boolean;
  label: string;
  items: readonly StripItem[];
  active?: string;
  marker?: "data-plan-lens";
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const measure = () => {
      const next = { start: strip.scrollLeft > 1, end: strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1 };
      setEdges(current => current.start === next.start && current.end === next.end ? current : next);
    };
    measure();
    strip.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(strip);
    return () => { strip.removeEventListener("scroll", measure); observer?.disconnect(); };
  }, [items.length]);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    const trigger = strip?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
    if (!strip || !trigger || strip.scrollWidth <= strip.clientWidth) return;
    // Measured against the strip itself: `offsetLeft` is relative to the nearest positioned ancestor,
    // which beside a page name is the header row, and would scroll the active tab out of view.
    const offset = trigger.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
    strip.scrollTo({ left: Math.max(0, offset - (strip.clientWidth - trigger.offsetWidth) / 2), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [active]);
  return <div className="staple-detail-tabfade min-w-0" data-fade-start={edges.start ? "" : undefined} data-fade-end={edges.end ? "" : undefined}>
    <TabsList ref={stripRef} aria-label={label} variant={sheet ? "default" : "line"} data-size={sheet ? "compact" : undefined} className={cn("staple-detail-tabstrip w-full justify-start", sheet && "staple-detail-segments")}>
      {items.map(item => <TabsTrigger key={item.id} value={item.id} className="focus-ring-inset flex-none" aria-label={countLabel(item)} {...(marker ? { [marker]: item.id } : {})}>{item.label}{item.count ? <span className="ml-1.5 tabular-nums text-text-tertiary">{item.count}</span> : null}</TabsTrigger>)}
    </TabsList>
  </div>;
}
