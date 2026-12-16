/**
 * Where Open in Staple goes (core/ui-destinations.ts): the `STAPLE_UI_URL` override and its off
 * words, the configured local port, the optional tailnet address, the preference, both
 * destinations at once, and unusable or absent settings. Every address that survives keeps only
 * an http(s) origin, its path and the `view` routing field.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  destinationLines,
  destinationLinks,
  isLoopbackHost,
  resolveUiDestinations,
  sanitizeUiBase,
  tailnetUrlProblem,
  type UiDestinationInputs,
} from "../src/core/ui-destinations.js";
import { readConfig, updateConfig } from "../src/config/file.js";
import { stapleUiBase, ticketCard, ticketCardText, ticketDestinations, uiDestinations } from "../src/mcp-ticket-card.js";
import { progressText, ticketProgress } from "../src/mcp-progress.js";
import { initWorkspace } from "../src/core/workspace.js";

const TAILNET = "https://studio.example.ts.net/";
const config = (over: Partial<NonNullable<UiDestinationInputs["config"]>> = {}): UiDestinationInputs["config"] => ({
  port: 4400,
  tailnetUrl: "",
  openDestination: "ask",
  ...over,
});

/** Every part of the planted override that is, or could carry, a secret. */
const SECRET = /admin|password|token|secret|signature|sig=|code=|key=|frag|@|#/i;

describe("sanitizeUiBase", () => {
  it("keeps the origin, the path and a well-formed view, and drops everything else", () => {
    expect(sanitizeUiBase("https://staple.example.test/ui/")).toBe("https://staple.example.test/ui/");
    expect(sanitizeUiBase("  http://127.0.0.1:4410/?view=tasks  ")).toBe("http://127.0.0.1:4410/?view=tasks");
    expect(
      sanitizeUiBase("https://user:pass@staple.example.test/ui/?token=a&Token=b&X-Amz-Signature=c&sig=d&view=tasks&code=e#frag"),
    ).toBe("https://staple.example.test/ui/?view=tasks");
    // A view that is not a view word could carry anything: it goes too, and so does a second one.
    expect(sanitizeUiBase("http://h.example/?view=a%2Fb%3Ftoken%3Dx")).toBe("http://h.example/");
    expect(sanitizeUiBase("http://h.example/?view=plan&view=tasks")).toBe("http://h.example/?view=plan");
  });

  it("refuses a path that could carry a secret: a ; parameter, an escape, an = or an @", () => {
    for (const raw of ["http://h.example/a;token=abc/", "http://h.example/p/%3Ftoken=abc", "http://h.example/t=abc/", "http://h.example/@me/", "http://h\\@evil.example/"]) {
      expect(sanitizeUiBase(raw), raw).toBeNull();
    }
    expect(sanitizeUiBase("https://proxy.example/staple/ui/")).toBe("https://proxy.example/staple/ui/");
  });

  it("refuses anything that is not an http or https address", () => {
    for (const raw of ["", "not a url", "ftp://h.example/", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "//h.example/", "http://h.example:0/"]) {
      expect(sanitizeUiBase(raw), raw).toBeNull();
    }
  });
});

