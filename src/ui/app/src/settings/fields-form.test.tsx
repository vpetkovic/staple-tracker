/**
 * A registry-driven category renders real controls — R6c (STA-178), for R6d to use, on the page
 * blocks.
 *
 * The fixture registers one definition per value schema, and none of them are named anywhere in
 * FieldsForm: a boolean is a switch, an integer a number field with its bounds (and its unit), a
 * string a text field, an enum a menu, or a described choice when the page's copy gives every value
 * a sentence. Each is a row in a titled group with its label and description; there is no scope tag.
 * A global setting the page may write applies at once; any other is a read-only fact with the
 * command that changes it. Rendered with `react-dom/server`, as the neighbours are.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  SEED_SETTINGS,
  type SettingCategoryView,
  type SettingDefinitionView,
  type WorkspaceSettingsEnvelope,
} from "@/lib/settings";
import { CategoryContent } from "./CategoryContent";
import { FieldsForm, groupFooterContext, UnsavedFooter } from "./FieldsForm";

/** The first button whose opening tag contains `marker` (an attribute, or the text right after the tag). */
function buttonTag(html: string, marker: string): string {
  const match = html.match(new RegExp(`<button[^>]*${marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^>]*>`));
  if (!match) throw new Error(`no button for ${marker}`);
  return match[0];
}
const isDisabled = (tag: string) => tag.includes(' disabled=""');

/** The opening tag of the element with this id. */
function tagWithId(html: string, id: string): string {
  const match = html.match(new RegExp(`<[a-z]+ [^>]*id="${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>`));
  if (!match) throw new Error(`no element with id ${id}`);
  return match[0];
}

/** The markup of one row, from its `data-settings-field` to the next one. */
function rowOf(html: string, key: string): string {
  const marker = `data-settings-field="setting-${key}"`;
  const start = html.indexOf(marker);
  if (start === -1) throw new Error(`no row for ${key}`);
  return html.slice(start).split("data-settings-field=")[1]!;
}

const definition = (key: string, over: Partial<SettingDefinitionView>): SettingDefinitionView => ({
  key,
  category: "workflow",
  scope: "workspace",
  schema: { type: "boolean" },
  default: false,
  version: 1,
  sensitivity: "normal",
  ui: { label: key, description: `About ${key}.`, control: "toggle", order: 0 },
  ...over,
});

const DEFINITIONS: SettingDefinitionView[] = [
  // `queue.*` keys have page copy (field-copy.ts); `workflow.*` keys have none.
  definition("queue.policy", {
    category: "queue",
    schema: { type: "enum", values: ["advisory", "strict"] },
    default: "advisory",
    ui: { label: "Queue policy", description: "How pickup order is enforced. advisory: (exit 10).", control: "select", order: 0 },
  }),
  definition("queue.silentClaimMinutes", {
    category: "queue",
    schema: { type: "integer", min: 1, max: 10_080 },
    default: 30,
    ui: { label: "Silent claim after (minutes)", description: "The registry's words.", control: "number", order: 1 },
  }),
  definition("workflow.fixture", {
    ui: { label: "Fixture toggle", description: "A second control, to prove there is no conditional.", control: "toggle", order: 2 },
  }),
  definition("workflow.limit", {
    schema: { type: "integer", min: 1, max: 10 },
    default: 3,
    ui: { label: "Limit", description: "How many.", control: "number", order: 3 },
  }),
  definition("workflow.prefix", {
    schema: { type: "string", pattern: "^[a-z]+$", patternHint: "Lowercase letters only." },
    default: "sta",
    ui: { label: "Prefix", description: "The identifier prefix.", control: "text", order: 4 },
  }),
  definition("workflow.mode", {
    schema: { type: "enum", values: ["fast", "slow"] },
    default: "fast",
    ui: { label: "Mode", description: "How it runs.", control: "select", order: 5 },
  }),
];

