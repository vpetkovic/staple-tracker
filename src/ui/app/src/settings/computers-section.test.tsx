/**
 * Settings → Your computers: the policy bar and its sentence, the order of the list, the computer whose
 * sync is paused, the ones that share nothing, and a sync service that cannot carry a policy.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMPUTERS, NOW, updateStatus } from "@/components/update/update-fixture";
import { PHONE, browserSkipReason, startSurfaces, type Answers, type Surfaces } from "@/components/update/updates-browser";
import type { ComputersSnapshot } from "@/lib/update-types";
import { ComputersView, bootstrapCommand, type ComputersViewProps } from "./ComputersSection";
import { OFFLINE_AFTER_MS, behindCount, computerRow, computerRows, draftOf, draftProblem, policyInput, policySentence, samePolicy, withVersion, type PolicyDraft } from "./computers-settings";

const noop = () => {};
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const tag = (markup: string, hook: string) => new RegExp(`<[a-z]+[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";
const running = { version: "0.4.0", channel: "stable" as const };
const view = (over: Partial<ComputersViewProps> = {}) => {
  const snapshot = over.snapshot === undefined ? COMPUTERS : over.snapshot;
  return renderToStaticMarkup(
    <ComputersView
      snapshot={snapshot} refusal={null} running={running} now={NOW} busy={null} problem={null} said={null} draft={draftOf(snapshot?.policy ?? null, "stable")} localChannel="stable"
      onDraft={noop} onSave={noop} onDiscard={noop} onRefresh={noop} onAll={noop} onFirst={noop} {...over}
    />,
  );
};
const rows = (snapshot: ComputersSnapshot = COMPUTERS) => computerRows(snapshot.devices, { selfDeviceId: snapshot.selfDeviceId, running, policy: snapshot.policy, now: NOW });
const following = COMPUTERS.devices.find((device) => device.deviceId === "tower")!;

const NIGHTLY = "0.5.0-nightly.20261223.0";

describe("the policy bar", () => {
  const draft = (over: Partial<PolicyDraft> = {}): PolicyDraft => ({ mode: "auto", channel: "stable", pinned: false, version: "", window: { start: "", end: "" }, ...over });

  it("shows the saved policy, and what it does in one sentence", () => {
    const markup = view();
    expect(tag(markup, 'data-option="auto"')).toContain('aria-checked="true"');
    expect(tag(markup, 'data-option="pin"')).toContain('aria-checked="true"');
    expect(tag(markup, "data-policy-version")).toContain('value="0.4.0"');
    expect(words(markup)).toContain("Each computer that follows downloads the stable release v0.4.0, checks its npm signature and provenance, and installs between 02:00 and 05:00, its own time, when nothing is running.");
    expect(tag(markup, 'data-option="stable"')).toContain('aria-checked="true"');
    // Policy, then channel, then version: the channel says which releases the version is picked from.
    expect([...markup.matchAll(/data-segmented="([a-z]+)"/g)].map((match) => match[1])).toEqual(["policy", "channel", "version"]);
    // Nothing to save, so nothing asks to be saved.
    expect(markup).not.toContain("data-policy-save");
  });

  it("follows the bar as it is edited", () => {
    expect(policySentence(draft({ mode: "off" }))).toBe("Each computer updates on its own. The ones that follow only report their version here.");
    expect(policySentence(draft({ mode: "notify" }))).toBe("Each computer that follows says when it is not on the latest stable release, and waits for you.");
    expect(policySentence(draft())).toBe("Each computer that follows downloads the latest stable release, checks its npm signature and provenance, and installs when nothing is running.");
    expect(policySentence(draft({ channel: "nightly" }))).toBe("Each computer that follows downloads the latest nightly release, checks its npm signature and provenance, and installs when nothing is running.");
    expect(policySentence(draft({ mode: "notify", channel: "nightly" }))).toContain("the latest nightly release");
    expect(policySentence(draft({ channel: "nightly", pinned: true, version: NIGHTLY }))).toContain(`downloads the nightly release v${NIGHTLY},`);
    expect(policySentence(draft({ pinned: true, version: "0." }))).toContain("the stable release you pin");
  });

  it("refuses a version that is none and half a window, and says so instead of saving", () => {
    expect(draftProblem(draft({ pinned: true, version: "latest" }))).toBe("Enter the version to pin, like 0.4.0.");
    expect(draftProblem(draft({ pinned: true, version: "v0.4.0" }))).toBeNull();
    expect(draftProblem(draft({ window: { start: "02:00", end: "" } }))).toBe("Set both times, or neither.");
    const markup = view({ draft: draft({ pinned: true, version: "x" }) });
    expect(words(markup)).toContain("Enter the version to pin");
    expect(tag(markup, "data-policy-save")).toContain("disabled");
  });

  it("chooses Nightly for a nightly's version, and refuses a pin from the other channel", () => {
    expect(withVersion(draft({ pinned: true }), NIGHTLY)).toMatchObject({ channel: "nightly", version: NIGHTLY });
    // Half of a nightly's version reads as a stable one, so typing never moves the channel back.
    expect(withVersion(draft({ pinned: true, channel: "nightly" }), "0.5.0")).toMatchObject({ channel: "nightly" });
    expect(draftProblem(draft({ pinned: true, channel: "nightly", version: NIGHTLY }))).toBeNull();
    expect(draftProblem(draft({ pinned: true, channel: "nightly", version: "0.4.0" }))).toBe("v0.4.0 is a stable release. Choose Stable, or pin a nightly one.");
    expect(draftProblem(draft({ pinned: true, version: NIGHTLY }))).toBe(`v${NIGHTLY} is a nightly release. Choose Nightly, or pin a stable one.`);
    expect(draftProblem(draft({ pinned: true, channel: "nightly", version: "" }))).toBe(`Enter the version to pin, like ${NIGHTLY}.`);
    // A phone's number pad cannot type a nightly.
    expect(tag(view({ draft: draft({ pinned: true, channel: "nightly" }) }), "data-policy-version")).toContain('inputMode="text"');
  });

  it("saves the whole policy, keeping what the bar does not show", () => {
    const saved = { ...COMPUTERS.policy!, priorityDeviceId: "home", channel: "nightly" as const };
    expect(policyInput(draft({ channel: "nightly", window: { start: "01:00", end: "02:00" } }), saved)).toEqual({
      mode: "auto", channel: "nightly", target: "latest", installWindow: { start: "01:00", end: "02:00" }, priorityDeviceId: "home", triggerNonce: 3,
    });
    expect(policyInput(draft({ pinned: true, version: " v0.5.0 " }), saved)).toMatchObject({ target: "0.5.0", channel: "stable", installWindow: null });
    // The first policy starts on this computer's own channel.
    expect(policyInput(draftOf(null, "nightly"), null)).toEqual({ mode: "off", channel: "nightly", target: "latest", installWindow: null, priorityDeviceId: null });
    expect(samePolicy(draftOf(null, "nightly"), null, "nightly")).toBe(true);
    expect(samePolicy(draftOf(COMPUTERS.policy, "nightly"), COMPUTERS.policy, "nightly")).toBe(true);
    expect(samePolicy({ ...draftOf(COMPUTERS.policy, "stable"), channel: "nightly" }, COMPUTERS.policy, "stable")).toBe(false);
    expect(samePolicy(draft(), COMPUTERS.policy, "stable")).toBe(false);
  });
});

describe("the list", () => {
  it("puts this computer first, then problems, updating, healthy, offline, and the silent ones last", () => {
    expect(rows().map((row) => [row.deviceId, row.group])).toEqual([
      ["mac", "self"], ["home", "problem"], ["node", "updating"], ["tower", "healthy"], ["travel", "offline"], ["box", "silent"],
    ]);
    const failed = (updateState: "failed" | "rolled_back") => computerRow({ ...following, runtime: { ...following.runtime!, updateState } }, { self: false, running, auto: true, now: NOW });
    expect(failed("failed")).toMatchObject({ group: "problem", chip: "Update failed", tone: "danger" });
    expect(failed("rolled_back")).toMatchObject({ group: "problem", tone: "warn" });
  });

  it("says each in words: system, version, where its update is", () => {
    const said = words(view());
    expect(said).toContain("6 computers · asked 2 min ago Ask again Update all now");
    expect(said).toContain("MacBook Pro This computer macOS · Node 22 · follows your policy v0.4.0 Up to date");
    expect(said).toContain("vpnode01 Linux · Node 22 · seen 1 min ago v0.3.0 → v0.4.0 Updating…");
    expect(said).toContain("Travel laptop macOS · Node 22 · offline, seen 3 days ago · catches up when it is back v0.3.0 Offline");
  });

  it("shows no version for one that does not follow", () => {
    const markup = view();
    const box = markup.slice(markup.indexOf('data-device="box"'), markup.indexOf("</li>", markup.indexOf('data-device="box"')));
    expect(words(box)).toContain("Not following");
    expect(words(box)).toContain("version not shared");
    expect(box).not.toContain("data-computer-version");
  });

  it("knows its own version even when it does not share it", () => {
    const own = computerRow({ deviceId: "mac", label: null, lastSeenAt: NOW, runtime: null }, { self: true, running, auto: true, now: NOW });
    expect(own).toMatchObject({ group: "self", name: "This computer", version: "v0.4.0", chip: "Not following" });
  });

  it("says when a computer is held back by running the other channel", () => {
    const at = (errorCode: string | null) => computerRow({ ...following, runtime: { ...following.runtime!, updateState: "blocked", errorCode } }, { self: false, running, auto: true, now: NOW });
    expect(at("channel_mismatch")).toMatchObject({ chip: "On another channel", group: "problem" });
    expect(at("preflight")).toMatchObject({ chip: "Cannot update", group: "problem" });
  });

  it("counts a computer offline after a day of silence, and a problem stays a problem", () => {
    const at = (lastSeenAt: number, over = {}) => computerRow({ ...following, lastSeenAt, runtime: { ...following.runtime!, ...over } }, { self: false, running, auto: true, now: NOW }).group;
    expect(at(NOW - OFFLINE_AFTER_MS)).toBe("healthy");
    expect(at(NOW - OFFLINE_AFTER_MS - 1)).toBe("offline");
    expect(at(NOW - OFFLINE_AFTER_MS * 5, { updateState: "failed" })).toBe("problem");
  });

  it("explains a paused sync in amber where it is, and offers to update that one first", () => {
    const markup = view();
    const home = markup.slice(markup.indexOf('data-device="home"'), markup.indexOf('data-device="node"'));
    expect(home).toContain("data-schema-ahead");
    expect(home).toContain("--plain-tight-bg");
    expect(words(home)).toContain("staple and exercises-api were moved to a newer schema by another computer, and v0.3.0 cannot read them. Sync for them starts again by itself once Home desktop updates.");
    expect(home).toContain("data-update-first");
    // Without an Auto policy the service has nothing to hurry, so the button would do nothing.
    const notify = view({ snapshot: { ...COMPUTERS, policy: { ...COMPUTERS.policy!, mode: "notify" } } });
    expect(notify).not.toContain("data-update-first");
    expect(words(notify)).toContain("Set the policy to Auto to update it from here");
    expect(tag(notify, "data-computers-all")).toContain("disabled");
  });

  it("counts who is behind the policy, or behind the newest where there is no pin", () => {
    expect(behindCount(COMPUTERS.devices, COMPUTERS.policy)).toBe(3);
    expect(behindCount(COMPUTERS.devices, { ...COMPUTERS.policy!, target: "latest" })).toBe(3);
    expect(behindCount(COMPUTERS.devices, { ...COMPUTERS.policy!, target: "0.3.0" })).toBe(0);
  });

  it("gives a computer too old to follow the one command that brings it along, in neutral", () => {
    const markup = view();
    const callout = markup.slice(markup.indexOf("data-computers-bootstrap"));
    expect(callout).toContain("npx -y staple-cli@latest install --yes");
    expect(bootstrapCommand("nightly")).toBe("npx -y staple-cli@nightly install --yes");
    expect(callout).not.toContain("--plain-tight");
    expect(view({ snapshot: { ...COMPUTERS, devices: COMPUTERS.devices.filter((device) => device.runtime) } })).not.toContain("data-computers-bootstrap");
  });
});

describe("a sync service that gives no list", () => {
  it("says calmly that an older sync service carries no policy, or that sync is not connected", () => {
    const old = view({ refusal: "worker_lacks_fleet", snapshot: null });
    expect(words(old)).toContain("Your sync service needs an update");
    expect(words(old)).toContain("Ask the operator to upgrade the service to set a policy.");
    expect(old).not.toContain("data-policy-bar");
    expect(words(view({ refusal: "disconnected", snapshot: null }))).toContain("Sync is not connected");
    expect(words(view({ snapshot: null }))).toContain("Not asked yet");
  });

  it("keeps the last list on screen while the service is out of reach", () => {
    const markup = view({ refusal: "offline" });
    expect(markup).toContain("data-computers-stale");
    expect(markup).toContain('data-device="home"');
  });
});

it("never says hub or fleet, in any state", () => {
  const drawn = [view(), view({ snapshot: null }), ...(["worker_lacks_fleet", "disconnected", "offline", "revoked"] as const).map((refusal) => view({ refusal, snapshot: null }))];
  for (const markup of drawn) {
    expect(words(markup)).not.toMatch(/\b(hub|fleet)\b/i);
    expect(words(markup)).not.toContain("—");
  }
});

const reason = browserSkipReason("computers-section");

describe.skipIf(reason !== "")("in a browser", () => {
  let surfaces: Surfaces;
  beforeAll(async () => {
    surfaces = await startSurfaces();
  }, 60_000);
  afterAll(() => surfaces?.close());
  const answers = (over: Answers = {}): Answers => ({
    "GET /api/update": { body: updateStatus({ running: { version: "0.4.0", channel: "stable" } }) },
    "GET /api/update/fleet": { body: COMPUTERS },
    "GET /api/cloud/workspaces": { body: { self: { registry: { connected: true } } } },
    "PUT /api/update/fleet/policy": { body: { supported: true, policy: { ...COMPUTERS.policy!, mode: "notify", revision: 8 } } },
    "POST /api/update/fleet/trigger": { body: { supported: true, policy: { ...COMPUTERS.policy!, triggerNonce: 4, revision: 8 } } },
    "POST /api/update/fleet/refresh": { body: { supported: true, ...COMPUTERS, policy: { ...COMPUTERS.policy!, mode: "off", revision: 9 } } },
    ...over,
  });

  it("asks nobody until a press, and saves against the revision it read", async () => {
    await surfaces.onSurface({ surface: "computers", answers: answers() }, async (page, sent) => {
      await page.locator("[data-policy-bar]").waitFor();
      expect(await sent("POST")).toHaveLength(0);
      await page.locator('[data-segmented="policy"] [data-option="notify"]').click();
      expect(await page.evaluate(() => window.dirty)).toBe(true);
      expect(await sent("PUT")).toHaveLength(0);
      await page.click("[data-policy-save]");
      await page.locator("[data-policy-save]").waitFor({ state: "detached" });
      const [put] = await sent("PUT");
      expect(put).toMatchObject({ ifMatch: '"7"', body: { mode: "notify", target: "0.4.0", triggerNonce: 3 } });
      expect(await page.evaluate(() => window.dirty)).toBe(false);
    });
  }, 30_000);

  it("sends the channel with the policy, and lets it be discarded", async () => {
    const latest = { ...COMPUTERS, policy: { ...COMPUTERS.policy!, target: "latest" } };
    const put = { body: { supported: true, policy: { ...latest.policy, channel: "nightly", revision: 8 } } };
    await surfaces.onSurface({ surface: "computers", answers: answers({ "GET /api/update/fleet": { body: latest }, "PUT /api/update/fleet/policy": put }) }, async (page, sent) => {
      const nightly = page.locator('[data-segmented="channel"] [data-option="nightly"]');
      await nightly.click();
      expect(await page.evaluate(() => window.dirty)).toBe(true);
      await page.getByText("downloads the latest nightly release").waitFor();
      await page.click("[data-policy-discard]");
      expect(await page.evaluate(() => window.dirty)).toBe(false);
      await nightly.click();
      expect(await sent("PUT")).toHaveLength(0);
      await page.click("[data-policy-save]");
      await page.locator("[data-policy-save]").waitFor({ state: "detached" });
      expect((await sent("PUT"))[0]).toMatchObject({ ifMatch: '"7"', body: { mode: "auto", channel: "nightly", target: "latest" } });
      expect(await nightly.getAttribute("aria-checked")).toBe("true");
      // The same press asked the registry nothing: the policy is a wish, and each computer looks for itself.
      expect(await sent("POST")).toHaveLength(0);
    });
  }, 30_000);

  it("moves to Nightly as a nightly's version is typed, and says why a stable one is refused there", async () => {
    await surfaces.onSurface({ surface: "computers", answers: answers(), context: PHONE }, async (page) => {
      const pin = page.locator("[data-policy-version]");
      await pin.fill("");
      await pin.pressSequentially(NIGHTLY);
      expect(await pin.inputValue()).toBe(NIGHTLY);
      expect(await page.locator('[data-segmented="channel"] [data-option="nightly"]').getAttribute("aria-checked")).toBe("true");
      expect(await page.locator("[data-policy-save]").isEnabled()).toBe(true);
      // The long version sits under Latest and Pin rather than squeezing their names away.
      expect(await page.locator('[data-option="latest"] span').evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await page.locator('[data-segmented="channel"] [data-option="stable"]').click();
      await page.getByText("is a nightly release. Choose Nightly, or pin a stable one.").waitFor();
      expect(await page.locator("[data-policy-save]").isDisabled()).toBe(true);
    });
  }, 30_000);

  it("shows the other computer's policy when this one was saved second", async () => {
    const stale = { status: 409, body: { code: "conflict", message: "stale", detail: { currentRevision: 9 } } };
    await surfaces.onSurface({ surface: "computers", answers: answers({ "PUT /api/update/fleet/policy": stale }) }, async (page) => {
      await page.locator('[data-segmented="policy"] [data-option="notify"]').click();
      await page.click("[data-policy-save]");
      await page.getByText("Your policy was changed on another computer").waitFor();
      expect(await page.locator('[data-segmented="policy"] [data-option="off"]').getAttribute("aria-checked")).toBe("true");
    });
  }, 30_000);

  it("sends the two triggers, and says what happens next", async () => {
    await surfaces.onSurface({ surface: "computers", answers: answers() }, async (page, sent) => {
      await page.click("[data-update-first]");
      await page.getByText("It installs the next time it checks in").waitFor();
      await page.click("[data-computers-all]");
      await page.getByText("3 computers are behind and install as soon as nothing is running there.").waitFor();
      expect((await sent("trigger")).map((request) => request.body)).toEqual([{ action: "prioritize", deviceId: "home" }, { action: "all" }]);
    });
  }, 30_000);

  it("says sync is not connected without asking the service", async () => {
    const off = answers({ "GET /api/update/fleet": { body: null }, "GET /api/cloud/workspaces": { body: { self: { registry: { connected: false } } } } });
    await surfaces.onSurface({ surface: "computers", answers: off }, async (page, sent) => {
      await page.locator('[data-computers-refusal="disconnected"]').waitFor();
      expect(await sent("POST")).toHaveLength(0);
    });
  }, 30_000);

  it("stacks on a phone inside the screen, its fields at 16px", async () => {
    await surfaces.onSurface({ surface: "computers", answers: answers(), context: PHONE }, async (page) => {
      await page.locator("[data-policy-bar]").waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      expect(await page.locator("[data-policy-version]").evaluate((node) => getComputedStyle(node).fontSize)).toBe("16px");
    });
  }, 30_000);
});
