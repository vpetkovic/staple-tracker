---
title: Plugin reference
description: Package a Staple plugin and implement its version 1.0 stdio protocol in any language.
---

# Plugin reference

A plugin is a program that runs as you, with your access to files and network.
Staple limits what it can ask Staple for. It does not sandbox it. Hashes
identify content and prove nothing about the publisher. Review the source,
executable and requested access before enabling a plugin.

See [Use a plugin](plugins.md) to install one or [Build a plugin](plugin-authoring.md)
to start from the template. The [TypeScript helper](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/sdk/index.ts)
is optional. The wire format below works in any language.

Start with this `staple-plugin.json` at the package root and a prebuilt
`main.mjs` beside it. The command accepts a task reference and reads its title.
The [complete session](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/session.jsonl) shows the
eight lines exchanged by both processes, in order.

```json
{
  "manifestVersion": 1,
  "id": "acme.tools",
  "name": "Tools",
  "version": "1.0.0",
  "description": "Read task titles.",
  "license": "MIT",
  "api": { "min": "1.0" },
  "runtime": { "type": "node", "minVersion": "22.5.0" },
  "entrypoint": { "type": "node", "path": "main.mjs" },
  "capabilities": [{ "name": "task.read", "reason": "Read the title of the requested task." }],
  "contributes": {
    "commands": [{
      "name": "title", "title": "Show title", "description": "Read a task title.",
      "access": "read",
      "input": [{ "type": "string", "key": "ref", "label": "Task", "required": true }]
    }]
  }
}
```

## Packages and compatibility

The [manifest schema](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/manifest.schema.json)
describes required fields. All JSON is UTF-8. Use unique object keys, no
`__proto__` and no undeclared fields. On manifest rejection the validation
detail contains `problems`, an array of `{path, code, message}`. Paths start
at `$` and use dot-separated keys and zero-based indices.

* Use `publisher.name`, up to 32 characters including the dot. Each part and
  each contribution name matches `[a-z0-9]+(-[a-z0-9]+)*` in full. A contribution
  name is at most 32 characters and unique within its type. Reserved publishers
  are `staple`, `core`, `github`, `linear`, `azure_devops`, `azure-devops`,
  `clickup`, `monday` and `jira`. Keep `acme.tools/cards`, the plugin ID and
  provider name joined by a slash, permanent. Synced mappings depend on it.
* Use semantic versions for the plugin and minimum Node runtime. An optional
  `homepage` is an HTTPS URL. Optional `platforms` lists distinct supported
  systems from `linux`, `darwin` and `win32`. Omit it to allow any system.
* Display names, descriptions, labels and capability reasons are visible text on
  one line with single spaces. Characters that draw nothing or change direction
  are refused, because people read these strings before they agree to something.
  Joiners can appear inside words and emoji.
  Terminal previews indent package text and wrap it before the edge of the screen.
* `manifestVersion` is the integer 1. `api.min` and optional `api.max` are
  inclusive `major.minor` strings within one major, in ascending order.
  A host at 1.H supports 1.0 through 1.H. It accepts a 1.x minimum through H
  and picks the lower of its own minor and the declared maximum. The initial
  host speaks 1.0. A future maximum alone does not require a newer host.
* The host must implement every requested capability. Unknown capabilities,
  contribution types, event names, incompatible versions, unsupported platforms
  and older Node runtimes prevent launch. An incompatible plugin stays disabled
  after upgrade. Optional additions require a minor release and negotiation.
  Breaking changes require a major release, migration notes and new fixtures.
* A Node path is relative to the package root. Use forward slashes without
  empty, dot, parent, Windows device or drive segments, trailing spaces or dots,
  or a leading dash. GitHub packages contain portable prebuilt Node code.
  Local directories may instead use `{"type":"command","command":"python","args":["main.py"]}`.
  Keep the runtime declaration. Supply an executable and separate arguments.
  Shell command strings and Windows batch scripts are unsupported.
* The working directory is the installed copy. Treat it as read-only. Use
  plugin state or a temporary directory for writes. Staple sets
  `PYTHONDONTWRITEBYTECODE=1` to prevent Python imports from creating caches.
  File permissions help prevent accidental changes, but cannot contain code
  running as your user. Windows only enforces the read-only file attribute.
* Installation alone runs no plugin. Installation, updates, enablement and new
  grants require deliberate CLI approval. Executables, credentials configuration,
  approvals, cursors and state stay on the machine.
* An update keeps only events that the workspace approved under the same
  subscription name and that the new version still declares. A missing list
  grants no event access. Run `staple plugins enable <id> --ws <slug>` to
  review new subscriptions and events. Rollback restores the older approvals
  and leaves delivery cursors in place.
