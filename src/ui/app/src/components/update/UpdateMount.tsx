/**
 * MOUNT POINT of the update dialog, above the shell like the other dialogs: the rail, a notice, the
 * strip, Settings and the palette ask through `openUpdate` (lib/shell-events.ts), and only this knows
 * whether it is open.
 */
import { useCallback, useEffect, useState } from "react";
import { BottomSheet } from "@/components/nav/BottomSheet";
import { useBackToClose, whenHistoryIsFree } from "@/lib/back-to-close";
import { lazyNamed } from "@/lib/lazy";
import { useSessionNav } from "@/lib/session";
import { onOpenUpdate, openSettings, type UpdateStep } from "@/lib/shell-events";
import { loadUpdateStatus, updateView, useUpdateState, useUpdating } from "@/lib/update";
import { stepFor } from "@/lib/update-text";
import { UpdateConsent } from "./UpdateRailRow";

const UpdateDialog = lazyNamed(() => import("./UpdateDialog"), "UpdateDialog").Component;

export function UpdateMount() {
  const [step, setStep] = useState<UpdateStep | null>(null);
  const { status } = useUpdateState();
  const updating = useUpdating();
  const { host } = useSessionNav();
  const close = useCallback(() => setStep(null), []);
  useEffect(
    () =>
      onOpenUpdate((asked) => {
        // Behind whatever is closing (the phone's sheet, the palette), so Back still steps out of this first.
        whenHistoryIsFree(() => {
          void (updateView().status ? Promise.resolve() : loadUpdateStatus()).then(() => {
            const next = asked ?? stepFor(updateView());
            // Nothing to install: the versions, and "Check now", are in Settings.
            if (next === null) openSettings({ section: "updates" });
            else setStep(next);
          });
        });
      }),
    [],
  );
  // The restart covers the page; the dialog has said all it can.
  useEffect(() => {
    if (updating) setStep(null);
  }, [updating]);
  useBackToClose(step !== null, close);
  if (step === "consent") {
    return (
      <BottomSheet open onOpenChange={(open) => (open ? undefined : close())} title="Check for updates?" name="update-consent">
        <div className="px-2 pb-2">
          <UpdateConsent registry={status?.config.registry ?? ""} onDone={close} />
        </div>
      </BottomSheet>
    );
  }
  if (step === null) return null;
  return <UpdateDialog step={step} onStep={setStep} onClose={close} host={host ?? null} address={window.location.host} />;
}
