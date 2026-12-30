# Optional helper for protocol 1.0

Copy [index.ts](index.ts) into your TypeScript project, or keep this folder
beside one of the examples. The helper depends only on Node. The other files
here support the examples during development.

- `serve(handlers)` dispatches by protocol method. Return each method's wire
  result. The host validates parameters and results.
- The second argument provides the session configuration, grants, scope,
  an abort signal and `call(method, params)`. Await host calls inside the
  handler. The helper supplies the invocation ID and expires it on return.
  You can start many calls at once. The helper keeps 32 with Staple and
  sends the rest as replies arrive.
  Provider connection fields arrive in the request's own `config`.
- Throw `new PluginError(code, safeMessage)` for a deliberate failure.
  Unexpected exceptions use a generic message. Keep credentials out of both
  errors and stderr.
- `build.mjs` uses Node's built-in TypeScript stripping and tar. Run it from
  an example directory. `wire.mjs` is the test host and sends raw JSON lines.

The [protocol reference](../../../docs/plugin-reference.md) also works for
authors using other languages.
