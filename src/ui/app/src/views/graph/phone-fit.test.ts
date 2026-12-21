import { describe, expect, it } from "vitest";
import { frameViewport, workAnchor, zoomLevel, PHONE_MIN_ZOOM } from "./phone-fit";
import { expandedCanvasShape } from "./graph-canvas";

describe("readable first frame", () => {
  const bounds = { x: 20, y: 40, width: 5000, height: 2500 };
  const card = { x: 2140, y: 1040, width: 208, height: 62 };

  it("centres everything when it already fits at reading size", () => {
    expect(frameViewport({ x: 10, y: 10, width: 600, height: 400 }, 800, 600, card))
      .toEqual({ x: 90, y: 90, zoom: 1 });
  });

  it("keeps the active card readable and centred on phone and tablet", () => {
    for (const width of [360, 390, 768]) {
      const view = frameViewport(bounds, width, 600, card, undefined, { compact: width < 640 });
      expect(view.zoom).toBe(width < 720 ? PHONE_MIN_ZOOM : 1);
      expect(view.x + (card.x + card.width / 2) * view.zoom).toBeCloseTo(width / 2);
    }
  });

  it("frames the whole active epic when that fits readably", () => {
    const epic = { x: 2000, y: 900, width: 1050, height: 600 };
    const view = frameViewport(bounds, 900, 600, card, epic);
    expect(view.zoom).toBeGreaterThanOrEqual(0.68);
    expect(view.x + (epic.x + epic.width) * view.zoom).toBeLessThan(900);
    expect(view.x + epic.x * view.zoom).toBeGreaterThan(0);
  });

  it("falls back to the ready card inside an oversized epic", () => {
    expect(frameViewport(bounds, 390, 500, card, bounds)).toEqual(frameViewport(bounds, 390, 500, card));
  });

  it("fits the complete drawing when no anchor was requested", () => {
    const fit = frameViewport(bounds, 800, 600);
    expect(fit.zoom).toBeLessThan(0.3);
    expect(fit.x + (bounds.x + bounds.width) * fit.zoom).toBeLessThan(800);
  });
});

it("frames the largest ready epic ahead of outside work and a done band", () => {
  const nodes = ["outside", "old", "one", "two", "three"].map((id, i) => ({
    id, title: id, workspace: "ws", parent: i >= 3 ? "large" : "small",
    status: i === 1 ? "done" as const : "todo" as const, outside: i === 0 ? true as const : undefined,
  }));
  const shape = expandedCanvasShape(nodes, []);
  expect(workAnchor(shape.nodes, shape.containment.parentOf, new Set(["one", "three"]))).toBe("three");
  const bounds = { x: 0, y: 0, width: 3000, height: 1800 };
  const active = { x: 2700, y: 1100, width: 208, height: 62 };
  const view = frameViewport(bounds, 390, 500, active, undefined, { compact: true });
  expect(view.zoom).toBe(PHONE_MIN_ZOOM);
  expect(active.x * view.zoom + view.x).toBeGreaterThan(0);
  expect(frameViewport(bounds, 390, 500).zoom).toBeLessThan(0.3);
});

it("uses hysteresis on both sides of each semantic zoom threshold", () => {
  expect(zoomLevel(0.68)).toBe("near");
  expect(zoomLevel(0.30)).toBe("mid");
  expect(zoomLevel(0.67, "near")).toBe("near");
  expect(zoomLevel(0.69, "mid")).toBe("mid");
  expect(zoomLevel(0.29, "mid")).toBe("mid");
  expect(zoomLevel(0.32, "far")).toBe("far");
  expect(zoomLevel(0.72, "far")).toBe("near");
});

it("fits all nine blockers in a 675px desktop Connections drawer without phone magnification", () => {
  const bounds = { x: 24, y: 24, width: 510, height: 900 };
  const focus = { x: 326, y: 440, width: 208, height: 62 };
  const view = frameViewport(bounds, 675, 440, focus, undefined, { compact: false, ticket: true });
  expect(view.zoom).toBeCloseTo(440 / (900 * 1.15));
  expect(view.y + bounds.y * view.zoom).toBeGreaterThan(0);
  expect(view.y + (bounds.y + bounds.height) * view.zoom).toBeLessThan(440);
  expect(frameViewport(bounds, 675, 440, focus, undefined, { compact: false }).zoom).toBe(1);
});

it("frames a long 6-rank desktop Connections chain around the focal ticket instead of dropping to far LOD", () => {
  const longChain = { x: 24, y: 24, width: 1900, height: 400 };
  const focus = { x: 1650, y: 180, width: 208, height: 62 };
  const view = frameViewport(longChain, 675, 426, focus, undefined, { compact: false, ticket: true });
  expect(view.zoom).toBe(0.85);
  expect(view.x + (focus.x + focus.width) * view.zoom).toBeLessThanOrEqual(675);
});