const GLOBALS: SettingDefinitionView[] = [
  definition("machine.browser", {
    category: "machine",
    scope: "global",
    schema: { type: "enum", values: ["auto", "always", "never"] },
    default: "auto",
    ui: { label: "Open the browser", description: "Whether `staple open` launches a browser: auto, always, or never.", control: "select", order: 10, browserWritable: true },
  }),
  definition("machine.port", {
    category: "machine",
    scope: "global",
    schema: { type: "integer", min: 1, max: 65_535 },
    default: 4400,
    ui: { label: "Preferred port", description: "The port the local UI server asks for first.", control: "number", order: 20 },
  }),
  definition("machine.setupComplete", {
    category: "machine",
    scope: "global",
    ui: { label: "Setup complete", description: "Set once the first-run setup has finished.", control: "toggle", order: 30 },
  }),
  definition("machine.humanName", {
    category: "machine",
    scope: "global",
    schema: { type: "string", patternHint: "one line of at most 80 characters" },
    default: "",
    ui: { label: "Your name", description: "Approve and Request changes … Empty means the gate's owner.", control: "text", order: 40, browserWritable: true },
  }),
];

const envelope = (values: WorkspaceSettingsEnvelope["values"], definitions = DEFINITIONS): WorkspaceSettingsEnvelope => ({
  ...SEED_SETTINGS,
  registry: { categories: [], definitions },
  values,
  unknownKeys: [],
  global: {
    path: "/home/vp/.staple/config.json",
    present: true,
    values: { "machine.browser": { key: "machine.browser", scope: "global", value: "never", source: "config", version: 1 } },
  },
});

const STORED = envelope({
  "queue.policy": { key: "queue.policy", scope: "workspace", value: "strict", source: "workspace", version: 1 },
});

const html = renderToStaticMarkup(<FieldsForm definitions={DEFINITIONS} settings={STORED} write={async () => null} />);
const general = renderToStaticMarkup(
  <FieldsForm definitions={GLOBALS} settings={envelope({}, GLOBALS)} write={async () => null} writeGlobal={async () => null} />,
);

describe("controls come from the value schema", () => {
  it("an enum is a menu (the value it shows is `shownValue`, pinned in fields-draft.test.ts)", () => {
    // Radix renders the selected item's text only once mounted, so a static render
    // proves the control and its wiring, not the text inside it.
    expect(html).toMatch(/<button[^>]*role="combobox"[^>]*id="setting-workflow\.mode"[^>]*aria-describedby="setting-workflow\.mode-description"/);
  });

  it("an enum whose every value has a sentence is a described choice, in words, under its label", () => {
    const row = rowOf(html, "queue.policy");
    expect(row).toMatch(/role="radiogroup" aria-labelledby="setting-queue\.policy-label"/);
    const radios = [...row.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0]);
    expect(radios).toHaveLength(2);
    expect(radios.find((tag) => tag.includes('value="strict"'))).toContain('checked=""');
    expect(radios.find((tag) => tag.includes('value="advisory"'))).not.toContain("checked");
    expect(row).toContain(">Advisory<");
    expect(row).toContain("An agent can still take a later item.");
    expect(row).toContain(">Strict<");
    expect(row).toContain("Dependencies, gates and claims are enforced either way.");
    // The store's words (raw values, exit codes) are the CLI's, not the page's.
    expect(row).not.toContain("exit 10");
    expect(row).not.toMatch(/>advisory</);
  });

  it("a boolean is a switch", () => {
    expect(html).toMatch(/<button type="button" role="switch" id="setting-workflow\.fixture" aria-checked="false"/);
  });

  it("an integer is a number field with the schema's bounds and the default, and its unit after it", () => {
    const limit = tagWithId(html, "setting-workflow.limit");
    for (const attribute of ['type="number"', 'min="1"', 'max="10"', 'value="3"']) expect(limit).toContain(attribute);
    expect(rowOf(html, "queue.silentClaimMinutes")).toMatch(/id="setting-queue\.silentClaimMinutes"[\s\S]*?>minutes<\/span>/);
  });

  it("a string is a text field whose description carries the registry's pattern hint", () => {
    expect(tagWithId(html, "setting-workflow.prefix")).toMatch(/^<input type="text"[^>]*value="sta"/);
    expect(html).toContain("The identifier prefix. Lowercase letters only.");
  });

  it("every control is the desk's size at every width", () => {
    for (const id of ["workflow.limit", "workflow.prefix", "workflow.mode"]) {
      expect(tagWithId(html, `setting-${id}`), id).toMatch(/class="[^"]*h-8 min-h-0/);
    }
  });
});

