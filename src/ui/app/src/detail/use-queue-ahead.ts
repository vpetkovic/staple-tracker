import { useCallback, useSyncExternalStore } from "react";
import { getQueue, getSettings, type AuthError } from "@/lib/api";
import { useOtherMembersRule } from "@/lib/members";
import { useSession } from "@/lib/session";
import { settingValueIn, subscribeWorkspaceSettings, workspaceSettingsFor } from "@/lib/settings";
import { useResource } from "@/lib/useStaple";
import { queueAheadOf } from "./plain-actions";

/** The strict queue's head for this task, or null (policy off, not loaded, or nothing ahead). */
export function useQueueAhead(
  ws: string | undefined,
  issueId: string | undefined,
  onAuthError: (error: AuthError) => void,
  version: number,
): { identifier: string; title: string } | null {
  const cachedSettings = useSyncExternalStore(
    subscribeWorkspaceSettings,
    () => workspaceSettingsFor(ws),
    () => undefined,
  );
  const needsSettings = Boolean(ws) && cachedSettings === undefined;
  const settings = useResource(
    useCallback((signal?: AbortSignal) => (needsSettings && ws ? getSettings({ ws }, signal) : Promise.resolve(null)), [needsSettings, ws]),
    [needsSettings, ws, version],
    onAuthError,
  );
  const effectiveSettings = cachedSettings ?? settings.data ?? undefined;
  const strict = effectiveSettings ? settingValueIn(effectiveSettings, "queue.policy")?.value === "strict" : false;
  const queue = useResource(
    useCallback((signal?: AbortSignal) => (ws && strict ? getQueue({ ws }, signal) : Promise.resolve(null)), [ws, strict]),
    [ws, strict, version],
    onAuthError,
  );
  // The member rule, as the store's strict check applies it: another member's ticket is never ahead.
  const session = useSession();
  const isOtherMembers = useOtherMembersRule(strict ? ws : undefined, version, onAuthError as (error: Error) => void, session.issues.data);
  return strict && queue.data && issueId ? queueAheadOf(queue.data.effective, issueId, isOtherMembers) : null;
}
