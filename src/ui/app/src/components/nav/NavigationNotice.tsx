/**
 * "The navigation's order was not saved." — said in the shell, beside its other notices, when the save
 * that closing the editor sent was refused: the order goes back on the page, and with the editor gone
 * nothing else would say why. While an editor is open it says so itself (`NavOrderEditor.tsx`).
 */
import { X } from "lucide-react";
import type { NoticePlacement } from "@/components/autopilot/RunStopNotices";
import { navigationStore, useNavigation } from "@/lib/navigation-store";
import { cn } from "@/lib/utils";

const REGION: Record<Exclude<NoticePlacement, "drawer">, string> = {
  corner: "pointer-events-auto w-[22.5rem] max-w-[calc(100vw-2rem)]",
  strip: "border-t bg-card px-2 py-1.5",
};

export function NavigationNotice({ placement }: { placement: Exclude<NoticePlacement, "drawer"> }) {
  const { problem, attended } = useNavigation();
  const said = attended ? null : problem;
  return (
    <section aria-label="Navigation notice" aria-live="polite" data-navigation-notices={placement} className={said === null ? undefined : REGION[placement]}>
      {said === null ? null : (
        <article data-navigation-notice className={cn("flex min-w-0 items-start gap-2.5 rounded-xl border bg-surface-raised py-2.5 pr-1.5 pl-3 text-body", placement === "corner" && "shadow-md")}>
          <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full forced-color-adjust-none" style={{ backgroundColor: "var(--plain-risk-fg)" }} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="m-0 font-semibold text-foreground">The navigation&apos;s order was not saved</p>
            <p className="m-0 text-label text-text-secondary wrap-anywhere">{said} The pages are back in the order saved before.</p>
          </div>
          <button
            type="button"
            aria-label="Dismiss: The navigation's order was not saved"
            onClick={navigationStore.dismiss}
            className="-mt-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground focus-ring pointer-coarse:size-11"
          >
            <X aria-hidden className="size-4" />
          </button>
        </article>
      )}
    </section>
  );
}
