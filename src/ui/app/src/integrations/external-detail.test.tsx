import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectionLinks } from "@/detail/tabs/ExternalLinksTab";
import { LinkRow } from "./LinkList";
import { groupLinks, type ExternalLink } from "./model";
export function sourceLink(n: number): ExternalLink {
  return {
    id: `link-${n}`,
    issueId: "local",
    parentResourceId: null,
    parentMissing: false,
    position: 0,
    createdBy: "tester",
    createdAt: "2026-11-23T00:00:00Z",
    updatedAt: "2026-11-23T00:00:00Z",
    resource: {
      id: `resource-${n}`,
      ref: {
        providerId: "github",
        host: "github.com",
        scopeId: "host",
        containerId: "42",
        id: String(n),
        kind: "issue",
      },
      key: `team/repo#${n}`,
      url: `https://github.com/team/repo/issues/${n}`,
      title: `Source ${n}`,
      body: "Cached source body",
      status: { id: "open", name: "Open" },
      fetchedAt: "2026-11-23T00:00:00Z",
      createdAt: "2026-11-23T00:00:00Z",
      updatedAt: "2026-11-23T00:00:00Z",
      contextShared: false,
    },
  };
}
describe("external ticket context", () => {
  it("groups by immutable provider scope and repository rather than a shared display name", () => {
    const a = sourceLink(1),
      b = sourceLink(2),
      c = sourceLink(3);
    b.resource.ref.host = "git.example";
    c.resource.ref.containerId = "900";
    expect(groupLinks([a, b, c])).toHaveLength(3);
    expect(groupLinks([a, sourceLink(4)])[0]?.links).toHaveLength(2);
  });
  it("keeps the saved body readable offline, without a refresh, and sharing off by default", () => {
    const link = sourceLink(1);
    const html = renderToStaticMarkup(
      <ul>
        <LinkRow
          link={link}
          peers={[link]}
          links={[link]}
          depth={0}
          guides={[]}
          hasChildren={false}
          refreshWith={null}
          open
          onOpenChange={() => {}}
          onWrite={async () => {}}
          now={Date.parse("2026-11-23T00:05:00Z")}
        />
      </ul>,
    );
    expect(html).toContain("Cached source body");
    expect(html).not.toContain("Refresh team/repo#1");
    expect(html).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(html).toContain("Sharing also sends this title, description and state");
    expect(html).not.toContain('type="checkbox"');
  });
});

it("keeps the saved issue below a provider read error and offers a retry", () => {
  const noop = () => {};
  const html = renderToStaticMarkup(<ConnectionLinks links={[sourceLink(2)]} loading={false}
    loadError="Could not read github.com" retry={noop} section="all" onSection={noop}
    onLink={noop} onOpenSettings={noop} connections={null} onWrite={async () => {}}
    refreshAll={{ running: false, error: null, run: noop }} now={Date.parse("2026-11-23T01:00:00Z")} />);
  expect(html).toContain('role="alert"');
  expect(html).toContain("Could not read github.com");
  expect(html).toContain(">Try again<");
  expect(html).toContain(">Source 2<");
  expect(html.indexOf("Try again")).toBeLessThan(html.indexOf("Source 2"));
  expect(html).toContain("#2 · team/repo · issue · saved");
  expect(html).toContain('data-link-state="open"');
});
