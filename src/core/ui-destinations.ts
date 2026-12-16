/**
 * WHERE "OPEN IN STAPLE" GOES: the web UI addresses an MCP card may link to, and which one a
 * reader gets without choosing.
 *
 * The MCP server and the person reading the card can be on different computers, and the
 * server cannot see a running UI or the reader's network, so nothing here probes or guesses.
 * The answer comes from what this machine is told:
 *
 *   1. `STAPLE_UI_URL`, when set, wins outright. `off`, `none`, `false` or `0` turns the link
 *      off; a value that is not a usable http(s) address also leaves it out (an explicit
 *      destination that cannot be used fails closed, it never falls back to loopback).
 *   2. Otherwise the local destination, `http://127.0.0.1:<port>/` on the configured UI port,
 *      and the optional tailnet base (`staple config set tailnetUrl <url>`).
 *   3. `openDestination` (`ask`, `local` or `tailnet`) picks the one used without asking. With
 *      both configured and `ask`, nothing is picked: the reader chooses. A preference naming a
 *      destination that is not configured picks nothing either, so a reader who asked for the
 *      tailnet is never quietly sent to a loopback address.
 *
 * Every address reaches the agent's context, so a base keeps only its scheme, host, port, a
 * plain path (segments of letters, digits and `.`, `_`, `~`, `-`; a proxy prefix at most) and the
 * approved routing field `view`: no user name or password, no fragment, no token, no signed query,
 * and no path parameter or escape that could carry one.
 */

/** Which destination an option is. `configured` is the one `STAPLE_UI_URL` names. */
export type UiDestinationId = "configured" | "local" | "tailnet";

export const OPEN_DESTINATIONS = ["ask", "local", "tailnet"] as const;
/** `machine.openDestination`: the destination used without asking, or `ask`. */
export type OpenDestinationPreference = (typeof OPEN_DESTINATIONS)[number];

/**
 * Why no destination is preferred: `off` (`STAPLE_UI_URL` says off), `invalid` (an unusable
 * `STAPLE_UI_URL`, or a config.json that cannot be read), `choose` (both configured and no
 * preference), `unconfigured` (the preference names a destination that is not configured).
 */
export type UiDestinationReason = "off" | "invalid" | "choose" | "unconfigured";

export interface UiDestination {
  id: UiDestinationId;
  /** A sanitized base: http(s), no credentials, no fragment, no query but `view`. */
  base: string;
  /** True when the base is a loopback address, which opens only on the computer running Staple. */
  loopback: boolean;
}

export interface UiDestinations {
  /** In the order a chooser lists them: the configured one, else tailnet before local. */
  destinations: UiDestination[];
  preferred: UiDestinationId | null;
  /** Null when a destination is preferred. */
  reason: UiDestinationReason | null;
}

/** What `resolveUiDestinations` decides from; read off the environment and config.json by the caller. */
export interface UiDestinationInputs {
  /** `STAPLE_UI_URL` as set; undefined or blank when it is not. */
  override?: string;
  /** Null when config.json could not be read: nothing is offered. */
  config: { port: number; tailnetUrl: string; openDestination: OpenDestinationPreference } | null;
}

const OFF_WORDS = /^(?:off|none|false|0)$/i;

/** A path a base may have: `/`, or plain segments. No `;` parameter, no `%` escape, no `=` or `@`. */
const PLAIN_PATH = /^(?:\/[A-Za-z0-9._~-]+)*\/?$/;

/** The query fields a base may keep: the web UI's view word, nothing that could carry a secret. */
const ROUTING_FIELDS: Record<string, RegExp> = { view: /^[a-z][a-z-]{0,39}$/i };

/** True for a host that names the computer it is opened on: localhost, 127/8, ::1, 0.0.0.0, ::. */
export function isLoopbackHost(hostname: string): boolean {
  // `localhost.` is localhost: a fully qualified name's trailing dot changes nothing.
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "::" || host === "0.0.0.0") return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) return true;
  // An IPv4-mapped IPv6 loopback, which the URL parser writes in hex (::ffff:7f00:1).
  if (/^::ffff:(?:127(?:\.\d{1,3}){3}|7f[0-9a-f]{2}:[0-9a-f]{1,4})$/.test(host)) return true;
  return false;
}

/**
 * A web UI base the card may carry, or null when `raw` is not an http(s) address with a plain
 * path. Drops the user name and password, the fragment and every query field but a well-formed
 * `view`.
 */
export function sanitizeUiBase(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname === "" || url.port === "0" || !PLAIN_PATH.test(url.pathname)) return null;
  url.username = "";
  url.password = "";
  url.hash = "";
  const kept = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    const pattern = ROUTING_FIELDS[key];
    if (pattern && pattern.test(value) && !kept.has(key)) kept.set(key, value);
  }
  url.search = kept.toString();
  return url.href;
}

/**
 * Why `value` cannot be the tailnet base, or null when it can (empty means none). Stricter
 * than `sanitizeUiBase`: a stored address is refused rather than quietly trimmed, and it must be
 * written the way the card writes it, so what `config show` prints is what the card links to.
 * The sentence never repeats the value.
 */
