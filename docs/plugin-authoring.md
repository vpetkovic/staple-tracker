---
title: Build a plugin
description: Build and test a command in ten minutes, then package it for others.
---

# Build a plugin

Start with a command that drafts release notes from completed tasks.
You need a Staple workspace, tar and [Node](https://nodejs.org/) 22.13 or
newer with built-in TypeScript support for the build. The finished program
runs on Node 22.5 or newer without TypeScript. You can build, install
and run it locally without a Staple account.

## Make your first draft

You need two folders from the
[examples](https://github.com/vpetkovic/staple-tracker/tree/master/examples/plugins),
`template` and `sdk`, side by side. In an empty folder, fetch the repository
once and copy them out. No package install is needed.

```sh
git clone --depth 1 https://github.com/vpetkovic/staple-tracker source
cp -r source/examples/plugins/template source/examples/plugins/sdk .
cd template
node ../sdk/build.mjs
node --test
tar -tzf staple-plugin.tgz
```

The test starts the built program and speaks JSON-RPC over its pipes.
The archive lists three files at its root, `staple-plugin.json`,
`main.mjs` and `LICENSE`. Open those files in `dist` before installing.

A plugin is a program that runs as you, with your access to files and network.
Staple limits what it can ask Staple for. It does not sandbox it.

Replace `demo` with your workspace. Check the prompts before approving.
Installing takes a copy. Enabling grants this command permission to list
tasks there.

```sh
staple plugins add ./dist
staple plugins enable example.release-notes --ws demo --grant task.list
staple plugins run example.release-notes draft '{}' --ws demo
```

Look for a draft with up to 20 titles or the line `- Nothing finished yet`.
In [plugin.mjs](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/template/plugin.mjs), the handler calls
`task.list` with `categories: ["done"]`. Without that filter the host returns
open tasks. The handler returns an object with an `output` field.

Change the heading in the handler and the expected text in `test/wire.mjs`.
Keep the installed source directory in place. Rebuild and update after
each edit.

```sh
node ../sdk/build.mjs
node --test
staple plugins update example.release-notes
staple plugins run example.release-notes draft '{}' --ws demo
```

## Make it yours

Choose a permanent `publisher.name` ID before distributing your plugin.
Edit [staple-plugin.json](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/template/staple-plugin.json).
Use `manifestVersion: 1`, a semantic release version and `api.min` of
`"1.0"`. The host and plugin agree on a protocol version at startup. Set
a higher minimum only when the plugin requires newer features.

Declare each command, subscription or provider under `contributes`. List
each host method and its reason in `capabilities`. A declaration requests
access. The user decides which methods to grant. Read commands cannot write.
Await calls inside the handler and pass its abort signal to network requests.

The [optional TypeScript helper](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/sdk/index.ts) reads
lines, handles startup and shutdown, and ties host calls to the current
invocation. Copy it into your own build or use any language that can
speak the [stdio protocol](plugin-reference.md). The
[example session](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/session.jsonl) shows both
sides without a helper.

## Ask for configuration

Use a flat list of fields for command `input`, workspace `config` or a
provider's connection `config`. Give each field a key, label and type.
Choose `string`, `number`, `boolean`, `enum` or `envVar`. Supply defaults
or mark required fields. For a credential, ask for a variable name. A default
there is only a suggestion: your plugin gets the variable once a person names or
confirms it, and an update never adds one by itself.

```json
{ "key": "token", "label": "Webhook token variable", "type": "envVar", "required": true }
```

For example, a user sets `token=HOOK_TOKEN` and the handler reads
`process.env[config.token]`. The process starting Staple must have that
variable. Use dedicated names and keep secret values out of the manifest,
arguments, errors, state and logs.

## Deliver an event

The [public catalog](plugin-reference.md#event-catalog-1) covers creation,
status changes, completion, claims, releases, resolved blockers, comments
and document updates. Subscribe only to the names you need. The
[webhook example](../examples/plugins/notify-webhook/README.md) sends
`task.completed` while the user runs a watcher. Only local events count.
Staple skips plugin actors to avoid loops.

Return `null` after success. A crash after a POST can cause another
delivery. Send `event.key` as the idempotency key. Have the receiver save
it with the effect and acknowledge duplicates without repeating the work.
Use the same key for an idempotent `comment.add`.

## Read an issue service

[Tiny Issues](../examples/plugins/tiny-issues/README.md) includes a local
HTTP service and a provider with no grants. Health identifies the tenant
on first connection. Keep the provider name, tenant, project and item IDs
stable. Staple stores them with links. The optional fixture port sends
API reads to 127.0.0.1. Canonical links always use HTTPS on the configured
host. The example needs no credentials or changes to certificate checks.

## Debug a failure

```sh
staple plugins info example.release-notes --ws demo
staple plugins doctor
staple plugins doctor example.release-notes --probe
```

Check the selected version, activation, grants and variable names. The
ordinary doctor checks local files. A probe starts enabled code for a
handshake. Keep stdout for one JSON object per line. Write short, safe
diagnostics to stderr and check `plugins/logs/` under your Staple home.
Exit when stdin closes, even during a request. For method shapes, limits,
error codes and compatibility rules, use the [reference](plugin-reference.md).

## Publish on GitHub

1. Pick a new release version, rebuild, run the tests and inspect the
   archive as above. Keep the MIT notice for the copied code.
2. Create a GitHub release with a fresh tag. Attach the prebuilt
   `staple-plugin.tgz` as a release asset. Staple runs no build or package
   install scripts. Without that asset the tagged commit archive must
   already contain the package at its root.
3. Share the exact `github:owner/repo@tag` source. A full 40-character
   commit selects its repository archive directly. Avoid moving tags.
   Private repository users need a signed-in GitHub CLI (`gh`) with access
   on that computer. Staple can retry the download through it.
4. To help people find a public plugin, add the
   [staple-tracker-plugin topic](https://github.com/topics/staple-tracker-plugin)
   to your repository. Anyone can add it. Point readers to your source,
   requested permissions and [installation steps](plugins.md).
