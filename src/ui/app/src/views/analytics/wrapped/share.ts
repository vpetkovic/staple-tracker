/**
 * HANDING A PICTURE OVER: the system's own share sheet where there is one (Messages, AirDrop,
 * WhatsApp, Photos), a download where there is not.
 *
 * The sheet opens only while the browser still counts the press that asked for it, so nothing here
 * waits for anything but the picture. Closing the sheet is an answer, not a failure: it says
 * nothing. A browser that will not open it saves the picture instead and says that it did.
 */
import { editionTitle, masks, type Chapter, type Hiding } from "./chapters";
import { download } from "./poster-export";
import { posterFacts } from "./poster";
import type { WrappedReport } from "./types";

type Sharer = Partial<Pick<Navigator, "canShare" | "share">>;
const here = (): Sharer => (typeof navigator === "undefined" ? {} : navigator);

/** Whether this browser hands picture files to other apps. */
export function canShareFiles(browser: Sharer = here()): boolean {
  if (typeof browser.share !== "function" || typeof browser.canShare !== "function" || typeof File === "undefined") return false;
  try {
    return browser.canShare({ files: [new File([new Uint8Array(1)], "staple.png", { type: "image/png" })] });
  } catch {
    return false;
  }
}

/** What goes with a picture: its file name, and the words an app may put beside it. Everything hidden is hidden here too. */
export interface Caption {
  readonly name: string;
  readonly title: string;
  readonly text: string;
}

export function captionOf(report: WrappedReport, chapter: Chapter | null, hide: Hiding): Caption {
  const about = report.edition === "workspace" && report.workspace ? masks(report, hide).workspace(report.workspace.slug).toLowerCase().replace(/[^a-z0-9]+/g, "-") : report.edition;
  const facts = posterFacts(report, hide);
  const figure = chapter ? `${chapter.kicker}: ${chapter.hero}${chapter.unit ? ` ${chapter.unit}` : ""}` : `${facts.hero} ${facts.unit}${facts.change ? `, ${facts.change}` : ""}`;
  return {
    name: `staple-${report.year}-${about}${chapter ? `-${chapter.id}` : ""}.png`,
    title: `${report.year} in review: ${editionTitle(report, hide)}`,
    text: chapter ? `${figure}. ${chapter.headline}` : `${figure}.`,
  };
}

/** `shared`; `closed`, by the person; `saved`, where there is no sheet; `refused`, where the browser would not open it and the picture was saved. */
export type Handed = "shared" | "closed" | "saved" | "refused";

export async function shareImage(picture: Blob, caption: Caption, browser: Sharer = here(), save: (blob: Blob, name: string) => void = download): Promise<Handed> {
  const file = typeof File === "undefined" ? null : new File([picture], caption.name, { type: "image/png" });
  const data = file ? { files: [file], title: caption.title, text: caption.text } : null;
  let supported = false;
  if (data && browser.share) {
    try {
      supported = Boolean(browser.canShare?.({ files: data.files }));
    } catch {
      supported = false;
    }
  }
  if (!data || !browser.share || !supported) {
    save(picture, caption.name);
    return "saved";
  }
  try {
    await browser.share(data);
    return "shared";
  } catch (error) {
    const name = error instanceof Error || error instanceof DOMException ? error.name : "";
    // Closed by the person, or a second press while the sheet is already open.
    if (name === "AbortError" || name === "InvalidStateError") return "closed";
    save(picture, caption.name);
    return "refused";
  }
}
