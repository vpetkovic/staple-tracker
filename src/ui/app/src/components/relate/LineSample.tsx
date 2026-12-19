import type { RelationChoice } from "../../../../../core/coordination/relation-questions.js";

export const checkpointState = {
  met: "Met", reverify: "To re-verify", unmet: "Not met", changed: "Checkpoint changed, relink",
};

export function LineSample({ type }: { type: RelationChoice }) {
  return <svg width="32" height="12" viewBox="0 0 32 12" aria-hidden="true" className="shrink-0 text-text-secondary">
    <path d="M1 6h30" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
      strokeDasharray={type === "verified-with" ? "5 4" : type === "may-affect" ? "1 4" : undefined} />
    {type === "contract" && <rect x="10" y="2" width="12" height="8" rx="4" stroke="currentColor" className="fill-surface-raised" />}
  </svg>;
}
