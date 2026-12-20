import { createContext, useContext, type ReactNode } from "react";
import type { CanvasCheckpoint } from "./graph-lanes";

export const MilestoneMap = createContext<{
  checkpoint: (pill: CanvasCheckpoint, trigger: ReactNode) => ReactNode;
  usedBy: (workspace: string, identifier: string) => ReactNode;
} | null>(null);

export function MapUsage({ node }: { node: { workspace: string; id: string } }) {
  return useContext(MilestoneMap)?.usedBy(node.workspace, node.id);
}
