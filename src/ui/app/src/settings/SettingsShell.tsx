/**
 * THE SETTINGS SHEET — R6b (STA-177), made global. Presentation only.
 *
 * Left, the sections; right, the one that is selected. This file knows nothing about what a
 * section CONTAINS — it takes a render function — and nothing about the URL, the fetch or
 * the dialog it sits in, which is what lets a test render it to a string with an invented
 * section and assert the nav grew.
 *
 * ── THE NAV IS THE PLACEMENT TABLE ────────────────────────────────────────────────────
 *
 * Groups and their sections come from `settingsNav` (settings-shell.ts), in its order: the
 * shell never decides where a section sits or what it is called. Every group has a plain
 * heading that labels it. A group marked `picker` carries the workspace picker on a row of
 * its own under that heading, because that is the group the picker scopes: beside the
 * heading it read as a field's label and the group as uncategorized. A per-workspace section
 * sitting in any OTHER group wears the workspace's name on its row, so a mixed group still
 * says which rows follow the picker.
 *
 * ── ONE LAYOUT, TWO ARRANGEMENTS ──────────────────────────────────────────────────────
 *
 * Wide: both panes, the way a desktop app's preferences window is laid out. LEFT, a sidebar on
 * the desk tint: the sheet's name, then the groups, each row an icon and a name, the selected
 * one filled. RIGHT, the section on the raised surface: ONE header row (its name and a chip
 * saying what it applies to), one sentence, then the page. Full screen and Close sit at the
 * pane's top right. Narrow (`stacked`, a phone): the list of sections, then the section, and
 * the header carries the section's own name beside Back. Controls keep their desk size on a
 * phone and grow their tap through an invisible area. Both panes scroll inside a fixed frame.
 *
 * The content pane publishes its padding as `--settings-pad-x` / `--settings-pad-b`, which is
 * what lets a page pin its Save bar flush to the pane's bottom edge (page/blocks.tsx).
 *
 * ── THE TITLE IS A SLOT, THE TEXT IS NOT ──────────────────────────────────────────────
 *
 * Inside the dialog the heading has to be Radix's `DialogTitle` (that is what labels the
 * dialog for assistive tech), and `DialogTitle` cannot render outside a dialog. So the
 * ELEMENT is a prop and the TEXT is the constant `SETTINGS_TITLE` — "Settings", which never
 * claims a workspace.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ElementType, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, Cloud, Folder, Maximize2, Minimize2, Monitor, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SettingCategoryView } from "@/lib/settings";
import { cn } from "@/lib/utils";
import {
  appliesToText,
  recallScroll,
  rememberScroll,
  isLabsCategory,
  scopeSummaryText,
  showsScopeChip,
  settingsName,
  settingsDescription,
  settingsNav,
  SETTINGS_PLACEMENT,
  type ScopeSummary,
  type ScrollMemory,
  type ShellLayout,
  type ShellMode,
  type ShellPane,
} from "./settings-shell";
import { settingsIcon } from "./settings-icons";
import { PageFooterSlot } from "./page/blocks";
import { isMembersCategory } from "./members-settings";
import { usePendingJoinRequests } from "@/lib/pending-requests";
import { MARK_CLASS } from "@/components/nav/nav-shared";
import { labsMark } from "./labs/labs-model";

/** Exactly this, everywhere: the sheet is the computer's, never one workspace's. The dialog's accessible name. */
export const SETTINGS_TITLE = "Settings";

export interface SettingsShellProps {
  categories: readonly SettingCategoryView[];
  /** The selected category id, or null while the registry is empty. */
  active: string | null;
  layout: ShellLayout;
  /** Which pane a stacked shell shows. */
  pane: ShellPane;
  mode: ShellMode;
  scope: ScopeSummary;
  onSelect: (category: string) => void;
  /** Stacked only: content pane back to the nav. */
  onBack: () => void;
  onToggleMode: () => void;
  onClose: () => void;
  /** What the selected category shows. The shell never decides this. */
  renderCategory: (category: SettingCategoryView) => ReactNode;
  /** Shown in the content pane when there is no category yet (loading) or nothing selected. */
  fallback?: ReactNode;
  /** Shown above a per-workspace section's content: which workspace it edits, changeable in place. */
  workspacePicker?: ReactNode;
  /** How many experiments are on, for the Labs row's mark ("3 on"). Zero or absent draws nothing. */
  labsOn?: number;
  /** `DialogTitle` inside the dialog; a plain heading anywhere else. */
  TitleTag?: ElementType;
  DescriptionTag?: ElementType;
}

