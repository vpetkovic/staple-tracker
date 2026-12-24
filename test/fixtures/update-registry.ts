import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

export async function testRegistry(respond: RequestListener) {
  const home = mkdtempSync(join(tmpdir(), "update-registry-"));
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url!);
    respond(req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  const port = (server.address() as AddressInfo).port;
  return {
    home, requests, loopbackRegistry: "http://127.0.0.1:" + port,
    current: { version: "1.0.0", channel: "stable" as const },
  };
}
