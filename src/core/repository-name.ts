// A portable Git remote. Never persist a credential, checkout path or URL query.
const hostName = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
export function repositoryName(raw: string): string | null {
  const remote = raw.trim().replace(/^[^/@:]+@([^:/]+):/, "ssh://git@$1/");
  if (!/^(?:(?:https?|ssh|git):\/\/)?[^/]+\/[^/]/i.test(remote) || /[\s\\?#]/.test(remote)) return null;
  try {
    const url = new URL(remote.includes("://") ? remote : "https://" + remote);
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol) || (!hostName.test(url.hostname) && !(/^[a-z0-9-]+$/i.test(url.hostname) && /^\/[^/]+\//.test(url.pathname))) ||
      /^(?:127\.|0\.|localhost$)|\.localhost$/i.test(url.hostname)) return null;
    const path = url.pathname.replace(/\/$/, "").replace(/\.git$/, "");
    if (!/^\/[\w.~+-]+(?:\/[\w.~+-]+)*$/.test(path)) return null;
    return url.host.toLowerCase() + (["github.com", "gitlab.com", "bitbucket.org"].includes(url.hostname.toLowerCase()) ? path.toLowerCase() : path);
  } catch { return null; }
}