describe("tailnetUrlProblem", () => {
  it("accepts empty and a plain http or https address with a path", () => {
    for (const value of ["", TAILNET, "http://studio:4440/", "https://100.101.102.103/staple/", "https://[fd7a:115c:a1e0::1]:4440/"]) {
      expect(tailnetUrlProblem(value), value).toBeNull();
    }
  });

  it("refuses credentials, a query, a fragment, padding, other schemes and loopback hosts", () => {
    const refused: Record<string, RegExp> = {
      "https://user:pass@studio.example.ts.net/": /user name or password/,
      "https://studio.example.ts.net/?token=abc": /without a query/,
      "https://studio.example.ts.net/?": /without a query/,
      "https://studio.example.ts.net/#token=abc": /without a fragment/,
      " https://studio.example.ts.net/": /no spaces/,
      "ftp://studio.example.ts.net/": /http/,
      "studio.example.ts.net": /http/,
      "http://localhost:4400/": /other computers can reach/,
      "http://127.0.0.1:4400/": /other computers can reach/,
      "http://2130706433/": /other computers can reach/,
      "http://[::1]:4400/": /other computers can reach/,
      "http://0.0.0.0:4400/": /other computers can reach/,
      "http://app.localhost/": /other computers can reach/,
      "http://localhost./": /other computers can reach/,
      "http://app.localhost./": /other computers can reach/,
      "https://studio.example.ts.net/a;token=abc/": /plain segments/,
      "https://studio.example.ts.net/p%3Ftoken=def": /plain segments/,
      "http://studio\\@evil.example/": /plain segments/,
      "https://studio.example.ts.net:0/": /usable port/,
      // Written differently from the link the card makes: refused with the form to use.
      "https://studio.example.ts.net": /written as the card writes it: https:\/\/studio\.example\.ts\.net\/$/,
      "HTTPS://Studio.example.ts.net/": /written as the card writes it: https:\/\/studio\.example\.ts\.net\/$/,
      "http:studio.example.ts.net/": /written as the card writes it/,
      "https://studio.example.ts.net/a\tb": /written as the card writes it/,
      "https://studio.example.ts.net/a\nb": /written as the card writes it/,
      "https://studio.example.ts.net/\n": /no spaces/,
    };
    for (const [value, problem] of Object.entries(refused)) expect(tailnetUrlProblem(value), value).toMatch(problem);
  });

  it("knows a loopback host when it sees one", () => {
    for (const host of ["localhost", "localhost.", "a.localhost..", "127.0.0.1", "127.9.9.9", "[::1]", "::ffff:7f00:1", "0.0.0.0"]) expect(isLoopbackHost(host), host).toBe(true);
    for (const host of ["studio.example.ts.net", "100.64.0.1", "10.0.0.1", "localhost.example"]) expect(isLoopbackHost(host), host).toBe(false);
  });
});

describe("resolveUiDestinations", () => {
  it("lets STAPLE_UI_URL win over every setting, cleaned", () => {
    const resolved = resolveUiDestinations({
      override: "https://user:pw@ui.example.test/?token=t#x",
      config: config({ tailnetUrl: TAILNET, openDestination: "tailnet" }),
    });
    expect(resolved).toEqual({
      destinations: [{ id: "configured", base: "https://ui.example.test/", loopback: false }],
      preferred: "configured",
      reason: null,
    });
    expect(resolveUiDestinations({ override: "http://127.0.0.1:4410/", config: null }).destinations[0]).toMatchObject({ loopback: true });
  });

  it("turns the link off on the off words, and fails closed on an unusable override", () => {
    for (const word of ["off", "OFF", "none", "false", "0"]) {
      expect(resolveUiDestinations({ override: word, config: config({ tailnetUrl: TAILNET }) }), word).toEqual({ destinations: [], preferred: null, reason: "off" });
    }
    for (const bad of ["ftp://h.example/", "not a url", "javascript:alert(1)"]) {
      // Never a fallback to the local port: the explicit destination was meant, and it cannot be used.
      expect(resolveUiDestinations({ override: bad, config: config() }), bad).toEqual({ destinations: [], preferred: null, reason: "invalid" });
    }
  });

  it("treats a blank override as unset", () => {
    expect(resolveUiDestinations({ override: "   ", config: config() }).preferred).toBe("local");
  });

  it("uses the configured local port when nothing else is set, as a local-only install always has", () => {
    expect(resolveUiDestinations({ config: config({ port: 4567 }) })).toEqual({
      destinations: [{ id: "local", base: "http://127.0.0.1:4567/", loopback: true }],
      preferred: "local",
      reason: null,
    });
    // A preference for local with no tailnet changes nothing.
    expect(resolveUiDestinations({ config: config({ openDestination: "local" }) }).preferred).toBe("local");
  });

  it("offers both when a tailnet address is set, and lets the reader choose without a preference", () => {
    const resolved = resolveUiDestinations({ config: config({ tailnetUrl: TAILNET }) });
    expect(resolved).toEqual({
      destinations: [
        { id: "tailnet", base: TAILNET, loopback: false },
        { id: "local", base: "http://127.0.0.1:4400/", loopback: true },
      ],
      preferred: null,
      reason: "choose",
    });
  });

  it("follows the preference when both are set", () => {
    expect(resolveUiDestinations({ config: config({ tailnetUrl: TAILNET, openDestination: "tailnet" }) }).preferred).toBe("tailnet");
    expect(resolveUiDestinations({ config: config({ tailnetUrl: TAILNET, openDestination: "local" }) }).preferred).toBe("local");
  });

  it("never sends a reader who prefers the tailnet to loopback when no tailnet address is set", () => {
    const resolved = resolveUiDestinations({ config: config({ openDestination: "tailnet" }) });
    expect(resolved.preferred).toBeNull();
    expect(resolved.reason).toBe("unconfigured");
    expect(resolved.destinations.map((entry) => entry.id)).toEqual(["local"]);
  });

  it("offers nothing when config.json cannot be read", () => {
    expect(resolveUiDestinations({ config: null })).toEqual({ destinations: [], preferred: null, reason: "invalid" });
  });

  it("drops a tailnet value that is not a usable address rather than linking to it", () => {
    const resolved = resolveUiDestinations({ config: config({ tailnetUrl: "https://studio.example.ts.net/?token=x", openDestination: "tailnet" }) });
    expect(resolved.destinations.map((entry) => entry.id)).toEqual(["local"]);
    expect(resolved.preferred).toBeNull();
  });
});

