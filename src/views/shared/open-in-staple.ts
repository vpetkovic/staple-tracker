/**
 * The Open in Staple buttons a card draws from its payload's `url` and `destinations`.
 *
 * `url` is the destination used without asking. When there is none, because both a local and a
 * tailnet address are configured and nobody chose, or the preferred tailnet has no address, the
 * card offers each destination as its own labelled button, the same links the text answer
 * lists, so the reader picks. A loopback one says it opens only on the computer running Staple.
 * `destinations` is read defensively: a server from before it existed sends only `url`.
 */
import { h } from "./runtime.js";

type DestinationId = "configured" | "local" | "tailnet";

interface Option {
  id: DestinationId;
  url: string;
  loopback: boolean;
}

function options(destinations: unknown): Option[] {
  if (destinations === null || typeof destinations !== "object") return [];
  const list = (destinations as { options?: unknown }).options;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry): Option[] => {
    if (entry === null || typeof entry !== "object") return [];
    const { id, url, loopback } = entry as Record<string, unknown>;
    if ((id !== "configured" && id !== "local" && id !== "tailnet") || typeof url !== "string" || !/^https?:\/\//i.test(url)) return [];
    return [{ id, url, loopback: loopback === true }];
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const WORDS: Record<DestinationId, { label: string; where: string }> = {
  configured: { label: "Open in Staple ↗", where: "" },
  tailnet: { label: "Open on tailnet ↗", where: " on the tailnet" },
  local: { label: "Open locally ↗", where: " locally" },
};

/**
 * The buttons, in the payload's order: one plain Open in Staple for the preferred `url`, else
 * one per destination; none when the link is off. `what` names the item for a screen reader.
 */
export function openInStapleButtons(
  payload: { url: string | null; destinations?: unknown },
  what: string,
  open: (url: string) => void,
  className = "view-button",
): HTMLButtonElement[] {
  const button = (label: string, url: string, title: string, ariaLabel: string | undefined, id: string | undefined): HTMLButtonElement => {
    const element = h("button", { class: className, type: "button", "data-action": "open", "data-destination": id, title, "aria-label": ariaLabel }, label);
    element.addEventListener("click", () => open(url));
    return element;
  };
  // The preferred destination: the one button cards have always drawn.
  if (payload.url) return [button("Open in Staple ↗", payload.url, "Open this ticket in the Staple web UI", undefined, undefined)];
  return options(payload.destinations).map((option) => {
    const words = WORDS[option.id];
    const title = `Opens ${what} at ${hostOf(option.url)}${option.loopback ? ", which works only on the computer running Staple" : ""}`;
    return button(words.label, option.url, title, `Open ${what} in Staple${words.where}`, option.id);
  });
}
