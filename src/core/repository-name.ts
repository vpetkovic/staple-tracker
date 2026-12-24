// A portable Git remote. Never persist a credential, checkout path or URL query.
const hostName = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
export function repositoryName(raw: string): string | null {
  const remote = raw.trim().replace(/^[^/@:]+@([^:/]+):/, "ssh://git@$1/");
  if (!/^(?:(?:https?|ssh|git):\/\/)?[^/]+\/[^/]/i.test(remote) || /[\s\\?#]/.test(remote)) return null;
  try {
    const url = new URL(remote.includes("://") ? remote : "https://" + remote);
    const host = url.hostname.toLowerCase();
    // Single-label SSH hosts need an owner and repo, so "repos/sdk" remains a relative path.
    const alias = /^[a-z0-9-]+$/.test(host) && /^\/[^/]+\//.test(url.pathname);
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol) || (!hostName.test(host) && !alias) ||
      /^(?:127\.|0\.|localhost$)|\.localhost$/.test(host)) return null;
    const path = url.pathname.replace(/\/$/, "").replace(/\.git$/i, "");
    if (!/^\/[\w.~+-]+(?:\/[\w.~+-]+)*$/.test(path)) return null;
    return url.host.toLowerCase() + (["github.com", "gitlab.com", "bitbucket.org"].includes(host) ? path.toLowerCase() : path);
  } catch { return null; }
}
