import { isIP } from "node:net";
import type { RequestContext } from "./ports.js";

interface NodeRequest {
  remoteAddress: string | null | undefined;
  encrypted: boolean;
  headers: Headers;
  trustProxy: boolean;
}

/** Canonicalize equivalent IPv6 spellings and dual-stack sockets to one limiter key. */
function address(value: string): string | null {
  if (value.includes("%")) return null;
  switch (isIP(value)) {
    case 4: return value;
    case 6: {
      const ip = new URL(`http://[${value}]/`).hostname.slice(1, -1);
      const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(ip);
      if (!mapped) return ip;
      const high = parseInt(mapped[1]!, 16);
      const low = parseInt(mapped[2]!, 16);
      return [high >> 8, high & 255, low >> 8, low & 255].join(".");
    }
    default: return null;
  }
}

function loopback(ip: string | null): boolean {
  return ip === "::1" || ip?.startsWith("127.") === true;
}

function privateProxy(ip: string): boolean {
  return loopback(ip) || /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:)/.test(ip);
}

/** Stop at the first untrusted hop. An invalid hop cannot vouch for anything to its left. */
function forwardedAddress(chain: string, socket: string | null): string | null {
  const hops = chain.split(",");
  for (let i = hops.length - 1; i >= 0; i--) {
    const ip = address(hops[i]!.trim());
    if (!ip) return socket;
    if (i === 0 || !privateProxy(ip)) return ip;
  }
  return socket;
}

export function nodeRequestContext({ remoteAddress, encrypted, headers, trustProxy }: NodeRequest): RequestContext {
  const socket = address(remoteAddress ?? "");
  const chain = trustProxy ? headers.get("X-Forwarded-For") : null;
  const proto = trustProxy ? headers.get("X-Forwarded-Proto") : null;
  if (chain === null && proto === null) {
    return { clientIp: socket, secureTransport: encrypted || loopback(socket) };
  }

  // Only the last protocol was supplied by the adjacent proxy. A client may have added a prefix.
  return {
    clientIp: chain === null ? socket : forwardedAddress(chain, socket),
    secureTransport: proto?.split(",").at(-1)?.trim().toLowerCase() === "https",
  };
}
