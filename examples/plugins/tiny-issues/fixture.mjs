import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export async function fixture(port) {
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/api/issues") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      scopeId: "demo",
      projects: [{ id: "maps", name: "Maps" }, { id: "routes", name: "Routes" }],
      issues: [
        { id: "1", project: "maps", key: "MAP-1", title: "Keep maps offline", body: "Save a map for the ferry." },
        { id: "2", project: "routes", key: "BUS-2", title: "Add a night bus", body: null },
      ],
    }));
  }).listen(port, "127.0.0.1");
  await once(server, "listening");
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await fixture(Number(process.argv[2] ?? 8091));
  console.log("Tiny Issues fixture on 127.0.0.1 port " + server.address().port);
}
