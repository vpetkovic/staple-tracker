/**
 * THE UNIFIED WORKFLOW ON A PHONE: every control on its pages is drawn at desk size and reaches
 * 44px under a finger through an invisible area, and every field is 16px below `md`, so focusing
 * one never zooms. With the experiment off the shared pages (Milestones, Plan) are exactly as
 * before: no marker, no wider reach, their own field sizes. The measured sizes in the running app
 * are the PR's evidence; these pin the parts that make them. Invented workspaces only.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BUTTON_TAP, ICON_TAP, IDENTIFIERS_LINE, LINE_TAP } from "@/detail/record/record-taps";
import { SessionContext, type StapleSession } from "@/lib/session";
import { useFieldText, useTouchReach } from "@/lib/unified-workflow";
import { fakeSession } from "@/views/fake-session";
import { AllWorkspacesOutline } from "@/views/milestones/AllWorkspacesMilestones";
import { listRow } from "@/views/milestones/fixtures";
import { AddWorkForm } from "@/views/milestones/milestone-parts";
import { groupAllMilestones } from "@/views/milestones/milestones-model";
import { MilestonesOutline } from "@/views/milestones/MilestonesOutline";

const root = fileURLToPath(new URL("..", import.meta.url));
const css = (file: string) => readFileSync(join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const ON = { labs: { computer: { unifiedWorkflow: true }, workspaces: {} } } as Partial<StapleSession>;
const draw = (node: ReactNode, over: Partial<StapleSession> = {}) => renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ ws: "acme", ...over })}>{node}</SessionContext.Provider>);
const NOW = new Date("2026-09-04T12:00:00.000Z");
const sheet = () => css("styles/touch-reach.css");
const rows = [listRow({ milestone: { id: "m1", identifier: "APP-30", title: "Beta launch", state: "active" } })];

/** A Tailwind spacing step or arbitrary length, in px (`1.5` is 6px, `[14px]` is 14px). */
const px = (step: string) => (step.startsWith("[") ? Number.parseFloat(step.slice(1)) : Number(step) * 4);
/** What a class string adds above and below (and beside) a control under a finger. */
function reach(classes: string): { y: number; x: number } {
  const all = /pointer-coarse:before:-inset-(\[[\d.]+px\]|[\d.]+)(?:\s|$)/.exec(classes);
  const y = /pointer-coarse:before:-inset-y-(\[[\d.]+px\]|[\d.]+)/.exec(classes);
  return { y: px((y ?? all)![1]!), x: all ? px(all[1]!) : 0 };
}

describe("a record page's controls", () => {
  const CENTRED = ["pointer-coarse:before:top-[calc(50%-22px)]", "pointer-coarse:before:h-11"];
  it("stay at desk size under a finger and reach 44px through an invisible area", () => {
    for (const tap of [BUTTON_TAP, ICON_TAP, LINE_TAP]) {
      expect(tap).toMatch(/(?:^|\s)relative(?:\s|$)/);
      expect(tap).toContain("pointer-coarse:min-h-0");
      expect(tap).toContain("pointer-coarse:before:absolute");
      expect(tap).toContain("pointer-coarse:before:content-['']");
    }
    // Any height, bordered or not (an absolute box is measured inside the border): a 44px area centred on it.
    for (const tap of [BUTTON_TAP, LINE_TAP]) for (const part of CENTRED) expect(tap).toContain(part);
    expect(BUTTON_TAP).not.toMatch(/before:-inset-y-/);
    // The 32px ghost ⋯ and Show details (no border): 6px every way, 44px square.
    expect(ICON_TAP).toContain("pointer-coarse:size-8");
    expect(32 + 2 * reach(ICON_TAP).y).toBe(44);
    expect(32 + 2 * reach(ICON_TAP).x).toBe(44);
    // The identifiers' line is 44px under a finger, so their reach stays inside it.
    expect(IDENTIFIERS_LINE).toBe("pointer-coarse:min-h-11");
  });

  it("are the header's, the track's and the Overview's, not a stub", () => {
    const page = readFileSync(join(root, "detail/record/RecordPage.tsx"), "utf8");
    expect(page).toMatch(/<PrimaryAction [^\n]*className=\{BUTTON_TAP\} \/>/);
    expect(page).toMatch(/<PlanPrimary [^\n]*className=\{BUTTON_TAP\} \/>/);
    expect(page.match(/triggerClassName=\{cn\("text-text-secondary", ICON_TAP\)\}/g)).toHaveLength(2);
    expect(page).toMatch(/data-record-identifier=\{value\}[\s\S]{0,500}?LINE_TAP/);
    expect(page).toMatch(/IDENTIFIERS_LINE\)\} data-record-identifiers=""/);
    expect(page).toContain('data-record-scroll="" data-touch-reach=""');
    expect(page).not.toMatch(/NOTICE_TAP/);
    const overview = readFileSync(join(root, "detail/record/FeatureOverview.tsx"), "utf8");
    expect(overview.match(/className=\{BUTTON_TAP\}/g)!.length).toBeGreaterThanOrEqual(3);
    const track = readFileSync(join(root, "components/plain/FeatureTrack.tsx"), "utf8");
    expect(track).not.toMatch(/pointer-coarse:before:-inset/);
    expect(track.match(/pointer-coarse:before:top-\[calc\(50%-22px\)\]/g)).toHaveLength(2);
  });

  it("keep the tab strip whole: tabs at desk size in a 46px strip, each reaching 44px inside it", () => {
    const record = css("detail/record/record.css");
    const touch = /@media \(pointer: coarse\) \{([\s\S]*)\}\s*$/.exec(record.trim())![1]!;
    expect(touch).toMatch(/\[data-record-tabs\] \[role="tablist"\] \{\s*height: 46px;/);
    expect(touch).toMatch(/\[data-record-tabs\] \[role="tab"\] \{\s*min-height: 0;/);
    expect(touch).toMatch(/\[data-record-tabs\] \[role="tab"\]::before \{[^}]*top: calc\(50% - 22px\);[^}]*height: 44px;/);
  });
});

