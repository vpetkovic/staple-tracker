/**
 * ALL WORKSPACES: ONE EXPERIMENT, A ROW PER WORKSPACE. In a sunken well under the experiment's
 * Details: the workspace's tile and name, who it reaches ("3 members", "this computer only"),
 * who changed it and when, and that workspace's own switch, which writes to that workspace and
 * no other. There is no switch for all of them: each shared workspace asks with its own members.
 *
 * Order is the switcher's, with the workspace the page is on first and its tile in ink.
 */
import { useId } from "react";
import { ArrowLeftRight } from "lucide-react";
import type { LabFlagReport, LabsWorkspaceReport } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Switch } from "../page/blocks";
import { IDLE_PRESS, RowLines, RowNotices, SwitchLead, useSlow, type PressState } from "./FlagRow";
import { reachWords, rowWords, switchView } from "./labs-model";

export interface WorkspacePlace {
  workspace: LabsWorkspaceReport;
  flag: LabFlagReport;
}

export function WorkspaceRows({
  title,
  places,
  current,
  me,
  now,
  pressOf,
  onPress,
  onResolve,
}: {
  /** The experiment's title: each switch is named "<title> in <workspace>". */
  title: string;
  /** In display order. */
  places: readonly WorkspacePlace[];
  /** The workspace the page is on, drawn in ink. */
  current: string;
  me: string;
  now: Date;
  pressOf: (ws: string) => PressState;
  onPress: (ws: string, value: boolean) => void;
  onResolve: (ws: string, take: "local" | "remote") => void;
}) {
  return (
    <ul data-labs-ws-list aria-label={`${title} in each workspace`} className="m-0 mt-2 list-none divide-y overflow-hidden rounded-[6.4px] bg-surface-sunken p-0">
      {places.map((place) => (
        <WorkspaceRow
          key={place.workspace.slug}
          place={place}
          title={title}
          current={place.workspace.slug === current}
          me={me}
          now={now}
          press={pressOf(place.workspace.slug)}
          onPress={(value) => onPress(place.workspace.slug, value)}
          onResolve={(take) => onResolve(place.workspace.slug, take)}
        />
      ))}
    </ul>
  );
}

function WorkspaceRow({
  place,
  title,
  current,
  me,
  now,
  press = IDLE_PRESS,
  onPress,
  onResolve,
}: {
  place: WorkspacePlace;
  title: string;
  current: boolean;
  me: string;
  now: Date;
  press?: PressState;
  onPress: (value: boolean) => void;
  onResolve: (take: "local" | "remote") => void;
}) {
  const { workspace, flag } = place;
  const base = useId();
  const noteId = `${base}-note`;
  const reasonId = `${base}-reason`;
  const saving = useSlow(press.pending !== null);
  const view = switchView(flag, press.pending);
  const words = rowWords(flag, workspace.flags, me, now, saving);
  const shared = workspace.members.count > 1;
  return (
    <li data-labs-ws-row={workspace.slug} className={cn("@container px-2.5 py-1 transition-colors duration-[240ms] motion-reduce:transition-none", press.tint && "bg-surface-hover")}>
      <div className="flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-0.5">
        <span
          aria-hidden
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-[5px] text-[10px] leading-none font-semibold",
            current ? "bg-foreground text-background" : "bg-surface-selected text-foreground",
          )}
        >
          {(workspace.prefix || workspace.slug).slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 truncate text-body" title={workspace.slug}>
          {workspace.slug}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-label text-text-tertiary">
          {shared ? <ArrowLeftRight aria-hidden className="size-3" /> : null}
          {reachWords(workspace.members)}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {words.note ? (
            <span id={noteId} data-labs-note title={words.noteTitle} className="hidden text-label text-text-tertiary @min-[34rem]:inline">
              {words.note}
            </span>
          ) : null}
          <SwitchLead locked={view.locked} saving={saving} />
          <Switch
            checked={view.checked}
            disabled={view.locked}
                busy={press.pending !== null}
            label={`${title} in ${workspace.slug}`}
            aria-describedby={[words.note ? noteId : null, words.reason ? reasonId : null].filter(Boolean).join(" ") || undefined}
            data-labs-switch={`${flag.id}:${workspace.slug}`}
            onCheckedChange={onPress}
          />
        </span>
        {/* Under 34rem the note wraps to its own line under the name. */}
        {words.note ? (
          <span aria-hidden className="basis-full pl-[1.625rem] text-label text-text-tertiary @min-[34rem]:hidden">
            {words.note}
          </span>
        ) : null}
      </div>
      <RowLines flag={flag} reason={words.reason} reasonId={reasonId} press={press} quiet />
      <RowNotices flag={flag} onResolve={onResolve} compact />
    </li>
  );
}
