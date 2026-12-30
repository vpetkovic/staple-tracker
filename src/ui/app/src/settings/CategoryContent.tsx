/**
 * WHAT A CATEGORY SHOWS — R6b (STA-177). The shell's one extension point.
 *
 * The shell enumerates categories and never looks inside one; this is the file that
 * does. It switches on the registry's `editor` — the one field a category carries to
 * say what kind of surface it needs — so a new `fields` category registered in
 * src/core/settings-registry.ts renders here with no edit to the shell, and a future
 * bespoke editor is one more arm of this switch rather than a conditional in the nav.
 *
 * Every arm is a form built from the primitives in ./form (R6c, STA-178): Statuses and
 * Kinds are `VocabularyList` on a draft; a `fields` category is `FieldsForm`, which
 * renders a control per definition from the registry's value schema. All three write
 * through the dialog's `applyTo` and report their dirty state up through
 * `onDirtyChange`, which is what lets the shell refuse to close over unsaved edits.
 *
 * The Kinds arm passes ONE thing more (R5d, STA-184): the `kinds.appearance` map and the
 * two functions that write it. That setting is registered in the `kinds` category, but
 * the category's editor is the vocabulary list rather than `FieldsForm` — so the row's
 * glyph picker is its control, and this is where the two are joined.
 */
import { settingValueIn, type SettingCategoryView, type SettingOp, type WorkspaceSettingsEnvelope } from "@/lib/settings";
import type { Refusal } from "@/lib/refusal";
import type { VocabularyOp } from "@/lib/types";
import { PLUGINS_CATEGORY } from "./plugins/model";
import { IntegrationsSection } from "./IntegrationsSection";
import { CloudSection } from "./CloudSection";
import { isCloudCategory } from "./cloud-settings";
import { isTelemetryCategory } from "./telemetry-settings";
import { TelemetrySection } from "./TelemetrySection";
import { FieldsForm } from "./FieldsForm";
import { FOLLOW_UPS_GROUP_ID } from "./field-copy";
import { FollowUpPreview, useSamplePrefix } from "./follow-ups/FollowUpPreview";
import { AttentionNotificationsField } from "./AttentionNotificationsField";
import { StartupWorkspaceField } from "./StartupWorkspaceField";
import { ATTENTION_NOTIFICATIONS_SETTING } from "@/lib/attention-notify";
import { STARTUP_WORKSPACE_SETTING } from "@/lib/session-workspace";
import { VocabularyList } from "./VocabularyList";
import { DEFAULT_KIND_SETTING_KEY, servedGlyphMap } from "./glyph-picker/glyph-picker-model";
import { sanitizeThroughServer } from "./glyph-picker/sanitize";
import { kindRows, statusRows } from "./settings-ops";
import { INTEGRATIONS_CATEGORY_ID, isHubRegistryCategory, isWorkspaceCloudCategory } from "./settings-shell";
import { isMembersCategory } from "./members-settings";
import { MembersSection } from "./MembersSection";
import { isProjectsCategory } from "./projects-settings";
import { ProjectsSection } from "./ProjectsSection";
import { isComputersCategory } from "./computers-settings";
import { ComputersSection } from "./ComputersSection";
import { isUpdatesCategory } from "./updates-settings";
import { UpdatesSection } from "./UpdatesSection";
import { JoinOfferCard } from "@/components/join/JoinOffer";
import { lazyNamed } from "@/lib/lazy";
import { LoadingState } from "@/views/ViewChrome";
import { isLabsCategory, isNavigationCategory } from "./settings-shell";

/** These sections load the first time they are opened, as the views and dialogs do. */
const PluginsSection = lazyNamed(() => import("./plugins/PluginsSection"), "PluginsSection", <LoadingState rows={4} />).Component;

const LabsSection = lazyNamed(() => import("./LabsSection"), "LabsSection", <LoadingState rows={4} />).Component;

const NavigationSection = lazyNamed(() => import("./NavigationSection"), "NavigationSection", <LoadingState rows={4} />).Component;

const FlowsSection = lazyNamed(() => import("./FlowsSection"), "FlowsSection", <LoadingState rows={4} />).Component;

/**
 * The type a new task really gets, which is what the page marks Default. The stored choice
 * counts only while it names a configured type; otherwise the store falls back to `task`, then
 * to the first type (`defaultKind()` in src/core/store.ts), and the page shows that same answer
 * rather than marking nothing.
 */
export function effectiveDefaultKind(chosen: string, kinds: ReadonlyArray<{ id: string }>): string {
  if (kinds.some((kind) => kind.id === chosen)) return chosen;
  if (kinds.some((kind) => kind.id === "task")) return "task";
  return kinds[0]?.id ?? "";
}

export interface ApplyTo {
  (target: "statuses" | "kinds", ops: VocabularyOp[]): Promise<Refusal | null>;
  (target: "settings" | "global", ops: SettingOp[]): Promise<Refusal | null>;
}

export interface CategoryContentProps {
  category: SettingCategoryView;
  settings: WorkspaceSettingsEnvelope;
  applyTo: ApplyTo;
  onDirtyChange: (dirty: boolean) => void;
  /** The workspace a per-workspace section edits (the cloud section's sync identity included). */
  ws?: string;
  /**
   * the workspace the sheet is pointed at, even on a global section. Cloud account
   * offers "Join the shared workspace" for it, which `ws` cannot say on a single-workspace page.
   */
  joinWs?: string;
  /** The nav picker's choose, for a section that draws the picker a second time (Labs). */
  chooseWorkspace?: (slug: string) => void;
}

