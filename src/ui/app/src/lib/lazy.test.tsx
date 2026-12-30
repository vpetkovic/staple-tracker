/**
 * lib/lazy.ts: a lazy surface shows its fallback until its chunk has arrived and after that
 * renders in the same pass as anything else, so a dialog opened after the idle preload
 * appears at once. It never suspends, so no Suspense boundary is needed around it.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { lazyNamed, preloadLazySurfaces, preloadView, registerViewPreloaders } from "./lazy";

const Panel = ({ label }: { label: string }) => <p data-panel="">{label}</p>;

describe("lazyNamed", () => {
  it("shows the fallback until the chunk arrives, then renders without waiting", async () => {
    let loads = 0;
    const lazyPanel = lazyNamed(
      async () => {
        loads += 1;
        return { Panel };
      },
      "Panel",
      <i data-loading="" />,
    );
    expect(renderToStaticMarkup(<lazyPanel.Component label="ready" />)).toBe("<i data-loading=\"\"></i>");
    await lazyPanel.preload();
    expect(renderToStaticMarkup(<lazyPanel.Component label="ready" />)).toBe('<p data-panel="">ready</p>');
    await lazyPanel.preload();
    expect(loads).toBe(1);
  });

  it("is fetched by the idle preload, and a failed fetch is tried again", async () => {
    let attempts = 0;
    const flaky = lazyNamed(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
      return { Panel };
    }, "Panel");
    preloadLazySurfaces();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(attempts).toBe(1);
    expect(renderToStaticMarkup(<flaky.Component label="again" />)).toBe("");
    await flaky.preload();
    expect(attempts).toBe(2);
    expect(renderToStaticMarkup(<flaky.Component label="again" />)).toBe('<p data-panel="">again</p>');
  });

  it("preloads only the requested view via preloadView without touching other views", async () => {
    let graphLoads = 0;
    let planLoads = 0;
    registerViewPreloaders({
      "test-graph": async () => {
        graphLoads += 1;
      },
      "test-plan": async () => {
        planLoads += 1;
      },
    });
    preloadView("test-graph");
    preloadView("unknown-view");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(graphLoads).toBe(1);
    expect(planLoads).toBe(0);
  });
});