describe("the words are the page's, and nothing says which store a value lives in", () => {
  it("copy replaces the registry's label and description; a key without copy keeps the registry's", () => {
    const row = rowOf(html, "queue.silentClaimMinutes");
    expect(row).toContain("Flag a quiet claim after");
    expect(row).not.toContain("Silent claim after (minutes)");
    expect(row).not.toContain("The registry&#x27;s words.");
    expect(rowOf(html, "workflow.fixture")).toContain("A second control, to prove there is no conditional.");
  });

  it("DELIBERATELY CHANGED: no scope or source tag on any row (it was \"Workspace · workspace\" beside every label)", () => {
    expect(html).not.toContain("data-scope-tag");
    expect(html).not.toContain("Workspace · ");
    expect(general).not.toContain("data-scope-tag");
  });

  it("rows sit in titled groups: the category's own, or one for keys no copy places", () => {
    expect(html).toMatch(/<h4[^>]*>Picking up work<\/h4>[\s\S]*setting-queue\.policy[\s\S]*<h4[^>]*>Settings<\/h4>[\s\S]*setting-workflow\.fixture/);
  });

  it("every row's description is what its control is described by", () => {
    for (const key of ["queue.silentClaimMinutes", "workflow.limit", "workflow.prefix", "workflow.mode"]) {
      expect(html, key).toContain(`id="setting-${key}-description"`);
      expect(html, key).toMatch(new RegExp(`aria-describedby="setting-${key.replace(".", "\\.")}-description"`));
    }
  });
});

describe("Changed and Reset only where a value differs from its default", () => {
  it("a stored value away from the default says Changed and offers its Reset; a default row shows neither", () => {
    expect(rowOf(html, "queue.policy")).toContain(">Changed<");
    expect(isDisabled(buttonTag(html, 'aria-label="Reset Queue policy to default"'))).toBe(false);
    expect(rowOf(html, "workflow.limit")).not.toContain(">Changed<");
    expect(html).not.toContain('aria-label="Reset Limit to default"');
  });

  it("DELIBERATELY CHANGED: Reset all to defaults is the group's action, and only while a row in it is changed (it was an always-visible bar button)", () => {
    expect(html).toMatch(/<h4[^>]*>Picking up work<\/h4>[\s\S]*?>Reset all to defaults<\/button>[\s\S]*?setting-queue\.policy/);
    expect(html.match(/>Reset all to defaults</g)).toHaveLength(1);
    const clean = renderToStaticMarkup(<FieldsForm definitions={DEFINITIONS} settings={envelope({})} write={async () => null} />);
    expect(clean).not.toContain("Reset all to defaults");
    expect(clean).not.toContain(">Changed<");
  });
});

describe("the footer exists only while there is something to save", () => {
  it("DELIBERATELY CHANGED: a clean page has no Save bar at all (it was always there, disabled)", () => {
    expect(html).not.toContain("data-settings-footer");
    expect(html).not.toContain("data-action-bar");
    expect(html).not.toMatch(/>Save( changes)?<\/button>/);
  });

  it("a dirty page's footer counts the changes and offers Discard and Save", () => {
    const footer = (count: number, canSave = true) =>
      renderToStaticMarkup(
        <UnsavedFooter count={count} state={{ canSave, canCancel: true, saving: false }} onDiscard={() => {}} onSave={() => {}} />,
      );
    expect(footer(1)).toContain(">1 unsaved change<");
    expect(footer(2)).toContain(">2 unsaved changes<");
    expect(isDisabled(buttonTag(footer(2), ">Save<"))).toBe(false);
    expect(isDisabled(buttonTag(footer(2), ">Discard<"))).toBe(false);
    // A draft with an error in it cannot be saved, but it can be discarded.
    expect(isDisabled(buttonTag(footer(2, false), ">Save<"))).toBe(true);
    const saving = renderToStaticMarkup(
      <UnsavedFooter count={2} state={{ canSave: false, canCancel: false, saving: true }} onDiscard={() => {}} onSave={() => {}} />,
    );
    expect(saving).toContain("Saving…");
    expect(saving).toContain('aria-busy="true"');
  });

  it("says so when a category has nothing registered", () => {
    const empty = renderToStaticMarkup(<FieldsForm definitions={[]} settings={STORED} write={async () => null} />);
    expect(empty).toContain("Nothing is registered in this category yet.");
  });
});

