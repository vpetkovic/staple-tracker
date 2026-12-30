# Notify a webhook

Copy this directory and its sibling [sdk](../sdk). From this directory, use
Node 22.13 or newer with built-in TypeScript support and tar. The tests start their own local HTTP receiver.

```sh
node ../sdk/build.mjs
node --test
```

Review the code first. It runs as you and sends the whole completion event,
including task title and actor. Use a test workspace in place of `demo`.
Set `HOOK_URL` and `HOOK_TOKEN` in the shell running Staple. Only the variable
names belong in configuration.

```sh
staple plugins add ./dist
staple plugins enable example.notify-webhook --ws demo --set url=HOOK_URL --set token=HOOK_TOKEN
staple plugins watch --ws demo --plugin example.notify-webhook
```

Wait for the watcher to start. Complete a task in another terminal on the
same machine. Stop with Ctrl-C. The plugin POSTs JSON over HTTPS, with a
bearer token and the event key in `Idempotency-Key`. It refuses redirects.
Use plain HTTP on 127.0.0.1 only for a local test with disposable credentials.

Return 2xx after committing the effect. Save the key and the effect together,
and return success without acting again on a repeated key. A lost response
can cause a retry even after the first POST succeeded.
