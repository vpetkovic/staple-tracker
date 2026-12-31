/**
 * The cmd-K surface — owned by U7 (STA-19).
 *
 * Everything that could be subtly wrong (ranking, contextual ordering, recency, which
 * commands exist at all) lives in commands.ts as pure functions over plain data. What is
 * left here is a fetch, a render, and a switch statement, which is the point.
 *
 * The palette does NOT close after a write. A status change can be refused by a guard —
 * staple has no transition table — and closing on the refusal would throw the reason
 * away. It stays open, shows what the store said, and the fix is one more keystroke.
 *
 * ── R5 (STA-105): THE RESULTS ARE THE SAME ROW AS THE LIST ────────────────────────────
 *
 * Issue results used to be `"${identifier} ${title}"` in a truncating span with the status
 * as a right-aligned hint. That is a different language from the list two hundred pixels
 * behind it: the same task, found two ways, looked like two kinds of object. They now render
 * `TaskRowLine` in the `popup` preset, so a search result carries the same priority glyph,
 * the same status glyph and the same identifier register as the row it will take you to.
 *
 * `semantics="bare"` is the important part. cmdk's `CommandItem` is ALREADY the option: it
 * owns the role, the roving selection and the `data-selected` highlight. A row that also
 * declared `role="option"` would nest two options, and one that also took a tab stop would
 * double every arrow key. So the row renders as a line with no role, no tabindex and no
 * hover paint of its own, and the host keeps everything it already owned.
 */
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { TaskRowLine, flatRow, resolveTaskListConfig } from "@/components/task-list";
// Explicit: the palette is mounted beside the views, not inside one, and must not
// depend on whichever view happens to be on screen having pulled this in.
import "@/components/task-list/task-list.css";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SearchX } from "lucide-react";
import { PagesInPalette } from "@/views/pages/PagesInPalette";
import { EmptyState } from "@/components/plain/States";
import { personActor } from "@/detail/parts/person";
import { ApiError, action, getPlan, getSettings, planWrite, putSettings } from "@/lib/api";
import { withDimension } from "@/lib/filters";
import { whenHistoryIsFree } from "@/lib/back-to-close";
import {
  SAVED_FILTERS_KEY,
  deleteFilter,
  pageAddress,
  readPageAddress,
  renameFilter,
  saveFilter,
  savedFiltersOf,
  savedFiltersOps,
  type SavedFilter,
  type SavedFilterChange,
} from "@/lib/saved-filters";
import { selectionTarget, currentWorkspace, navigateTo, useSession, viewLabel, type Selection } from "@/lib/session";
import { labEnabled, useLabs } from "@/lib/labs";
import { publishWorkspaceSettings, settingValueIn, subscribeWorkspaceSettings, workspaceSettings } from "@/lib/settings";
import { openAllWorkspacesDoor, openCreateIssue, openLinkExternal, openProjectDialog, openRelate, openSettings, openUpdate, openWorkspaceDialog } from "@/lib/shell-events";
import { checkNow } from "@/lib/update";
import { useNavigation } from "@/lib/navigation-store";
import { openFeaturesLens } from "@/lib/features-lens";
import { openRecordPage } from "@/lib/record-page";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { pageName } from "@/lib/unified-views";
import { useWorkspaceAttention } from "@/components/nav/nav-shared";
import type { IssueStatus } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { useWrappedPromo } from "@/lib/wrapped-promo";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { namesIdeaNumber } from "@/lib/plan-types";
import {
  buildCommands,
  paletteGroups,
  issueCommand,
  orderCommands,
  pickSavedFilters,
  rankIssues,
  rememberCommand,
  type CommandAction,
  type PaletteCommand,
  type PalettePage,
  TEXT_PAGES,
  writeTarget,
} from "./commands";

/** A key, drawn as a key: the palette's footer legend. */
const KEY = "inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-surface-raised px-1 font-sans text-caption text-text-secondary";

/**
 * Recents outlive the dialog (which unmounts on close) but not the tab. Module scope is
 * exactly that lifetime, and it keeps the mount from re-rendering the whole app on every
 * command run just to store an id.
 */
let recents: string[] = [];

