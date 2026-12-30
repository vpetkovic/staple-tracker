import { expect, it } from "vitest";
import { nodeRequestContext } from "../src/request-context.js";

const local = "127.0.0.1";
const remote = "203.0.113.42";
const fake = "192.0.2.4";
const proxy = "10.0.0.1";

it.each([
  // socket, encrypted, trustProxy, forwarded-for, forwarded-proto, expected IP, secure
  [local, false, false, null, null, local, true],
  ["::1", false, true, null, null, "::1", true],
  ["::ffff:127.0.0.1", false, false, null, null, local, true],
  ["::ffff:7f00:1", false, true, null, null, local, true],
  [remote, false, false, null, null, remote, false],
  [remote, true, false, null, null, remote, true],
  [null, false, false, null, null, null, false],
  [remote, false, false, fake, "https", remote, false],
  [proxy, false, false, fake, "https", proxy, false],
  [local, false, true, remote, null, remote, false],
  [local, false, true, null, "http", local, false],
  [proxy, false, true, remote, "https", remote, true],
  [proxy, false, true, `${fake}, ${remote}, 172.16.0.1, 192.168.1.1`, "https", remote, true],
  [proxy, false, true, `${fake}, ${remote}, ::ffff:10.0.0.1, fd00::1, ::1`, "https", remote, true],
  [proxy, false, true, "192.168.0.12, 172.31.1.2, 127.0.0.1", "https", "192.168.0.12", true],
  [proxy, false, true, `${fake}, 172.32.0.1`, "https", "172.32.0.1", true],
  [proxy, false, true, `${fake}, garbage, 10.0.0.2`, "https", proxy, true],
  [proxy, false, true, `${fake}, , 10.0.0.2`, "https", proxy, true],
  [proxy, false, true, `garbage, , ${remote}`, "https", remote, true],
  [local, false, true, "", "", local, false],
  [proxy, false, true, remote, "https, http", remote, false],
  [proxy, false, true, remote, "http, HTTPS", remote, true],
  [proxy, false, true, remote, "https, ", remote, false],
] as const)("uses socket %s (encrypted %s, trustProxy %s), XFF %s and XFP %s", (
  remoteAddress, encrypted, trustProxy, forwardedFor, proto, clientIp, secureTransport,
) => {
  const headers = new Headers({ Host: "localhost" });
  if (forwardedFor !== null) headers.set("X-Forwarded-For", forwardedFor);
  if (proto !== null) headers.set("X-Forwarded-Proto", proto);
  expect(nodeRequestContext({ remoteAddress, encrypted, trustProxy, headers })).toEqual({ clientIp, secureTransport });
});