export function CategoryContent({ category, settings, applyTo, onDirtyChange, ws, joinWs, chooseWorkspace }: CategoryContentProps) {
  // The follow-up preview's sample references wear this workspace's prefix when the page knows it.
  const prefix = useSamplePrefix(ws ?? joinWs);
  /**
   * CLOUD IS MATCHED BY ID, BEFORE THE EDITOR SWITCH — S13 (STA-258).
   *
   * Every other arm below is reached through `category.editor`, which is a field
   * the SERVER sends: the registry says what kind of surface a category needs and
   * this file provides it. Cloud has no registry entry and cannot have one — the
   * registry describes values stored in the workspace database, the workspace
   * database synchronizes, and a credential or an `auto` flag replicated to every
   * device is exactly the consent this epic promises not to spend on somebody
   * else's behalf. See `cloud-settings.ts`, and `src/core/cloud/connection.ts`
   * for the original argument.
   *
   * So it is matched on its id, first, and `applyTo` is deliberately not passed
   * down: `applyTo` writes `/api/settings`, and there is nothing in this section
   * that route could ever legally carry.
   */
  /** Labs spans both scopes and writes through `/api/labs`, never `applyTo`. */
  if (isLabsCategory(category.id)) return <LabsSection settings={settings} target={joinWs ?? ""} chooseWorkspace={chooseWorkspace} />;
  /** The order of the pages: its own store (`lib/navigation-store.ts`), saved as it is changed. */
  if (isNavigationCategory(category.id)) return <NavigationSection />;
  if (category.id === PLUGINS_CATEGORY.id) return <PluginsSection />;
  if (category.id === INTEGRATIONS_CATEGORY_ID) return <IntegrationsSection ws={ws} settings={settings} applyTo={applyTo} onDirtyChange={onDirtyChange} />;
  if (isCloudCategory(category.id)) {
    return (
      <>
        {/* the join card lives here too, for the workspace Settings is pointed at. */}
        {joinWs ?? ws ? <JoinOfferCard ws={(joinWs ?? ws)!} className="mb-6" /> : null}
        <CloudSection ws={ws} part="machine" />
      </>
    );
  }
  /**
   * The two sections split out of Cloud when Settings became global: the hub registry
   * (the computer's, like Cloud) and one workspace's own connection (per workspace, `ws`
   * is the in-Settings picker's choice). Same component, same state machine, one part each.
   */
  if (isHubRegistryCategory(category.id)) return <CloudSection ws={ws} part="registry" />;
  if (isWorkspaceCloudCategory(category.id)) return <CloudSection ws={ws} part="workspace" />;
  /** the people sharing this workspace. Fetches from the service on open; a person opened it. */
  if (isMembersCategory(category.id)) return <MembersSection key={ws} ws={ws} />;
  /** the workspace's projects (projects-settings.ts). */
  if (isProjectsCategory(category.id)) return ws ? <ProjectsSection ws={ws} /> : null;
  /** Updates of this computer, and the policy for a person's others: `/api/update*`, never `applyTo` (updates-settings.ts). */
  if (isUpdatesCategory(category.id)) return <UpdatesSection />;
  if (isComputersCategory(category.id)) return <ComputersSection onDirtyChange={onDirtyChange} />;
  /** "Usage & budget": machine-local like Cloud, matched by id for the same reason (`telemetry-settings.ts`). */
  if (isTelemetryCategory(category.id)) return <TelemetrySection />;

  switch (category.editor) {
    case "statuses":
      return (
        <VocabularyList
          target="statuses"
          rows={statusRows(settings.statuses)}
          usage={settings.usage.statuses}
          categories={settings.categories}
          requiredCategories={settings.requiredCategories}
          write={(ops) => applyTo("statuses", ops)}
          onDirtyChange={onDirtyChange}
        />
      );
    case "kinds":
      return (
        <VocabularyList
          target="kinds"
          rows={kindRows(settings.kinds)}
          usage={settings.usage.kinds}
          write={(ops) => applyTo("kinds", ops)}
          kindSettings={{
            glyphs: servedGlyphMap(settings),
            defaultKind: effectiveDefaultKind(String(settingValueIn(settings, DEFAULT_KIND_SETTING_KEY)?.value ?? ""), settings.kinds),
            write: (ops) => applyTo("settings", ops),
            sanitize: sanitizeThroughServer,
          }}
          onDirtyChange={onDirtyChange}
        />
      );
    case "flows":
      return <FlowsSection ws={ws} settings={settings} write={(ops) => applyTo("settings", ops)} onDirtyChange={onDirtyChange} />;
    case "fields":
      return (
        <FieldsForm
          definitions={settings.registry.definitions.filter((d) => d.category === category.id)}
          settings={settings}
          write={(ops) => applyTo("settings", ops)}
          writeGlobal={(ops) => applyTo("global", ops)}
          onDirtyChange={onDirtyChange}
          renderField={(definition) => {
            if (definition.key === ATTENTION_NOTIFICATIONS_SETTING) {
              return (
                <AttentionNotificationsField
                  definition={definition}
                  settings={settings}
                  write={(ops) => applyTo("global", ops)}
                />
              );
            }
            if (definition.key === STARTUP_WORKSPACE_SETTING) {
              return (
                <StartupWorkspaceField
                  definition={definition}
                  settings={settings}
                  write={(ops) => applyTo("global", ops)}
                />
              );
            }
            return undefined;
          }}
          renderGroupFooter={(group) => (group.id === FOLLOW_UPS_GROUP_ID ? <FollowUpPreview group={group} prefix={prefix} /> : null)}
        />
      );
  }
}
