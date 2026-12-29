// A one-shot command host and a pooled provider host share the same wire reader.
import assert from "node:assert/strict";

const [path, raw, name] = process.argv.slice(2);
const { PluginPool } = await import(path);
const pool = new PluginPool({ home: process.env.STAPLE_HOME });
const session = { ...JSON.parse(raw), isActive: () => true };
const command = name => pool.request(session, "command.run", { name, input: {}, invocationId: "one" });
const provider = { ...session, scope: { type: "machine" } };
const search = () => pool.request(provider, "provider.search", {
  providerId: session.id + "/issues", host: "example.org", scopeId: "team", config: {}, text: "item",
});
try {
  if (name === "provider.search") await command("good");
  const start = performance.now();
  await assert.rejects(name === "provider.search" ? search() : command(name), { code: "protocol_unsupported" });
  console.log(performance.now() - start);
  if (name === "provider.search") await command("good");
} finally {
  await pool.dispose();
}
