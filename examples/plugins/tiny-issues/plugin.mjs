export function register({ serve, PluginError }) {
  // This service is small enough to return one complete snapshot per request.
  function snapshot(select) {
    return async (params, { signal }) => {
      const { host, config, providerId } = params;
      const canonical = "https://" + host;
      const api = config.fixturePort ? "http://127.0.0.1:" + config.fixturePort : canonical;
      const response = await fetch(api + "/api/issues", { signal, redirect: "error" })
        .catch(() => { throw new PluginError("offline", "Cannot reach Tiny Issues."); });
      if (!response.ok) throw new PluginError("unavailable", "Tiny Issues returned an error.");
      const { projects, issues, scopeId } = await response.json();
      if (params.scopeId && params.scopeId !== scopeId)
        throw new PluginError("forbidden", "Check your Tiny Issues connection.");

      const containers = projects.map(({ id, name }) => ({
        id, name, url: canonical + "/projects/" + encodeURIComponent(id),
      }));
      const items = issues.map(({ id, project, key, title, body }) => ({
        ref: { providerId, host, scopeId, containerId: project, kind: "issue", id },
        url: canonical + "/issues/" + encodeURIComponent(key),
        key, title, body, status: null, fetchedAt: new Date().toISOString(),
      }));
      return select(params, { scopeId, containers, items });
    };
  }

  serve({
    "provider.health": snapshot((_, { scopeId }) => ({ state: "ready", scopeId })),
    "provider.listContainers": snapshot((_, { containers }) => ({ items: containers, nextCursor: null })),
    "provider.readContainer": snapshot(({ id, kind }, { containers }) =>
      containers.find(c => kind === "project" && c.id === id) ?? null),
    "provider.search": snapshot(({ text, containerId }, { items }) => ({
      items: items.filter(i => (!containerId || containerId === i.ref.containerId)
        && (i.key + " " + i.title).toLowerCase().includes(text.toLowerCase())),
      nextCursor: null,
    })),
    "provider.resolve": snapshot(({ locator }, { items }) => {
      const item = items.find(i => locator.url ? locator.url === i.url
        : locator.key === i.key && locator.containerId === i.ref.containerId);
      return item ? { ref: item.ref, key: item.key, url: item.url } : null;
    }),
    "provider.read": snapshot(({ ref }, { items }) => {
      const item = items.find(i => i.ref.id === ref.id && i.ref.containerId === ref.containerId && i.ref.kind === ref.kind);
      if (!item) throw new PluginError("not_found", "Issue no longer exists.");
      return item;
    }),
  });
}
