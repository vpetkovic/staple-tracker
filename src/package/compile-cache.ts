import module from "node:module";

/**
 * Opt into Node's on-disk V8 bytecode compile cache as early as possible.
 *
 * Uses the default export with optional chaining so Node 22.5–22.7 (which lack
 * `enableCompileCache`, added in 22.8) and read-only temp directories degrade
 * silently with no error.
 */
try {
  module.enableCompileCache?.();
} catch {
  // Best-effort acceleration only.
}