describe("destinationLinks and destinationLines", () => {
  const build = (base: string) => {
    const url = new URL(base);
    url.searchParams.set("ws", "shop");
    url.searchParams.set("issue", "APP-12");
    return url.href;
  };

  it("builds one link per destination, and one plain line when there is only the preferred one", () => {
    const links = destinationLinks(resolveUiDestinations({ config: config() }), build);
    expect(links).toEqual({ preferred: "local", reason: null, options: [{ id: "local", url: "http://127.0.0.1:4400/?ws=shop&issue=APP-12", loopback: true }] });
    expect(destinationLines(links)).toEqual(["Open in Staple: http://127.0.0.1:4400/?ws=shop&issue=APP-12"]);
  });

  it("lists both, marking the preferred one and the loopback one", () => {
    const choose = destinationLinks(resolveUiDestinations({ config: config({ tailnetUrl: TAILNET }) }), build);
    expect(destinationLines(choose)).toEqual([
      "Open in Staple, tailnet: https://studio.example.ts.net/?ws=shop&issue=APP-12",
      "Open in Staple, local (only on the computer running Staple): http://127.0.0.1:4400/?ws=shop&issue=APP-12",
    ]);
    const preferred = destinationLinks(resolveUiDestinations({ config: config({ tailnetUrl: TAILNET, openDestination: "tailnet" }) }), build);
    expect(destinationLines(preferred)[0]).toBe("Open in Staple, tailnet (preferred): https://studio.example.ts.net/?ws=shop&issue=APP-12");
  });

  it("says why the tailnet is missing instead of quietly offering only local as preferred", () => {
    const links = destinationLinks(resolveUiDestinations({ config: config({ openDestination: "tailnet" }) }), build);
    const lines = destinationLines(links);
    expect(lines[0]).toBe("Open in Staple, local (only on the computer running Staple): http://127.0.0.1:4400/?ws=shop&issue=APP-12");
    expect(lines[1]).toMatch(/no tailnet address is set/);
  });

  it("says nothing when the link is off", () => {
    expect(destinationLines(destinationLinks(resolveUiDestinations({ override: "off", config: null }), build))).toEqual([]);
  });
});

