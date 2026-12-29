import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

// Independent wire fixture. Record method names and pids outside the immutable artifact.
const mark = method => appendFileSync("../../../../calls", process.pid + " " + method + "\n");
mark("started");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params: p } = JSON.parse(line);
  mark(method);
  const send = result => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  const fail = (code, message) => console.log(JSON.stringify({ jsonrpc: "2.0", id,
    error: { code: -32000, message, data: { code, retryAfterSeconds: 17 } } }));
  if (method === "initialize") {
    if (p.scope.type !== "machine" || p.grants.length) process.exit(2);
    send({ version: "1.0" });
    continue;
  }
  if (method === "shutdown") { send(null); break; }
  if (method === "$/cancel") continue;
  const { providerId, host, scopeId, config } = p;
  const credential = process.env[config.token];
  if (!credential || config.limit !== 3 || !config.active) { fail("auth", "Check credentials or configuration."); continue; }
  const base = "https://" + host;
  const container = id => ({ id, name: "List " + id, url: id === "bad" ? "https://other.example/" : base + "/" + id });
  const ref = (containerId, id) => ({ providerId, host, scopeId, containerId, id, kind: "issue" });
  const resolved = ref => ({ ref, key: ref.id, url: base + "/" + ref.containerId + "/" + ref.id });
  const item = ref => ({ ...resolved(ref), title: "Card " + ref.id, body: ref.id === "leak" ? credential : "Card details",
    status: { id: "doing", name: "In progress", category: "started" }, fetchedAt: new Date().toISOString() });
  switch (method) {
    case "provider.health":
      if (config.team === "deny") send({ state: "unauthenticated", message: "Sign in" });
      else if (config.team === "throttle") fail("rate_limited", credential);
      else send({ state: "ready", scopeId: scopeId && config.team === "drift" ? "changed" : config.team,
        identity: { login: "alex" } });
      break;
    case "provider.listContainers":
      if (p.cursor === "overflow") send({ items: Array(101).fill(container("one")), nextCursor: null });
      else if (p.cursor === "long") send({ items: [], nextCursor: "x".repeat(4097) });
      else send({ items: [container(p.cursor ?? "one")], nextCursor: p.cursor ? null : "two" });
      break;
    case "provider.readContainer":
      if (p.kind !== "list") fail("invalid_params", "Wrong container kind.");
      else send(container(p.id === "swapped" ? "one" : p.id));
      break;
    case "provider.search":
      if (p.text === "crash") process.exit(1);
      if (p.text === "slow") break;
      if (p.text === "limit") { fail("rate_limited", credential); break; }
      send({ items: [item(ref(p.text === "outside" ? "other" : p.containerId, p.text === "big" && p.cursor ? "next" : p.cursor ?? "first"))],
        nextCursor: p.cursor ? null : p.text === "big" ? "x".repeat(4096) : "second" });
      break;
    case "provider.resolve": {
      const [, list, key] = p.locator.url ? new URL(p.locator.url).pathname.split("/") : [];
      send(resolved(ref(list ?? p.locator.containerId, key ?? p.locator.key)));
      break;
    }
    case "provider.read": send(item(p.ref)); break;
    default: fail("method_not_available", "Unexpected method.");
  }
}
