/**
 * THE STARTUP WORKSPACE ROW in General (`machine.startupWorkspace`,
 * lib/session-workspace.ts). The same FieldRow and at-once save pattern as every other
 * browser-writable global row in FieldsForm, with one thing generic enum rows do not have:
 * its choices include every workspace currently available on this computer alongside
 * "Last used workspace" (default) and "All workspaces".
 *
 * When a saved value names a workspace not available in the hub, the option is kept visible
 * with "(not available)" and a note says fresh opens fall back to All workspaces — the row
 * never goes blank or rewrites config.json on its own. In single-workspace mode the page only
 * knows the open workspace, so a saved slug for another workspace is kept cleanly without
 * claiming it is unregistered.
 */
import { useEffect, useState } from "react";
import { Check, Loader2, RotateCcw } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Refusal } from "@/lib/refusal";
import { useOptionalSession } from "@/lib/session";
import { parseStartupWorkspace, startupWorkspaceValue } from "@/lib/session-workspace";
import {
  settingValueIn,
  type SettingDefinitionView,
  type SettingOp,
  type WorkspaceSettingsEnvelope,
} from "@/lib/settings";
import type { UiMode, WorkspaceRef } from "@/lib/types";
import { cn } from "@/lib/utils";
import { fieldWords, valueWords } from "./field-copy";
import { CONTROL, FieldRow, ICON_BUTTON, TAP } from "./page/blocks";

/** The workspace slug named by `value` when it is not present in `workspaces`, or null. */
export function startupWorkspaceMissingSlug(
  value: string,
  workspaces: readonly Pick<WorkspaceRef, "slug">[],
): string | null {
  const parsed = parseStartupWorkspace(value);
  if (parsed.kind !== "workspace") return null;
  return workspaces.some((workspace) => workspace.slug === parsed.slug) ? null : parsed.slug;
}

export function StartupWorkspaceField({
  definition,
  settings,
  write,
  workspaces: explicitWorkspaces,
  mode: explicitMode,
}: {
  definition: SettingDefinitionView;
  settings: WorkspaceSettingsEnvelope;
  write: (ops: SettingOp[]) => Promise<Refusal | null>;
  /** Override for tests rendered outside `<App/>`. */
  workspaces?: readonly WorkspaceRef[];
  /** Override for tests rendered outside `<App/>`. */
  mode?: UiMode;
}) {
  const session = useOptionalSession();
  const workspaces = explicitWorkspaces ?? session?.workspaces ?? [];
  const mode: UiMode = explicitMode ?? session?.mode ?? "hub";
  const singleWorkspace = mode === "workspace";
  const served = settingValueIn(settings, definition.key);
  const defaultValue = typeof definition.default === "string" ? definition.default : "last";
  const servedValue = typeof served?.value === "string" ? served.value : defaultValue;

  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only drop optimistic pending once no write is in flight and the served snapshot catches up.
  useEffect(() => {
    if (!busy && pending !== null && servedValue === pending) setPending(null);
  }, [servedValue, busy, pending]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [saved]);

  const current = pending ?? servedValue;
  const changed = current !== defaultValue;
  const unlistedSlug = startupWorkspaceMissingSlug(current, workspaces);
  const missingSlug = singleWorkspace ? null : unlistedSlug;

  const commit = async (next: string) => {
    if (busy || next === current) return;
    setError(null);
    setSaved(false);
    setBusy(true);
    setPending(next);
    try {
      const refusal = await write([{ op: "set", key: definition.key, value: next }]);
      if (refusal) {
        setPending(null);
        setError(refusal.message);
        return;
      }
      setSaved(true);
    } finally {
      setBusy(false);
    }
  };

  const id = `setting-${definition.key}`;
  const words = fieldWords(definition);
  const noteText = missingSlug
    ? `"${missingSlug}" is not available on this computer, so fresh opens fall back to All workspaces.`
    : singleWorkspace
      ? "Applies when Staple opens in hub mode. Open the hub to pick from every registered workspace."
      : null;
  const describedBy = [
    `${id}-description`,
    noteText ? `${id}-note` : null,
    error ? `${id}-error` : null,
  ]
    .filter(Boolean)
    .join(" ");

  const status = busy ? (
    <Loader2 aria-label="Saving" className="size-3.5 animate-spin text-text-tertiary" />
  ) : saved ? (
    <span className="flex items-center gap-1 text-label text-[var(--plain-ok-fg)]">
      <Check aria-hidden className="size-3.5" />
      Saved
    </span>
  ) : changed && definition.ui.resettable !== false ? (
    <button
      type="button"
      className={ICON_BUTTON}
      title="Reset to default"
      aria-label={`Reset ${words.label} to default`}
      disabled={busy}
      onClick={() => void commit(defaultValue)}
    >
      <RotateCcw aria-hidden className="size-3.5" />
    </button>
  ) : null;

  return (
    <FieldRow
      data-settings-field={id}
      data-invalid={error ? "" : undefined}
      label={words.label}
      htmlFor={id}
      description={<span id={`${id}-description`}>{words.description}</span>}
      control={
        <Select value={current} disabled={busy} onValueChange={(next) => void commit(next)}>
          <SelectTrigger
            id={id}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            size="sm"
            className={cn(CONTROL, TAP, "w-full px-2.5 md:text-body")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectItem value="last">{valueWords(definition, "last")}</SelectItem>
            <SelectItem value="all">{valueWords(definition, "all")}</SelectItem>
            {workspaces.length > 0 || unlistedSlug ? <SelectSeparator /> : null}
            {workspaces.map((workspace) => (
              <SelectItem key={workspace.slug} value={startupWorkspaceValue(workspace.slug)}>
                {workspace.slug}
              </SelectItem>
            ))}
            {unlistedSlug ? (
              <SelectItem value={current}>
                {missingSlug ? `${missingSlug} (not available)` : unlistedSlug}
              </SelectItem>
            ) : null}
          </SelectContent>
        </Select>
      }
      note={
        noteText ? (
          <span id={`${id}-note`} data-startup-workspace-missing={missingSlug ?? undefined}>
            {noteText}
          </span>
        ) : undefined
      }
      error={error ? <span id={`${id}-error`}>{error}</span> : null}
      changed={changed}
      actions={<span aria-live="polite" className="contents">{status}</span>}
    />
  );
}
