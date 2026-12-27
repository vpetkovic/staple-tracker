/**
 * The Inbox notification's mount (lib/attention-notify.ts): renders nothing, and on every read
 * of the root's attention list raises a desktop notification for each newly due decision,
 * while `machine.attentionNotifications` is on. Clicking one focuses this tab and opens the
 * ticket (a run's row opens the run; a row with neither, or the summary of many, opens the Inbox).
 *
 * Before raising anything it asks the server whether the setting is still on: config.json is
 * this computer's file, and an off from the CLI or another tab must stop the next notification
 * even when this page's read of the attention list lands before its read of the setting.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { attentionGo } from "@/views/attention/attention-model";
import { getSettings } from "@/lib/api";
import { useInboxReminders } from "@/lib/inbox-snooze";
import { useAttentionRead } from "@/lib/attention";
import {
  ATTENTION_NOTIFICATIONS_SETTING,
  browserNotificationApi,
  createNotifiedStore,
  notificationsSetting,
  syncAttentionNotifications,
  underNotifyLock,
} from "@/lib/attention-notify";
import { computerRequestWorkspace, navigateTo, useSessionNav } from "@/lib/session";
import { settingValueIn, subscribeWorkspaceSettings, workspaceSettings } from "@/lib/settings";
import type { AttentionRow } from "@/lib/types";

const store = createNotifiedStore(() => (typeof localStorage === "undefined" ? null : localStorage));
const api = browserNotificationApi();

export function AttentionNotifier() {
  const session = useSessionNav();
  const { data } = useAttentionRead();
  const snoozed = useInboxReminders();
  const snapshot = useSyncExternalStore(subscribeWorkspaceSettings, workspaceSettings, workspaceSettings);
  const setting = notificationsSetting(settingValueIn(snapshot, ATTENTION_NOTIFICATIONS_SETTING)?.value);
  // A click arrives long after the read: it opens through the session as it is then.
  const latest = useRef(session);
  latest.current = session;

  useEffect(() => {
    const open = (row: AttentionRow | null) => {
      const now = latest.current;
      const go = row ? attentionGo(row) : null;
      if (go?.to === "issue") now.open(go.workspace, go.ref);
      else if (go?.to === "run") now.openRun(go.runId);
      else navigateTo(now, "attention");
    };
    const stillOn = async () =>
      (await getSettings({ ws: computerRequestWorkspace(latest.current) })).global.values[ATTENTION_NOTIFICATIONS_SETTING]?.value === true;
    underNotifyLock(() => syncAttentionNotifications({ setting, list: data, snoozed, store, api, stillOn, open }));
  }, [data, setting, snoozed]);

  return null;
}
