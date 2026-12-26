/** The share sheet: when it is offered, what goes with the picture, and what each way out of it says. */
import { describe, expect, it, vi } from "vitest";
import { buildChapters, SHOW_ALL } from "./chapters";
import { wrappedSample } from "./fixtures";
import { summaryPoster } from "./poster";
import { fontsFor } from "./poster-export";
import { canShareFiles, captionOf, shareImage } from "./share";
import { builtIn } from "./themes";

const picture = new Blob([new Uint8Array(8)], { type: "image/png" });
const caption = { name: "staple-2026-overall.png", title: "2026 in review: All workspaces", text: "3,291 tickets finished." };
const refusing = (name: string) => ({ canShare: () => true, share: vi.fn(async () => { throw new DOMException("no", name); }) });

describe("whether there is a share sheet for files", () => {
  it("asks the browser with a PNG, and takes any doubt as no", () => {
    const canShare = vi.fn((_data?: ShareData) => true);
    expect(canShareFiles({ share: async () => {}, canShare })).toBe(true);
    expect(canShare.mock.calls[0]![0]!.files![0]!.type).toBe("image/png");
    expect(canShareFiles({ share: async () => {}, canShare: () => false })).toBe(false);
    expect(canShareFiles({ share: async () => {}, canShare: () => { throw new TypeError(); } })).toBe(false);
    // A page over plain HTTP, and a browser that shares links and no files.
    expect(canShareFiles({})).toBe(false);
    expect(canShareFiles({ share: async () => {} })).toBe(false);
  });
});

describe("sharing a picture", () => {
  it("opens the sheet with the PNG and its words, and saves nothing", async () => {
    const share = vi.fn(async (_data?: ShareData) => {});
    const save = vi.fn();
    expect(await shareImage(picture, caption, { canShare: () => true, share }, save)).toBe("shared");
    const data = share.mock.calls[0]![0]!;
    expect(data.files).toHaveLength(1);
    expect([data.files![0]!.name, data.files![0]!.type, data.files![0]!.size]).toEqual([caption.name, "image/png", 8]);
    expect([data.title, data.text]).toEqual([caption.title, caption.text]);
    expect(save).not.toHaveBeenCalled();
  });

  it("says nothing and saves nothing when the person closes it, or presses twice", async () => {
    for (const name of ["AbortError", "InvalidStateError"]) {
      const save = vi.fn();
      expect(await shareImage(picture, caption, refusing(name), save)).toBe("closed");
      expect(save).not.toHaveBeenCalled();
    }
  });

  it("saves the picture when the browser will not open it, and says which it was", async () => {
    for (const name of ["NotAllowedError", "DataError"]) {
      const save = vi.fn();
      expect(await shareImage(picture, caption, refusing(name), save)).toBe("refused");
      expect(save).toHaveBeenCalledExactlyOnceWith(picture, caption.name);
    }
  });

  it("saves it where files cannot be shared", async () => {
    for (const browser of [{}, { share: vi.fn(async () => {}), canShare: () => false }]) {
      const save = vi.fn();
      expect(await shareImage(picture, caption, browser, save)).toBe("saved");
      expect(save).toHaveBeenCalledExactlyOnceWith(picture, caption.name);
    }
  });
});

describe("the words beside it", () => {
  const report = wrappedSample({ edition: "workspace", year: 2026, workspace: "exercises-api" });
  const all = (hide: typeof SHOW_ALL) => {
    const chapters = buildChapters(report, hide);
    return [captionOf(report, null, hide), ...chapters.slice(1).map((chapter) => captionOf(report, chapter, hide))];
  };

  it("name the year, the edition and the figure", () => {
    expect(all(SHOW_ALL)[0]).toEqual({ name: "staple-2026-exercises-api.png", title: "2026 in review: exercises-api", text: "1,598 tickets finished, +78% on 2025." });
    expect(all(SHOW_ALL).find((row) => row.name.endsWith("-epics.png"))!.text).toContain("Movement library, second edition");
    const ai = wrappedSample({ edition: "ai", year: 2025, workspace: "" });
    expect(captionOf(ai, null, SHOW_ALL)).toMatchObject({ name: "staple-2025-ai.png", title: "2025 in review: Your year in AI" });
  });

  it("carry nothing that is hidden, in the file's name either", () => {
    const hidden = all({ names: true, money: true });
    expect(hidden[0]).toMatchObject({ name: "staple-2026-workspace-a.png", title: "2026 in review: Workspace A" });
    const everything = JSON.stringify([hidden, all({ names: true, money: false })]);
    expect(everything).not.toMatch(/exercises-api|EXE-|Movement library|Return 404/);
    expect(JSON.stringify(hidden)).not.toMatch(/\$/);
  });
});

describe("the fonts a picture waits for", () => {
  const scene = summaryPoster(wrappedSample({ edition: "overall", year: 2026, workspace: "" }), builtIn("print"), SHOW_ALL);

  it("are only the ones that are not in yet", async () => {
    const load = vi.fn(async () => []);
    await fontsFor(scene, { check: () => true, load });
    expect(load).not.toHaveBeenCalled();
    await fontsFor(scene, { check: (font) => !font.startsWith("800"), load });
    expect(load).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^800 /));
  });

  it("do not hold the share sheet for one that never comes, or fail for one that cannot", async () => {
    vi.useFakeTimers();
    const slow = fontsFor(scene, { check: () => false, load: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(400);
    await expect(slow).resolves.toBeUndefined();
    vi.useRealTimers();
    await expect(fontsFor(scene, { check: () => false, load: async () => { throw new Error("no such font"); } })).resolves.toBeUndefined();
    await expect(fontsFor(scene, undefined)).resolves.toBeUndefined();
  });
});
