import { describe, expect, it } from "vitest";
import { isIos, preventFocusZoom, withoutFocusZoom } from "./no-focus-zoom";

const IPHONE = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", platform: "iPhone", maxTouchPoints: 5 };
const IPAD = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", platform: "MacIntel", maxTouchPoints: 5 };
const MAC = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", platform: "MacIntel", maxTouchPoints: 0 };
const ANDROID = { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130 Mobile", platform: "Linux armv81", maxTouchPoints: 5 };

/** The one tag the function reads, and nothing else of a document. */
function page(content: string | null) {
  const meta = content === null ? null : { content };
  return { meta, doc: { querySelector: () => meta } as unknown as Document };
}

describe("a field taking focus does not zoom the page", () => {
  it("knows an iPhone and an iPad from a Mac and an Android phone", () => {
    expect(isIos(IPHONE)).toBe(true);
    expect(isIos(IPAD)).toBe(true);
    expect(isIos(MAC)).toBe(false);
    expect(isIos(ANDROID)).toBe(false);
  });

  it("adds the limit once and keeps everything else the viewport says", () => {
    const viewport = "width=device-width, initial-scale=1, viewport-fit=cover";
    expect(withoutFocusZoom(viewport)).toBe(`${viewport}, maximum-scale=1`);
    expect(withoutFocusZoom(withoutFocusZoom(viewport))).toBe(`${viewport}, maximum-scale=1`);
  });

  it("limits the viewport on iOS only, so Android keeps pinch-zoom", () => {
    const viewport = "width=device-width, initial-scale=1, viewport-fit=cover";
    const ios = page(viewport);
    preventFocusZoom(ios.doc, IPHONE as Navigator);
    expect(ios.meta!.content).toBe(`${viewport}, maximum-scale=1`);
    for (const other of [ANDROID, MAC]) {
      const untouched = page(viewport);
      preventFocusZoom(untouched.doc, other as Navigator);
      expect(untouched.meta!.content).toBe(viewport);
    }
    // No viewport tag: nothing to do, and nothing thrown.
    expect(() => preventFocusZoom(page(null).doc, IPHONE as Navigator)).not.toThrow();
  });
});
