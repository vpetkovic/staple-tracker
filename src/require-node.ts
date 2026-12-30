// DatabaseSync.isTransaction and location() landed in 22.16 and 24, never in 23.
// Run before loading the command graph or touching a workspace.
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 24 && (major !== 22 || minor < 16)) {
  console.error("Install Node.js 22.16.0 or later in the 22.x line, or Node.js 24 or newer, to run Staple.");
  process.exit(1);
}
