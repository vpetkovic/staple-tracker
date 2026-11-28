/**
 * The Inbox notification's mount (lib/attention-notify.ts): renders nothing, and on every read
 * of the root's attention list raises a desktop notification for each row it has not announced,
 * while `machine.attentionNotifications` is on. Clicking one focuses this tab and opens the
 * ticket (a run's row opens the run; a row with neither opens the Inbox).
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { attentionGo } from "@/views/attention/attention-model";
import { useAttentionRead } from "@/lib/attention";
import {
  ATTENTION_NOTIFICATIONS_SETTING,
  browserNotificationApi,
  createNotifiedStore,
  notificationsSetting,
  syncAttentionNotifications,
  underNotifyLock,
} from "@/lib/attention-notify";
import { navigateTo, useSession } from "@/lib/session";
import { settingValueIn, subscribeWorkspaceSettings, workspaceSettings } from "@/lib/settings";
import type { AttentionRow } from "@/lib/types";

const store = createNotifiedStore(() => (typeof localStorage === "undefined" ? null : localStorage));
const api = browserNotificationApi();

export function AttentionNotifier() {
  const session = useSession();
  const { data } = useAttentionRead();
  const snapshot = useSyncExternalStore(subscribeWorkspaceSettings, workspaceSettings, workspaceSettings);
  const setting = notificationsSetting(settingValueIn(snapshot, ATTENTION_NOTIFICATIONS_SETTING)?.value);
  // A click arrives long after the read: it opens through the session as it is then.
  const latest = useRef(session);
  latest.current = session;

  useEffect(() => {
    const open = (row: AttentionRow) => {
      const now = latest.current;
      const go = attentionGo(row);
      if (go?.to === "issue") now.open(go.workspace, go.ref);
      else if (go?.to === "run") now.openRun(go.runId);
      else navigateTo(now, "attention");
    };
    underNotifyLock(() => void syncAttentionNotifications({ setting, list: data, store, api, open }));
  }, [data, setting]);

  return null;
}
