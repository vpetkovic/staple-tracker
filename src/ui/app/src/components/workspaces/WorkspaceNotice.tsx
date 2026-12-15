/**
 * "docs-site was removed from your list." — one calm notice when a workspace leaves this
 * computer's list, in this tab or another (or from a terminal), with "Add it back".
 *
 * WHAT IT HEARS. Two reads of the list in a row (`lib/workspace-list.ts`): a workspace on the
 * first and not on the second was removed. When it was the one on screen, App.tsx has moved
 * the page to All workspaces and said so (`announceWorkspaceLeftScreen`), and the line ends
 * "Showing All workspaces." A workspace whose folder went missing is still on the list, so it
 * is not announced here; the Workspaces page names it.
 *
 * ADD IT BACK puts the same folder on the list again, through the same consent the Add
 * workspace dialog uses: inspect the folder (read-only), and add only what that inspection
 * described. It adds a workspace that is still in its folder, and nothing else; if the folder
 * no longer holds it, the notice says why in the server's words and changes nothing. A
 * workspace without a folder has no folder to add back from, so it gets no button.
 *
 * ON A DESK the card sits in the bottom-right corner with the Autopilot notices; ON A PHONE it
 * is a strip above the tab bar.
 */
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { addInspectedWorkspace, inspectWorkspaceFolder } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { useSessionNav } from "@/lib/session";
import { onWorkspaceLeftScreen } from "@/lib/shell-events";
import { onWorkspacesRemoved, useWorkspaceList, workspaceFolderOf, type ListedWorkspace } from "@/lib/workspace-list";
import { cn } from "@/lib/utils";
import type { NoticePlacement } from "@/components/autopilot/RunStopNotices";

/** The verdicts "Add it back" acts on: the workspace is still in its folder (or moved within reach). */
const ADD_BACK: ReadonlySet<string> = new Set(["register", "legacy", "moved"]);

export interface RemovedNotice {
  slug: string;
  /** The folder it was in, or null for a workspace without one. */
  folder: string | null;
  /** It was the workspace on screen: the page moved to All workspaces. */
  onScreen: boolean;
  state: { kind: "idle" } | { kind: "adding" } | { kind: "added" } | { kind: "refused"; message: string };
}

/** What a notice says. Pure, so the words are pinned without a DOM. */
export function removedNoticeCopy(notice: RemovedNotice): { heading: string; line: string } {
  if (notice.state.kind === "added") return { heading: `${notice.slug} is back on your list.`, line: "Its tasks are where they were." };
  const line = notice.state.kind === "refused" ? notice.state.message : `Its folder and tasks were not touched.${notice.onScreen ? " Showing All workspaces." : ""}`;
  return { heading: `${notice.slug} was removed from your list.`, line };
}

/** Notices for the rows that left the list; `onScreen` is the workspace on screen or one the page just moved away from. */
export function noticesFor(removed: readonly ListedWorkspace[], onScreen: (slug: string) => boolean): RemovedNotice[] {
  return removed.map((row) => ({ slug: row.slug, folder: row.path ? workspaceFolderOf(row.path) : null, onScreen: onScreen(row.slug), state: { kind: "idle" } }));
}

/**
 * Put the folder back on the list: inspect it, and add only a workspace that is still there.
 * Resolves to the next state of the notice.
 */
export async function addBack(folder: string): Promise<RemovedNotice["state"]> {
  try {
    const { verdict, ticket } = await inspectWorkspaceFolder(folder);
    if (verdict.classification === "registered") return { kind: "added" };
    if (!ADD_BACK.has(verdict.classification) || !verdict.actionable || !ticket) {
      return { kind: "refused", message: `${verdict.reason} Nothing was changed.` };
    }
    await addInspectedWorkspace(ticket);
    return { kind: "added" };
  } catch (error) {
    return { kind: "refused", message: describeRefusal(error).message };
  }
}

const REGION: Record<Exclude<NoticePlacement, "drawer">, string> = {
  corner: "pointer-events-auto w-[22.5rem] max-w-[calc(100vw-2rem)]",
  strip: "border-t bg-card px-2 py-1.5",
};