const PAGE_PLACEHOLDER: Record<PalettePage, string> = {
  checkout: "Who is working on it? Type a name…",
  assignee: "Show tasks assigned to… (leave empty to show everyone)",
  "save-filter": "Name this filter…",
  "rename-filter": "Which saved filter? Type to find it…",
  "rename-filter-to": "Type its new name…",
  "delete-filter": "Which saved filter? Type to find it…",
};

/** The code of a refusal this palette words itself: a saved-filter change it did not send. */
const NOT_SAVED = "not_saved";

/** A refusal this palette words itself: a saved-filter change it refused, or the store's conflict retold. */
function localRefusal(message: string, retryable = false): Refusal {
  return { message, code: NOT_SAVED, blockers: [], retryable, fromServer: false };
}

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const session = useSession();
  const hiddenViews = useLabs().hiddenViews;
  const unified = useUnifiedWorkflow();
  const wrappedYear = useWrappedPromo()?.year;
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<PalettePage | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);
  /** The saved filter the rename page renames (its current name), set by the pick page. */
  const [renaming, setRenaming] = useState<string | null>(null);

  /**
   * THE SAVED FILTERS of the workspace on screen, from the settings snapshot App keeps for it
   * (lib/settings.ts), which refetches on the fingerprint poll a write from any device moves.
   * Null on All workspaces, and while the snapshot is still another workspace's: no list is
   * shown that is not the one a write would change.
   */
  const settingsSnapshot = useSyncExternalStore(subscribeWorkspaceSettings, workspaceSettings);
  const savedWs = currentWorkspace(session)?.slug ?? null;
  /** The stored value as read: what a write `expect`s to still be there. */
  const savedRead = savedWs !== null && settingsSnapshot.workspace === savedWs ? settingValueIn(settingsSnapshot, SAVED_FILTERS_KEY)?.value : undefined;
  const savedFilters = useMemo<SavedFilter[] | null>(
    () => (savedWs === null || settingsSnapshot.workspace !== savedWs ? null : savedFiltersOf(savedRead)),
    [savedWs, settingsSnapshot, savedRead],
  );

  // Reuse the session's workspace-scoped issue list (unfiltered by assignee; filters apply client-side).
  const rows = useMemo(() => session.issues.data ?? [], [session.issues.data]);
  const selected = session.selection;
  // The selection's plan record, if it is one: fetch only while the palette is open.
  const selectedWs = selected?.workspace ?? null;
  const loadPlan = useCallback(
    () => (open && selectedWs && session.planningEnabled === true ? getPlan({ ws: selectedWs }) : Promise.resolve(null)),
    [open, selectedWs, session.planningEnabled],
  );
  const plan = useResource(loadPlan, [open, selectedWs, session.version], () => undefined);
  const planRecord = useMemo(() => {
    if (!selected || !plan.data?.enabled) return null;
    return plan.data.ideas.find((idea) => idea.id === selected.ref || idea.identifier === selected.ref || namesIdeaNumber(idea, selected.ref)) ?? null;
  }, [plan.data, selected]);
  const selectedStatus = useMemo<IssueStatus | null>(() => {
    if (!selected) return null;
    return rows.find((row) => row.issue.identifier === selected.ref)?.issue.status ?? null;
  }, [rows, selected]);

  // The listed workspaces that need attention: "Locate …" each (one read per list version).
  const workspaceAttention = useWorkspaceAttention();
  // "Go to" follows the navigation's order.
  const navigation = useNavigation().value;
  const commands = useMemo(
    () =>
      orderCommands(
        buildCommands({
          planningEnabled: session.planningEnabled,
          coordination: labEnabled(session.labs, "coordination", selected?.workspace ?? session.ws),
          // Only while it is on: off, the context is exactly what it was.
          ...(unified ? { unified, projects: session.projects.data ?? [] } : {}),
          hiddenViews,
          selection: selected,
          selectionStatus: selectedStatus,
          planRecord,
          view: session.view,
          ws: session.ws,
          assignee: session.assignee,
          workspaces: session.workspaces,
          hub: session.mode === "hub",
          /*
           * O7b (STA-141). The workspace's own status list, so "Set status → …" offers
           * what this workspace actually has and calls each one what the workspace calls
           * it. Read through the plain accessor rather than the hook: the palette is
           * rebuilt on `session.version`, which ticks on the same fingerprint poll that
           * a vocabulary change moves, so a hook here would only add a second subscriber
           * to a value this memo already re-reads.
           */
          statuses: workspaceSettings().statuses,
          // W5 (STA-117): the filter commands count what they would select, so the
          // palette says "3 issues" before you commit to a board you cannot see yet.
          // The same rows the jump list already ranks — no second fetch.
          rows,
          savedFilters,
          needsAttention: workspaceAttention.rows,
          wrappedYear,
        }),
        recents,
        selected !== null,
      ),
    [
      rows,
      selected,
      selectedStatus,
      planRecord,
      session.planningEnabled,
      unified,
      session.labs,
      session.projects.data,
      hiddenViews,
      session.view,
      session.ws,
      session.assignee,
      session.workspaces,
      session.mode,
      session.version,
      savedFilters,
      workspaceAttention.rows,
      wrappedYear,
      navigation,
    ],
  );

  // The Workspaces group has its own heading; every other command is under Actions (`paletteGroups`).
  const groups = useMemo(() => paletteGroups(commands, query), [commands, query]);
  const visibleCommands = groups.others;
  const workspaceCommands = groups.workspaces;

  /**
   * The ranked ROWS, not their labels. `issueCommand` still produces the id, the keywords and
   * the action — the ranking and the "what does enter do" question are unchanged and still
   * live in commands.ts — but the row itself is carried through so the result can be rendered
   * as a row rather than as a string describing one.
   */
  const visibleIssues = useMemo(
    () =>
      rankIssues(rows, query).map(({ row }) => ({
        row,
        command: issueCommand(row, session.mode === "hub", unified),
      })),
    [rows, query, session.mode, unified],
  );

  /**
   * The popup preset: compact rows, the workspace pill ON (results are the one surface that
   * mixes workspaces with no heading to say so), and everything §14 drops least-diagnostic-
   * first — date, then label names, then the PR number — dropped. What survives is §14's
   * never-drop set: priority, identifier, status, assignee and the working pill.
   *
   * One clock reading for the whole list, so ten results cannot disagree about "3h".
   */
  const rowConfig = useMemo(
    () =>
      resolveTaskListConfig("popup", {
        // HUB MODE ONLY. The pill exists so a cross-workspace result is identifiable; in a
        // single-workspace app there is nothing to tell apart, and it would be ~70px of
        // identical grey text on every row. This is the same condition `issueCommand` already
        // used to decide whether to name the workspace in the old hint, so the palette keeps
        // one answer to "should we say which file this came from".
        columns: { workspace: session.mode === "hub" },
      }),
    [session.mode],
  );
  const now = useMemo(() => new Date(), [visibleIssues]);

  const close = useCallback(() => {
    setQuery("");
    setPage(null);
    setRenaming(null);
    setRefusal(null);
    onOpenChange(false);
  }, [onOpenChange]);

  /** Back out of a sub-page without losing the palette. */
  const leavePage = useCallback(() => {
    setPage(null);
    setRenaming(null);
    setQuery("");
    setRefusal(null);
  }, []);

  /** The saved filters a pick page offers for what is typed. */
  const pickable = useMemo(
    () => (page === "rename-filter" || page === "delete-filter" ? pickSavedFilters(savedFilters ?? [], query) : []),
    [page, query, savedFilters],
  );

  /**
   * Write a changed saved-filter list into the workspace, or show why the change was refused.
   * The whole list goes in one setting write, so the store's validator judges the list a
   * person is left with; the envelope it answers is published, so the palette lists the new
   * names at once rather than on the next poll.
   */
  const writeSavedFilters = useCallback(
    async (change: SavedFilterChange) => {
      if (!change.ok) {
        setRefusal(localRefusal(change.problem));
        return false;
      }
      if (savedWs === null) return false;
      setBusy(true);
      setRefusal(null);
      try {
        const envelope = await putSettings("settings", savedFiltersOps(savedRead, change.list), {
          ws: savedWs,
          actor: personActor() ?? "ui",
        });
        publishWorkspaceSettings(envelope);
        session.refresh();
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === "conflict") {
          // Another device changed the list since this page read it. Nothing was written; the
          // palette shows the current list and the person makes the change on that.
          setRefusal(localRefusal("The saved filters changed on another device while this was open. Nothing was saved; the list is up to date now, so try again.", true));
          void getSettings({ ws: savedWs }).then(publishWorkspaceSettings, () => undefined);
          return false;
        }
        setRefusal(describeRefusal(error));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [savedRead, savedWs, session],
  );

  /** A pick page's choice: rename asks for the new name next; delete deletes. */
  const pick = useCallback(
    async (saved: SavedFilter) => {
      if (page === "rename-filter") {
        setRenaming(saved.name);
        setPage("rename-filter-to");
        setQuery(saved.name);
        setRefusal(null);
        return;
      }
      if (page === "delete-filter" && (await writeSavedFilters(deleteFilter(savedFilters ?? [], saved.name)))) close();
    },
    [close, page, savedFilters, writeSavedFilters],
  );

  /** One write, one place that decides what a failure means. */
  const write = useCallback(
    async (target: Selection & { actor?: string }, payload: Parameters<typeof action>[1]) => {
      setBusy(true);
      setRefusal(null);
      try {
        // Selection carries `workspace`; the API target field is `ws` — and the ref is the
        // issue the selection was pinned to (`writeTarget`).
        await action(writeTarget(target), payload);
        session.refresh();
        return true;
      } catch (error) {
        // The store's own sentence, verbatim. lib/refusal.ts is the single translation
        // from a rejected write into something renderable, and it is imported rather
        // than reimplemented because two copies of "show exactly what the store said"
        // is how one of them starts paraphrasing.
        setRefusal(describeRefusal(error));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [session],
  );

  const run = useCallback(
    async (command: PaletteCommand) => {
      recents = rememberCommand(recents, command.id);
      const next: CommandAction = command.action;
      switch (next.type) {
        case "open":
          if (next.page) openRecordPage(session, next.workspace, next.ref, { crumb: next.page });
          else session.open(next.workspace, next.ref);
          close();
          return;
        case "view":
          // "Features › Roadmap" (unified workflow): Features, opened on that lens.
          if (next.lens) openFeaturesLens(session, next.lens);
          else navigateTo(session, next.view);
          close();
          return;
        case "wrapped":
          session.openWrapped?.(next.year);
          close();
          return;
        case "projectDialog":
          // Closed first, as for Settings: the dialog that opens owns the focus.
          close();
          openProjectDialog(next.request);
          return;
        case "relate":
          close();
          openRelate(selected ? { workspace: selected.workspace, ref: selectionTarget(selected) } : {});
          return;
        case "create":
          // Closed first: the create dialog that opens owns the focus.
          close();
          openCreateIssue(next.request);
          return;
        case "workspace":
          session.setWs(next.ws);
          close();
          return;
        case "workspaceDialog":
          // Closed first, as for Settings: the dialog that opens owns the focus.
          close();
          openWorkspaceDialog(next.request);
          return;
        case "allWorkspaces": {
          close();
          // A page for every workspace this page can open is one link away; otherwise the door explains.
          const door = session.allWorkspaces;
          // After the palette's own history entry is stepped back: navigating first would be cancelled by that traversal.
          if (door?.reachable) whenHistoryIsFree(() => window.location.assign(door.url));
          else openAllWorkspacesDoor();
          return;
        }
        case "assignee":
          session.setAssignee(next.assignee);
          close();
          return;
        case "dimension":
          // W5 (STA-117). One line, because the action was shaped to be `withDimension`'s
          // arguments — lib/filters.ts stays the sole authority on what is visible and
          // this file learns nothing about what a "handoff" is.
          session.setFilters(withDimension(session.filters, next.dimension, next.values));
          close();
          return;
        case "settings":
          // The same shell verb the header gear dispatches — one dialog, two triggers.
          // Closing first: Radix marks the page inert while a dialog is open, and
          // leaving the palette up would trap focus between the two.
          close();
          openSettings(next.section ? { section: next.section } : {});
          return;
        case "update":
          // Closed first, as for Settings: what opens owns the focus.
          close();
          if (next.what === "check") {
            // Settings is where the answer is written.
            openSettings({ section: "updates" });
            void checkNow();
          } else openUpdate(next.what === "whats-new" ? "whats-new" : undefined);
          return;
        case "page":
          setPage(next.page);
          setQuery("");
          setRefusal(null);
          return;
        case "savedFilter": {
          // The address as it was saved; one this build cannot read is never offered.
          const target = readPageAddress(next.address);
          if (target) session.openAddress(target);
          close();
          return;
        }
        case "status": {
          if (!selected) return;
          if (await write(selected, { type: "status", status: next.status })) close();
          return;
        }
        case "release": {
          if (!selected) return;
          if (await write(selected, { type: "release" })) close();
          return;
        }
        case "plan": {
          if (!selected) return;
          // The page is the person: a plan write goes under the person's name, as the drawer's do.
          setBusy(true);
          setRefusal(null);
          try {
            await planWrite(next.verb, { ws: selected.workspace, actor: personActor() ?? "ui", ...next.body });
            session.refresh();
            close();
          } catch (error) {
            setRefusal(describeRefusal(error));
          } finally {
            setBusy(false);
          }
          return;
        }
      }
    },
    [close, selected, session, write],
  );

  /** Submit the free-text page. The typed value IS the argument. */
  const submitPage = useCallback(async () => {
    const value = query.trim();
    if (page === "assignee") {
      session.setAssignee(value);
      close();
      return;
    }
    if (page === "checkout") {
      if (!selected || value === "") return;
      // The UI server reads `actor` as the checkout agent, so no new action type and no
      // change to lib/api.ts is needed to check out as someone.
      if (await write({ ...selected, actor: value }, { type: "checkout" })) close();
      return;
    }
    if (page === "save-filter") {
      // The page as it is on screen: its view, its filters and its search.
      const address = pageAddress(session.view, session.filters);
      if (await writeSavedFilters(saveFilter(savedFilters ?? [], value, address))) close();
      return;
    }
    if (page === "rename-filter-to" && renaming !== null) {
      if (await writeSavedFilters(renameFilter(savedFilters ?? [], renaming, value))) close();
    }
  }, [close, page, query, renaming, savedFilters, selected, session, write, writeSavedFilters]);

  /** The Workspaces group, drawn before or after Actions (`paletteGroups`). */
  const workspaceGroup =
    workspaceCommands.length > 0 ? (
      <CommandGroup heading="Workspaces" data-palette-group="workspaces">
        {workspaceCommands.map((command) => (
          <CommandItem key={command.id} value={command.id} disabled={busy} onSelect={() => void run(command)} className="max-md:min-h-11">
            <span className="truncate">{command.label}</span>
            {command.hint ? <CommandShortcut className="text-caption tracking-normal text-text-tertiary normal-case">{command.hint}</CommandShortcut> : null}
          </CommandItem>
        ))}
      </CommandGroup>
    ) : null;

  return (
    // Dialog + Command composed here rather than via ui/command.tsx's CommandDialog,
    // which does not forward `shouldFilter`. The vendored primitives are meant to be
    // wrapped, not edited (see components/ui/README.md), and the ranking is the one
    // thing this palette cannot delegate.
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogHeader className="sr-only">
        <DialogTitle>Command palette</DialogTitle>
        <DialogDescription>
          Jump to an issue, change its status, check it out, or switch view.
        </DialogDescription>
      </DialogHeader>
      <DialogContent
        // A desk: anchored high (14% down) so the list grows downward without the input
        // jumping, 640px wide. A phone: it rises from the top safe area and uses the width
        // it has.
        className="top-[max(0.75rem,env(safe-area-inset-top))] translate-y-0 gap-0 overflow-hidden rounded-xl p-0 shadow-xl max-md:max-w-[calc(100vw-1.5rem)] md:top-[14vh] md:max-w-[40rem] md:translate-y-0"
        showCloseButton={false}
        aria-label="Command palette"
        // Radix listens for Escape on the document in the capture phase, so it fires
        // before the input's own onKeyDown can stopPropagation. This is the only hook
        // that runs early enough to make escape back out of a page instead of closing.
        onEscapeKeyDown={(event) => {
          if (page) {
            event.preventDefault();
            leavePage();
          }
        }}
      >
        <Command
          // Own the ranking: identifier-before-title, contextual-before-recent, and a
          // non-match that is dropped rather than sunk. cmdk's default scorer knows
          // none of that.
          shouldFilter={false}
          // The system's register: a 48px input, sentence-case group labels in the tertiary
          // tone, 36px rows with 8px corners and the selected-surface fill.
          className={cn(
            "rounded-xl bg-surface-overlay",
            "**:data-[slot=command-input-wrapper]:h-12 **:data-[slot=command-input-wrapper]:gap-2.5 **:data-[slot=command-input-wrapper]:px-4",
            "**:data-[slot=command-input]:text-reading [&_[data-slot=command-input-wrapper]_svg]:size-4.5 [&_[data-slot=command-input-wrapper]_svg]:opacity-60",
            "**:data-[slot=command-list]:max-h-[min(26rem,60dvh)] **:data-[slot=command-list]:p-1.5",
            "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-label [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-text-tertiary",
            "**:data-[slot=command-item]:min-h-9 **:data-[slot=command-item]:rounded-lg **:data-[slot=command-item]:px-2.5 **:data-[slot=command-item]:text-body",
            "**:data-[slot=command-item]:data-[selected=true]:bg-surface-selected",
          )}
        >
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={page ? PAGE_PLACEHOLDER[page] : "Find a task, or type a command…"}
            onKeyDown={(event) => {
              if (page && event.key === "Backspace" && query === "") {
                event.preventDefault();
                leavePage();
                return;
              }
              if (page && event.key === "Escape") {
                // One escape backs out of the page; the next one closes the palette.
                // Losing a half-typed agent name AND the palette to one keypress is rude.
                event.preventDefault();
                event.stopPropagation();
                leavePage();
                return;
              }
              if (page && TEXT_PAGES.has(page) && event.key === "Enter") {
                event.preventDefault();
                void submitPage();
              }
            }}
          />

          <CommandList data-palette-list>
            {!page && query.trim().toLowerCase().split(/\s+/).every((word) =>
              "link issue or pr search providers github".includes(word),
            ) ? (
              <CommandGroup heading="Providers">
                <CommandItem
                  value="search-provider-issues-prs"
                  onSelect={() => {
                    onOpenChange(false);
                    requestAnimationFrame(() => openLinkExternal({ workspace: session.ws || undefined }));
                  }}
                >
                  Link issue or PR · search providers
                </CommandItem>
              </CommandGroup>
            ) : null}
            {page && !TEXT_PAGES.has(page) ? (
              <>
                {pickable.length > 0 ? (
                  <CommandGroup heading={page === "rename-filter" ? "Rename which saved filter?" : "Delete which saved filter?"}>
                    {pickable.map((saved) => {
                      const target = readPageAddress(saved.address);
                      return (
                        <CommandItem
                          key={saved.name}
                          value={`saved:${saved.name.toLowerCase()}`}
                          disabled={busy}
                          onSelect={() => void pick(saved)}
                          className="max-md:min-h-11"
                        >
                          <span className="truncate">{saved.name}</span>
                          {target ? (
                            <CommandShortcut className="text-caption tracking-normal text-text-tertiary normal-case">{unified ? pageName(target.view, true) : viewLabel(target.view)}</CommandShortcut>
                          ) : null}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                ) : (
                  <div className="px-3 py-4 text-reading text-muted-foreground">No saved filter matches “{query}”.</div>
                )}
                <div className="px-2.5 pt-1 pb-2 text-label text-text-tertiary">
                  {page === "delete-filter" ? "Choosing one deletes it for every device of this workspace. " : ""}
                  Backspace on an empty line or Esc goes back.
                </div>
              </>
            ) : page ? (
              <div className="px-3 py-4 text-reading">
                <div className="text-muted-foreground">
                  {page === "checkout"
                    ? `Type who is working on ${selected?.ref ?? "this task"}, then press Enter.`
                    : page === "save-filter"
                      ? `Type a name and press Enter. It saves ${unified ? pageName(session.view, true) : viewLabel(session.view)} with the filters and search on screen, for every device of this workspace.`
                      : page === "rename-filter-to"
                        ? `Type the new name for “${renaming ?? ""}” and press Enter.`
                        : "Type a name and press Enter. Leave it empty to show everyone again."}
                </div>
                <div className="mt-2 text-label text-text-tertiary">
                  Backspace on an empty line or Esc goes back.
                </div>
              </div>
            ) : (
              <>
                <CommandEmpty className="py-0">
                  <EmptyState kind="filtered" size="pane" icon={SearchX} title={`Nothing matches “${query}”`}>
                    Try fewer words, or a task’s number.
                  </EmptyState>
                </CommandEmpty>

                {groups.workspacesFirst ? workspaceGroup : null}

                {visibleCommands.length > 0 ? (
                  <CommandGroup heading={selected ? `Actions for ${selected.ref}` : "Actions"}>
                    {visibleCommands.map((command) => (
                      <CommandItem
                        key={command.id}
                        value={command.id}
                        disabled={busy}
                        onSelect={() => void run(command)}
                        className="max-md:min-h-11"
                      >
                        <span className="truncate">{command.label}</span>
                        {command.hint ? (
                          <CommandShortcut className="text-caption tracking-normal text-text-tertiary normal-case">{command.hint}</CommandShortcut>
                        ) : null}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null}

                {groups.workspacesFirst ? null : workspaceGroup}
                {open && !hiddenViews.has("pages") && query.trim() ? (
                  <PagesInPalette query={query.trim()} onDone={close} />
                ) : null}

                {visibleIssues.length > 0 ? (
                  // `data-preset` so the stylesheet can reach these rows: they are `bare`,
                  // so unlike <TaskList> there is no list root of ours around them.
                  <CommandGroup heading="Tasks" data-preset="popup">
                    {visibleIssues.map(({ row, command }) => (
                      <CommandItem
                        key={command.id}
                        value={command.id}
                        onSelect={() => void run(command)}
                        // The row is full-bleed inside the item and owns its own geometry;
                        // the item keeps only its rounded corner and its selected background.
                        // A phone gets the 44px floor every other palette row has.
                        className="p-0 gap-0 max-md:min-h-11 max-md:items-center"
                      >
                        <TaskRowLine
                          row={flatRow(row)}
                          config={rowConfig}
                          semantics="bare"
                          now={now}
                        />
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null}

                {!selected ? (
                  <div className="px-2.5 pt-1 pb-2 text-label text-text-tertiary">
                    Open a task to change its status, check it out or release it from here.
                  </div>
                ) : null}
              </>
            )}
          </CommandList>

          {/* The keys, said once, on a desk. A phone has no arrow keys to explain. */}
          <div
            data-palette-footer
            aria-hidden
            className="flex h-9 items-center gap-4 border-t bg-surface-sunken px-4 text-caption text-text-tertiary max-md:hidden"
          >
            <span className="flex items-center gap-1.5">
              <kbd className={KEY}>↑</kbd>
              <kbd className={KEY}>↓</kbd>
              to move
            </span>
            <span className="flex items-center gap-1.5">
              <kbd className={KEY}>↵</kbd>
              to choose
            </span>
            <span className="flex items-center gap-1.5">
              <kbd className={KEY}>esc</kbd>
              {page ? "to go back" : "to close"}
            </span>
          </div>

          {refusal ? (
            // The palette stays open on a refusal, and since V2 (STA-87) it renders the
            // refusal the same way every other surface does. The strip that used to be
            // here was hand-rolled and showed only a code and a sentence — it silently
            // dropped detail.blockers and the store's own retryable verdict, so the
            // palette told you a start was refused and made you go elsewhere to find out
            // which blockers, while the board two tabs over showed them as chips.
            <GuardRefusal
              refusal={refusal}
              heading={refusal.code === NOT_SAVED ? "not saved" : undefined}
              onDismiss={() => setRefusal(null)}
              className="border-t border-[var(--status-task-blocked)]/40 bg-[var(--status-task-blocked)]/10 px-3 py-2.5"
            />
          ) : null}
        </Command>
      </DialogContent>
    </Dialog>
  );
}
