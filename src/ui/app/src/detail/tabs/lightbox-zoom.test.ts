import { describe, expect, it } from "vitest";
import {
  canHoldCompare,
  clampTransform,
  computeFitBox,
  fitTransform,
  rubberBand,
  shouldPixelate,
  toggleDoubleTapZoom,
  toggleFitActualZoom,
  trueZoomPercent,
  wheelZoomFactor,
  zoomAroundPoint,
  zoomToActual,
} from "./lightbox-zoom";

describe("lightbox zoom and pan math", () => {
  const phoneLarge = { stageW: 390, stageH: 600, naturalW: 780, naturalH: 1688 };
  const smallToast = { stageW: 390, stageH: 600, naturalW: 240, naturalH: 90 };

  it("fits large images to the stage and never upscales small images past 100%", () => {
    const big = computeFitBox(phoneLarge);
    expect(big.fitScale).toBeCloseTo(600 / 1688, 4);
    expect(big.fitH).toBeCloseTo(600, 1);
    expect(big.fitW).toBeLessThanOrEqual(390);
    expect(big.maxScale).toBeGreaterThanOrEqual(5);
    expect(big.maxScale).toBeLessThanOrEqual(8);

    const small = computeFitBox(smallToast);
    expect(small.fitScale).toBe(1);
    expect(small.fitW).toBe(240);
    expect(small.fitH).toBe(90);
    expect(trueZoomPercent(1, small.fitScale)).toBe(100);
  });

  it("zooms around the focal point without drifting the pixel under the finger", () => {
    const start = fitTransform(phoneLarge);
    const fx = 210;
    const fy = 420;
    const zoomed = zoomAroundPoint(start, 2.5, fx, fy, phoneLarge);
    expect(zoomed.s).toBe(2.5);
    // Point in image space before and after should remain close (subject to clamping)
    const imgYBefore = (fy - start.ty) / start.s;
    const imgYAfter = (fy - zoomed.ty) / zoomed.s;
    expect(Math.abs(imgYAfter - imgYBefore)).toBeLessThan(1);
  });

  it("clamps pan inside stage edges and centers axes narrower than the stage", () => {
    const clamped = clampTransform({ s: 2, tx: 500, ty: -9999 }, phoneLarge);
    expect(clamped.tx).toBeLessThanOrEqual(0);
    expect(clamped.ty).toBeGreaterThanOrEqual(phoneLarge.stageH - computeFitBox(phoneLarge).fitH * 2);

    const smallCentered = clampTransform({ s: 1, tx: 100, ty: 200 }, smallToast);
    expect(smallCentered.tx).toBe((390 - 240) / 2);
    expect(smallCentered.ty).toBe((600 - 90) / 2);
  });

  it("applies 0.35 rubber-band resistance outside bounds", () => {
    expect(rubberBand(50, 0, 100)).toBe(50);
    expect(rubberBand(-100, 0, 100)).toBeCloseTo(-35, 5);
    expect(rubberBand(200, 0, 100)).toBeCloseTo(135, 5);
  });

  it("toggles double-tap between fit and 2.5x, and HUD between fit and 100% natural", () => {
    const fit = fitTransform(phoneLarge);
    const tapped = toggleDoubleTapZoom(fit, 195, 300, phoneLarge);
    expect(tapped.s).toBe(2.5);
    const back = toggleDoubleTapZoom(tapped, 195, 300, phoneLarge);
    expect(back.s).toBe(1);

    const actual = toggleFitActualZoom(fit, phoneLarge);
    const pct = trueZoomPercent(actual.s, computeFitBox(phoneLarge).fitScale);
    expect(pct).toBe(100);
    expect(toggleFitActualZoom(actual, phoneLarge).s).toBe(1);

    const direct = zoomToActual(fit, phoneLarge);
    expect(trueZoomPercent(direct.s, computeFitBox(phoneLarge).fitScale)).toBe(100);
  });

  it("enables pixelated rendering at 400% natural and computes exponential wheel zoom", () => {
    expect(shouldPixelate(3.9, 1)).toBe(false);
    expect(shouldPixelate(4, 1)).toBe(true);
    expect(wheelZoomFactor(-100, false)).toBeGreaterThan(1);
    expect(wheelZoomFactor(100, false)).toBeLessThan(1);
    expect(wheelZoomFactor(-10, true)).toBeGreaterThan(wheelZoomFactor(-10, false));
  });

  it("holds compare zoom when natural dimensions match within 2%", () => {
    expect(canHoldCompare({ width: 390, height: 844 }, { width: 390, height: 844 })).toBe(true);
    expect(canHoldCompare({ width: 1000, height: 1000 }, { width: 1015, height: 990 })).toBe(true);
    expect(canHoldCompare({ width: 390, height: 844 }, { width: 1440, height: 900 })).toBe(false);
    expect(canHoldCompare(null, { width: 390, height: 844 })).toBe(false);
  });
});