describe("a global setting applies at once where the page may write it, and is a fact where it may not", () => {
  it("a browser-writable one is an enabled control, in words, with its own Reset when changed", () => {
    expect(general).toMatch(/<button[^>]*role="combobox"[^>]*id="setting-machine\.browser"/);
    expect(isDisabled(buttonTag(general, 'id="setting-machine.browser"'))).toBe(false);
    expect(rowOf(general, "machine.browser")).toContain(">Changed<");
    expect(general).toContain('aria-label="Reset Open the browser to default"');
    expect(general).toMatch(/What <code[^>]*>staple open<\/code> does\./);
    expect(tagWithId(general, "setting-machine.humanName")).toMatch(/^<input type="text"/);
    expect(isDisabled(tagWithId(general, "setting-machine.humanName"))).toBe(false);
    // The format rule is a note, not glued to the description.
    expect(rowOf(general, "machine.humanName")).toContain("One line, up to 80 characters.");
    expect(general).not.toContain("Empty means the gate");
  });

  it("DELIBERATELY CHANGED: one the page may not write is its value and the command that changes it (it was a disabled control and a sentence per row)", () => {
    const row = rowOf(general, "machine.port");
    expect(row).toContain('data-read-only=""');
    expect(row).toContain(">4400<");
    expect(row).toMatch(/Change with <code[^>]*>staple config set port &lt;number&gt;<\/code>/);
    expect(general).not.toMatch(/<input[^>]*id="setting-machine\.port"/);
    expect(general).not.toContain("Global settings are edited with");
  });

  it("internal state is not shown", () => {
    expect(general).not.toContain("setting-machine.setupComplete");
    expect(general).not.toContain("Setup complete");
  });

  it("without a global writer, even a browser-writable one is a read-only fact", () => {
    const noWriter = renderToStaticMarkup(<FieldsForm definitions={GLOBALS} settings={envelope({}, GLOBALS)} write={async () => null} />);
    expect(rowOf(noWriter, "machine.browser")).toContain('data-read-only=""');
    expect(rowOf(noWriter, "machine.browser")).toContain(">Never<");
  });

  it("groups General's rows as You, then This computer", () => {
    expect(general).toMatch(/<h4[^>]*>You<\/h4>[\s\S]*setting-machine\.humanName[\s\S]*<h4[^>]*>This computer<\/h4>[\s\S]*setting-machine\.browser[\s\S]*setting-machine\.port/);
  });
});

describe("opened from another device", () => {
  const where = globalThis.location;
  afterEach(() => {
    (globalThis as { location?: unknown }).location = where;
  });

  // DELIBERATELY CHANGED: this used to pin a read-only page with every control off. That was a
  // regression: the server takes a write from any page holding the UI token (a phone on the
  // tailnet), so the page stays editable and says nothing about another device.
  it("stays editable, with no notice, on a tailnet origin", () => {
    (globalThis as { location?: unknown }).location = { hostname: "100.64.0.9", origin: "http://100.64.0.9:4440" };
    const queue = renderToStaticMarkup(<FieldsForm definitions={DEFINITIONS} settings={STORED} write={async () => null} />);
    const machine = renderToStaticMarkup(
      <FieldsForm definitions={GLOBALS} settings={envelope({}, GLOBALS)} write={async () => null} writeGlobal={async () => null} />,
    );
    for (const [which, page] of Object.entries({ queue, machine })) {
      expect(page, which).not.toContain("another device");
      const controls = [...page.matchAll(/<(input|button)[^>]*>/g)].map((m) => m[0]);
      expect(controls.length, which).toBeGreaterThan(0);
      for (const tag of controls) expect(tag, which).not.toContain('disabled=""');
    }
  });
});

