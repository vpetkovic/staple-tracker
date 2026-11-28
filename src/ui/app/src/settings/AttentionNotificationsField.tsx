/**
 * THE INBOX NOTIFICATION'S ROW in This machine (`machine.attentionNotifications`,
 * lib/attention-notify.ts). The same Field as every registry row, with the toggle FieldsForm
 * draws for a boolean, but it writes straight away and does one thing more: turning it on asks
 * this browser for permission to notify, from the click itself (browsers only ask from one).
 *
 * The setting is this computer's; the permission is this browser's. So the row says what the
 * browser allows beside the toggle, plainly: blocked, not able to, or not asked yet (with the
 * button that asks). A blocked browser leaves the setting as the person chose it; the sentence
 * says why nothing will show.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { requestNotifyPermission, switchNotifications, type NotifyPermission } from "@/lib/attention-notify";
import type { Refusal } from "@/lib/refusal";
import { settingValueIn, type SettingDefinitionView, type SettingOp, type WorkspaceSettingsEnvelope } from "@/lib/settings";
import { Field } from "./form/primitives";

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
}: {
  definition: SettingDefinitionView;
  settings: WorkspaceSettingsEnvelope;
  write: (ops: SettingOp[]) => Promise<Refusal | null>;
  permissionApi?: NotifyPermissionApi;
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
  const note = notifyPermissionNote(on, permission);
  return (
    <Field
      id={id}
      label={definition.ui.label}
      description={definition.ui.description}
      scope={definition.scope}
      source={served?.source ?? "default"}
      error={error}
    >
      {(aria) => (
        <div className="space-y-1">
          {/* A finger gets the whole 44px line; a mouse keeps the compact 28px one. */}
          <label className="flex h-7 items-center gap-2 text-[13px] pointer-coarse:h-11">
            <input
              {...aria}
              aria-describedby={[aria["aria-describedby"], note ? `${id}-browser` : null].filter(Boolean).join(" ") || undefined}
              type="checkbox"
              role="switch"
              aria-checked={on}
              checked={on}
              disabled={busy}
              onChange={(event) => void change(event.target.checked)}
              className="accent-primary size-4"
            />
            <span>{on ? "On" : "Off"}</span>
          </label>
          {note ? (
            <p id={`${id}-browser`} data-notify-permission={permission} className="text-[12px] leading-snug text-muted-foreground">
              {note}
            </p>
          ) : null}
          {on && permission === "default" ? (
            <Button type="button" variant="outline" size="xs" className="pointer-coarse:min-h-11" disabled={busy} onClick={() => void ask()}>
              Allow notifications in this browser
            </Button>
          ) : null}
        </div>
      )}
    </Field>
  );
}
