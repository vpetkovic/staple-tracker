# Tiny Issues

Copy this directory and its sibling [sdk](../sdk). Use Node 22.13 or newer with built-in TypeScript support
and tar. From this directory, build, test and start the local service.

```sh
node ../sdk/build.mjs
node --test
node fixture.mjs 8091
```

In a second terminal in this directory, review the plugin and approve it.
It runs as you. The provider has no Staple grants and reads public data.

```sh
staple plugins add ./dist
staple plugins enable example.tiny-issues
staple integrations configure --provider example.tiny-issues/issues --set host=bugs.example --set fixturePort=8091
```

Copy the returned `id` into `CONNECTION` and replace `demo` with a test workspace.

```sh
staple integrations containers --connection "$CONNECTION"
staple integrations map --ws demo --connection "$CONNECTION" --container maps
staple integrations search --ws demo --text offline
```

The result links to `https://bugs.example/issues/MAP-1`. That example domain
is for display. Stop the fixture with Ctrl-C.

## Service format

A single credential-free `GET /api/issues` returns HTTP 200 with a JSON
snapshot of at most 100 projects and 100 issues. The tenant has a stable
`scopeId`. Project and issue IDs are permanent strings. Each issue belongs
to one project, has a unique key and title, and accepts a string or null body.

```json
{
  "scopeId": "demo",
  "projects": [{ "id": "maps", "name": "Maps" }],
  "issues": [{ "id": "1", "project": "maps", "key": "MAP-1", "title": "Keep maps offline", "body": null }]
}
```

Without `fixturePort`, the plugin reads from the configured HTTPS host.
Setting the port sends only the API read to `http://127.0.0.1` on that port.
The plugin always builds project and issue URLs from the configured host
over HTTPS. It never follows redirects or changes certificate checks.
