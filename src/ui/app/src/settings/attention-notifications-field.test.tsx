/**
 * The Inbox notification's row in General: the toggle, and what this browser allows said
 * plainly under it (AttentionNotificationsField.tsx).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { NotifyPermission } from "@/lib/attention-notify";
import type { SettingDefinitionView, WorkspaceSettingsEnvelope } from "@/lib/settings";
import { AttentionNotificationsField, notifyPermissionNote } from "./AttentionNotificationsField";

const definition: SettingDefinitionView = {
  key: "machine.attentionNotifications",
  category: "machine",
  scope: "global",
  schema: { type: "boolean" },
  default: false,
  version: 1,
  sensitivity: "normal",
  ui: { label: "Notify me when a decision needs me", description: "An open Staple page notifies.", control: "toggle", order: 50, browserWritable: true },
};

const envelope = (value: boolean | undefined): WorkspaceSettingsEnvelope =>
  ({
    registry: { categories: [], definitions: [definition] },
    values: {},
    unknownKeys: [],
    global: {
      path: "/home/config.json",
      present: true,
      values:
        value === undefined
          ? {}
          : { [definition.key]: { key: definition.key, scope: "global", value, source: "config", version: 1 } },
    },
  }) as unknown as WorkspaceSettingsEnvelope;

const render = (value: boolean | undefined, permission: NotifyPermission) =>
  renderToStaticMarkup(
    <AttentionNotificationsField
      definition={definition}
      settings={envelope(value)}
      write={async () => null}
      permissionApi={{ current: () => permission, request: async () => permission }}
    />,
  );

describe("the Inbox notification's Settings row", () => {
  it("is off by default, an enabled switch, with nothing to say about a browser that allows it", () => {
    const html = render(undefined, "granted");
    // DELIBERATELY CHANGED: the page blocks' Switch (a button) replaces the checkbox with an
    // On/Off caption; its state is aria-checked, and no scope tag sits beside the label any more.
    expect(html).toMatch(/<button type="button" role="switch" id="setting-machine\.attentionNotifications" aria-checked="false"/);
    expect(html).not.toMatch(/<button[^>]*role="switch"[^>]* (?:aria-)?disabled=/);
    expect(html).toContain('for="setting-machine.attentionNotifications"');
    expect(html).not.toContain("data-scope-tag");
    expect(html).not.toContain("data-notify-permission");
  });

  it("on, in a browser that allows it: on, and no note", () => {
    const html = render(true, "granted");
    expect(html).toContain('aria-checked="true"');
    expect(html).not.toContain("data-notify-permission");
  });

  it("speaks the page's words, not the registry's", () => {
    const html = render(false, "granted");
    expect(html).toContain("An open page sends a desktop notification for new decisions in Needs you, including reminders that come due.");
    expect(html).not.toContain("An open Staple page notifies.");
  });

  // DELIBERATELY CHANGED: this used to pin a "viewed from another device" lock. The server takes
  // a write from any page that holds the UI token, so the switch works wherever the page is open.
  it("ties the switch to what it does and to what this browser allows", () => {
    const html = renderToStaticMarkup(
      <AttentionNotificationsField
        definition={definition}
        settings={envelope(true)}
        write={async () => null}
        permissionApi={{ current: () => "default", request: async () => "default" }}
      />,
    );
    expect(html).not.toMatch(/<button[^>]*role="switch"[^>]* (?:aria-)?disabled=/);
    const described = html.match(/<button[^>]*role="switch"[^>]*aria-describedby="([^"]+)"/)?.[1] ?? "";
    for (const id of described.split(" ")) expect(html, id).toContain(`id="${id}"`);
    expect(described.split(" ").length).toBeGreaterThanOrEqual(1);
  });

  it("says plainly beside the toggle that this browser blocks them, on or off", () => {
    for (const value of [true, false]) {
      const html = render(value, "denied");
      expect(html).toContain('data-notify-permission="denied"');
      expect(html).toContain("This browser blocks notifications from Staple, so none will show.");
    }
  });

  it("offers to ask a browser that was never asked, once the setting is on", () => {
    const html = render(true, "default");
    expect(html).toContain("This browser has not been asked to show them yet.");
    expect(html).toContain("Allow notifications in this browser");
    expect(render(false, "default")).not.toContain("Allow notifications");
  });

  it("says when the browser cannot show them at all", () => {
    expect(notifyPermissionNote(false, "unsupported")).toMatch(/cannot show notifications/);
    expect(notifyPermissionNote(true, "granted")).toBeNull();
  });
});
