# Configuration in detail

How staple resolves its home, how the settings registry defines, stores and validates every setting, how to add one, and what `config.json` and the budget collection state hold, for people working on staple. The user reference is [docs/configuration.md](../docs/configuration.md).

Everything staple keeps per-machine — `hub.db`, the UI token, `config.json`,
and global workspaces — lives in one directory, the **staple home**. It is
resolved in exactly one place (`src/config/`), in this order:

| # | Source | Notes |
|---|---|---|
| 1 | `--home <path>` | Configuration and diagnostic commands only, not a global flag |
| 2 | `STAPLE_HOME` | Wins over the locator; handy for tests and portable setups |
| 3 | Bootstrap locator | Written by `staple config home`; see the table below |
| 4 | `~/.staple` | The default when nothing else says otherwise |

The **bootstrap locator** deliberately lives *outside* the home, because a file
that says where the home is cannot live inside it:

| Platform | Locator |
|---|---|
| macOS | `~/Library/Application Support/Staple/bootstrap.json` |
| Linux | `$XDG_CONFIG_HOME/staple/bootstrap.json`, else `~/.config/staple/bootstrap.json` |
| Windows | `%APPDATA%\Staple\bootstrap.json` |

Schema v1 is `{ "schemaVersion": 1, "home": "<absolute-path>" }`, written 0600
in a 0700 directory. A relative path, a filesystem root, or an unknown
`schemaVersion` is refused rather than guessed at; an *absent* locator is not an
error, it just means `~/.staple`.

## The settings registry

Every setting staple has — machine preference or workspace setting — has one
typed definition in `src/core/settings-registry.ts`: a namespaced key
(`category.name`), a category, a value schema, a default, a **scope**, a
version with an optional migrate hook, a sensitivity flag, and the label,
description and control the UI renders it with. Nothing else carries a second
copy of a default or a value check; the config file, the workspace store, the
CLI and `/api/settings` all validate through the registry, on read *and* on
write, and refuse with a sentence that names the key.

Scope is physical, not a label:

| Scope | Lives in | Written by | Examples |
|---|---|---|---|
| `global` | `<home>/config.json`, under the field the definition names | `staple config set`, and the web Settings for the keys it may write | `machine.browser`, `machine.port`, `machine.humanName` |
| `workspace` | the workspace database (`meta` rows keyed `setting:<key>`) | `staple settings set`, `set_setting`, `POST /api/settings` with `target: "settings"` | `kinds.default`, `kinds.appearance`, `queue.policy` |

