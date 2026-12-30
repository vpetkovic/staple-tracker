/**
 * The icon each Settings section wears in the sheet's list — the same icon a matching view
 * wears in the rail where there is one (Usage). An unknown section gets the generic sliders.
 */
import type { LucideIcon } from "lucide-react";
import { Plug, Puzzle, BatteryMedium, FlaskConical, CircleArrowUp, CircleDashed, Cloud, FolderKanban, HardDrive, ListOrdered, Monitor, MonitorSmartphone, PanelLeft, RefreshCw, Shapes, SlidersHorizontal, Users, Workflow } from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  integrations: Plug,
  plugins: Puzzle,
  cloud: Cloud,
  "hub-registry": HardDrive,
  telemetry: BatteryMedium,
  machine: Monitor,
  navigation: PanelLeft,
  updates: CircleArrowUp,
  computers: MonitorSmartphone,
  statuses: CircleDashed,
  kinds: Shapes,
  queue: ListOrdered,
  flows: Workflow,
  "workspace-cloud": RefreshCw,
  members: Users,
  projects: FolderKanban,
  labs: FlaskConical,
};

export function settingsIcon(id: string): LucideIcon {
  return ICONS[id] ?? SlidersHorizontal;
}