* Workspace approval, grants, state and subscription positions belong to one
  database file. Enable separately for each clone or manually moved folder.
  `staple config home <path> --move` transfers those records and rollback
  snapshots for databases it moves. Databases outside the home keep their
  existing approvals.

## Contributions

Supply at least one nonempty array in `contributes`. See the
[manifest examples](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/fixtures/manifest.json)
for a package offering all three types.

| Array | Entry |
|---|---|
| `commands` | `name`, `title`, `description`, `access` (`read` or `write`) and `input` (fields, possibly empty) |
| `events` | `name`, `description` and `events` (one or more distinct catalog names) |
| `providers` | `name`, `label`, `itemLabel`, `containerKind`, `containerLabel` with `singular` and `plural`, `host`, connection `config` fields and `supports` with boolean `search` and `resolve` |

A container kind is `repository`, `team`, `project`, `space`, `list` or `board`.
Use `{"value":"cards.example"}` for a fixed host or `{"field":"server"}` for
a connection field of type `string` with `format: "host"` and a required
value or default. Workspace commands and subscriptions share the optional
top-level `config` list. Providers use separate machine connections.

## Fields and values

Use the same [flat field list](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/config.schema.json)
for configuration and command inputs. Each entry has a unique `key`, `label`
and `type`. A key begins with an ASCII letter and continues with ASCII letters,
digits, underscores or hyphens. Object prototype names and `prototype` are
reserved. Optional properties are `description`, `placeholder`, `required`
(default false) and `default` (a valid value of the declared type). Submit a
JSON object keyed by field name. Missing fields take defaults first, then
required fields must be present. A default for a credential variable is a
suggestion. It applies only after a person sees it, when enabling the plugin or in
the connection form, and never through an update or another change. Other missing values stay absent. Unknown
keys, nested values, references and implicit scalar conversions are refused.

| Type | Additional constraints |
|---|---|
| `string` | Optional inclusive `minLength` and `maxLength`, `pattern` and `format`. `url` means credential-free HTTPS. `host` means a hostname and optional port, normalized using HTTPS host rules. |
| `number` | A finite JSON number with optional inclusive `min` and `max`. `integer: true` requires a safe integer. |
| `boolean` | JSON `true` or `false`. |
| `enum` | One of the distinct string values in a nonempty `options` array of `{value, label}`. |
| `envVar` | The name of a credential environment variable. Workspace and provider configuration pass the name in JSON and the value in the process environment. A command input alone cannot expose another variable. |

A pattern consists of `^`, one character class containing only ASCII letters,
digits, dots, underscores, spaces and hyphens (ranges allowed), one `+` or `*`,
and `$`. For example `^[a-z0-9_-]+$`. A single repeated class avoids nested
repetition and backtracking between alternatives.

Use variable names matching `[A-Za-z_][A-Za-z0-9_]*`. The host refuses
`PATH` and prefixes `STAPLE_`, `NODE_`, `LD_` and `DYLD_` regardless of case.
It also rejects common token prefixes and long opaque alphanumeric strings.
Never put a secret value in a manifest, input, state, log or error. The host
passes the system path, home, locale, time zone, temporary directory, Windows
runtime essentials and explicitly configured credential variables. Use dedicated
variables for your plugin. Agent sockets and GitHub tokens are reserved. Proxy
URLs can contain passwords, so Staple does not inherit them. It also leaves out
custom certificate settings to keep trust configuration local to the host.

## JSON-RPC 2.0 over stdio

Send one UTF-8 JSON object per line, terminated by LF. The reader also accepts
CRLF. Reserve stdout for protocol traffic and stderr for bounded, redacted
diagnostics. No batches. Requests contain `jsonrpc: "2.0"`, `id` (a nonempty
string or safe integer), `method` and `params`. Echo the ID in a response
with either `result` or `error`. Use a null ID only for errors without a
known request. The caller correlates the response with the pending method.
See the [message schema](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/messages.schema.json)
and [wire examples](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/fixtures/messages.json).

Exit promptly on stdin EOF, even during a request. Shut down any children
you started. A host killed abruptly may have no chance to send `shutdown`.
On normal disposal, answer `shutdown` and exit within five seconds. Staple
can end an idle session and start a new one for the next request. Write
diagnostics to stderr. The host redacts configured credential values and keeps
the latest log and one previous file, each up to 1 MiB, under `plugins/logs/`.

### Host to plugin

