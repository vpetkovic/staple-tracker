/**
 * Landing on the group a Usage chip asked for (`landOnTelemetryAnchor`), against a scripted
 * page: frames and timers run when the test says, and the "elements" record what was done to
 * them. The suite has no jsdom (vitest.config.ts), so the page is passed in.
 */
import { describe, expect, it, vi } from "vitest";
import { ANCHOR_RING_MS, landOnTelemetryAnchor, type AnchorLandingEnv } from "./TelemetrySection";

function scriptedPage({ reducedMotion = false }: { reducedMotion?: boolean } = {}) {
  const frames = new Map<number, () => void>();
  const timers = new Map<number, () => void>();
  const present = new Map<string, HTMLElement>();
  const asked: string[] = [];
  let next = 1;
  const env: AnchorLandingEnv = {
    find: (selector) => {
      asked.push(selector);
      return present.get(selector) ?? null;
    },
    frame: (run) => (frames.set(next, run), next++),
    cancelFrame: (id) => void frames.delete(id),
    later: (run) => (timers.set(next, run), next++),
    cancelLater: (id) => void timers.delete(id),
    reducedMotion: () => reducedMotion,
  };
  const element = () => ({ style: { outline: "", outlineOffset: "", borderRadius: "" }, dataset: {} as Record<string, string>, closest: vi.fn(), scrollIntoView: vi.fn() });
  const drain = (queue: Map<number, () => void>) => {
    const runs = [...queue.values()];
    queue.clear();
    for (const run of runs) run();
  };
  return {
    env,
    asked,
    frames,
    timers,
    add: (id: string) => {
      const el = element();
      present.set(`[data-telemetry-section] [data-testid="${id}"]`, el as unknown as HTMLElement);
      return el;
    },
    nextFrame: () => drain(frames),
    runTimers: () => drain(timers),
  };
}

describe("landing on the group that was asked for", () => {
  it("scrolls the group to the top of the pane and rings it, then takes the ring off", () => {
    const page = scriptedPage();
    const hubs = page.add("telemetry-proxies");
    landOnTelemetryAnchor("telemetry-proxies", page.env);
    // Nothing before the panel's next frame.
    expect(hubs.scrollIntoView).not.toHaveBeenCalled();
    page.nextFrame();
    expect(page.asked).toEqual(['[data-telemetry-section] [data-testid="telemetry-proxies"]']);
    expect(hubs.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(hubs.style).toEqual({ outline: "2px solid var(--ring)", outlineOffset: "4px", borderRadius: "var(--radius)" });
    expect(hubs.dataset).toHaveProperty("telemetryLanded");
    page.runTimers();
    expect(hubs.style).toEqual({ outline: "", outlineOffset: "", borderRadius: "" });
    expect(hubs.dataset).not.toHaveProperty("telemetryLanded");
    expect(ANCHOR_RING_MS).toBe(1_200);
  });

  it("jumps without the smooth scroll when motion is reduced", () => {
    const page = scriptedPage({ reducedMotion: true });
    const hubs = page.add("telemetry-proxies");
    landOnTelemetryAnchor("telemetry-proxies", page.env);
    page.nextFrame();
    expect(hubs.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
  });

  it("looks once more on the next frame for the hook rows, and then gives up", () => {
    const page = scriptedPage();
    landOnTelemetryAnchor("telemetry-hooks", page.env);
    page.nextFrame();
    // The hook rows draw a frame after the panel.
    const hooks = page.add("telemetry-hooks");
    page.nextFrame();
    expect(hooks.scrollIntoView).toHaveBeenCalledTimes(1);

    const missing = scriptedPage();
    landOnTelemetryAnchor("telemetry-hooks", missing.env);
    missing.nextFrame();
    missing.nextFrame();
    expect(missing.asked).toHaveLength(2);
    expect(missing.frames.size).toBe(0);
    expect(missing.timers.size).toBe(0);
  });

  it("cancelled (the section closed, or StrictMode's first run), it does nothing more and leaves no ring", () => {
    const early = scriptedPage();
    const hubs = early.add("telemetry-proxies");
    landOnTelemetryAnchor("telemetry-proxies", early.env)();
    early.nextFrame();
    expect(hubs.scrollIntoView).not.toHaveBeenCalled();

    const ringed = scriptedPage();
    const group = ringed.add("telemetry-proxies");
    const cancel = landOnTelemetryAnchor("telemetry-proxies", ringed.env);
    ringed.nextFrame();
    cancel();
    expect(group.style.outline).toBe("");
    expect(ringed.timers.size).toBe(0);
  });
});