export function tailnetUrlProblem(value: string): string | null {
  if (value === "") return null;
  if (value.trim() !== value) return "no spaces at either end";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "an http:// or https:// address";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "an http:// or https:// address";
  if (url.hostname === "") return "an address with a host";
  if (url.port === "0") return "an address with a usable port";
  if (url.username !== "" || url.password !== "") return "an address without a user name or password (the browser signs in)";
  if (url.search !== "" || value.includes("?")) return "an address without a query (no token or signed parameters)";
  if (url.hash !== "" || value.includes("#")) return "an address without a fragment";
  if (!PLAIN_PATH.test(url.pathname)) return "an address whose path is plain segments (letters, digits, . _ ~ -), with no ; parameter or % escape";
  if (isLoopbackHost(url.hostname)) return "an address other computers can reach (not localhost or 127.0.0.1; that is the local destination)";
  if (url.href !== value) return `written as the card writes it: ${url.href}`;
  return null;
}

function destination(id: UiDestinationId, raw: string): UiDestination | null {
  const base = sanitizeUiBase(raw);
  return base === null ? null : { id, base, loopback: isLoopbackHost(new URL(base).hostname) };
}

/** Which addresses Open in Staple offers and which it uses without asking. See the file header. */
export function resolveUiDestinations(inputs: UiDestinationInputs): UiDestinations {
  const override = inputs.override?.trim();
  if (override) {
    if (OFF_WORDS.test(override)) return { destinations: [], preferred: null, reason: "off" };
    const configured = destination("configured", override);
    return configured
      ? { destinations: [configured], preferred: "configured", reason: null }
      : { destinations: [], preferred: null, reason: "invalid" };
  }
  const config = inputs.config;
  if (config === null) return { destinations: [], preferred: null, reason: "invalid" };
  const local = destination("local", `http://127.0.0.1:${config.port}/`);
  const tailnet = config.tailnetUrl !== "" && tailnetUrlProblem(config.tailnetUrl) === null ? destination("tailnet", config.tailnetUrl) : null;
  const destinations = [tailnet, local].filter((entry): entry is UiDestination => entry !== null);
  if (destinations.length === 0) return { destinations, preferred: null, reason: "invalid" };
  const wanted = config.openDestination;
  if (wanted === "ask") {
    return destinations.length === 1
      ? { destinations, preferred: destinations[0]!.id, reason: null }
      : { destinations, preferred: null, reason: "choose" };
  }
  return destinations.some((entry) => entry.id === wanted)
    ? { destinations, preferred: wanted, reason: null }
    : { destinations, preferred: null, reason: "unconfigured" };
}

/** The preferred destination's base, or null when the reader must choose or there is none. */
export function preferredUiBase(resolved: UiDestinations): string | null {
  return resolved.destinations.find((entry) => entry.id === resolved.preferred)?.base ?? null;
}

/** One destination's link to one item, as an MCP payload carries it. */
export interface OpenDestinationLink {
  id: UiDestinationId;
  url: string;
  loopback: boolean;
}

/** Every destination's link to one item: `build` turns a base into the item's deep link. */
export interface OpenDestinationLinks {
  preferred: UiDestinationId | null;
  reason: UiDestinationReason | null;
  options: OpenDestinationLink[];
}

export function destinationLinks(resolved: UiDestinations, build: (base: string) => string): OpenDestinationLinks {
  return {
    preferred: resolved.preferred,
    reason: resolved.reason,
    options: resolved.destinations.map((entry) => ({ id: entry.id, url: build(entry.base), loopback: entry.loopback })),
  };
}

/** The preferred option's link, or null: what the payloads' single `url` field carries. */
export function preferredLink(links: OpenDestinationLinks): string | null {
  return links.options.find((entry) => entry.id === links.preferred)?.url ?? null;
}

const OPTION_WORDS: Record<UiDestinationId, string> = { configured: "", local: "local", tailnet: "tailnet" };

/**
 * The text fallback's Open in Staple lines: one `Open in Staple: <url>` when a destination is
 * preferred and it is the only one; otherwise one line per destination, the preferred one
 * marked, so a host without the card still offers every address the card would.
 */
export function destinationLines(links: OpenDestinationLinks): string[] {
  if (links.options.length === 0) return [];
  const only = links.options.length === 1 ? links.options[0]! : null;
  if (only && links.preferred === only.id) return [`Open in Staple: ${only.url}`];
  const lines = links.options.map((option) => {
    const notes = [option.loopback ? "only on the computer running Staple" : "", option.id === links.preferred ? "preferred" : ""].filter((note) => note !== "");
    const name = OPTION_WORDS[option.id];
    return `Open in Staple${name ? `, ${name}` : ""}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}: ${option.url}`;
  });
  if (links.reason === "unconfigured") lines.push("Open in Staple prefers the tailnet, but no tailnet address is set (staple config set tailnetUrl <url>).");
  return lines;
}