| Method | Parameters | Result |
|---|---|---|
| `initialize` | `version`, `host: {name, version}`, `scope`, `config` and `grants` | `{"version":"1.0"}` |
| `command.run` | `invocationId`, command `name` and validated `input` | `{output}` with a JSON value |
| `event.deliver` | `invocationId`, subscription `name` and `event` | `null` acknowledges delivery |
| `shutdown` | `{}` | `null` |
| `$/cancel` | `{id}` of the request to stop | Notification without an outer ID or response |

Wait for version confirmation before sending work. A scope is
`{"type":"machine"}` or `{"type":"workspace","slug":"demo","prefix":"DEMO"}`.
Machine sessions have empty grants. Workspace sessions are pinned to one
workspace. A cancellation ends the corresponding invocation.

Every provider request carries `providerId`, `host`, stable tenant `scopeId`
and connection `config`. A new connection has no tenant yet, so its first
`provider.health` omits `scopeId`. Answer with the tenant the credentials belong
to. Staple saves it, sends it from then on and refuses a different answer. The table lists its additional parameters.

| Method | Additional parameters | Result |
|---|---|---|
| `provider.health` | None | Health |
| `provider.listContainers` | Optional `cursor` | Page of containers |
| `provider.readContainer` | `id`, `kind` | Container or `null` |
| `provider.search` | `text`, optional `containerId` and `cursor` | Page of items |
| `provider.resolve` | `locator` with `url` or with `key` and `containerId` | Resolved item or `null` |
| `provider.read` | `ref` | Item |

A page contains `items` and `nextCursor` (opaque string or `null` at the end).
A container contains `id`, `name` and `url`. Resource URLs must be HTTPS
without credentials on the configured host. A resolved item contains `ref`,
display `key` and canonical `url`. The immutable `ref` contains `providerId`,
`host`, `scopeId`, `containerId`, `id` and `kind` (`issue` or `pull_request`).
Only `ref.containerId` establishes membership. An item adds `title`, nullable
`body`, nullable `status` and UTC `fetchedAt`. A status contains `id`, `name`
and optionally `category` from `triage`, `backlog`, `unstarted`, `started`,
`completed` or `canceled`.

Health has `state: "ready"`, `scopeId` and optional nullable `identity` with `login` and
optional `organization`. Failures require a `message` and allow `identity`
and nonnegative integer `retryAfterSeconds`. Failure states are `missing_cli`,
`unsupported_version`, `unauthenticated`, `account_mismatch`, `forbidden`,
`rate_limited`, `offline` and `unavailable`.

### Plugin to host and consent

Declare `capabilities` as an array of unique `{name, reason}` requests, one
per host method. Use `[]` for none. Grants default to empty. Only the subset
named in `initialize.grants` is available. Every call below requires a live
`invocationId` from the current command or event in addition to the listed
parameters. A read command can call only the four read methods, even with
write grants. Provider sessions cannot call any host method.

Keep at most 32 host calls in flight per plugin process. Excess calls receive
`rate_limited`. Wait for a pending call to finish before retrying.

| Method | Additional parameters | Result |
|---|---|---|
| `task.read` | Task `ref` | Task summary and nullable `description` |
| `task.list` | Optional `cursor`, positive `limit` up to 100 and `categories`, a nonempty list of status categories. Without `categories` it lists open tasks | Page of summaries |
| `document.read` | Task `ref` and document `key` | `{key, body, revision}` |
| `state.get` | None | `{revision, value}` |
| `comment.add` | Task `ref`, `body`, optional `idempotencyKey` | `{commentId}` |
| `document.put` | Task `ref`, suffix `name`, `body` and `baseRevision` | `{revision}` |
| `state.put` | JSON `value` and `baseRevision` | `{revision}` |

A task reference is a string such as `DEMO-1`. A summary contains `id`,
`identifier`, `title`, `kind`, `status` and `category`. Ideas are excluded.
Task summaries and events shorten titles to at most 4,096 UTF-16 code units
without splitting a surrogate pair. The stored title stays intact.
Writes are attributed to `plugin:<id>`. Comments have author type `system`.
Use the delivery key for an idempotent comment on redelivery. Document writes
target `plugin.<id>.<name>` only. Omit the `plugin.` prefix from `name`.
The full key has 1 to 64 characters from `[a-z0-9._-]`. A 32-character
plugin ID leaves 24 for the suffix. Writes
cannot set or preserve instructions or change idea or plan records. State
is local to the workspace and plugin. Use revision zero to create and the
current revision to replace. On a revision conflict, reread before retrying.

## Event catalog 1

