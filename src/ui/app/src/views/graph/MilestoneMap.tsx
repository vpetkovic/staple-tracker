import { FastForward } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import type { CanvasCheckpoint } from "./graph-lanes";

export const MilestoneMap = createContext<{
  checkpoint: (pill: CanvasCheckpoint, trigger: ReactNode) => ReactNode;
  usedBy: (workspace: string, identifier: string) => ReactNode;
  /** The tooltip of a node built speculatively (its stream card's `speculative` cue), else null. */
  speculative?: (workspace: string, identifier: string) => string | null;
} | null>(null);

/** A speculative node's fast-forward glyph (DESIGN-SPEC §4.4): neutral, with what it is built against. */
export function MapSpeculative({ node }: { node: { workspace: string; id: string } }) {
  const title = useContext(MilestoneMap)?.speculative?.(node.workspace, node.id) ?? null;
  if (!title) return null;
  return (
    <span className="inline-flex shrink-0 text-text-tertiary" title={title} data-map-speculative={node.id}>
      <FastForward aria-hidden className="size-3" />
      <span className="sr-only">{title}</span>
    </span>
  );
}

export function MapUsage({ node }: { node: { workspace: string; id: string } }) {
  return useContext(MilestoneMap)?.usedBy(node.workspace, node.id);
}
