/**
 * SETTINGS → NAVIGATION: the order of the workspace's pages for this computer, which the rail, the
 * phone's tabs and More and the palette all follow. The same editor as the phone's More › Edit
 * (`components/nav/NavOrderEditor.tsx`); the page behind the sheet follows each move.
 */
import { RotateCcw } from "lucide-react";
import { NavOrderEditor } from "@/components/nav/NavOrderEditor";
import { useNavigationReset } from "@/components/nav/nav-order-reset";
import { Button } from "@/components/ui/button";
import { ROW_BUTTON } from "./page/blocks";

export function NavigationSection() {
  const { atDefault, reset } = useNavigationReset();
  return (
    <div data-settings-navigation className="max-w-xl">
      <p className="pb-1.5 text-label text-text-tertiary">Inbox is always first. On a phone the next three are its tabs and the rest is in More.</p>
      <NavOrderEditor place="settings" />
      <p className="pt-1 text-label text-text-tertiary">Another computer running its own Staple keeps its own order.</p>
      <Button type="button" variant="outline" size="sm" aria-disabled={atDefault || undefined} onClick={reset} className={`mt-3 aria-disabled:pointer-events-none aria-disabled:opacity-50 ${ROW_BUTTON}`}>
        <RotateCcw aria-hidden className="size-3.5" />
        Reset to default
      </Button>
    </div>
  );
}