[Labs](#labs) experiments use both stores without adding a scope: a workspace
experiment is the generated workspace setting `labs.<id>`, and a computer experiment
is an entry in `config.json`'s `labs` map, which is not a registered setting.

These are every registered setting today (`SETTING_DEFINITIONS`):

| Key | Scope | Values | Default | Set with |
|---|---|---|---|---|
| `machine.browser` | global | `auto`, `always`, `never` | `auto` | `staple config set browser <value>`, or Settings → General |
| `machine.port` | global | integer 1–65535 | `4400` | `staple config set port <value>` |
| `machine.setupComplete` | global | `true`, `false` | `false` | `staple config set setupComplete <value>` |
| `machine.humanName` | global | one line of at most 80 characters, no padding, not starting `goal-run:` | empty | `staple config set humanName <value>`, or Settings → General |
| `machine.attentionNotifications` | global | `true`, `false` | `false` | `staple config set attentionNotifications <value>`, or Settings → General |
| `machine.startupWorkspace` | global | `last`, `all`, `workspace:<slug>` | `last` | `staple config set startupWorkspace <value>`, or Settings → General |
| `machine.navigation` | global | empty, or page ids with one `/` between the two groups; an unknown id is kept | empty (the default order) | `staple config set navigation <value>`, or Settings → Navigation ([web-ui.md](web-ui.md#the-order-of-the-pages)) |
| `machine.openScope` | global | `all`, `workspace` | `all` | `staple config set openScope <value>` (hidden in Settings: it decides what the next `staple open` serves) |
| `integrations.mapping` | workspace | a JSON list of mapped repositories, teams, projects, spaces, lists or boards | empty | `staple integrations map`, or Settings → Integrations |
| `integrations.pluginMapping` | workspace | a JSON list of plugin containers, up to 64 including unreadable entries | `[]` | plugin mapping edits preserve entries this build cannot read |
| `integrations.repositories` | workspace | the older comma-separated mapping, read when `integrations.mapping` is empty | empty | nothing new writes it |
| `kinds.default` | workspace | a configured kind id | `task` | `staple settings set kinds.default <kind>` |
| `kinds.appearance` | workspace | a map of kind id to glyph (below) | `{}` | the web Settings → Task types; a map cannot be typed at `settings set` or sent through `set_setting` |
| `queue.policy` | workspace | `advisory`, `strict` | `advisory` | `staple settings set queue.policy <value>` |
| `queue.silentClaimMinutes` | workspace | integer 1–10080 | `30` | `staple settings set queue.silentClaimMinutes <value>` |
| `queue.requireEstimate` | workspace | `true`, `false` | `false` | `staple settings set queue.requireEstimate <value>` |
| `queue.followUps` | workspace | `off`, `band` | `off` | Person chooses whether detached findings follow the plan |
| `queue.followUpRuns` | workspace | `park`, `drain_high`, `drain_all` | `park` | Person selects optional work for scoped runs |
| `queue.followUpRunCap` | workspace | integer 0–50 | `3` | Distinct optional tickets per run |
| `queue.followUpUrgentAttention` | workspace | boolean | `true` | Eligible high and critical findings |
| `queue.followUpStaleDays` | workspace | integer 0–365 | `14` | Eligible findings at least this old in days, zero disables |
| `flows.default` | workspace | a flow's id | `staple-default` | Person: `staple flow scope <flow> workspace --person` |
| `flows.byKind` | workspace | a map of task type to flow id | `{}` | Person: `staple flow scope <flow> kind:<type> --person` |
| `flows.floor` | workspace | a map of stage kind to gate ids | `{}` | Person: `staple settings set flows.floor <map> --person` |
| `flows.unverifiedSessions` | workspace | `refuse`, `allow` | `refuse` | Person: `staple settings set flows.unverifiedSessions <value> --person` |
| `flows.defaultsForNew` | workspace | a map of `roundCap`, `escalationOwner`, `merge`, `independence` | `{"independence":"session"}` | Person: `staple settings set flows.defaultsForNew <map> --person` |
| `flows.rowCue` | workspace | `made`, `every`, `never` | `made` | Person: `staple settings set flows.rowCue <value> --person` |
| `flows.publishers` | workspace | a JSON list of names, empty for every person | `[]` | Person: `staple settings set flows.publishers <list> --person` |
| `flows.agentProposals` | workspace | boolean | `true` | Person: `staple settings set flows.agentProposals <value> --person` |
| `flows.offerBulkMove` | workspace | boolean | `true` | Person: `staple settings set flows.offerBulkMove <value> --person` |
| `analytics.roles`, `analytics.roleMapping`, `analytics.scenario`, `analytics.solo`, `analytics.company` | workspace | the parts of the Analytics cost model, as JSON | the built-in cost model | the Analytics ROI page |
| `plan.discoveryPaths` | workspace | a JSON list of repo-relative paths or globs | `["*.md","plans/**"]` | the Plan view's Plan files |
| `filters.saved` | workspace | a JSON list of `{"name", "address"}` | `[]` | the web command palette |
| `labs.<id>` | workspace | `true`, `false` | the experiment's `default` (`false`) | Settings → Labs, `staple labs on\|off\|reset <id> --person`, or `staple settings set labs.<id> <value> --person`; person-only, one per workspace experiment, generated from the [Labs registry](#labs) |

The workspace setting `labs.coordination` syncs with the workspace. This computer stores `unifiedWorkflow` in `config.json` under `labs` (see [Labs](#labs)).

A workspace key is refused on the config surface and a global key is refused
on the workspace surface, each refusal naming the surface that does own it.

### Follow-up controls

All five follow-up settings are person-only and sync with the workspace.
A person can use Settings or `staple settings set queue.followUps band --person`.
Urgent notices take precedence over stale ones even after dismissal. Dismissal
uses the ticket UUID and, for urgent notices, its priority so escalation resurfaces.
See [pickup](queue.md) and [scoped runs](runs.md#detached-follow-ups).

### `queue.policy`

A feature control in the **Workflow** category (registry id `queue`, because a
key is namespaced by its category). It is defined as
[queue.md](../docs/queue.md#5-choose-advisory-or-strict) names it: workspace scope,
`advisory | strict`, default `advisory`.

- `advisory` — the queue orders and explains; a checkout is never refused for
  order. Upgrading a workspace changes nothing an agent can observe until a
  human sets `strict`.
- `strict` — an agent's checkout of a later item is refused (`out_of_order`,
  exit 10) while an earlier eligible item exists, and the refusal names what to
  take instead. Dependencies, approval gates and live claims stay hard
  constraints under both values.

The registry defines, stores and exposes the value; the checkout resolver in
the store reads it, and the set of values is `QUEUE_POLICIES` in the registry
rather than a second copy. The definition's description carries
the side effect, so every surface can show what `strict` changes *before* a
save, and every change is a `setting_changed` event with actor, previous and
new value. The same `{ value, source }` pair is answered by `staple settings
get queue.policy`, the `get_setting` tool, `/api/settings` `values`, and the
UI's `settingValue()` — pinned by `test/contract-settings-surfaces.test.ts`.

Workspace values are stored as `{ "v": <version>, "value": … }`. Reading a
value written at an **older** version runs the definition's migrate hook
(deterministic, no clock, no I/O) or falls back to the default when there is
none; reading one written at a **newer** version is refused rather than
reinterpreted, exactly as `config.json` refuses a newer `schemaVersion`. A
`setting:*` row this build has no definition for is preserved byte for byte
and reported as an unknown key — downgrading never truncates configuration.
Every change logs a `setting_changed` event with the actor, the previous
value and the new one.

`kinds.appearance` is the one structured value: a map from kind id to
`{ source, value, fallback, label? }`, holding only the kinds somebody
customised. `source` is `lucide` (a canonical key, `triangle-alert`), `emoji`,
or `none` (an empty value: draw the built-in mark); `svg` is accepted only as
the sanitiser's canonical output — the exact string `sanitizeSvg` writes, which
the settings page obtains from `POST /api/glyph/sanitize` and stores verbatim,
never the raw document somebody pasted. `fallback` is what a terminal prints, one to four
characters; `label` overrides the kind's own label for assistive tech and may
be omitted. Any other field — a colour, say — is refused: hue belongs to a
status category, never to a kind. A key must name a configured kind, and
`kinds rm` drops the kind's entry in the same transaction. A kind with no
entry resolves to staple's built-in mark (`epic` → `layers` ◆, `task` →
`square-check` ◇, `bug` → `bug` ✱, `chore` → `wrench` ↻, `spike` → `zap` ↯,
`milestone` → `milestone` ⚑) or, for any other id, to a generic `•`; the
built-in marks are code, not rows, which is why an existing database needs no
migration to wear them and custom kinds keep their order.

The registry also lists the **categories** — Integrations, Statuses, Kinds,
Workflow, Analytics cost model, Plan files, Saved filters, Labs, This machine —
with the editor each one needs, so the settings UI enumerates those sections
from the registry rather than hard-coding tabs. A `page` category (the cost
model, plan files, saved filters) is edited on its own page, and the `labs`
category holds only the generated `labs.<id>` keys, which the shell draws in its
own Labs section rather than as fields. The web Settings sheet adds its own
sections beside them for things that are not registry settings (Sync & sharing's
*Workspace sync*, *Sync overview* and *Workspace list backup*, and Usage), and draws the `labs` category
as its own Labs section, which also holds this computer's experiments from
`config.json`, so both scopes are on one page (see
`src/ui/app/src/settings/settings-shell.ts`). Adding a setting or a registry
category is a registry entry (plus a field on `StapleConfig` for a global one);
no shell component changes.

Workspace values have their own commands, the workspace twin of `config`:

```bash
staple settings                       # every registered workspace setting: key = value  (source)
staple settings get queue.policy      # one, e.g.  queue.policy = advisory  (default)
staple settings set queue.policy strict
staple settings get queue.policy --json
# {"key":"queue.policy","scope":"workspace","source":"workspace","version":1,"value":"strict"}
```

`source` is `default` (nothing stored) or `workspace` (someone set it), or
`env` for a `labs.<id>` experiment this process's `STAPLE_LABS` forces, which
also carries `lockedBy: "env"` and the `stored` value that applies again
without it. The value is coerced and validated through the registry —
`queue.policy` takes only `advisory` or `strict`, exit 2 otherwise — and the
write is attributed to `STAPLE_AGENT` (or `$USER`). `--person` records the
write as the person's decision under `humanName` instead; a `personOnly`
setting (every `labs.<id>`) is refused without it. A global key such as
`machine.port` is refused here with the sentence naming `staple config set`.

## Adding a setting

A setting is added by *registering* it. There is no shell component to edit, no
tab to add and no client-side copy of the default to keep in step — the
navigation, the control, the scope tag and every surface's validation are all
derived from the definition. Registration is process-local, so put the entry in
`SETTING_DEFINITIONS` — that array is evaluated at import in every process, while
`registerSettingDefinition()` (the runtime way in, used by tests and embedders)
registers only the process that calls it, and must be called before that process
reads or writes the key. Work down this list.

**1. Write the definition** in `src/core/settings-registry.ts`, in
`SETTING_DEFINITIONS`:

| Field | What to put there |
|---|---|
| `key` | `category.name`. **Stable forever** — it is the persistence key. Must be namespaced by an existing category id. |
| `category` | An id in `SETTING_CATEGORIES`. Add one there if the setting is not about anything that already exists. |
| `scope` | `workspace` or `global`. See below; it must match the category's scope. |
| `schema` | One of `boolean`, `integer` (with `min`/`max`), `string` (with `pattern` + `patternHint`), `enum` (with `values`). A new shape is a new arm of `SettingSchema`, never `unknown`. |
| `default` | The value when nothing is stored. It is validated against its own schema at import, so a bad default fails the process rather than the first user. |
| `version` | Starts at `1`. Bump only when the persisted value's **meaning** changes. |
| `migrate` | Optional, and only alongside a `version` bump. Deterministic: same input, same output, no clock, no I/O. |
| `sensitivity` | `normal`, or `sensitive` for a value that must never leave the process on a read surface (the wire view then carries `redacted: true` and no value). |
| `ui` | `label`, `description`, `control` (`toggle`/`number`/`text`/`select`) and `order` within the category, and for a global setting `browserWritable: true` when the web Settings may write it (`POST /api/settings` with `target: "global"`). The description is the only place a **side effect** can be stated before Save — say what changes, as `queue.policy` does. |
| `configKey` | Global scope **only**: the top-level `config.json` field the value is stored under. Required for a global setting, forbidden for a workspace one. |
| `personOnly` | Optional, workspace scope only, `true`: the store refuses a set or reset that carries no person's decision (`personOnlyRefusal`). The web UI's settings routes and the CLI's `--person` supply one; MCP never does. Every `labs.<id>` is person-only; any other setting needs a reason a person must own it. |

**2. Choose the scope by where the value belongs, not by who edits it.**
A `workspace` setting is a fact about *this project's work* and travels with the
database — every clone and every agent sees it. A `global` setting is a
preference of *this computer* and never leaves it. Ask: would a teammate
opening the same workspace want this value? Yes → `workspace`. Would it be
wrong on somebody else's machine (a port, a browser choice) → `global`. A
global setting also needs its field added to `StapleConfig` in
`src/config/file.ts`; a workspace setting needs nothing outside the registry.

**3. Versioning, and when a workspace migration is required.**

- **Never**, for a new setting. A key with no stored row simply reads its
  default, on every existing workspace, at every schema version. Adding a
  setting is not a schema change: workspace values live in `meta` rows keyed
  `setting:<key>` that the `meta` table has always been able to hold.
- **Never**, for changing a default. Only workspaces that *stored* a value keep
  it; the rest pick the new default up.
- **A `version` bump plus a `migrate` hook**, when the meaning of an existing
  stored value changes (an enum member is renamed, a number changes unit). The
  hook is what reads the old value; without one, an older value is discarded for
  the default. A stored value written at a *newer* version is refused, never
  reinterpreted.
- **A real workspace migration** (`src/core/migrations/workspace/00N-*.ts`),
  only when the *shape of the database* has to change — a new table or column.
  Moving a value into or out of `meta` is such a change; adding a setting is not.

**4. Which pinned inventories change.** Each of these deliberately restates the
whole registered set, so a new entry shows up as a failing test rather than as a
surprise months later. Update them in the same commit:

- `test/settings-registry.test.ts` — "registers the six machine preferences as
  global and workspace field settings", and, for a new category, "lists
  statuses, kinds and the Workflow category…".
- `test/store-settings.test.ts` — the workspace list read (`settingValues()`).
- `test/characterize-cli-surface.test.ts` — the `staple settings` output.
- `docs/cli.md` and this file, when the setting is one a user is told about.

**5. Which tests to add.** Follow the neighbouring file's style; the harnesses
already exist.

- The definition itself — `test/settings-registry.test.ts`: schema, default,
  scope, and the sentence the description owes the user.
- The value through the store — `test/store-settings.test.ts`: default, set,
  reset, refusal, and the `setting_changed` event.
- All four surfaces agreeing — `test/contract-settings-surfaces.test.ts`, if the
  setting is one agents read.
- The render — nothing, usually. `src/ui/app/src/settings/fields-form.test.tsx`
  already proves that each *schema* renders its control, so a new definition of
  an existing shape needs no UI test. A new `SettingCategoryEditor` does: it is a
  new arm of `CategoryContent`.
- The scope guarantee and the shell as a whole are covered once, for every
  setting, by `test/settings-verification.test.ts` and
  `src/ui/app/src/settings/settings-verification.test.tsx`.

## `config.json`

`<home>/config.json` holds durable preferences only — never per-project state,
which belongs in the workspace database. Its known fields are the registry's
global definitions plus `schemaVersion`, `connectors`, `telemetry` and `labs`
(`KNOWN_KEYS` in `src/config/file.ts`).

```jsonc
{
  "schemaVersion": 1,
  "browser": "auto",        // auto | always | never
  "port": 4400,             // preferred UI port
  "setupComplete": false,
  "humanName": "Mira Lane", // who you are on this computer; empty means the gate's owner
  "attentionNotifications": false,
  "startupWorkspace": "last", // last | all | workspace:<slug>
  "navigation": "",         // the order of the web UI's pages; empty: the default
  "openScope": "all",       // all | workspace: what staple open serves when no flag says
  "labs": {                 // this computer's experiments: id -> on; see "Labs" below
    "exampleFlag": true
  },
  "connectors": {},         // connector receipts; no connector is implemented, doctor lists them unverified
  "telemetry": {            // provider budget capture; false when absent, but see below for `staple install --yes`
    "budgetCapture": false,
    "livePolling": false,   // absent means false; see "Budget capture and source bindings" below
    "bindings": [],
    "proxySources": []      // CLIProxyAPI hubs; absent means none. Never a management key
  }
}
```

Three properties are load-bearing:

- **Sparse.** Only keys you actually set are written. Defaults stay live, so
  changing a default later still reaches machines that ran `config set` once.
- **Forward-compatible.** Keys written by a newer staple are preserved untouched
  across a rewrite by an older one, instead of being silently dropped.
- **Refused, not replaced.** A corrupt file or a newer `schemaVersion` is a hard
  validation error naming the path. Falling back to defaults would read as
  robustness and behave as data loss — the next write would overwrite the file.

Both files are written through a validated temporary file in the same directory
and then `rename(2)`d over the target, so a reader sees the old bytes or the new
bytes, never half of each.

### Budget capture and source bindings

`telemetry` holds the machine's consent to read provider usage from a harness
and the account each harness home spends from
([execution-telemetry.md](execution-telemetry.md#source-bindings-produce-the-account)).
It is a structured field like `connectors`, not a registered setting, because
a list of bindings is not a shape the settings registry has.

```jsonc
"telemetry": {
  "budgetCapture": true,
  "bindings": [
    { "source": "claude_code_statusline", "configDir": "~/.claude", "provider": "anthropic", "accountRef": "personal-max" },
    { "source": "codex_rollout", "home": "~/.codex", "provider": "openai", "accountRef": "codex-plus" }
  ]
}
```

- **Live polling is a separate consent.** `livePolling` (set by
  `staple budget live on --yes`, or `budget setup --live`) is the one budget
  setting that makes a network call: each collect asks each bound provider for
  the account's current usage. It is off by default, and absent means off.
- **CLIProxyAPI hubs are a consent of their own.** `proxySources` lists hubs as
  `{ id, kind: "cliproxy", label, url, enabled }`, added under Settings → Usage.
  A hub's management key is kept in `secrets/<id>.key` (mode 0600), never in
  this file. See
  [execution-telemetry.md](execution-telemetry.md#cliproxyapi-hubs).
- **False when unset, turned on by the installer.** `staple install --yes` sets
  `budgetCapture` to true when `telemetry` is not in the file yet. It leaves an
  existing `telemetry` alone, and `--no-telemetry` skips the step. It adds no
  binding and never turns live polling on. While `budgetCapture` is false, a
  harness source is refused and nothing is read from it, and so is any reading an
  agent sends through the MCP tool. The one exception is a reading you type
  yourself, `staple budget ingest --source manual` at the CLI.
- **The account is a label you choose**, `[a-z0-9][a-z0-9-]{0,63}`. Neither
  source says which account it measures, so a Claude Code binding is keyed by
  its config directory (`CLAUDE_CONFIG_DIR`, or `~/.claude`) and a Codex binding
  by the home that contains the rollout (`CODEX_HOME`, or `~/.codex`). With no
  binding and no `--account`, ingestion is refused (`validation`,
  `detail.reason: "no_binding_configured"`).
- **A folder given to `bind`** (`--config-dir`, `--codex-home`, or the same
  fields from the web Settings) must be an absolute path or start with `~`.
  A relative path would name a different folder depending on where staple
  runs next, so it is refused (`detail.reason: "invalid_path"`), at the CLI and
  in the web Settings alike. Finding an existing binding (`unbind`, or the
  binding an edit replaces) is not checked, so a binding an older staple
  stored with a relative folder can still be removed or edited.
- **Editing a binding** (`bind … --replace-source S [--replace-dir D]`, or
  *Edit* in the web Settings) swaps that binding for the new one in one write,
  in its place in the list. It is refused, with nothing written, when the
  binding is gone (`not_found`) or when the new folder already has a binding
  of its own (`conflict`, `home_taken`): an edit never removes a binding it
  was not asked to.
- A binding for a source this build does not know is kept as written and never
  used for matching, like any other key from a newer staple.
- **One bad binding does not break the file.** An entry with an invalid field
  (a hand-typed `"accountRef": "Personal-Max"`) is kept as written and never
  matched, so readings from that home are refused rather than stored under a
  bad label. `staple config` and `config set` keep working, `staple doctor`
  warns on the `config` check, `staple budget bindings` lists it, and
  `staple budget bind` for the same home replaces it.
- **The structure itself is still enforced, deliberately.** `telemetry` that is
  not an object, a `budgetCapture` that is not `true` or `false` (say
  `"yes"`), or a `bindings` that is not an array refuses the file like any
  other malformed field. A consent that cannot be read must not be guessed
  in either direction: reading `"yes"` as on would capture without a clear
  opt-in, and reading it as off would silently drop what the operator meant.

```bash
staple budget capture on
staple budget bind --source claude-statusline --account personal-max   # binds $CLAUDE_CONFIG_DIR or ~/.claude
staple budget bind --source codex-rollout --account codex-plus         # binds $CODEX_HOME or ~/.codex
staple budget bindings
```

Or all of it, plus the status-line wrapper and the usage watcher (which reads
Claude transcripts and Codex rollouts, whichever accounts are named), as one
explicit consent
([execution-telemetry.md](execution-telemetry.md#automatic-collection)):

```bash
staple budget setup --claude-account personal-max --codex-account codex-plus        # the plan; changes nothing
staple budget setup --claude-account personal-max --codex-account codex-plus --yes  # apply it
staple budget status
staple budget unsetup --yes                                                         # reverse exactly what setup did
```

The web app does the same from **Settings → Usage**
([web-ui.md](web-ui.md#usage--budget)): capture on and off, bindings listed,
added, edited and removed, and automatic collection turned on and off after
its plan is shown. It calls the same store methods through
`POST /api/budget/capture`, `POST /api/budget/live` and
`POST /api/budget/bindings/{bind,unbind}`, with
the CLI's validation, and writes the same `config.json`. Those writes are
accepted only from this computer's browser.

Automatic collection keeps its own machine-local state in the staple home, none
of it in `config.json` and none of it replicated:

| Path | What |
|---|---|
| `telemetry/collection.json` | what setup changed, so `unsetup` can reverse exactly that |
| `telemetry/claude-cursor.json` | each Claude transcript's size, mtime and where its last read stopped |
| `telemetry/codex-cursor.json` | each rollout's size, mtime and where its last read stopped, and the last run's summary and error |
| `telemetry/claude-collect.lock`, `telemetry/collect.lock` | held while Claude transcripts or Codex rollouts are read, one lock each, so two scans of the same agent never overlap |
| `telemetry/usage-poll.json`, `telemetry/poll.lock` | live polling: what each binding was last asked and how it went (no credential, no response body), and the lock that keeps one poll at a time |
| `telemetry/cliproxy-state.json`, `telemetry/cliproxy.lock` | CLIProxyAPI hubs: when each hub was last asked and each pooled account's outcome (no key, token, email or response body), and the lock that keeps one run at a time |
| `secrets/<hub id>.key` | a CLIProxyAPI hub's management key, mode 0600 in a 0700 directory; deleted with the hub |
| `logs/budget-collect.log`, `logs/budget-collect.agent.log` | one line per collect run, and the launch agent's own output; each rotated at 256 KiB |
| `backups/claude-settings/` | a copy of `settings.json` before each edit; the newest 10 are kept |

## Commands

```bash
staple config                       # effective settings and where each came from
staple config --json                # the same, machine-readable
staple config set port 4500         # browser | port | setupComplete | humanName | attentionNotifications | startupWorkspace | navigation | openScope
staple config home /vol/staple --move --yes
```

`config` prints one setting per line with the key in a fixed 14-column field:

```
home          /Users/you/.staple  (default)
config        /Users/you/.staple/config.json  (absent)
locator       /Users/you/Library/Application Support/Staple/bootstrap.json  (absent)
browser       auto  (default)
port          4400  (default)
setup         incomplete  (default)
```

The source label is the point. A setting's is `default` or `config`; the home's
is `default`, `env`, `locator` or `flag`; the `config` and `locator` lines say
whether the file is `present` or `absent`. A `4400` you chose and a `4400` you
inherited are different facts. Workspace settings are not on this list; they
are `staple settings` (above).

## Moving the home

Changing the home once data exists is a migration, not a key assignment:

```bash
staple config home /Volumes/work/staple --move --yes
```

It requires an absolute path, refuses a filesystem root, refuses a non-empty
destination rather than merging into it, and refuses a destination nested inside
the source. It checkpoints the databases, copies, **verifies the destination,
and only then** updates the bootstrap locator — so a failure anywhere leaves the
old home live and untouched. The old home is *retained* afterwards; delete it
once you have confirmed the new one works.

Two things it tells you about rather than silently paper over:

- If `STAPLE_HOME` is set, it outranks the locator, so the move you just made
  will not take effect until you unset it. You get a warning.
- Hub registrations that point *inside* the old home are reported, not rewritten
  — repointing them is `staple init` in the affected workspace.

## Diagnosis

```bash
staple doctor                       # read-only: every check below
staple doctor --json
staple doctor --fix --only <check> --yes
```

The checks, by id: `node-runtime`, `home`, `home-space`, `config`, `locator`,
`hub-database`, `hub-registrations`, `workspace`, `schema`,
`workspace-hub-link`, `migration-journal`, `orphan-workspaces`, `queue`,
`repository-prefix`, `sync-quarantine`, `labs`, `ui-port`, `runtime`, `ui-assets` and
`harnesses` (`src/commands/doctor.ts`). `harnesses` always reports `skip`: no
harness connector is implemented, so it only lists any receipts already in
`config.json`.

`doctor` exits 1 when a check fails and prints the exact repair command. A bare
`--fix` is refused with or without `--yes`; `--only` without `--yes` previews.
A failed migration additionally needs `--keep legacy|new`.

### Planning

Planning has no setting: every workspace has it, set up the first time it is opened or
synchronized. `features.planning`, the switch it had until 2026-11, is no longer registered; a
stored value is kept as an unknown key and never read. See [the plan](plan.md#every-workspace-has-it)
for the behavior and schema contract.

The UI is the person, and the UI token is the person's. An authenticated HTTP
`/api/settings` request therefore declares a person decision. The CLI's `--person`
declares the configured `humanName`. These declarations use the existing person
model, not a separate authentication boundary: agents are trusted not to impersonate
the person by using that token or `--person`.

## Labs

Labs is how staple ships a feature a person can try before it is part of staple for
everybody. Each experiment (a feature flag, in code; the UI and the CLI say
"experiment") has one typed definition in `src/core/labs-registry.ts`, the single
source of truth. The registry, its evaluator and the gate tables
(`src/core/labs-gates.ts`) reuse the existing settings and sync machinery.
An experiment can still require a schema upgrade for its own data.

`coordination` (*Cross-workspace coordination*) is an experimental workspace
flag with `schemaImpact: additive-migration`. It takes effect immediately on
coordination writes through the CLI, MCP and HTTP. The web UI also requires
`unifiedWorkflow` to offer edits. Turning coordination off preserves sync,
stored links and start gates. See [coordination across workspaces](milestones.md#coordination-across-workspaces)
for which workspace owns each write.

`unifiedWorkflow` (*Unified workflow*) is an experimental computer flag for
`ui` and `http` with `schemaImpact: none`. It takes effect immediately.
It gates the web UI's Tasks, Features and Milestones workflow
([design/web-ui.md, "The unified workflow"](web-ui.md#the-unified-workflow)) and the
route fields and parameters that serve it; the server reads it once per request and
the page once per bootstrap. No CLI command or MCP tool belongs to it; inside shared
paths, `staple idea set` and MCP `update_idea` read it to accept a plain epic for the
person's `--horizon` (agents are still refused), and every other CLI and MCP answer is
the same either way. Graduating it follows the [flag lifecycle playbook](#flag-lifecycle-playbook): `graduated`
with `graduatedIn`, after which a stored `labs.unifiedWorkflow` in `config.json` is
kept as an unknown key and never read, and the code paths for the flag-off UI are
removed in the same change.

### One scope per experiment

An experiment has exactly one scope. It is never a computer default with a workspace
override, so two members of a shared workspace never disagree about whether its
experiment is on.

| Scope | Stored in | Synced | Changed by |
|---|---|---|---|
| `workspace` | the workspace setting `labs.<id>`, a `meta` row `setting:labs.<id>` holding `{ "v": 1, "value": true \| false }` | yes, to every device and member, as a setting | Settings → Labs, `staple labs on\|off\|reset <id> [--ws W] --person`, `staple settings set labs.<id> <value> --person`, `POST /api/labs`, `POST /api/settings` |
| `computer` | `<home>/config.json`, `"labs": { "<id>": true \| false }` | never | Settings → Labs, `staple labs on\|off\|reset <id> --person` (or at an interactive terminal), `POST /api/labs` |

Ask the same question as for a setting ([Adding a setting](#adding-a-setting), step
2): is this a fact about the project's work that a teammate opening the workspace
should share, or a preference of this computer? A workspace experiment's value never
depends on one computer's `config.json`.

A workspace experiment gets its setting definition generated from the registry
(`labSettingDefinition` in `settings-registry.ts`): category `labs`, a boolean,
version 1, `personOnly: true`, default the experiment's `default`. Because it is an
ordinary setting, everything a setting has comes with it: the sync journal,
`setting_changed` events with who and when, preserved sync conflicts, unknown-key
preservation on older builds, and `/api/poll` live refresh in every open page. Only
experiments still in Labs (`experimental` or `beta`) have a definition. A graduated or
retired one's row is left as an unknown key: kept, never read and never deleted.

A computer experiment is an entry in the structured `labs` field of `config.json`,
validated like `telemetry`. Ids this build does not read (from a newer staple, a
workspace experiment written there by hand, a graduated or retired one) are kept
unread and written back byte for byte on every rewrite, and an older build keeps the
whole `labs` field as an unknown top-level key. A value that is not `true` or `false`
for one of this build's computer experiments refuses the file, as any malformed field
does: every computer experiment then reads as off, `staple config` and every write
refuse with the path, and `staple doctor` says why. A gate reads the map through
`computerFlagReader` (`src/config/labs.ts`), one `stat` while the file is unchanged.

### What the registry refuses at import

`assertLabRegistryConsistent` runs when the module loads, so a bad entry fails the
tests and the process at start rather than the first person who flips it:

- `id` matches `^[a-z][a-zA-Z0-9]*$`, is unique ignoring case, and is the key
  `labs.<id>` forever. It never takes a legacy `features.<name>` name
  (`LEGACY_FEATURE_NAMES`: `planning`), whose rows still sit in workspaces, nor an id
  in `RETIRED_FLAGS`. Either would read a stale stored `true` as the new feature on.
- `scope` is `computer` or `workspace`; `stage` is `experimental`, `beta`,
  `graduated` or `retired`.
- `title`, `summary`, `whenOn` and `whenOff` are present, one sentence each with no
  padding. `whenOff` is mandatory: it says what happens to what the experiment made
  when it is turned off.
- `surfaces` lists at least one of `ui`, `cli`, `mcp`, `http`, `sync`, each once.
- `takesEffect` is `immediately` or `next-start`; `schemaImpact` is `none` or
  `additive-migration`; `since` is the release that first shipped it, `x.y.z`.
- An `experimental` experiment's `default` is `false`. A `beta` one may default on.
- `requires` names experiments of the same scope (a workspace experiment never
  requires a computer one), never itself, never twice, never a retired one, and the
  graph is acyclic. A graduated experiment requires only graduated ones.
- `graduatedIn` is present exactly when it is graduated, `removedIn` exactly when it
  is retired, each `x.y.z`.
- `ideaRef` (`I-APP-12`) is optional and drawn only on a computer where that
  workspace's prefix is registered. `docsUrl` is optional and `https`.

The stored value is a boolean at setting version 1, permanently. Sync re-encodes a
setting at the receiving build's version (`applySetting` in `src/core/cloud/apply.ts`),
so a value whose meaning changed at version 2 would be reinterpreted on an older
device. A flag never changes meaning; a new meaning is a new id.

### The effective value

`flagState(id, sources)` is the one evaluator. Every surface hands it the stores it
read (`FlagSources`: the workspace's settings, this computer's `config.json` flags,
and optionally running values, provenance and conflicts) and gets back
`{ stored, effective, source, lockedBy?, paused?, running?, unreadable?, changedBy?, changedAt?, conflict? }`.
In order:

1. `graduated` is on and `retired` is off, whatever is stored. Nothing is read.
2. `STAPLE_LABS`, when it names the experiment: `source: "env"`, `lockedBy: "env"`.
3. The stored value in its scope's store: `source: "workspace"` or `"config"`.
4. The default: `source: "default"`.
5. Then requirements: while any experiment in `requires` is not effective, this one
   is not either.

It fails closed. A store that was not supplied, cannot be read, or holds something
that is not `true` or `false` reads as off and says why in `unreadable`; a caller that
forgot to pass this computer's flags never sees a default as the answer.

**Requirements pause, they never cascade.** Turning a requirement off writes that one
key. A dependent's stored value is left alone; it reads `paused: true`,
`lockedBy: "requires"`, effective off, and is on again when the requirement is.
Turning a dependent on while a requirement is off is refused by the store
(`validation`, naming what to turn on first, judged from the workspace's own values,
never this process's `STAPLE_LABS`) and by the UI.

**`next-start` experiments** are read once per process. A long-lived server keeps the
value it started with (`running`), the bootstrap's `labs` map answers that value, and
while the stored value differs Settings → Labs shows "On at next start" or "Off at
next start" on the row (its Details always say it applies at next start). There is no
restart button.

**Read cost.** A workspace experiment is read through the store's settings snapshot
(`labFlagReader`, inside `readScope`), so a gate costs what any setting read costs and
a list path never reads settings per row. A write bumps the settings revision like
every setting, which invalidates every connection's snapshot.

### `STAPLE_LABS`

`STAPLE_LABS` forces experiments on or off for one process:
`STAPLE_LABS=exampleFlag,otherFlag=off` (`id` or `id=on` forces on, `id=off` forces
off; comma separated; spaces and the case of `on`/`off` ignored; the last entry for an
id wins). It is read once, when the registry loads, and wins over every store. It is
never written anywhere: the stored value is untouched and applies again in a process
started without it. Entries this build cannot apply (malformed, an unknown id, one that
graduated, retired or left Labs, one repeated later) are ignored and listed by
`staple labs` and `staple doctor`. Settings → Labs shows a forced experiment locked,
"Set by server environment"; for a computer experiment it names the saved choice that
applies again without the variable, and for a workspace one it says nothing is written
to the workspace. `staple labs`, `get_setting` and `show_about` carry the `stored`
value.

It is a developer's and a test's switch, not a way to turn an experiment on for a
workspace: a workspace experiment forced on in one process is still off for every
other member and device. Agents never set it.

### Only a person turns an experiment on or off

Every `labs.<id>` setting is `personOnly`, and every write of a computer experiment
needs a person too. The store refuses a set or reset with no `PersonDecision`
(`personOnlyRefusal`, `validation`), naming Settings → Labs and the `staple labs`
command that would do it.

| Surface | Writes an experiment? |
|---|---|
| Settings → Labs (`POST /api/labs`) and `POST /api/settings` | yes, as the person (`via: "settings"`), recorded under `humanName` |
| `staple labs on\|off\|reset <id> --person`, `staple settings set labs.<id> <value> --person` | yes, as the person (`via: "cli"`); a workspace experiment needs `humanName` set. A computer experiment also takes a person at an interactive terminal without `--person` |
| `staple labs on <id>` from a script or an agent, without `--person` | refused |
| MCP `set_setting` on any `labs.*` key | always refused |
| MCP `conflict_resolve` on a `labs.<id>` conflict | refused; a person settles it in Settings → Labs or with `staple cloud resolve <id> … --person` |

Agents read experiments with `show_about` (its `labs` list), `get_setting labs.<id>`,
`staple labs --json` and `staple settings get labs.<id>`. As with `humanName` and the
UI token, the person declarations are the person model, not an authentication
boundary: agents are trusted not to pass `--person` for an experiment.

### Gates and the `feature_off` refusal

A command, an MCP tool or an HTTP route that belongs to an experiment is gated by
naming it in `gatedBy` in `src/core/labs-gates.ts` (`mcp` by tool name, `cli` by the
command word, `http` by path, every method), never by a check written into its
handler. The MCP `registerTool` wrapper, the CLI dispatcher and the HTTP route guard
look each call up and refuse through `assertFlag`. So the three refuse identically:

```json
{"code":"feature_off","message":"Labs experiment \"Example\" (exampleFlag) is off in workspace \"app\". Only a person turns it on: Settings → Labs, or `staple labs on exampleFlag --ws app --person`.","detail":{"flag":"exampleFlag","scope":"workspace","ws":"app","stage":"experimental","enable":"staple labs on exampleFlag --ws app --person"},"retryable":false}
```

`feature_off` is exit 22 and never retryable. `detail.enable` is what a person runs:
the off requirements first, joined with `&&`, then the experiment itself; for a paused
one only the requirements; for one forced off by `STAPLE_LABS`, starting the process
without that entry; `none: it was removed` for a retired one.

- **The MCP tool list never changes with a flag.** A gated tool stays registered; a
  call while it is off answers the refusal, and its description starts with a fixed
  Labs notice. Flag state is never baked into the server's startup `instructions`,
  which a host reads once.
- **Every gate entry is checked at import**: it names an experiment this build has,
  not a retired one, that lists the surface in its `surfaces`.
  `test/contract-labs-gates.test.ts` checks each name against the real tools,
  commands and routes.
- **A behaviour inside a shared path**, rather than a whole command, reads the flag
  where it decides: `store.labFlagState(id, surfaceFlagSources())` or, at a write
  boundary, `store.assertLabFlag(id, surfaceFlagSources())`, which refuses with the
  same `feature_off`. A computer experiment is read with `flagState` and
  `surfaceFlagSources()` and opens no workspace.
- **The web UI** reads `/api/bootstrap`'s `labs` map, `{ computer: { id: on },
  workspaces: { slug: { id: on } } }`, refetched with the session, to decide what it
  draws; a map, workspace or id it does not carry reads as off. A view that exists
  because of an experiment is named in `VIEW_GATES` in `src/ui/app/src/lib/labs.ts`
  (`view -> { flag, scope }`; `test/labs-view-gates.test.ts` checks each entry against
  the registry, which must give the flag the `ui` surface and the same scope). Such a
  view is listed on the rail, the More sheet and the palette while its experiment is on
  in at least one workspace in scope, and is never one of the
  phone's tabs. Any view but Inbox can be gated. The top bar draws a dashed stage tag beside its name that opens its
  Labs row. A link to it while it is off renders a locked state in place, never a
  redirect or a 404. On All workspaces, with the experiment on in some workspaces
  only, the view shows just those (`useGatedWorkspaces()`), and a slim line under the
  top bar names the ones left out. Settings → Labs reads the full report from
  `GET /api/labs`.

**Off hides a surface; it never guards data.** Integrity checks, protection guards,
schema migrations and sync stay active whatever an experiment says. Turning one off
keeps every record it made, as its `whenOff` says.

### Sync and conflicts

A workspace experiment converges like any setting. Two devices that change it while
offline produce a preserved setting conflict, not a silent winner. Until it is
resolved each device reads its own value, and Settings → Labs shows the row amber,
"Differs on two devices", with *Keep* this device's value or *Turn* to the other's
(`POST /api/labs` with `op: "resolve"`, `take: "local"` or `"remote"`), which emits
one operation every device converges on. A device that
hydrates from a snapshot reads the same effective value as the one that wrote it.
A computer experiment never leaves the machine and has no conflicts.

### Diagnosis

The read-only `labs` check of `staple doctor` reports `STAPLE_LABS` overrides and the
entries it ignores, a `config.json` whose `labs` cannot be read, and stored entries
this build does not read, in either store: unknown ids, an experiment stored in the
other scope's store, unreadable values, and graduated, retired or departed
experiments' rows. It passes when the only entries are kept graduated, retired or
departed rows (listing them as kept), warns on overrides, ignored entries, an
unreadable `config.json` and unknown, other-scope or unreadable rows, and never
fails. It has no `--fix`, deliberately (see the playbook below).

### Flag lifecycle playbook

An experiment is `experimental` or `beta` while it is one, then `graduated` (on for
everybody) or `retired` (off for everybody). Two rules hold at every step:

- **Flags gate behaviour and surfaces, never data protection, schema or sync.**
  Turning one off keeps everything it made. A guard that protects data runs whatever
  the flag says. A migration an experiment needs runs for every workspace whatever the
  flag says.
- **A stored row is never deleted, by any step, by `doctor --fix`, or by cleanup.** A
  synced delete would switch the feature off on an older device that still gates on
  it. Graduated and retired rows stay as unknown keys, kept and never read.

#### Add an experiment

1. **Choose the id and the scope.** A new camelCase id that has never been used, not
   a `features.*` name and not in `RETIRED_FLAGS`. One scope, chosen as above.
2. **Declare it** in the `flags` list of `src/core/labs-registry.ts`:
   `stage: "experimental"`, no `default` (or `false`), `since` the release it first
   ships in, `whenOn` and `whenOff` written for the person reading Settings → Labs,
   `surfaces` where it shows, `takesEffect`, `requires` (often `[]`), and
   `schemaImpact`.
3. **Decide `schemaImpact`.** Prefer `none`. An experiment that needs a new table or
   column is `additive-migration`: the migration ships in the release that ships the
   experiment and runs for every workspace whether the flag is on or off, so every
   syncing device has to upgrade with it (an older one meets `schema_ahead`). Keep the
   migration additive, so turning the experiment off or retiring it leaves the schema
   valid for everybody. Never gate a migration, the sync of a record, or a sync entity
   on a flag; never add a sync entity per experiment.
4. **Gate its surfaces** in `gatedBy` (`src/core/labs-gates.ts`): each MCP tool, CLI
   command and HTTP route that exists only for it, each listed in its `surfaces`.
   Behaviour inside shared paths reads `labFlagState` or `assertLabFlag` through the
   store's settings snapshot, never a fresh settings read per row or per call. A view
   that exists for it is one `VIEW_GATES` entry in `src/ui/app/src/lib/labs.ts`, and
   on All workspaces it shows only the workspaces `useGatedWorkspaces()` answers; any
   other part of the page reads the bootstrap's `labs` map.
5. **Write the help with the behaviour.** CLI `--help`, the MCP tool descriptions and
   the docs say what the command does while the experiment is on and that it refuses
   with `feature_off` while it is off.
6. **Test it with fixtures, not a shipped canary.** Tests register flags at runtime
   with `registerFeatureFlag`, `registerFeatureGate` and `overrideLabsEnvForTests`
   (each refused outside a test process); `test/labs-*.test.ts` show the patterns.
   Cover it on and off, the refusal on every gated surface, turning it off keeping
   what it made, and, for a workspace experiment, two devices converging. Update the
   pinned inventories a workspace experiment adds a `labs.<id>` key to
   (`staple settings`, the settings registry and surface tests, the contract
   goldens).

#### Graduate an experiment

1. Set `stage: "graduated"` and `graduatedIn` to the release. It is on for everybody,
   a stored `false` included, and its stored rows are no longer read: the generated
   `labs.<id>` setting goes away, and the rows stay as unknown keys. Say so in the
   release notes; Settings → Labs lists it under "No longer experiments" for two minor
   releases.
2. Remove its `gatedBy` and `VIEW_GATES` entries and the checks that read it in the
   same release: they always pass now. An experiment graduates only once everything in its own `requires`
   has graduated, or after it drops those requirements. Experiments that require it may
   stay experiments for now: it reads as on for them.
3. Do not add a public opt-out, such as a `--no-<feature>` flag or a setting with the
   old key. If the feature needs a switch once it is part of staple, add an ordinary
   setting with a new key.
4. After those two minor releases, remove the entry from `flags` and append
   `{ id, scope, outcome: "graduated", in }` to `RETIRED_FLAGS`, where `in` is the
   release it graduated in (its `graduatedIn`), not the release that removes the entry:
   "No longer experiments" is dated from it. Every experiment that still requires it
   drops the requirement first, since a requirement must name a flag in `flags`. The id
   is reserved forever.

#### Retire an experiment

1. Set `stage: "retired"` and `removedIn` to the release. It is off for everybody and
   its stored rows are no longer read. What it made stays, as its `whenOff` promised;
   remove its code, its gates (a gate on a retired flag is refused at import, and
   `test/labs-view-gates.test.ts` admits only experiments in `VIEW_GATES`) and its surfaces. Every experiment that requires it drops the requirement in the same
   release, whether it stays an experiment or is retired too: no flag may require a
   retired one.
2. A migration it shipped stays: migrations are never undone, and its tables stay
   valid and unused.
3. After two minor releases, remove the entry from `flags` and append
   `{ id, scope, outcome: "removed", in }` to `RETIRED_FLAGS`, `in` being its
   `removedIn`. Never reuse the id.

`staple doctor`'s `labs` check lists the rows of graduated, retired and departed
experiments as kept. That is the expected state, not something to clean up.