export function SettingsShell({
  categories,
  active,
  layout,
  pane,
  mode,
  scope,
  onSelect,
  onBack,
  onToggleMode,
  onClose,
  renderCategory,
  fallback,
  workspacePicker,
  labsOn = 0,
  TitleTag = "h2",
  DescriptionTag = "p",
}: SettingsShellProps) {
  const stacked = layout === "stacked";
  const showNav = !stacked || pane === "nav";
  const showContent = !stacked || pane === "content";
  const current = categories.find((c) => c.id === active) ?? null;

  /**
   * SCROLL AND FOCUS SURVIVE A CATEGORY CHANGE.
   *
   * The content pane is one element that changes what it holds. Its offset is recorded
   * for the current category on every scroll — not read back on the way out, because a
   * pane that has just been `hidden` (the stacked layout's Back) reads 0 — and restored
   * whenever the pane shows a category (`useLayoutEffect`, before paint, so there is no
   * flash at the top). Focus is not touched by a selection at all: the nav button you
   * pressed keeps it, and the arrow keys keep working from where you are. The two places
   * focus IS moved are the two stacked transitions, where the pane you were in has just
   * disappeared.
   */
  const contentRef = useRef<HTMLDivElement>(null);
  /** Where a page pins its Save bar: under the scroll area, at the pane's bottom edge (page/blocks.tsx). */
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  const memory = useRef<ScrollMemory>(new Map());

  useLayoutEffect(() => {
    const pane = contentRef.current;
    if (pane && showContent) pane.scrollTop = recallScroll(memory.current, active);
  }, [active, showContent]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const focusActiveNav = () => {
    const row = navRef.current?.querySelector<HTMLButtonElement>(`[data-settings-category="${active ?? ""}"]`);
    row?.focus({ preventScroll: true });
    // The list scrolls in a short window: a row low in it is brought into view, and nothing else moves.
    row?.scrollIntoView({ block: "nearest" });
  };
  /**
   * On a phone the list opens with nothing focused — a focus ring on the first row of a
   * sheet you just tapped open reads as a selection nobody made. Focus follows the two
   * transitions instead: into the section's heading on the way in, back to the row you
   * came from on the way out.
   */
  const previousPane = useRef(pane);
  useEffect(() => {
    const was = previousPane.current;
    previousPane.current = pane;
    if (!stacked) return;
    if (pane === "content") headingRef.current?.focus({ preventScroll: true });
    else if (was === "content") focusActiveNav();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stacked, pane, active]);

  /**
   * A deep link opens the dialog BEFORE the registry has answered, so there is no nav
   * button for the dialog's own auto-focus to land on and Radix falls back to the first
   * header control. When the categories arrive, put focus where it would have started.
   */
  const populated = useRef(categories.length > 0);
  useEffect(() => {
    if (populated.current || categories.length === 0) return;
    populated.current = true;
    if (!stacked) focusActiveNav();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories.length, stacked]);

  // Save the offset of whatever is showing on the way out of the pane, too.
  const onContentScroll = () => {
    if (contentRef.current) rememberScroll(memory.current, active, contentRef.current.scrollTop);
  };

  const closeButton = (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Close settings"
      title="Close (Esc)"
      onClick={onClose}
      className={cn(
        "rounded-lg text-text-tertiary hover:text-foreground",
        stacked && "relative -mr-1 size-8 min-h-0 before:absolute before:-inset-1.5",
      )}
    >
      <XIcon className="size-4" />
    </Button>
  );

  const nav = (
    <nav
      ref={navRef}
      aria-label="Settings categories"
      hidden={!showNav}
      className={cn(
        "staple-momentum min-h-0 overflow-y-auto",
        stacked ? "w-full flex-1 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]" : "flex shrink-0 w-60 flex-col border-r bg-surface-canvas pb-3",
      )}
    >
      {stacked ? null : (
        // The sheet's name heads the sidebar on a desk, the way a preferences window's does.
        <div className="px-4 pt-4 pb-1">
          <TitleTag className="text-heading leading-tight font-semibold">{SETTINGS_TITLE}</TitleTag>
          <DescriptionTag data-settings-scope className="sr-only">
            {scopeSummaryText(scope)}
          </DescriptionTag>
        </div>
      )}
      {settingsNav(categories).map(({ group, categories: rows }) => (
        <div key={group.id} data-settings-group={group.id} role="group" aria-labelledby={`settings-group-${group.id}`} className="px-2 pt-3">
          <div className="flex h-7 items-center justify-between gap-2 pr-1 pl-2">
            <span id={`settings-group-${group.id}`} className="shrink-0 text-label font-medium text-text-tertiary">
              {group.heading}
            </span>
            {/* One workspace, nothing to pick: its name, quietly. */}
            {group.picker && !workspacePicker && scope.workspace ? (
              <span className="truncate text-label text-text-secondary">{scope.workspace}</span>
            ) : null}
          </div>
          {group.picker && workspacePicker ? (
            <div data-settings-workspace-picker className="mb-1.5">
              {workspacePicker}
            </div>
          ) : null}
          <ul className="m-0 mt-0.5 flex list-none flex-col gap-px p-0">
            {rows.map((category) => {
              const selected = category.id === active;
              const Icon = settingsIcon(category.id);
              // A per-workspace section outside the picker's group says whose it is.
              const tagged = !group.picker && category.scope === "workspace" && scope.workspace;
              return (
                <li key={category.id}>
                  <button
                    type="button"
                    data-settings-category={category.id}
                    aria-current={selected ? "page" : undefined}
                    onClick={() => onSelect(category.id)}
                    className={cn(
                      "flex min-h-0 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sidebar-foreground/85 transition-colors focus-ring-inset",
                      "hover:bg-surface-hover hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-text-tertiary",
                      stacked
                        ? "h-9 text-[14px] active:bg-surface-hover"
                        : "h-8 text-body aria-[current]:bg-surface-selected aria-[current]:font-medium aria-[current]:text-foreground aria-[current]:[&_svg]:text-foreground",
                    )}
                  >
                    <Icon aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{settingsName(category)}</span>
                    {tagged ? (
                      <span data-settings-row-workspace className="max-w-[5.5rem] truncate text-label text-text-tertiary">
                        {scope.workspace}
                      </span>
                    ) : null}
                    {isMembersCategory(category.id) ? <MembersCount /> : null}
                    {isLabsCategory(category.id) ? <LabsMark count={labsOn} /> : null}
                    {stacked ? <ChevronRight aria-hidden /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  /** What the section applies to, in a chip beside its name: the workspace, or this computer. */
  const chipWords = current ? SETTINGS_PLACEMENT[current.id]?.chip : undefined;
  const scopeChip = current && showsScopeChip(current.id) ? (
    <span
      title={chipWords ? undefined : appliesToText(current.scope, scope.workspace)}
      className="inline-flex h-5 max-w-full items-center gap-1 rounded-full border bg-surface-sunken px-2 text-label text-text-secondary"
    >
      {chipWords ? (
        <Cloud aria-hidden className="size-3 shrink-0 text-text-tertiary" />
      ) : current.scope === "global" ? (
        <Monitor aria-hidden className="size-3 shrink-0 text-text-tertiary" />
      ) : (
        <Folder aria-hidden className="size-3 shrink-0 text-text-tertiary" />
      )}
      <span data-settings-category-scope className="truncate">
        {chipWords ? chipWords : current.scope === "global" ? "This computer" : scope.workspace || "No workspace chosen"}
      </span>
    </span>
  ) : null;

  const section = current ? (
    <section
      aria-labelledby={`settings-category-${current.id}`}
      className={cn("pb-[var(--settings-pad-b)]", !stacked && "mx-auto max-w-[72rem]")}
    >
      <div className={stacked ? "mb-3" : "mb-5"}>
        <div className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-1", !stacked && "min-h-8 pr-20")}>
          <h3
            id={`settings-category-${current.id}`}
            ref={headingRef}
            tabIndex={-1}
            // On a phone the header bar already shows the name; this one is for assistive tech and focus.
            className={cn("font-semibold outline-none", stacked ? "sr-only" : "text-heading")}
          >
            {settingsName(current)}
          </h3>
          {stacked && current.scope === "workspace" && workspacePicker ? (
            // Wide enough for "Choose workspace…" beside its folder and chevron.
            <span data-settings-workspace-picker className="w-56 max-w-full">
              {workspacePicker}
            </span>
          ) : (
            scopeChip
          )}
        </div>
        <p className="mt-1 max-w-readable text-body text-muted-foreground">{settingsDescription(current)}</p>
      </div>
      <PageFooterSlot.Provider value={footerSlot}>{renderCategory(current)}</PageFooterSlot.Provider>
    </section>
  ) : (
    fallback
  );

  if (!stacked) {
    return (
      <div data-settings-shell data-layout={layout} data-pane={pane} data-mode={mode} className="flex h-full min-h-0">
        {nav}
        <div className="relative flex min-w-0 flex-1 flex-col bg-surface-raised [--settings-pad-b:2rem] [--settings-pad-x:2rem]">
          <div className="absolute top-3 right-3 z-10 flex items-center gap-1" data-settings-actions>
            <Button
              variant="ghost"
              size="icon"
              aria-label={mode === "full" ? "Exit full screen" : "Enter full screen"}
              title={mode === "full" ? "Exit full screen" : "Full screen"}
              aria-pressed={mode === "full"}
              onClick={onToggleMode}
              className="rounded-lg text-text-tertiary hover:text-foreground"
            >
              {mode === "full" ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </Button>
            {closeButton}
          </div>
          <div
            ref={contentRef}
            onScroll={onContentScroll}
            data-settings-content
            // No bottom padding of its own: the section carries it, so a pinned footer reaches the edge.
            className="staple-momentum min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-auto px-[var(--settings-pad-x)] pt-5"
          >
            {section}
          </div>
          <div ref={setFooterSlot} data-settings-pinned-slot className="shrink-0" />
        </div>
      </div>
    );
  }

  return (
    <div
      data-settings-shell
      data-layout={layout}
      data-pane={pane}
      data-mode={mode}
      className="flex h-full min-h-0 flex-col"
    >
      <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        {pane === "content" ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Back to categories"
            title="Back to all settings"
            onClick={onBack}
            className="relative -ml-1 size-8 min-h-0 before:absolute before:-inset-1.5"
          >
            <ArrowLeft className="size-4" />
          </Button>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center">
          {/* The dialog is always named Settings; inside a section the bar shows the section's name. */}
          <TitleTag className={cn("text-heading leading-tight font-semibold", pane === "content" && current && "sr-only")}>
            {SETTINGS_TITLE}
          </TitleTag>
          {pane === "content" && current ? (
            <span aria-hidden data-settings-header-name className="truncate text-heading leading-tight font-semibold">
              {settingsName(current)}
            </span>
          ) : null}
          <DescriptionTag data-settings-scope className="sr-only">
            {scopeSummaryText(scope)}
          </DescriptionTag>
        </div>
        {closeButton}
      </header>

      <div className="flex min-h-0 flex-1 flex-col [--settings-pad-b:max(1rem,env(safe-area-inset-bottom))] [--settings-pad-x:1rem]">
        {nav}
        <div
          ref={contentRef}
          onScroll={onContentScroll}
          hidden={!showContent}
          data-settings-content
          // `overflow-x-auto` is deliberate: a row wider than a phone scrolls sideways inside
          // this pane rather than being cut off, so every control on it stays reachable.
          className="staple-momentum min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-auto px-[var(--settings-pad-x)] pt-3"
        >
          {section}
        </div>
        <div ref={setFooterSlot} hidden={!showContent} data-settings-pinned-slot className="shrink-0" />
      </div>
    </div>
  );
}

/** "3 on" beside Labs: tertiary text, not a dot, because nothing is waiting on anybody. */
function LabsMark({ count }: { count: number }) {
  const mark = labsMark(count);
  if (!mark) return null;
  return (
    <span data-labs-mark={count} title={mark.title} className={cn(MARK_CLASS, "ml-0")}>
      <span aria-hidden>{mark.text}</span>
      <span className="sr-only">, {mark.title}</span>
    </span>
  );
}

/** join requests waiting, beside Members in the nav. The page heard it; reading it asks nobody. */
function MembersCount() {
  const pending = usePendingJoinRequests();
  if (pending === 0) return null;
  return (
    <span
      data-members-badge={pending}
      aria-label={`${pending} waiting`}
      className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground"
    >
      {pending}
    </span>
  );
}