describe("the shared pages' 44px reach", () => {
  it("marks the Milestones frame only while the workflow is on, on one workspace and on All workspaces", () => {
    const outline = (lens: "open" | "shipped" | null) => draw(<MilestonesOutline workspace="acme" rows={rows} effective={[]} queueRevision={1} onAuthError={() => {}} lens={lens} />);
    expect(outline(null)).not.toContain("data-touch-reach");
    expect(outline("open")).toMatch(/data-milestones-view="acme" data-touch-reach=""/);
    expect(outline("shipped")).toMatch(/data-milestones-view="acme" data-touch-reach=""/);
    const all = groupAllMilestones([{ workspace: "acme-api", ok: true, rows }]);
    const every = (lens: "open" | null) => draw(<AllWorkspacesOutline all={all} now={NOW} onOpen={() => {}} lens={lens} />, { mode: "hub", ws: "" });
    expect(every(null)).not.toContain("data-touch-reach");
    expect(every("open")).toMatch(/data-all-milestones="" data-touch-reach=""/);
  });

  it("marks Features' frame from the flag, and All workspaces (only ever on) always", () => {
    const plan = readFileSync(join(root, "views/plan/PlanView.tsx"), "utf8");
    expect(plan).toContain('data-touch-reach={unified ? "" : undefined}');
    expect(readFileSync(join(root, "views/plan/AllWorkspacesPlan.tsx"), "utf8")).toContain('data-plan-all="" data-touch-reach=""');
  });

  it("reaches 44px only under a finger and only inside the marker", () => {
    const media = /@media \(pointer: coarse\) \{([\s\S]*)\}\s*$/.exec(sheet().trim());
    expect(media).not.toBeNull();
    expect(sheet().replace(media![0], "").trim()).toBe("");
    for (const rule of media![1]!.split("}").map((r) => r.trim()).filter(Boolean)) {
      const [selectors] = rule.split("{");
      for (const selector of selectors!.split(/,(?![^(]*\))/)) expect(selector.trim(), selector).toMatch(/^\[data-touch-reach\]/);
    }
    expect(sheet()).toContain("height: 44px;");
    expect(sheet()).toContain("top: calc(50% - 22px);");
  });

  it("names controls the pages draw, so a renamed attribute cannot drop the reach quietly", () => {
    const names = [...new Set([...sheet().matchAll(/\[(data-[a-z-]+)\]/g)].map((m) => m[1]!))].filter((n) => n !== "data-touch-reach");
    expect(names.length).toBeGreaterThanOrEqual(20);
    const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f))
      .map((f) => readFileSync(join(root, f), "utf8"))
      .join("\n");
    for (const name of names) expect(sources, name).toMatch(new RegExp(`\\b${name}[=\\s>]`));
  });
});

