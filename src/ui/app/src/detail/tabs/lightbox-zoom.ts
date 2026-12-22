/**
 * Pure zoom, pan, rubber-band, and compare-hold math for the image lightbox.
 *
 * State is `{ s, tx, ty }` with `transform: translate3d(tx, ty, 0) scale(s)` and
 * `transform-origin: 0 0` on the fitted image box inside the stage. `s = 1` is
 * contain-fit (never upscaling small images past their natural pixel size).
 */

export interface StageDimensions {
  stageW: number;
  stageH: number;
  naturalW: number;
  naturalH: number;
}

export interface FitBox {
  fitScale: number;
  fitW: number;
  fitH: number;
  maxScale: number;
}

export interface LightboxTransform {
  s: number;
  tx: number;
  ty: number;
}

export const DOUBLE_TAP_SCALE = 2.5;
export const KEYBOARD_STEP_FACTOR = 1.5;
export const RUBBER_BAND_RESISTANCE = 0.35;
export const MIN_PINCH_RUBBER_SCALE = 0.8;
export const MAX_PINCH_RUBBER_FACTOR = 1.15;
export const SWIPE_COMMIT_RATIO = 0.22;
export const SWIPE_COMMIT_VELOCITY = 0.5;
export const DISMISS_COMMIT_PX = 120;
export const DISMISS_COMMIT_VELOCITY = 0.6;
export const COMPARE_HOLD_TOLERANCE = 0.02;

/** Compute contain-fit geometry without upscaling images smaller than the stage. */
export function computeFitBox(dims: StageDimensions): FitBox {
  const { stageW, stageH, naturalW, naturalH } = dims;
  if (stageW <= 0 || stageH <= 0 || naturalW <= 0 || naturalH <= 0) {
    return { fitScale: 1, fitW: Math.max(0, stageW), fitH: Math.max(0, stageH), maxScale: 5 };
  }
  const fitScale = Math.min(1, stageW / naturalW, stageH / naturalH);
  const fitW = naturalW * fitScale;
  const fitH = naturalH * fitScale;
  const twoHundredNatural = fitScale > 0 ? 2 / fitScale : 5;
  const maxScale = Math.min(8, Math.max(5, twoHundredNatural));
  return { fitScale, fitW, fitH, maxScale };
}

export function fitTransform(dims: StageDimensions): LightboxTransform {
  const { fitW, fitH } = computeFitBox(dims);
  return {
    s: 1,
    tx: (dims.stageW - fitW) / 2,
    ty: (dims.stageH - fitH) / 2,
  };
}

export function rubberBand(value: number, min: number, max: number, resistance = RUBBER_BAND_RESISTANCE): number {
  if (value < min) return min + (value - min) * resistance;
  if (value > max) return max + (value - max) * resistance;
  return value;
}

/** Clamp pan offsets to the stage edges (or center the axis if the image is smaller). */
export function clampTransform(
  t: LightboxTransform,
  dims: StageDimensions,
  options?: { rubber?: boolean },
): LightboxTransform {
  const { fitW, fitH, maxScale } = computeFitBox(dims);
  const s = options?.rubber
    ? Math.max(MIN_PINCH_RUBBER_SCALE, Math.min(maxScale * MAX_PINCH_RUBBER_FACTOR, t.s))
    : Math.max(1, Math.min(maxScale, t.s));
  const scaledW = fitW * s;
  const scaledH = fitH * s;

  let tx: number;
  if (scaledW <= dims.stageW) {
    const center = (dims.stageW - scaledW) / 2;
    tx = options?.rubber ? rubberBand(t.tx, center, center) : center;
  } else {
    const minX = dims.stageW - scaledW;
    tx = options?.rubber ? rubberBand(t.tx, minX, 0) : Math.max(minX, Math.min(0, t.tx));
  }

  let ty: number;
  if (scaledH <= dims.stageH) {
    const center = (dims.stageH - scaledH) / 2;
    ty = options?.rubber ? rubberBand(t.ty, center, center) : center;
  } else {
    const minY = dims.stageH - scaledH;
    ty = options?.rubber ? rubberBand(t.ty, minY, 0) : Math.max(minY, Math.min(0, t.ty));
  }

  return { s, tx, ty };
}

