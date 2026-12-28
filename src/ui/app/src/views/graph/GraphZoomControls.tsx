/**
 * The canvas's zoom control (STA-789): −, the zoom as a number, +, and Fit in a word.
 *
 * It replaces React Flow's Controls, whose fit icon looks like full screen and only zooms out.
 * The number is a readout, not a field: it says where you are, in tabular figures so it does not
 * jitter while a pinch runs. On touch every button is drawn at 26px and reached at 44px through
 * an invisible area (graph.css §9). React Flow's attribution stays, small, under it.
 */
import { useEffect, useState } from "react";
import { useReactFlow, useStoreApi } from "@xyflow/react";
import { Minus, Plus } from "lucide-react";
import type { GraphZoomControlsProps } from "./graph-contract";

/** `0.684` reads `68%`. Exported so the rounding is tested once. */
export function zoomPercent(zoom: number): string {
  return `${Math.round((Number.isFinite(zoom) ? zoom : 1) * 100)}%`;
}

export function GraphZoomControls({ zoom, onZoomIn, onZoomOut, onFit, disabled = false }: GraphZoomControlsProps) {
  return (
    <div role="group" aria-label="Zoom" className="staple-graph-float staple-graph-chrome staple-graph-zoom" data-graph-zoom="">
      <button type="button" aria-label="Zoom out" title="Zoom out (−)" aria-keyshortcuts="-" onClick={onZoomOut} disabled={disabled}>
        <Minus aria-hidden />
      </button>
      <span className="staple-zoom-pct grid h-[26px] min-w-11 place-items-center px-1 text-[12px] text-text-secondary tabular-nums" aria-live="polite" aria-label={`Zoom ${zoomPercent(zoom)}`} data-graph-zoom-level="">
        {zoomPercent(zoom)}
      </span>
      <button type="button" aria-label="Zoom in" title="Zoom in (+)" aria-keyshortcuts="+" onClick={onZoomIn} disabled={disabled}>
        <Plus aria-hidden />
      </button>
      <span className="staple-graph-divider" aria-hidden />
      <button type="button" className="staple-zoom-fit" title="Fit everything (1)" aria-keyshortcuts="1" onClick={onFit} disabled={disabled} data-graph-fit="">
        Fit
      </button>
    </div>
  );
}

/** Subscribe only the readout to continuous zoom. Coalesce the wheel stream to 10Hz. */
export function CanvasZoomControls(props: Omit<GraphZoomControlsProps, "zoom">) {
  const flow = useReactFlow();
  const store = useStoreApi();
  const [zoom, setZoom] = useState(flow.getZoom);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = store.subscribe((next, previous) => {
      if (next.transform[2] === previous.transform[2] || timer) return;
      timer = setTimeout(() => { timer = undefined; setZoom(flow.getZoom()); }, 100);
    });
    setZoom(flow.getZoom());
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [flow, store]);
  return <GraphZoomControls zoom={zoom} {...props} />;
}
