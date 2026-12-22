/**
 * The detail as a full-screen sheet on a phone — drawer.ts's `presentationFor`, the panel's
 * sheet chrome, and the stylesheet that makes it a sheet (dvh, safe-area insets, momentum
 * scroll). The desktop's drawer and page are pinned unchanged beside it.
 *
 * The overlay itself portals through Radix, which a static render does not draw, so the
 * panel is rendered directly with the presentation the mount would hand it.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SessionContext } from "@/lib/session";
import * as resources from "@/lib/useStaple";
import { fakeSession } from "@/views/fake-session";
import { detail, issue } from "./detail-fixture";
import { panelClass, presentationFor, SHEET_BELOW, type DetailPresentation } from "./drawer";
import { IssueDetailPanel } from "./IssueDetailPanel";

const noop = () => {};

function panel(presentation: DetailPresentation | undefined, mode: "drawer" | "full" = "drawer", history = false): string {
  return renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession()}>
      <IssueDetailPanel
        selection={{ workspace: "staple", ref: "STA-60" }}
        mode={mode}
        presentation={presentation}
        onToggleMode={noop}
        nav={{ prev: { workspace: "staple", ref: "APP-1" }, next: { workspace: "staple", ref: "APP-3" }, index: 14, total: 51 }}
        back={history ? { label: "Parent", onClick: noop } : undefined}
        onRecord={noop}
        onNavigate={noop}
        onClose={noop}
        onAuthError={noop}
      />
    </SessionContext.Provider>,
  );
}

describe("presentationFor — a sheet below 768px, the reader's own mode above", () => {
  it("is a sheet on every phone width, whatever the stored mode", () => {
    for (const width of [320, 360, 390, 430, 767]) {
      expect(presentationFor(width, "drawer"), `${width}`).toBe("sheet");
      expect(presentationFor(width, "full"), `${width}`).toBe("sheet");
    }
  });

  it("keeps the drawer or the page from 768px up — the desktop is unchanged", () => {
    expect(SHEET_BELOW).toBe(768);
    expect(presentationFor(768, "drawer")).toBe("drawer");
    expect(presentationFor(1440, "full")).toBe("full");
    expect(panelClass("drawer")).toBe("inset-y-0 right-0 w-[min(46rem,94vw)] border-l");
    expect(panelClass("full")).toBe("inset-0");
  });

  it("pins the sheet to the viewport edges, not to a drawer width", () => {
    expect(panelClass("sheet")).toBe("inset-x-0 top-0");
    expect(panelClass("sheet")).not.toContain("w-[");
  });
});

describe("the sheet's chrome", () => {
  it("leads with a Back control and drops the expand toggle and the X", () => {
    const sheet = panel("sheet");
    expect(sheet).toContain("data-detail-back");
    expect(sheet).toContain('aria-label="Back to the list"');
    expect(sheet).toContain(">Back<");
    expect(sheet).not.toContain("Expand to full screen");
    expect(sheet).not.toContain('aria-label="Close detail"');
    expect(sheet).toContain('data-detail-bar="sheet"');
  });

  function loadedSheet(data = detail(), history = false) {
    const read = vi.spyOn(resources, "useResource").mockReturnValueOnce({ data, loading: false, error: undefined, reload: noop });
    try {
      return panel("sheet", "drawer", history);
    } finally {
      read.mockRestore();
    }
  }

  it("keeps only navigation in the bar, with the primary, comment and more actions together below the scroll area", () => {
    const sheet = loadedSheet(detail({ issue: issue({ kind: "epic" }) }), true);
    const bar = sheet.slice(0, sheet.indexOf("staple-detail-scroll"));
    expect(bar).toContain("data-detail-history-back");
    expect(bar).toContain(">15 of 51<");
    expect(bar).toContain('data-detail-nav="prev"');
    expect(bar).toContain('data-detail-nav="next"');
    expect(bar.match(/<button /g)).toHaveLength(3);
    expect(sheet).toContain("data-detail-open-page");
    expect(sheet).toContain('aria-label="Close detail"');
    expect(sheet.match(/data-overflow-menu/g)).toHaveLength(1);
    const dock = sheet.slice(sheet.indexOf("data-detail-actionbar"));
    expect(dock).toMatch(/data-primary="done".*data-dock-comment="".*data-overflow-menu=""/s);
    expect(dock).toContain('aria-label="Write a comment"');
  });

  it("offers approval at a pending gate and keeps the review checklist on the sheet", () => {
    const sheet = loadedSheet(detail({
      issue: issue({ kind: "epic", status: "awaiting_approval" }),
      gate: { state: "pending", owner: "VP", requestedBy: "Ada", requestedAt: "2026-09-02T10:00:00Z", resolvedAt: null, resolvedBy: null },
    }));
    expect(sheet).toContain('aria-label="Review gate"');
    expect(sheet).toMatch(/data-detail-actionbar="".*data-primary="review"[^>]*>.*?Approve…<\/button>/s);
  });

  it("leaves the drawer's controls exactly as they were", () => {
    for (const markup of [panel(undefined), panel("drawer")]) {
      expect(markup).not.toContain("data-detail-back");
      expect(markup).toContain('aria-label="Expand to full screen"');
      expect(markup).toContain('aria-label="Close detail"');
    }
    expect(panel("full", "full")).toContain('aria-label="Collapse to drawer"');
  });

  it("scrolls in one marked container the sheet rules can reach", () => {
    expect(panel("sheet")).toContain("staple-detail-scroll");
  });
});

describe("while the ticket loads", () => {
  for (const presentation of ["drawer", "sheet"] as const) {
    it(`keeps the bar and draws the header as three skeleton lines, so nothing jumps (${presentation})`, () => {
      const markup = panel(presentation);
      expect(markup).toContain("data-detail-nav");
      const loading = /<div role="status"[^>]*data-detail-loading=""[\s\S]*$/.exec(markup)?.[0] ?? "";
      expect(loading).toContain('aria-live="polite"');
      // A title line, a status row (pill and sentence) and a facts line.
      expect(loading.match(/data-slot="skeleton"/g)!.length).toBeGreaterThanOrEqual(3);
      expect(loading).toContain(presentation === "sheet" ? "h-[26px]" : "h-[30px]");
      expect(markup.indexOf("data-detail-nav")).toBeLessThan(markup.indexOf("data-detail-loading"));
    });
  }
});

describe("the sheet's stylesheet — dvh, safe areas, momentum scroll", () => {
  const CSS = readFileSync(new URL("./detail.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) =>
    new RegExp(`${selector.replace(/[[\]().="]/g, (c) => `\\${c}`)}\\s*{([^}]*)}`).exec(CSS)?.[1] ?? "";

  it("takes the dynamic viewport height, with 100vh only as the fallback before it", () => {
    const sheet = rule('.staple-detail-panel[data-mode="sheet"]');
    expect(sheet).toMatch(/height:\s*100vh;\s*height:\s*100dvh/);
  });

  it("pads for the notch and the home indicator on all four sides", () => {
    const sheet = rule('.staple-detail-panel[data-mode="sheet"]');
    for (const side of ["top", "right", "bottom", "left"]) {
      expect(sheet).toContain(`padding-${side}: env(safe-area-inset-${side}`);
    }
  });

  it("scrolls with momentum and keeps the scroll inside the sheet", () => {
    const scroller = rule('.staple-detail-panel[data-mode="sheet"] .staple-detail-scroll');
    expect(scroller).toMatch(/-webkit-overflow-scrolling:\s*touch/);
    expect(scroller).toMatch(/overscroll-behavior:\s*contain/);
  });

  it("puts a record Map's zoom controls at the canvas's top on a phone, where they are on screen", () => {
    const phone = /@media \(max-width: 767\.98px\)\s*{([\s\S]*?)}\s*}/.exec(CSS.slice(CSS.indexOf(".staple-map-canvas")))?.[1] ?? "";
    expect(phone).toContain(".staple-map-canvas .react-flow__controls");
    expect(phone).toMatch(/top:\s*0;\s*bottom:\s*auto/);
  });

  it("draws the Properties sheet one 40px row per property, values at 15px and fields at 16px", () => {
    const row = rule('[data-property-list="sheet"] > .staple-property-row');
    expect(row).toMatch(/min-height:\s*40px/);
    expect(row).toMatch(/grid-template-columns:\s*104px/);
    expect(rule('[data-property-list="sheet"] input')).toMatch(/font-size:\s*16px/);
  });

  it("scrolls the tab strip inside itself so the sheet never scrolls sideways", () => {
    expect(rule('.staple-detail-panel[data-mode="sheet"] .staple-detail-tabstrip')).toMatch(/overflow-x:\s*auto/);
  });
});