/**
 * R6d (STA-179) — the Queue category, through the shell's one extension point.
 *
 * `CategoryContent` is handed the category the registry served and the envelope, and
 * picks the editor from the category's `editor` alone. The definitions below mirror the
 * REGISTERED `queue.policy` (test/settings-registry.test.ts pins the registry side; this
 * pins the render side) plus one fixture toggle in the same category that no build has
 * ever registered — the ticket's "adding a second toggle requires no shell conditional",
 * proved twice: both controls render, and none of the shell's files names either key.
 */
describe("the Queue category renders from registry metadata alone", () => {
  const QUEUE_POLICY: SettingDefinitionView = definition("queue.policy", {
    category: "queue",
    schema: { type: "enum", values: ["advisory", "strict"] },
    default: "advisory",
    ui: {
      label: "Queue policy",
      description:
        "How the pickup queue binds agents. advisory: the queue orders and explains, and a checkout is never refused for order. " +
        "strict: an agent's checkout of a later item is refused (out_of_order, exit 10) while an earlier eligible item exists, and the refusal names what to take instead.",
      control: "select",
      order: 10,
    },
  });
  const FIXTURE_TOGGLE: SettingDefinitionView = definition("queue.fixtureToggle", {
    category: "queue",
    ui: { label: "Fixture toggle", description: "Registered by this test only.", control: "toggle", order: 20 },
  });
  const queueCategory: SettingCategoryView = {
    id: "queue",
    label: "Queue",
    description: "How agents pick work up from this workspace's queue.",
    scope: "workspace",
    editor: "fields",
    order: 30,
  };
  const served: WorkspaceSettingsEnvelope = {
    ...SEED_SETTINGS,
    registry: { categories: [queueCategory], definitions: [QUEUE_POLICY, FIXTURE_TOGGLE] },
    values: {},
    unknownKeys: [],
    global: { path: "/home/vp/.staple/config.json", present: false, values: {} },
  };
  const page = renderToStaticMarkup(
    <CategoryContent category={queueCategory} settings={served} applyTo={async () => null} onDirtyChange={() => {}} />,
  );

  it("DELIBERATELY CHANGED: renders the queue policy as two described choices before any Save (it was a menu of raw values with exit codes)", () => {
    expect(page).toMatch(/role="radiogroup" aria-labelledby="setting-queue\.policy-label"/);
    expect(page).toContain("An agent is refused a later item while an earlier one is ready, and is told what to take instead.");
    expect(page).not.toContain("exit 10");
    // Clean: no Save anywhere yet, so the consequence is read before one appears.
    expect(page).not.toMatch(/>Save<\/button>/);
  });

  it("renders a second fixture toggle in the same category with no shell change", () => {
    expect(page).toMatch(/<button type="button" role="switch" id="setting-queue\.fixtureToggle"/);
    expect(page).toContain("Registered by this test only.");
  });

  it("none of the shell's files names the setting or its category", () => {
    for (const file of ["SettingsShell.tsx", "CategoryContent.tsx", "FieldsForm.tsx", "SettingsDialog.tsx", "SettingsMount.tsx"]) {
      const source = readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), "utf8");
      // The prose may cite the ticket; the code may not branch on the key or the category id.
      expect(source, file).not.toMatch(/["'`]queue(\.policy)?["'`]/);
      expect(source, file).not.toMatch(/advisory|strict/);
    }
  });
});

/**
 * A GROUP FOOTER FOLLOWS THE UNSAVED DRAFT. `renderGroupFooter` gets each group's stable id and
 * a context read from the draft: `groupFooterContext` is that context, called directly (no DOM
 * to type into), and the render proves it is mounted under the group's rows with a clean draft.
 */