Each [event](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/events.schema.json) carries
`version: 1`, `name`, `key`, `issueId`, `identifier`, `title`, `status`,
`category`, nullable `actor`, UTC `createdAt` and boolean `resolvesConflict`.
Statuses are workspace IDs. Categories are `unstarted`, `ready`, `active`,
`review`, `gated`, `blocked`, `done` or `cancelled`. Creation uses the original
title and status. Status events use the recorded destination. Other task
fields come from lookup at projection time. Unknown event kinds, ideas,
planning horizons and rows lacking an issue, deduplication key or known
destination are excluded.

| Name | Trigger and extra fields |
|---|---|
| `task.created` | Task creation |
| `task.statusChanged` | Status decision, including conflict resolution. Adds nullable previous `from` and `fromCategory`. |
| `task.completed` | Immediately follows the status event only when a known previous category other than `done` changes to `done`. Includes both previous fields. |
| `task.claimed` | Checkout |
| `task.released` | Explicit release, including stale release |
| `task.blockersResolved` | The local blockers-resolved signal |
| `comment.added` | Adds `commentId` |
| `document.updated` | Adds `documentKey` and positive `revision` |

Cancellation, creation in a done status and moving between two done statuses
never count as completion. The payload contains no comment preview, document
body or conflict ID. Read a document separately with a grant.

An explicit watch session delivers local-origin events, suppressing plugin
actors to prevent loops. Delivery requires workspace approval for both the
subscription and the event name. A newly approved event starts at the log
head when the watcher first sees that approval, even after a restart. This
preserves the backlog for previously approved names without replaying past
events for new ones. An explicit replay includes only approved names.
The key is `<origin device or local>:<dedup key>:<event name>`.
A retry can repeat an effect. Use that key with an idempotent receiver.
Delivery is at least once on the originating device. Acknowledgment advances
the cursor. After five failures the subscription pauses.

## Errors and limits

```json
{"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"Access denied.","data":{"code":"grant_denied"}}}
```

Use an integer JSON-RPC code, a message and a stable `error.data.code`.
Optional `error.data.retryAfterSeconds` is a nonnegative integer. Branch on the
stable string. The host bounds and labels displayed plugin text and removes
control characters. The [Staple error](errors.md) mappings are as follows.

| Protocol codes | Staple code |
|---|---|
| `invalid_request`, `invalid_params`, `invalid_result` | `validation` |
| `unsupported_version`, `method_not_found` | `protocol_unsupported` |
| `method_not_available`, `grant_denied`, `invocation_expired`, `forbidden` | `forbidden` |
| `timeout`, `cancelled`, `internal_error`, `unavailable` | `unavailable` |
| `not_found`, `conflict`, `revision_conflict`, `payload_too_large`, `auth`, `cursor_invalid`, `rate_limited`, `offline` | Same string |

| Resource | Maximum |
|---|---|
| Manifest, protocol line including terminator, local state per plugin and workspace | 256 KiB, 1 MiB, 1 MiB respectively. The entire envelope must fit. |
| Archive | 20 MiB compressed, 50 MiB extracted, 5,000 files |
| Startup, request, shutdown grace | 10, 30, 5 seconds respectively |
| Concurrent deliveries | One per subscription |
| JSON nesting | 32 containers |
| Contributions, fields, enum options | 32 per type, 64 per field list, 64 per enum |
| Field key, pattern, environment name | 64, 128, 128 |
| Label, description or displayed diagnostic, general text | 128, 1,024, 4,096 |
| Identifier or host, URL, path, command arguments | 256, 2,048, 512, 32 arguments of up to 4,096 each |
| Body, page, cursor | 262,144 text units, 100 items, 4,096 text units |

Text limits use UTF-16 code units. Byte limits use UTF-8. JSON Schemas describe
structure. Also apply the semantic rules above, including uniqueness, source,
range, host and credential checks. The [preflight cases](https://github.com/vpetkovic/staple-tracker/blob/master/examples/plugins/protocol/fixtures/preflight.json)
assume a GitHub source, Linux, Node 22.5.0 and API 1.0. Each fixture has
`name`, `input` and a boolean `expect`. A string in the preflight file is raw
JSON to parse.

## Outside version 1

There is no publisher review, payment requirement or
plugin dependency manager. No custom UI, raw database access, migrations,
claim, queue, gate, status or lifecycle methods, external provider writes or
pull request discovery. No automatic installs or updates, package build
scripts, downloaded native executables, GitHub Enterprise installation,
background daemon, cloud execution, synced plugin code or state, keychain,
MCP approval or global exactly-once delivery. A shell user can grant access.
Rollback cannot undo committed core writes or external effects.