describe("a task row's two cues on a phone", () => {
  const row = css("components/task-list/desktop-row.css");
  it("reach 44px under a finger with the workflow on (28px drawn, 8px above and below)", () => {
    expect(row).toMatch(/@media \(pointer: coarse\) \{\s*\.staple-row-horizon-indicator\.staple-row-axes-indicator \{\s*position: relative;\s*z-index: 1;\s*\}\s*\.staple-row-horizon-indicator\.staple-row-axes-indicator::before \{\s*content: "";\s*position: absolute;\s*inset: -8px 0;/);
    expect(28 + 2 * 8).toBe(44);
  });
  it("leave the horizon-only button (the workflow off) as it was: no reach of its own", () => {
    expect(row).not.toMatch(/\.staple-row-horizon-indicator(?!\.staple-row-axes-indicator)[^{,]*::before/);
  });
});

describe("fields on the shared pages", () => {
  const field = (html: string, label: string) => new RegExp(`<input[^>]*aria-label="${label}"[^>]*>`).exec(html)?.[0] ?? `<missing ${label}>`;
  it("add work: the page's 12px with the workflow off, as before; 16px below md with it on", () => {
    const form = (over: Partial<StapleSession> = {}) => draw(<AddWorkForm busy={false} ready exampleRef="APP-12" failure={null} onAdd={() => {}} />, over);
    for (const label of ["Identifier to add", "Note for the new member"]) {
      expect(field(form(), label)).toMatch(/class="[^"]*\btext-label\b/);
      expect(field(form(), label)).not.toMatch(/\bmd:text-label\b/);
      expect(field(form(ON), label)).toMatch(/class="[^"]*\btext-base md:text-label\b/);
    }
  });
  it("marks a portalled menu or popover only while the workflow is on, and reads off outside the app", () => {
    const Probe = () => <i data-on={String(useTouchReach())} />;
    expect(renderToStaticMarkup(<Probe />)).toBe('<i data-on="false"></i>');
    expect(draw(<Probe />)).toBe('<i data-on="false"></i>');
    expect(draw(<Probe />, ON)).toBe('<i data-on="true"></i>');
    for (const file of ["views/milestones/MilestoneSection.tsx", "views/plan/HorizonHeader.tsx", "views/plan/plan-board.tsx", "views/milestones/MilestoneDue.tsx"]) {
      expect(readFileSync(join(root, file), "utf8"), file).toMatch(/data-touch-reach=\{reach \? "" : undefined\}/);
    }
    expect(sheet()).toMatch(/\[data-touch-reach\]\[role="menu"\] :is\(\[role="menuitem"\][^)]*\) \{\s*min-height: 44px;/);
  });
  it("reads one hook: the page's own size off, 16px below md on", () => {
    const Probe = ({ desk }: { desk: "text-label" | "text-body" }) => <i className={useFieldText(desk)} />;
    expect(draw(<Probe desk="text-label" />)).toBe('<i class="text-label"></i>');
    expect(draw(<Probe desk="text-body" />)).toBe('<i class="text-body"></i>');
    expect(draw(<Probe desk="text-label" />, ON)).toBe('<i class="text-base md:text-label"></i>');
    expect(draw(<Probe desk="text-body" />, ON)).toBe('<i class="text-base md:text-body"></i>');
    // A native picker keeps the browser's size off (nothing added) and is 16px on a phone on.
    const Native = () => <i className={useFieldText("native")} />;
    expect(draw(<Native />)).toBe('<i class=""></i>');
    expect(draw(<Native />, ON)).toBe('<i class="max-md:text-base"></i>');
    expect(readFileSync(join(root, "detail/tabs/PlanTab.tsx"), "utf8")).toMatch(/appearance-none opacity-0", fieldText\)/);
  });
  it("is the due date's field and the horizon date fields' (popovers and forms a static render does not open)", () => {
    const due = readFileSync(join(root, "views/milestones/MilestoneDue.tsx"), "utf8");
    expect(due).toContain('useFieldText("text-body")');
    expect(due).toMatch(/type="date"[\s\S]{0,400}?className=\{cn\("h-9 min-h-0", fieldText\)\}/);
    const parts = readFileSync(join(root, "views/plan/plan-parts.tsx"), "utf8");
    expect(parts).toMatch(/export function DateField[\s\S]{0,300}?useFieldText\("text-label"\)/);
    for (const file of ["views/plan/HorizonHeader.tsx", "views/plan/HorizonsLens.tsx"]) {
      const source = readFileSync(join(root, file), "utf8");
      expect(source, file).toContain("<DateField");
      expect(source, file).not.toContain('type="date"');
    }
  });
});
