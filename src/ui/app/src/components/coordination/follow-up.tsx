/**
 * A FOLLOW-UP, WHERE A TICKET STANDS (DESIGN-SPEC §5.3): `Behind · follow-up EXE-563` in the warn
 * tone while the follow-up is open, then `Verified (r2) via EXE-563` once it finished verified.
 * The reference opens that ticket, which is in the same workspace as the ticket it follows up.
 */
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export function FollowUpHint({
  followUpRef,
  verifiedVia,
  revision,
  workspace,
  className,
}: {
  followUpRef?: string | null;
  verifiedVia?: string | null;
  /** The revision it was verified at: `r2`. */
  revision?: string | null;
  /** The workspace of the ticket followed up, which is the follow-up's too. */
  workspace?: string | null;
  className?: string;
}) {
  const session = useSession();
  const ref = verifiedVia ?? followUpRef;
  if (!ref) return null;
  const served = !!workspace && (session.mode === "hub" || session.workspaces.some((ws) => ws.slug === workspace));
  const link = (
    <button
      type="button"
      className="focus-ring rounded-sm font-mono text-foreground underline-offset-2 enabled:hover:underline"
      disabled={!served}
      onClick={(event) => {
        event.stopPropagation();
        if (workspace) session.open(workspace, ref);
      }}
      data-follow-up-ref={ref}
    >
      {ref}
    </button>
  );
  return verifiedVia ? (
    <span className={cn("text-caption text-text-secondary", className)} data-verified-via={verifiedVia}>
      Verified{revision ? ` (${revision})` : ""} via {link}
    </span>
  ) : (
    <span className={cn("text-caption text-[var(--plain-tight-fg)]", className)} data-follow-up={followUpRef}>
      Behind · follow-up {link}
    </span>
  );
}