/** Scale around a stage focal point `(fx, fy)`. */
export function zoomAroundPoint(
  current: LightboxTransform,
  nextScale: number,
  fx: number,
  fy: number,
  dims: StageDimensions,
  options?: { rubber?: boolean },
): LightboxTransform {
  const { maxScale } = computeFitBox(dims);
  let targetS = nextScale;
  if (options?.rubber) {
    if (targetS < 1) {
      targetS = Math.max(MIN_PINCH_RUBBER_SCALE, 1 + (targetS - 1) * RUBBER_BAND_RESISTANCE);
    } else if (targetS > maxScale) {
      targetS = Math.min(maxScale * MAX_PINCH_RUBBER_FACTOR, maxScale + (targetS - maxScale) * RUBBER_BAND_RESISTANCE);
    }
  } else {
    targetS = Math.max(1, Math.min(maxScale, targetS));
  }
  const ratio = current.s > 0 ? targetS / current.s : 1;
  const tx = fx - (fx - current.tx) * ratio;
  const ty = fy - (fy - current.ty) * ratio;
  return clampTransform({ s: targetS, tx, ty }, dims, options);
}

/** Double-tap / double-click toggles fit <-> 2.5x at the pressed point. */
export function toggleDoubleTapZoom(
  current: LightboxTransform,
  fx: number,
  fy: number,
  dims: StageDimensions,
): LightboxTransform {
  if (current.s > 1.02) return fitTransform(dims);
  return zoomAroundPoint(current, DOUBLE_TAP_SCALE, fx, fy, dims);
}

/** Pressing the HUD percentage toggles Fit <-> 100% natural (or 2.5x if already >= 100%). */
export function toggleFitActualZoom(current: LightboxTransform, dims: StageDimensions): LightboxTransform {
  if (current.s > 1.02) return fitTransform(dims);
  const { fitScale, maxScale } = computeFitBox(dims);
  const actualScale = fitScale > 0 && fitScale < 0.98 ? Math.min(maxScale, 1 / fitScale) : DOUBLE_TAP_SCALE;
  return zoomAroundPoint(current, actualScale, dims.stageW / 2, dims.stageH / 2, dims);
}

/** Set zoom directly to 100% natural pixels (keyboard `1`). */
export function zoomToActual(current: LightboxTransform, dims: StageDimensions): LightboxTransform {
  const { fitScale, maxScale } = computeFitBox(dims);
  const actualScale = fitScale > 0 ? Math.max(1, Math.min(maxScale, 1 / fitScale)) : 1;
  return zoomAroundPoint(current, actualScale, dims.stageW / 2, dims.stageH / 2, dims);
}

/** True pixel zoom percentage (displayed px / natural px * 100). */
export function trueZoomPercent(scale: number, fitScale: number): number {
  return Math.max(1, Math.round(scale * fitScale * 100));
}

/** At 400% natural and above, render crisp pixels instead of bilinear blur. */
export function shouldPixelate(scale: number, fitScale: number): boolean {
  return scale * fitScale >= 4;
}

/** Smooth exponential wheel / trackpad-pinch scale multiplier. */
export function wheelZoomFactor(deltaY: number, ctrlKey: boolean): number {
  const factor = ctrlKey ? 0.01 : 0.0015;
  return Math.exp(-deltaY * factor);
}

/** Keep zoom & pan when stepping between Before/After pairs of matching dimensions (within 2%). */
export function canHoldCompare(
  prev: { width: number; height: number } | null,
  next: { width: number; height: number } | null,
): boolean {
  if (!prev || !next) return false;
  if (prev.width <= 0 || prev.height <= 0 || next.width <= 0 || next.height <= 0) return false;
  const dw = Math.abs(prev.width - next.width) / prev.width;
  const dh = Math.abs(prev.height - next.height) / prev.height;
  return dw <= COMPARE_HOLD_TOLERANCE && dh <= COMPARE_HOLD_TOLERANCE;
}
