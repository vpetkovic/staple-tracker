/**
 * Shared interface contract between Graph engineering (state, layout, interaction,
 * full screen, performance) and Graph presentation (styles, nodes, bar, key, zoom,
 * peek/inspector) for STA-789.
 *
 * Neither builder edits this file in parallel so both compile against the exact
 * same seam.
 */
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import type { GraphEdgeKind, IssueStatus } from "@/lib/types";
import type { DoneMode, PlanningMode } from "./graph-planning";

/**
 * Unified 5-tier emphasis state applied to node wrappers and edge groups as
 * `data-graph-state="rest|lit|origin|dim"`.
 * Selected coexists with these states as a separate `data-graph-selected` attribute.
 */
export type GraphEmphasisState = "rest" | "lit" | "origin" | "dim";

/**
 * Semantic zoom level-of-detail on the canvas root (`data-graph-lod="near|mid|far"`).
 * Near: >= 68% zoom. Mid: 30%–68%. Far: < 30% (with hysteresis to avoid flapping).
 */
export type GraphLod = "near" | "mid" | "far";

/**
 * Containment nesting depth for opaque step-back surface tint (`data-graph-depth="0|1|2"`).
 */
export type GraphDepth = 0 | 1 | 2;

/**
 * Which surface embeds the shared GraphCanvas.
 */
export type GraphSurface = "graph" | "map" | "relations";

/** One upstream or downstream link item shown in the peek card / full-screen inspector. */
export interface GraphRelationItem {
  id: string;
  /** Canvas node id to focus/select when clicked (e.g. `STA-42` or `epic:STA-10`). */
  nodeId: string;
  workspace: string;
  title: string;
  status: IssueStatus;
  kind?: GraphEdgeKind;
  behind?: boolean;
  outside?: boolean;
  planned?: boolean;
  /** Whether the node currently exists on the canvas and can be walked to. */
  onCanvas: boolean;
}

/** Structured summary for the currently selected node (used by the bar and GraphPeek). */
export interface GraphSelectionInfo {
  /** Issue or epic identifier (e.g. `STA-232`). */
  id: string;
  /** React Flow node id (e.g. `STA-232` or `epic:STA-200`). */
  nodeId: string;
  workspace: string;
  title: string;
  status: IssueStatus;
  isEpic: boolean;
  outside?: boolean;
  planned?: boolean;
  estimate?: string | null;
  waitsOn: readonly GraphRelationItem[];
  waitingOn: readonly GraphRelationItem[];
  epicId?: string | null;
  epicTitle?: string | null;
  progress?: { done: number; total: number } | null;
  showWorkspace: boolean;
}

/** Hover tooltip data when pointing at an edge (14px hit width). */
export interface GraphEdgeHoverInfo {
  id: string;
  sourceId: string;
  targetId: string;
  kind: GraphEdgeKind;
  behind?: boolean;
  count?: number;
  throughHidden?: boolean;
  /** Human-readable relationship line, e.g. `STA-231 blocks STA-232`. */
  label: string;
  /** Canvas-frame-relative coordinates for the midpoint pill. */
  x: number;
  y: number;
}

/** Common emphasis & visual metadata passed into node `data` by GraphCanvas. */
export interface GraphNodePresentation {
  emphasis?: GraphEmphasisState;
  selected?: boolean;
  ready?: boolean;
  depth?: GraphDepth;
  done?: boolean;
  outside?: boolean;
  planned?: boolean;
  lod?: GraphLod;
}

/** Header-only pointer callbacks passed to `EpicContainerNode` so interior gaps stay inert. */
export interface EpicHeaderHandlers {
  onHeaderPointerEnter?: (containerId: string, event: PointerEvent<HTMLElement>) => void;
  onHeaderPointerLeave?: (containerId: string, event: PointerEvent<HTMLElement>) => void;
  onHeaderClick?: (containerId: string, event: MouseEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: (containerId: string, event: MouseEvent<HTMLElement>) => void;
}

/** Props for the unified 40px (48px in full screen) graph bar (`GraphToolbar.tsx`). */
export interface GraphBarProps {
  surface: GraphSurface;
  fullscreen: boolean;
  /** Record title shown on the left of the 48px bar in full screen (e.g. feature/milestone/ticket title). */
  fullscreenTitle?: string | null;
  onToggleFullscreen: () => void;
  counts: {
    tasks: number;
    links: number;
    epics: number;
  };
  selection: GraphSelectionInfo | null;
  onClearSelection: () => void;
  mode: PlanningMode;
  onMode: (mode: PlanningMode) => void;
  doneMode: DoneMode;
  onDoneMode: (mode: DoneMode) => void;
  hasTarget: boolean;
  asList: boolean;
  onAsList: (asList: boolean) => void;
  showListToggle?: boolean;
  keyOpen: boolean;
  onToggleKey: () => void;
  /** True when the Key has more than plain Blocks to explain (used for subtle indicator). */
  keyHasExtra?: boolean;
  minimapOpen: boolean;
  onToggleMinimap: () => void;
  showMinimapToggle?: boolean;
  onAutoArrange?: () => void;
  onCopyLink?: () => void;
  copied: string | null;
  onExport: (format: "svg" | "png") => void;
  /** Rendered inline on desktop/tablet, folded into `⋯` on phone. */
  epicsSlot?: ReactNode;
  /** Optional Relate action on Map / Relations; folded into `⋯` on phone. */
  relateSlot?: ReactNode;
  /** Optional Lanes toggle on coordinated milestone Map. */
  lanesSlot?: ReactNode;
  disabled?: boolean;
  /** Phone layout (< 640px): folds Epics, List, Relate into `⋯` and uses 44px touch targets. */
  compact?: boolean;
}

/** Props for `GraphZoomControls.tsx` (replaces React Flow's default Controls). */
export interface GraphZoomControlsProps {
  /** Current viewport zoom ratio (1 = 100%). */
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  disabled?: boolean;
}

/** Props for `GraphPeek.tsx` (compact peek card, full-screen 344px inspector, phone bottom sheet). */
export interface GraphPeekProps {
  selection: GraphSelectionInfo;
  variant: "peek" | "inspector" | "sheet";
  onOpenTask: (id: string) => void;
  onSelectNode: (nodeId: string) => void;
  onClose: () => void;
}