/** One notice. Pure: what it does is the caller's. */
export function WorkspaceNoticeCard({
  notice,
  raised = false,
  canOpen = false,
  onAddBack,
  onOpen,
  onDismiss,
}: {
  notice: RemovedNotice;
  raised?: boolean;
  /** The workspace is on the page's list again, so "Open" can go to it. */
  canOpen?: boolean;
  onAddBack: () => void;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const { heading, line } = removedNoticeCopy(notice);
  const button = "inline-flex h-7 shrink-0 items-center rounded-md border border-border-strong bg-card px-2.5 text-label font-medium text-foreground hover:bg-surface-hover focus-ring disabled:opacity-60 pointer-coarse:h-11";
  return (
    <article
      data-workspace-notice={notice.slug}
      aria-label={`${heading} ${line}`}
      className={cn("flex min-w-0 items-start gap-2.5 rounded-xl border bg-surface-raised py-2.5 pr-1.5 pl-3 text-body", raised && "shadow-md")}
    >
      {/* A neutral dot: nothing went wrong, the list changed. */}
      <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-text-tertiary forced-color-adjust-none" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <p className="m-0 max-w-full truncate font-semibold text-foreground" title={heading} data-workspace-notice-heading="">
          {heading}
        </p>
        <p className="m-0 max-w-full text-label text-text-secondary wrap-anywhere" data-workspace-notice-line="">
          {line}
        </p>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
          {notice.state.kind === "added" ? (
            canOpen ? (
              <button type="button" data-workspace-notice-open={notice.slug} onClick={onOpen} className={button}>
                Open {notice.slug}
              </button>
            ) : null
          ) : notice.folder && notice.state.kind !== "refused" ? (
            <button type="button" data-workspace-notice-add-back={notice.slug} disabled={notice.state.kind === "adding"} onClick={onAddBack} className={button}>
              {notice.state.kind === "adding" ? "Adding…" : "Add it back"}
            </button>
          ) : null}
        </div>
      </div>
      <button
        type="button"
        aria-label={`Dismiss: ${heading}`}
        data-workspace-notice-dismiss={notice.slug}
        onClick={onDismiss}
        className="-mt-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground focus-ring pointer-coarse:size-11"
      >
        <X aria-hidden className="size-4" />
      </button>
    </article>
  );
}

/** The notices, wired: the list's removals, the page's move to All workspaces, and Add it back. */
export function WorkspaceNotices({ placement }: { placement: Exclude<NoticePlacement, "drawer"> }) {
  const session = useSessionNav();
  // Always mounted in the shell, so the list is read at each new version on every width (the
  // rail's mark is not on a phone): that is what lets two reads be compared.
  useWorkspaceList({ hub: session.mode === "hub", registryVersion: session.registryVersion });
  const [notices, setNotices] = useState<RemovedNotice[]>([]);
  // Workspaces the page just moved away from because they left its list, and the one on screen now.
  const leftScreen = useRef(new Set<string>());
  const ws = useRef(session.ws);
  ws.current = session.ws;
  useEffect(
    () =>
      onWorkspaceLeftScreen((slug) => {
        leftScreen.current.add(slug);
        setNotices((current) => current.map((notice) => (notice.slug === slug ? { ...notice, onScreen: true } : notice)));
      }),
    [],
  );
  useEffect(
    () =>
      onWorkspacesRemoved((removed) => {
        const fresh = noticesFor(removed, (slug) => ws.current === slug || leftScreen.current.has(slug));
        for (const notice of fresh) leftScreen.current.delete(notice.slug);
        setNotices((current) => [...fresh, ...current.filter((notice) => !fresh.some((next) => next.slug === notice.slug))]);
      }),
    [],
  );
  if (session.mode !== "hub") return null;
  const update = (slug: string, state: RemovedNotice["state"]) =>
    setNotices((current) => current.map((notice) => (notice.slug === slug ? { ...notice, state } : notice)));
  const dismiss = (slug: string) => setNotices((current) => current.filter((notice) => notice.slug !== slug));
  // The newest notice only, as the Autopilot notices do: a stack would cover the page.
  const notice = notices[0];
  return (
    <section aria-label="Workspace notices" aria-live="polite" data-workspace-notices={placement} className={notice ? REGION[placement] : undefined}>
      {notice ? (
        <WorkspaceNoticeCard
          notice={notice}
          raised={placement === "corner"}
          canOpen={session.workspaces.some((workspace) => workspace.slug === notice.slug)}
          onAddBack={() => {
            if (!notice.folder) return;
            update(notice.slug, { kind: "adding" });
            void addBack(notice.folder).then((state) => {
              update(notice.slug, state);
              // The list and the switcher follow at once rather than at the next poll.
              if (state.kind === "added") session.refresh();
            });
          }}
          onOpen={() => {
            dismiss(notice.slug);
            session.setWs(notice.slug);
          }}
          onDismiss={() => dismiss(notice.slug)}
        />
      ) : null}
    </section>
  );
}
