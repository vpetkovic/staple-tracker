/**
 * Settings → Labs, rendered to a string (no DOM in this suite): the Switch's locked and dark
 * looks, a flag row in every state, the section's two groups in a window on one workspace and
 * on All workspaces, the empty page above "No longer experiments", the confirmation's facts, and
 * the nav's fourth group with its mark. Layout at 1440px and 390px is checked in the browser.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionContext } from "@/lib/session";
import { workspaceSettings, type SettingCategoryView } from "@/lib/settings";
import type { LabFlagReport, LabsReport } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { Switch } from "../page/blocks";
import { SettingsShell } from "../SettingsShell";
import { LabsSection } from "../LabsSection";
import {
  LABS_CATEGORY,
  LABS_FLAG_PARAM,
  LABS_SCOPE_PARAM,
  landingCategory,
  readLabsRoute,
  resolveCategory,
  settingsNav,
  showsScopeChip,
  withLabsFlag,
  withLabsScope,
  withSettingsRoute,
  withShellCategories,
} from "../settings-shell";
import { settingsIcon } from "../settings-icons";
import { FlagRow, IDLE_PRESS, type PressState } from "./FlagRow";
import { ConfirmFacts } from "./SharedChangeConfirm";
import { confirmCopy } from "./labs-model";
import { setLabsReport } from "./labs-store";
import { NOW, OWN_DEVICES, SHARED, flag, report, workspace } from "./labs-fixture";
import { StageTag } from "@/components/labs/StageTag";

const noop = () => {};
const switchTag = (html: string, marker: string) => new RegExp(`<button[^>]*${marker}[^>]*>`).exec(html)?.[0] ?? "";

describe("the Switch", () => {
  const render = (checked: boolean, disabled: boolean) => renderToStaticMarkup(<Switch checked={checked} disabled={disabled} onCheckedChange={noop} label="x" />);

  it("keeps a locked switch in the tab order: aria-disabled, never the disabled attribute", () => {
    for (const checked of [true, false]) {
      const html = render(checked, true);
      expect(html).toContain('role="switch"');
      expect(html).toContain('aria-disabled="true"');
      expect(html).not.toContain(" disabled=");
      expect(html).not.toContain("tabindex=\"-1\"");
      expect(html).toContain("cursor-not-allowed");
    }
    expect(render(true, false)).not.toContain("aria-disabled");
  });

  it("draws locked and off hollow, and locked and on at half strength", () => {
    const off = render(false, true);
    expect(off).toContain('data-switch-state="locked-off"');
    expect(off).toContain("ring-border-strong");
    expect(off).toContain("bg-[var(--ds-gray-500)]");
    expect(off).not.toContain("opacity-50");
    const on = render(true, true);
    expect(on).toContain('data-switch-state="locked-on"');
    expect(on).toContain("opacity-50");
  });

  it("gives the dark off thumb a light grey, and keeps on unchanged", () => {
    expect(render(false, false)).toContain("dark:bg-[var(--ds-gray-800)]");
    expect(render(true, false)).not.toContain("dark:bg-[var(--ds-gray-800)]");
    // Forced colours keep the on state visible.
    expect(render(true, false)).toContain("forced-colors:bg-[Highlight]");
  });
});

describe("the stage tag", () => {
  it("is a neutral word: dashed for Experimental, solid on the sunken surface for Beta, with its title", () => {
    const experimental = renderToStaticMarkup(<StageTag stage="experimental" />);
    expect(experimental).toContain(">Experimental<");
    expect(experimental).toContain("border-dashed");
    expect(experimental).toContain('title="Unfinished. It can change or be removed in any release."');
    const beta = renderToStaticMarkup(<StageTag stage="beta" />);
    expect(beta).toContain(">Beta<");
    expect(beta).toContain("bg-surface-sunken");
    expect(renderToStaticMarkup(<StageTag stage="beta" onClick={noop} />)).toMatch(/^<button type="button"/);
  });
});

const flows = flag({ id: "flows", title: "Agent flows", ideaRef: "I-APP-12", docsUrl: "https://example.com/flows" });
const escalate = flag({ id: "escalate", title: "Auto-escalate", stage: "beta", requires: ["flows"] });

function row(f: LabFlagReport, press: Partial<PressState> = {}, over: { ws?: string | null; open?: boolean; workspaces?: { slug: string; prefix: string }[] } = {}) {
  return renderToStaticMarkup(
    <ul>
      <FlagRow
        rowId={`labs-flag-${f.id}`}
        flag={f}
        siblings={[flows, escalate, f]}
        ws={over.ws === undefined ? "alpha" : over.ws}
        me="ada"
        now={NOW}
        press={{ ...IDLE_PRESS, ...press }}
        onPress={noop}
        onResolve={noop}
        workspaces={over.workspaces ?? [{ slug: "alpha", prefix: "APP" }]}
        defaultOpen={over.open}
      />
    </ul>,
  );
}

describe("a flag row in every state", () => {
  it("off: a pressable switch named by the title and described by the summary", () => {
    const html = row(flows);
    const tag = switchTag(html, 'data-labs-switch="flows"');
    expect(tag).toContain('aria-checked="false"');
    expect(tag).not.toContain("aria-disabled");
    const titleId = /aria-labelledby="([^"]+)"/.exec(tag)?.[1];
    expect(html).toContain(`id="${titleId}"`);
    expect(html).toMatch(new RegExp(`id="${titleId}"[^>]*>Agent flows<`));
    expect(tag).toMatch(/aria-describedby="[^"]*-summary"/);
    expect(html).not.toContain("data-labs-note");
    expect(html).toContain(">Experimental<");
  });

  it("on with Details open: provenance, the facts, the command, the local idea link and Read more", () => {
    const on = { ...flows, stored: true, effective: true, source: "workspace" as const, changedBy: "ada", changedAt: "2026-12-09T12:00:00.000Z" };
    const html = row(on, {}, { open: true });
    expect(html).toContain("<details open");
    expect(html).toContain("Turned on by you · Dec 9");
    for (const label of ["When on", "When off", "Takes effect", "Stored", "Changed", "Command", "Idea"]) expect(html).toContain(`>${label}<`);
    expect(html).toContain("staple labs off flows --ws alpha --person");
    expect(html).toContain('href="http://localhost/?ws=alpha&amp;view=plan&amp;issue=I-APP-12"');
    expect(html).toContain(">Read more<");
    // The disclosure is named for its flag, and lists what it changes.
    expect(html).toContain('<span class="sr-only">, Agent flows</span>');
    expect(html).toContain("Changes UI and CLI");
  });

  it("draws no idea link where its workspace is not registered, and keeps Read more for everybody", () => {
    const html = row(flows, {}, { workspaces: [{ slug: "beta", prefix: "BET" }] });
    expect(html).not.toContain("data-labs-idea");
    expect(html).toContain("data-labs-docs");
  });

  it("saving: the thumb already moved, a second press is held, and the switch keeps its look", () => {
    for (const value of [true, false]) {
      const base = value ? flows : { ...flows, effective: true, stored: true };
      const tag = switchTag(row(base, { pending: value }), 'data-labs-switch="flows"');
      expect(tag).toContain(`aria-checked="${value}"`);
      expect(tag).toContain('aria-busy="true"');
      // Not a lock: no hollow off, no half strength.
      expect(tag).not.toContain("aria-disabled");
      expect(tag).toContain(`data-switch-state="${value ? "on" : "off"}"`);
      expect(tag).not.toContain("opacity-50");
    }
  });

  it("could not save: the thumb back and the store's sentence, announced", () => {
    const html = row(flows, { error: "Couldn't turn this on. The workspace database is locked by another process. Nothing changed." });
    expect(switchTag(html, 'data-labs-switch="flows"')).toContain('aria-checked="false"');
    expect(html).toMatch(/role="alert"[^>]*>Couldn&#x27;t turn this on\. The workspace database is locked by another process\. Nothing changed\.</);
  });

  it("on at next start: the saved value, the note and the neutral notice, no restart button", () => {
    const restart = flag({ id: "hub", scope: "computer", title: "Open on All workspaces", takesEffect: "next-start", stored: true, effective: true, running: false, restartPending: true, source: "config" });
    const html = row(restart, {}, { ws: null });
    expect(switchTag(html, 'data-labs-switch="hub"')).toContain('aria-checked="true"');
    expect(html).toContain(">On at next start<");
    expect(html).toContain("data-labs-restart");
    expect(html).toContain("This window stays as it is.");
    expect(html).not.toMatch(/>Restart</);
    expect(html).toContain("Applies at next start");
  });

  it("set by the environment, computer and workspace: locked with a lock, focusable, the line names STAPLE_LABS", () => {
    const computer = flag({ id: "diffs", scope: "computer", stored: false, effective: true, source: "env", lockedBy: "env" });
    const html = row(computer, {}, { ws: null });
    const tag = switchTag(html, 'data-labs-switch="diffs"');
    expect(tag).toContain('aria-checked="true"');
    expect(tag).toContain('aria-disabled="true"');
    expect(tag).toMatch(/aria-describedby="[^"]*-note [^"]*-reason"/);
    expect(html).toContain("data-labs-lock");
    expect(html).toContain(">Set by server environment<");
    expect(html).toContain('Locked on by <code class="font-mono">STAPLE_LABS</code> where Staple was started.');
    const ws = row(flag({ id: "flows2", effective: true, source: "env", lockedBy: "env" }));
    expect(ws).toContain("Nothing is written to the workspace, so other computers are not affected.");
    // The notices come after Details; the reason line before it.
    const restart = row(flag({ id: "hub", scope: "computer", takesEffect: "next-start", stored: true, effective: true, running: false, restartPending: true }), {}, { ws: null });
    expect(restart.indexOf("<details")).toBeLessThan(restart.indexOf("data-labs-restart"));
    expect(html.indexOf("data-labs-reason")).toBeLessThan(html.indexOf("<details"));
  });

  it("needs another: locked off and hollow, naming the requirement", () => {
    const html = row({ ...escalate, lockedBy: "requires" });
    const tag = switchTag(html, 'data-labs-switch="escalate"');
    expect(tag).toContain('data-switch-state="locked-off"');
    expect(html).toContain(">Needs Agent flows<");
    expect(html).toContain("Turn on Agent flows in this workspace first.");
  });

  it("paused: off, locked, and it comes back on with its requirement", () => {
    const html = row({ ...escalate, stored: true, lockedBy: "requires", paused: true });
    expect(switchTag(html, 'data-labs-switch="escalate"')).toContain('aria-checked="false"');
    expect(html).toContain(">Paused<");
    expect(html).toContain("Paused while Agent flows is off. It comes back on with it.");
  });

  it("changed elsewhere: the new value, its line and the row tinted once", () => {
    const html = row({ ...flows, effective: true, stored: true, changedBy: "kim", changedAt: "2026-12-10T11:59:50.000Z" }, { changed: "kim turned this on from another device, just now.", tint: true });
    expect(html).toContain("data-labs-changed-row");
    expect(html).toContain("bg-surface-hover");
    expect(html).toContain("kim turned this on from another device, just now.");
    expect(html).toContain("Turned on by kim · just now");
  });

  it("differs on two devices: the amber notice with Keep on and Turn off", () => {
    const html = row({ ...flows, stored: true, effective: true, conflict: { id: "c", local: true, remote: false, remoteAt: null, detectedAt: "2026-12-10T10:00:00.000Z" } });
    expect(html).toContain(">Differs on two devices<");
    expect(html).toMatch(/data-labs-conflict="" role="status"[^>]*data-tone|data-labs-conflict/);
    expect(html).toMatch(/data-labs-resolve="local"[^>]*>Keep on</);
    expect(html).toMatch(/data-labs-resolve="remote"[^>]*>Turn off</);
  });

  it("Beta wears the solid tag", () => {
    expect(row(escalate)).toContain(">Beta<");
  });
});

function section(r: LabsReport, session: Parameters<typeof fakeSession>[0], target: string, query: { ws?: string; all?: boolean }) {
  setLabsReport(query, r);
  return renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession(session)}>
      <LabsSection settings={workspaceSettings()} target={target} />
    </SessionContext.Provider>,
  );
}

describe("the section", () => {
  const computerFlag = flag({ id: "diffs", scope: "computer", title: "Inline diffs" });

  it("on one workspace: This computer above Workspace <name>, no picker, the shared badge and the closing sentence", () => {
    const r = report({ computer: { name: "studio", flags: [computerFlag] }, workspaces: [workspace("alpha", [flows, escalate], SHARED)] });
    const html = section(r, { mode: "workspace", ws: "alpha", workspaces: [{ slug: "alpha", prefix: "APP" }] }, "alpha", { ws: "alpha" });
    expect(html.indexOf('data-labs-group="computer"')).toBeLessThan(html.indexOf('data-labs-group="workspace"'));
    expect(html).toContain("Every workspace here · never synced");
    expect(html).toMatch(/Workspace <span[^>]*>alpha<\/span>/);
    expect(html).not.toContain("data-labs-picker");
    expect(html).toContain("Synced. A change reaches every member.");
    expect(html).toContain("Shared with 3 members. A change reaches all of them.");
    expect(html).toContain("Shared · 3 members");
    expect(html).toContain("staple labs on|off --person");
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain("Which workspace?");
  });

  it("with no workspace chosen in a window on several: All workspaces, each flag once with a count and a switch per workspace, no bulk switch", () => {
    const r = report({
      workspaces: [
        workspace("alpha", [{ ...flows, effective: true, stored: true }], SHARED, "APP"),
        workspace("beta", [flows], OWN_DEVICES, "BET"),
        workspace("gamma", [flows], undefined, "GAM"),
      ],
    });
    const workspaces = [
      { slug: "alpha", prefix: "APP" },
      { slug: "beta", prefix: "BET" },
      { slug: "gamma", prefix: "GAM" },
    ];
    const html = section(r, { mode: "hub", ws: "", workspaces }, "", { all: true });
    expect(html).toContain("data-labs-picker");
    expect(html).toContain("Each switch changes one workspace");
    expect(html.match(/data-labs-flag="flows"/g)).toHaveLength(1);
    expect(html).toContain(">On in 1 of 3<");
    for (const ws of ["alpha", "beta", "gamma"]) expect(html).toContain(`aria-label="Agent flows in ${ws}"`);
    expect(html.match(/role="switch"/g)).toHaveLength(3);
    expect(html).toContain(">3 members<");
    expect(html).toContain(">your 2 devices<");
    expect(html).toContain(">this computer only<");
    // The experiment's own line carries no provenance; each workspace's row does.
    const head = html.slice(html.indexOf('data-labs-flag="flows"'), html.indexOf("data-labs-ws-list"));
    expect(head).not.toContain("data-labs-note");
    // Details comes before the workspace switches.
    expect(html.indexOf("<details")).toBeLessThan(html.indexOf("data-labs-ws-list"));
  });

  it("with no experiments: the calm empty state, no closing sentence, and what left Labs recently", () => {
    const r = report({
      release: "0.5.1",
      noLongerExperiments: [
        { id: "saved", scope: "workspace", title: "Saved filters", outcome: "graduated", in: "0.5.0" },
        { id: "tables", scope: "workspace", title: null, outcome: "removed", in: "0.4.0" },
        { id: "ancient", scope: "workspace", title: "Ancient", outcome: "graduated", in: "0.2.0" },
      ],
    });
    const html = section(r, { mode: "workspace", ws: "alpha", workspaces: [{ slug: "alpha", prefix: "APP" }] }, "alpha", { ws: "alpha" });
    expect(html).toContain("No experiments in this version");
    expect(html).toContain("Nothing on this page is needed for everyday work.");
    expect(html).not.toContain("data-labs-closing");
    expect(html).toContain("No longer experiments");
    expect(html).toContain("Since v0.4.0");
    expect(html).toContain("Part of Staple since v0.5.0. On for every workspace.");
    expect(html).toContain(">Graduated<");
    expect(html).toContain(">Removed<");
    expect(html).not.toContain("Ancient");
  });
});

describe("the shared-change confirmation", () => {
  it("lists who it reaches with their discs, what happens, and the line about history", () => {
    const copy = confirmCopy({ flag: flows, value: true, ws: "alpha", members: SHARED, dependents: [], me: "ada", now: NOW });
    const html = renderToStaticMarkup(<ConfirmFacts copy={copy} names={SHARED.names} />);
    expect(html).toContain("data-labs-confirm-facts");
    expect(html).toContain("ada (you), kim, lee");
    expect(html).toContain(">If you turn it off later<");
    expect(html).toContain("Recorded in the workspace&#x27;s history under your name.");
    expect(renderToStaticMarkup(<ConfirmFacts copy={{ ...copy, stale: true }} names={[]} />)).toBe("");
  });
});

describe("the Settings nav and the Labs route", () => {
  const registry: SettingCategoryView[] = [
    { id: "statuses", label: "Statuses", description: "", scope: "workspace", editor: "statuses", order: 10 },
    { id: "machine", label: "This machine", description: "", scope: "global", editor: "fields", order: 90 },
  ];
  const categories = withShellCategories(registry);

  it("adds a fourth group, Experimental, last, holding Labs with the flask", () => {
    const nav = settingsNav(categories);
    expect(nav.at(-1)?.group).toEqual({ id: "labs", heading: "Experimental" });
    expect(nav.at(-1)?.categories.map((c) => c.id)).toEqual(["labs"]);
    expect(settingsIcon("labs").displayName ?? "").toMatch(/Flask/);
    expect(showsScopeChip("labs")).toBe(false);
    expect(showsScopeChip("integrations")).toBe(true);
  });

  it("never lands on Labs, and opens on it from ?settings=labs with no workspace chosen", () => {
    expect(landingCategory(categories)).not.toBe("labs");
    expect(resolveCategory(categories, "labs")).toBe("labs");
    expect(LABS_CATEGORY.scope).toBe("global");
  });

  it("draws the mark and no scope chip on Labs", () => {
    const html = renderToStaticMarkup(
      <SettingsShell
        categories={categories}
        active="labs"
        layout="two-pane"
        pane="content"
        mode="drawer"
        scope={{ workspace: "alpha", globalPath: "/x", globalPresent: true }}
        onSelect={noop}
        onBack={noop}
        onToggleMode={noop}
        onClose={noop}
        renderCategory={() => <p>page</p>}
        labsOn={3}
      />,
    );
    expect(html).toContain('data-settings-group="labs"');
    expect(html).toContain(">Experimental<");
    expect(html).toMatch(/data-labs-mark="3"[^>]*title="3 experiments on"/);
    expect(html).toContain(">3 on<");
    expect(html).not.toContain("data-settings-category-scope");
    const none = renderToStaticMarkup(
      <SettingsShell categories={categories} active="statuses" layout="stacked" pane="nav" mode="drawer" scope={{ workspace: "alpha", globalPath: "/x", globalPresent: true }} onSelect={noop} onBack={noop} onToggleMode={noop} onClose={noop} renderCategory={() => null} labsOn={0} />,
    );
    expect(none).not.toContain("data-labs-mark");
  });

  it("reads and writes Labs' own parameters, and drops them on another section", () => {
    expect(readLabsRoute(`?settings=labs&${LABS_SCOPE_PARAM}=all&${LABS_FLAG_PARAM}=flows`)).toEqual({ all: true, flag: "flows" });
    expect(readLabsRoute("?settings=labs")).toEqual({ all: false, flag: "" });
    const all = withLabsScope("http://h/?settings=labs&settings-ws=alpha", { all: true });
    expect(new URL(all).searchParams.get(LABS_SCOPE_PARAM)).toBe("all");
    const back = new URL(withLabsScope(all, { workspace: "beta" }));
    expect(back.searchParams.get(LABS_SCOPE_PARAM)).toBeNull();
    expect(back.searchParams.get("settings-ws")).toBe("beta");
    const linked = withLabsFlag("http://h/?settings=labs", "flows");
    expect(new URL(linked).searchParams.get(LABS_FLAG_PARAM)).toBe("flows");
    const elsewhere = new URL(withSettingsRoute(`${linked}&${LABS_SCOPE_PARAM}=all`, "statuses"));
    expect(elsewhere.searchParams.get(LABS_FLAG_PARAM)).toBeNull();
    expect(elsewhere.searchParams.get(LABS_SCOPE_PARAM)).toBeNull();
    expect(new URL(withSettingsRoute(linked, "labs")).searchParams.get(LABS_FLAG_PARAM)).toBe("flows");
  });
});

describe("the nav's workspace picker", () => {
  it("shows its value at the rows' own size: 13px on a desk and 14px on a phone, never the primitive's", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../SettingsDialog.tsx", import.meta.url), "utf8");
    const trigger = /<SelectTrigger\s+data-settings-target[\s\S]*?className=\{cn\(([\s\S]*?)\)\}/.exec(source)?.[1] ?? "";
    const [phone = "", desk = ""] = trigger.split("stacked")[1]?.split(/\n\s*:/) ?? [];
    // A size class at `md:` too, so the primitive's `md:text-sm` never wins at either width.
    expect(desk).toContain("h-8 text-body md:text-body");
    expect(phone).toContain("h-9 text-[14px] md:text-[14px]");
  });
});
