/**
 * THE INBOX NOTIFICATION'S ROW in General (`machine.attentionNotifications`,
 * lib/attention-notify.ts). The same FieldRow and Switch as every registry row, and it writes
 * straight away like every global row the page may write, but it does one thing more: turning it on asks
 * this browser for permission to notify, from the click itself (browsers only ask from one).
 *
 * The setting is this computer's; the permission is this browser's. So the row says what the
 * browser allows under the toggle, plainly: blocked, not able to, or not asked yet (with the
 * button that asks). A blocked browser leaves the setting as the person chose it; the sentence
 * says why nothing will show.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { requestNotifyPermission, switchNotifications, type NotifyPermission } from "@/lib/attention-notify";
import type { Refusal } from "@/lib/refusal";
import { settingValueIn, type SettingDefinitionView, type SettingOp, type WorkspaceSettingsEnvelope } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { fieldWords } from "./field-copy";
import { SMALL_TAP } from "./FieldsForm";
import { FieldRow, Switch, TAP } from "./page/blocks";

/** What the row says about this browser beside the toggle; null when there is nothing to say. */
export function notifyPermissionNote(on: boolean, permission: NotifyPermission): string | null {
  if (permission === "unsupported") return "This browser cannot show notifications from this page, so none will show here.";
  if (permission === "denied") return "This browser blocks notifications from Staple, so none will show. Allow them in the browser's site settings.";
  if (on && permission === "default") return "This browser has not been asked to show them yet.";
  return null;
}

export interface NotifyPermissionApi {
  current: () => NotifyPermission;
  request: () => Promise<NotifyPermission>;
}

const browserPermission: NotifyPermissionApi = {
  current: () => (typeof window !== "undefined" && "Notification" in window ? (Notification.permission as NotifyPermission) : "unsupported"),
  request: requestNotifyPermission,
};

export function AttentionNotificationsField({
  definition,
  settings,
  write,
  permissionApi = browserPermission,
  disabled = false,
}: {
  definition: SettingDefinitionView;
  settings: WorkspaceSettingsEnvelope;
  write: (ops: SettingOp[]) => Promise<Refusal | null>;
  permissionApi?: NotifyPermissionApi;
  /** Viewed from another device: the page says so once; the switch is off here. */
  disabled?: boolean;
}) {
  const served = settingValueIn(settings, definition.key);
  const [pending, setPending] = useState<boolean | null>(null);
  /** A change is in flight (the browser's prompt may be open): the switch waits for it. */
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotifyPermission>(() => permissionApi.current());
  const on = pending ?? served?.value === true;

  // The browser's answer can change in its own settings: read it again when the page comes back.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const reread = () => setPermission(permissionApi.current());
    window.addEventListener("focus", reread);
    return () => window.removeEventListener("focus", reread);
  }, [permissionApi]);

  // The served value catches up after the write; the optimistic one stands until then.
  useEffect(() => setPending(null), [served?.value]);

  const ask = async () => setPermission(await permissionApi.request());

  const change = async (next: boolean) => {
    setError(null);
    setPending(next);
    setBusy(true);
    try {
      // Asked from this click, before the write: a browser only shows its prompt from a gesture.
      const result = await switchNotifications(next, {
        permission: permissionApi.current,
        request: permissionApi.request,
        write: (on) => write([{ op: "set", key: definition.key, value: on }]),
      });
      setPermission(result.permission);
      if (result.refusal) {
        setPending(null);
        setError(result.refusal);
      }
    } finally {
      setBusy(false);
    }
  };

  const id = `setting-${definition.key}`;
  const words = fieldWords(definition);
  const note = notifyPermissionNote(on, permission);
  const offerAsk = on && permission === "default";
  return (
    <FieldRow
      data-settings-field={id}
      label={words.label}
      htmlFor={id}
      description={<span id={`${id}-description`}>{words.description}</span>}
      control={
        <span className="contents" title={disabled ? "Changes are off on another device" : undefined}>
          <Switch id={id} checked={on} disabled={busy || disabled} onCheckedChange={(next) => void change(next)} />
        </span>
      }
      note={
        note || offerAsk ? (
          <>
            {note ? (
              <span id={`${id}-browser`} data-notify-permission={permission} className="block">
                {note}
              </span>
            ) : null}
            {offerAsk ? (
              <Button type="button" variant="outline" size="xs" className={cn("mt-1 min-h-0", TAP, SMALL_TAP)} disabled={busy || disabled} onClick={() => void ask()}>
                Allow notifications in this browser
              </Button>
            ) : null}
          </>
        ) : undefined
      }
      error={error ? <span id={`${id}-error`}>{error}</span> : null}
    />
  );
}
