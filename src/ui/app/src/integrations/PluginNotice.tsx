import { FixCommand } from "./FixCommand";
import type { ConnectionNotice } from "./links-view";

export function PluginNotice({ notice }: { notice: ConnectionNotice }) {
  return (
    <div data-plugin-notice="" title={notice.providerId} className="min-w-0 space-y-1 rounded-lg bg-surface-sunken px-3 py-2 text-label text-text-secondary wrap-anywhere">
      <p>{notice.text}</p>
      <FixCommand command={notice.command ?? null} />
    </div>
  );
}