describe("the destinations an MCP card carries", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "staple-destinations-"));
    process.env.STAPLE_HOME = join(home, ".staple");
  });
  afterEach(() => {
    delete process.env.STAPLE_HOME;
    rmSync(home, { recursive: true, force: true });
  });

  it("reads the port, the tailnet address and the preference from this machine's config.json", () => {
    expect(uiDestinations({}).preferred).toBe("local");
    updateConfig(join(home, ".staple"), { port: 4567, tailnetUrl: TAILNET });
    expect(uiDestinations({})).toMatchObject({ preferred: null, reason: "choose" });
    expect(stapleUiBase({})).toBeNull();
    updateConfig(join(home, ".staple"), { openDestination: "tailnet" });
    expect(stapleUiBase({})).toBe(TAILNET);
    updateConfig(join(home, ".staple"), { openDestination: "local" });
    expect(stapleUiBase({})).toBe("http://127.0.0.1:4567/");
    expect(stapleUiBase({ STAPLE_UI_URL: "off" })).toBeNull();
    expect(stapleUiBase({ STAPLE_UI_URL: "https://ui.example.test/?sig=1" })).toBe("https://ui.example.test/");
  });

  it("refuses a tailnet address carrying a secret before it is stored, and keeps the stored one", () => {
    updateConfig(join(home, ".staple"), { tailnetUrl: TAILNET });
    for (const bad of ["https://studio.example.ts.net/?token=abc", "https://me:pw@studio.example.ts.net/", "https://studio.example.ts.net/#t", "http://127.0.0.1:4440/"]) {
      expect(() => updateConfig(join(home, ".staple"), { tailnetUrl: bad }), bad).toThrow(/tailnetUrl/);
    }
    expect(() => updateConfig(join(home, ".staple"), { openDestination: "remote" as never })).toThrow(/openDestination/);
    expect(readConfig(join(home, ".staple")).config).toMatchObject({ tailnetUrl: TAILNET, openDestination: "ask" });
  });

  it("never repeats a refused tailnet address, so a credential in it stays out of every error", () => {
    const dir = join(home, ".staple");
    updateConfig(dir, {});
    const secret = "https://admin:hunter2@studio.example.ts.net/?token=SECRET#frag";
    writeFileSync(join(dir, "config.json"), JSON.stringify({ schemaVersion: 1, tailnetUrl: secret }));
    expect(() => readConfig(dir)).toThrow(/"tailnetUrl" must be an address without a user name or password/);
    try {
      readConfig(dir);
    } catch (error) {
      expect(String(error)).not.toMatch(/admin|hunter2|SECRET|frag/);
    }
    writeFileSync(join(dir, "config.json"), JSON.stringify({ schemaVersion: 1 }));
    try {
      updateConfig(dir, { tailnetUrl: secret });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toMatch(/the value is not repeated/);
      expect(String(error)).not.toMatch(/admin|hunter2|SECRET|frag/);
    }
  });

  it("offers nothing, rather than loopback, when config.json cannot be read", () => {
    const dir = join(home, ".staple");
    updateConfig(dir, { tailnetUrl: TAILNET });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ schemaVersion: 1, tailnetUrl: "https://x.example/?token=hand-edited" }));
    expect(uiDestinations({})).toEqual({ destinations: [], preferred: null, reason: "invalid" });
    writeFileSync(join(dir, "config.json"), "{ not json");
    expect(stapleUiBase({})).toBeNull();
  });

  it("gives the ticket card and the progress payload every destination, and the text fallback both", () => {
    const ws = initWorkspace({ global: true, slug: "shop" });
    const issue = ws.store.createIssue({ title: "Retry failed card payments" });
    updateConfig(join(home, ".staple"), { tailnetUrl: TAILNET });
    const card = ticketCard(ws.store, issue.identifier);
    expect(card.url).toBeNull();
    expect(card.destinations).toEqual({
      preferred: null,
      reason: "choose",
      options: [
        { id: "tailnet", url: `${TAILNET}?ws=shop&issue=${issue.identifier}`, loopback: false },
        { id: "local", url: `http://127.0.0.1:4400/?ws=shop&issue=${issue.identifier}`, loopback: true },
      ],
    });
    const text = ticketCardText(card);
    expect(text).toContain(`Open in Staple, tailnet: ${TAILNET}?ws=shop&issue=${issue.identifier}`);
    expect(text).toContain(`Open in Staple, local (only on the computer running Staple): http://127.0.0.1:4400/?ws=shop&issue=${issue.identifier}`);
    const progress = ticketProgress(ws.store, issue.identifier);
    expect(progress.destinations).toEqual(card.destinations);
    expect(progressText(progress)).toContain(`Open in Staple, tailnet: ${TAILNET}`);

    updateConfig(join(home, ".staple"), { openDestination: "tailnet" });
    expect(ticketCard(ws.store, issue.identifier).url).toBe(`${TAILNET}?ws=shop&issue=${issue.identifier}`);
  });

  it("never puts a credential, token, signed query or fragment in a card, however the override is written", () => {
    const ws = initWorkspace({ global: true, slug: "shop" });
    const issue = ws.store.createIssue({ title: "Retry failed card payments" });
    const override = "https://admin:password@ui.example.test/base/?token=secret&X-Amz-Signature=sig&code=abc&key=k#token=frag";
    const card = ticketCard(ws.store, issue.identifier, uiDestinations({ STAPLE_UI_URL: override }));
    const progress = ticketProgress(ws.store, issue.identifier, uiDestinations({ STAPLE_UI_URL: override }));
    for (const shown of [JSON.stringify(card.destinations), card.url ?? "", ticketCardText(card), JSON.stringify(progress.destinations), progressText(progress)]) {
      expect(shown).not.toMatch(SECRET);
    }
    expect(card.url).toBe(`https://ui.example.test/base/?ws=shop&issue=${issue.identifier}`);
    expect(ticketDestinations(null, "shop", "APP-1")).toEqual({ preferred: null, reason: "off", options: [] });
  });
});