describe("a group footer", () => {
  const followUps: SettingDefinitionView[] = [
    definition("queue.followUps", {
      category: "queue",
      schema: { type: "enum", values: ["off", "band"] },
      default: "off",
      ui: { label: "Follow-up pickup", description: "Registry words.", control: "select", order: 40 },
    }),
    definition("queue.followUpRunCap", {
      category: "queue",
      schema: { type: "integer", min: 0, max: 50 },
      default: 3,
      ui: { label: "Follow-ups per run", description: "Registry words.", control: "number", order: 42 },
    }),
  ];
  const all = [...DEFINITIONS, ...followUps];
  const served = {
    "queue.followUpRunCap": { key: "queue.followUpRunCap", scope: "workspace" as const, value: 5, source: "workspace" as const, version: 1 },
  };

  it("gets a stable id per group, and is drawn inside that group", () => {
    const seen: string[] = [];
    const page = renderToStaticMarkup(
      <FieldsForm
        definitions={all}
        settings={envelope(served, all)}
        write={async () => null}
        renderGroupFooter={(group) => {
          seen.push(`${group.id}|${group.title}|${group.dirty}|${group.valid}|${String(group.read("queue.followUpRunCap"))}`);
          return <p data-footer-of={group.id} />;
        }}
      />,
    );
    expect(seen).toContain("follow_ups|Follow-up findings|false|true|5");
    expect(seen.some((line) => line.startsWith("picking_up|Picking up work|"))).toBe(true);
    const group = page.slice(page.indexOf('data-settings-group="follow_ups"'));
    expect(group.indexOf('data-settings-field="setting-queue.followUpRunCap"')).toBeLessThan(group.indexOf('data-footer-of="follow_ups"'));
  });

  it("reads the live draft, says when it is dirty, and when a typed number is not valid yet", () => {
    const group = { id: "follow_ups", title: "Follow-up findings", definitions: followUps };
    const clean = groupFooterContext(group, {}, served, {});
    expect([clean.dirty, clean.valid, clean.read("queue.followUps"), clean.read("queue.followUpRunCap")]).toEqual([false, true, "off", 5]);

    const edited = groupFooterContext(group, { "queue.followUps": { op: "set", key: "queue.followUps", value: "band" } }, served, {});
    expect([edited.dirty, edited.valid, edited.read("queue.followUps"), edited.saved("queue.followUps")]).toEqual([true, true, "band", "off"]);

    const typing = groupFooterContext(
      group,
      { "queue.followUpRunCap": { op: "set", key: "queue.followUpRunCap", value: "" } },
      served,
      { "queue.followUpRunCap": "Enter a whole number." },
    );
    expect([typing.dirty, typing.valid, typing.read("queue.followUpRunCap"), typing.saved("queue.followUpRunCap")]).toEqual([true, false, "", 5]);

    const reset = groupFooterContext(group, { "queue.followUpRunCap": { op: "reset", key: "queue.followUpRunCap" } }, served, {});
    expect(reset.read("queue.followUpRunCap")).toBe(3);
    // An error or edit in another group is not this group's.
    expect(groupFooterContext(group, { "workflow.limit": { op: "set", key: "workflow.limit", value: 99 } }, served, { "workflow.limit": "x" }, all))
      .toMatchObject({ dirty: false, valid: true });
    expect(groupFooterContext(group, {}, served, {}).read("unknown.key")).toBeUndefined();
  });

  it("CategoryContent mounts the follow-up preview under the follow-up group only", () => {
    const category: SettingCategoryView = { id: "queue", label: "Queue", description: "", scope: "workspace", editor: "fields", order: 0 };
    const page = renderToStaticMarkup(
      <CategoryContent category={category} settings={envelope(served, all)} applyTo={async () => null} onDirtyChange={() => {}} />,
    );
    expect(page.match(/data-followup-preview=""/g)).toHaveLength(1);
    const group = page.slice(page.indexOf('data-settings-group="follow_ups"'));
    expect(group).toContain("data-followup-preview");
    expect(page.slice(0, page.indexOf('data-settings-group="follow_ups"'))).not.toContain("data-followup-preview");
  });
});
