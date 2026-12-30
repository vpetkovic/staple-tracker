# Release notes template

Copy this folder and its sibling [sdk](../sdk) into an empty directory.
Keep them side by side. You need Node 22.13 or newer with built-in TypeScript support to build, plus tar.
The finished plugin runs on Node 22.5 or newer.

From this folder, build and run the raw JSON-RPC test with no package install.

```sh
node ../sdk/build.mjs
node --test
tar -tzf staple-plugin.tgz
```

The build combines the helper and your `register` function into one ESM file.
The archive contains the same three files as a clean `dist` directory,
with `staple-plugin.json`, `main.mjs` and `LICENSE` at its root.

Read the code and prompts before approving. A plugin runs with your access to
files and the network. Replace `demo` with an existing workspace.

```sh
staple plugins add ./dist
staple plugins enable example.release-notes --ws demo --grant task.list
staple plugins run example.release-notes draft '{}' --ws demo
```

The draft lists up to 20 completed tasks. Change the heading in `plugin.mjs`
and the expected text in `test/wire.mjs`, then rebuild, test and update
the installed copy.

```sh
node ../sdk/build.mjs
node --test
staple plugins update example.release-notes
staple plugins run example.release-notes draft '{}' --ws demo
```

Before publishing, choose your own ID, edit the manifest and tests, and keep
the MIT notice. See the [author guide](../../../docs/plugin-authoring.md).
