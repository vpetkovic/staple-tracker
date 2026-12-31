---
title: Configuration
description: What you can set in staple and where, from machine and workspace settings to environment variables, budget capture and the files staple keeps.
---

# Configuration

Use this page to change how staple behaves and to find where a setting lives.
There are three places, and each answers a different question:

| Where | What it is for | Read and change it with |
|---|---|---|
| Machine settings | Preferences of this computer, such as the web UI port | `staple config`, `staple config set` |
| Workspace settings | Rules for one repository's work, shared by everyone on it | `staple settings`, `staple settings set`, or **Settings** in the web UI |
| Environment variables | Who is acting and which workspace, per shell or per agent | your shell or your agent's MCP configuration |

Labs experiments are features you can try early. Each one is stored in either the machine
settings or the workspace settings ([Labs: experiments](#labs-experiments)).

## Machine settings

These stay on this computer and never sync.

| Key | Values | Default | What it does |
|---|---|---|---|
| `browser` | `auto`, `always`, `never` | `auto` | Whether `staple open` opens a browser tab |
| `port` | 1 to 65535 | `4400` | The port the web UI prefers; a busy one falls back to a free port |
| `setupComplete` | `true`, `false` | `false` | Whether first-run setup has been done |
| `humanName` | a name, up to 80 characters on one line | empty | Who you are on this computer: Approve, Request changes, a comment, an edit, a new idea and an idea's question or answer clicked in a [view in the thread](mcp-apps.md) are recorded under it. Empty means the gate's owner for a gate decision; the other writes wait until it is set |
| `attentionNotifications` | `true`, `false` | `false` | Whether an open web page raises a desktop notification when a decision enters [Needs you](web-ui.md#inbox-what-waits-on-you), including a reminder coming due. Editable in the web UI's Settings, where turning it on asks the browser for permission |
| `startupWorkspace` | `last`, `all`, `workspace:<slug>` | `last` | Which workspace a fresh all-workspaces page opens on when the address names neither a workspace nor a view: `last` (the last workspace or *All workspaces* this browser opened), `all` (*All workspaces*), or `workspace:<slug>` (that workspace, falling back to *All workspaces* if unregistered). Editable in the web UI under **Settings → General → Workspace on open** |
| `navigation` | page ids in order, one `/` between the two groups | empty | The order of the web UI's pages: in the rail, on a phone and in the command palette. Empty is the default, `tree,plan,milestones,graph/autopilot,queue,flows` (`tree` is Tasks, `plan` is Plan or Features). A page left out goes back to its usual neighbour, so none can be lost. Editable in the web UI under **Settings → Navigation** |
| `openScope` | `all`, `workspace` | `all` | What `staple open`, `staple ui` and bare `staple` serve when no flag says: `all` (every workspace on this computer's list, opening on the one you are in) or `workspace` (only the current one, as `--single` does). `--hub` overrides it. Set from the CLI only; the web UI does not show it |
| `tailnetUrl` | an `http://` or `https://` address other devices reach, such as `https://studio.example.ts.net/` | empty | Where Open in Staple on an agent's card goes for a reader on another device of your tailnet ([Where Open in Staple goes](#where-open-in-staple-goes)). Refused when it is a loopback address, carries a user name, password, query or fragment, has a path that is not plain segments, or is not written in full (`https://studio.example.ts.net/`, with the trailing `/`). Empty means links stay local |
| `openDestination` | `ask`, `local`, `tailnet` | `ask` | Which address that card opens without asking once `tailnetUrl` is set. `ask` lets the reader choose in the card, and **Remember on this machine** there sets this key |

```bash
staple config set port 4500
staple config
```

```text
home          /Users/you/.staple  (default)
config        /Users/you/.staple/config.json  (present)
locator       /Users/you/Library/Application Support/Staple/bootstrap.json  (absent)
browser       auto  (default)
port          4500  (config)
setup         incomplete  (default)
human         (unset: the gate's owner)  (default)
notify        off  (default)
startup       last  (default)
navigation    (the default order)  (default)
open          all  (default)
tailnet       (unset: links stay local)  (default)
destination   ask  (default)
```

The label after each value says where it came from: `default` until you set it,
`config` after.

### Local clones for tracked sources

For [tracked Git sources](milestones.md#track-source-revisions), Staple first
checks `sources.repositories` in this computer's `config.json`, then the Git
remotes of registered checkouts. A global workspace such as `sdk` has no
checkout of its own. If its repository is missing here, run `staple config`
to find the file (normally `~/.staple/config.json`). Merge the following
mapping into it, keeping your other settings.

```json
{
  "schemaVersion": 1,
  "sources": {
    "repositories": {
      "github.com/example/reset": "/home/me/code/reset"
    }
  }
}
```

Use the remote name as the key and an absolute path to your clone as the
value. `git@github.com:example/reset.git` and `https://github.com/example/reset`
resolve to the same key. Each computer keeps its own map. Check the selected
ref and last fetch with `staple source show SDK-3 --ws sdk`. Staple never
fetches on your behalf.

### Your name in the views

When you click Approve or Request changes on the ticket card, Approve on the queue
view, or decide, comment, edit, capture, ask or answer in the In this thread card, inside an agent's
conversation, staple records it under your name, not the agent's. Tell it your name once
per computer:

```bash
staple config set humanName "Mira Lane"
```

Until you do, a gate decision is recorded under the gate's owner, the person the gate
was waiting on, and the In this thread card takes no comment, edit, new idea, question
or answer (it says how to set the name). `staple config set humanName ""` goes back to that. The name never comes
from `STAPLE_AGENT`: that stays the agent's, and an agent that approves with
`approve_task` is recorded as itself.

The name is checked when it is set and when it is read: one line, at most 80
characters, no spaces at either end, no control characters, and not starting with
`goal-run:` (reserved for a goal run's own gate).
The web UI shows it under **Settings → This computer**, read only like the other
machine settings.

Only clients that keep view-only tools away from the agent make this safe to rely on
([Views in the thread](mcp-apps.md#your-clicks-are-recorded-as-you) explains where the
line is).

### Where Open in Staple goes

Every card an agent shows in the conversation ([Views in the thread](mcp-apps.md)) has
an Open in Staple button that opens the same item in the web UI. The MCP server cannot
see where you are reading, so it uses only what this computer is told:

1. `STAPLE_UI_URL`, when the agent's MCP configuration sets it, is the only address.
   `STAPLE_UI_URL=off` hides the button, and so does an address it cannot use: it
   never falls back to another one.
2. Otherwise the local address, `http://127.0.0.1:<port>/` with the `port` above. It opens
   only on the computer that runs `staple ui`.
3. With `tailnetUrl` set, the card also offers that address, which any device on your
   tailnet reaches. `openDestination` says which one it opens without asking.

```bash
staple config set tailnetUrl https://studio.example.ts.net/
staple config set openDestination tailnet    # or local, or ask (the default)
# back to local links only: clear the address and the preference for it
staple config set tailnetUrl ""
staple config set openDestination ask
```

A preference for the tailnet with no tailnet address set never opens the local address
on its own: the card asks, and offers only the local one.

A link carries the address, the workspace and the item or page, nothing else: never a token, a
user name or a signed query. Your browser signs in to Staple as it always does. Serving
the web UI on the tailnet is your own setup; staple neither starts nor checks it.
[Open in Staple](mcp-apps.md#open-in-staple) shows what the button does with each
setting.

## Workspace settings

These belong to the repository's workspace, so every agent and every machine that
syncs it sees the same value.

| Key | Values | Default | What it does |
|---|---|---|---|
| `integrations.pluginMapping` | a JSON list of up to 64 plugin containers | `[]` | Shares container names and links with other devices. Connections and credentials stay on each computer. Devices without the plugin keep the mappings. |
| `queue.policy` | `advisory`, `strict` | `advisory` | Whether the [pickup queue](queue.md) only orders work, or refuses an agent that takes a ticket out of turn |
| `queue.overlapPolicy` | `warn`, `hold` | `warn` | [File overlaps](queue.md#file-overlaps) at pickup. Warn includes unmerged branches in review. Hold skips work that overlaps a live claim and excludes work in review. Both warn during work and let the write through. |
| `queue.silentClaimMinutes` | 1 to 10080 | `30` | How long a claim's holder may write nothing and send no attempt heartbeat before `staple attention` lists the claim. It never releases or takes over the claim |
| `queue.preserveAssignee` | `true`, `false` | `false` | Keep an assigned team or person on checkout and takeover. The worker appears in `checkoutAgent`. An explicit reassignment during work survives release. An unassigned ticket still takes its first worker's name. Existing shared member rules continue to apply. This setting does not restrict who may claim work. |
| `queue.requireEstimate` | `true`, `false` | `false` | When on, `staple queue add` refuses work with no estimate and names it: a ticket by its own estimate, an epic or milestone by the open tickets it would hand to agents. A person queues it anyway with `--override -m "<why>"` (MCP `override_reason`), which is recorded. The check runs when work is added: entries already queued, and work added later under a queued epic, are not checked |
| `flows.default` | a flow's id | `staple-default` | The [flow](flows.md) a ticket follows when nothing nearer sets one |
| `flows.byKind` | a JSON object of task types and flow ids | `{}` | The flow each task type follows, `{"bug":"<flow id>"}`. Removing a task type removes its entry |
| `flows.floor` | a JSON object of stage kinds and gates | `{}` | The [gates](cli.md#the-gates-of-a-stage) every stage of a kind must have, `{"review":["independent-review"]}`. `worklog-current` is always one at `agent`, `check` and `review` |
| `flows.unverifiedSessions` | `refuse`, `allow` | `refuse` | Whether an independent review counts when no agent session is known to have written it |
| `flows.defaultsForNew` | a JSON object of `roundCap`, `escalationOwner`, `merge` and `independence` | `{"independence":"session"}` | What a copy of Staple's own [flow](cli.md#leave-a-stage) starts with. A copy of any other flow only takes an escalation owner it lacks |
| `flows.rowCue` | `made`, `every`, `never` | `made` | Which ticket rows show where the ticket is in its flow: every flow but Staple's own, every one, or none |
| `flows.publishers` | a JSON list of names | `[]` | Who may publish a flow. Empty: every person. An agent never can |
| `flows.agentProposals` | `true`, `false` | `true` | Whether agents may write flow drafts and proposals |
| `flows.offerBulkMove` | `true`, `false` | `true` | Whether publishing a version offers to move the tickets already in the flow to it |
| `filters.saved` | a JSON list of `{"name", "address"}` | `[]` | The web UI's [saved filters](web-ui.md#3-tasks-the-whole-tree), saved, renamed and deleted from its command palette. Each address is the query string the page writes for a view, its filters and its search, such as `?view=tasks&status=in_review`, at most 2000 characters, and never carries the workspace, an open ticket or a token. A name is one line of at most 80 characters, used once ignoring case, and a workspace keeps at most 50 |
| `kinds.default` | a kind from `staple kinds ls` | `task` | The kind a new ticket gets when none is given |
| `kinds.appearance` | an icon per kind | built-in icons | The icon each kind shows; set it in the web UI under **Settings → Task types** |

```bash
staple settings set queue.policy strict
staple settings
```

```text
kinds.default = task  (default)
kinds.appearance = {}  (default)
queue.policy = strict  (workspace)
queue.overlapPolicy = warn  (default)
```

A value outside the list is refused with exit 2 and names the key. Every change is
recorded with who made it. Agents read these with the `get_setting` tool and should
change them only when a person asks. Workspace [Labs experiments](#labs-experiments)
are workspace settings too (`labs.<id>`), and only a person changes them. The `flows.*`
settings are a person's too: pass `--person`, or change them under **Settings → Flows** in the web UI.

Statuses and kinds are workspace settings too, with their own commands:
`staple statuses` and `staple kinds` ([CLI reference](cli.md#set-up-and-diagnose)).

Run `staple settings set queue.overlapPolicy hold` to hold new starts even
when queue order is advisory. Declare likely files with `--paths` on
`staple new` or `staple update`. Scaffold copies `paths` from the breakdown
row and the list syncs with the ticket. The check uses the branches this
computer can read, so two machines can see different overlaps.

## Labs: experiments

Labs holds features you can try before they are part of staple for everybody. Each
experiment starts off. A person can turn it on or off. Turning it off keeps
the data it created.

| Experiment | Id | Where | What it does |
|---|---|---|---|
| Unified workflow | `unifiedWorkflow` | This computer | Organises the web UI as Tasks, Features and Milestones, with Graph, Roadmap and Timeline as lenses and a page for each feature and milestone ([Tasks, Features and Milestones](unified-workflow.md)). The CLI and MCP are unchanged, except that a person can schedule an epic with no plan on a horizon (`staple idea set <epic> --horizon H --person`) |
| [Pages](pages.md) | `pages` | This computer | Write, search and link workspace pages in the web UI, CLI and MCP. Pages, revisions and links stay local even when tickets sync. |
| Cross-workspace coordination | `coordination` | Workspace | Enables [milestone references](milestones.md#reference-work-across-workspaces), streams, checkpoint links, [typed dependencies](epics-and-dependencies.md#choose-a-dependency) and producer agreements, including [revision tracking and verification](milestones.md#track-source-revisions). Web editing also needs Unified workflow. Saved blockers and contracts still govern pickup when editing is off. |
| Retract mistaken output | `retraction` | Workspace | Takes mistaken output out of what agents read, with a recorded reason and a way back. A comment can be [retracted and restored](cli.md#retract-a-mistaken-comment), and a document [reverted, retracted and restored](cli.md#take-a-document-back). A ticket, epic or idea, with everything under it, can be [voided and restored](cli.md#void-a-mistake): `staple void`, `void_issue` over MCP, and **Void…** in a ticket's `⋯` menu. Only a person voids, or restores anything. A scaffold can be [undone](plan.md#undo-a-scaffold) and made again: `staple idea unscaffold`, `unscaffold_idea` over MCP, and **Undo scaffold…** in the epic's `⋯` menu. Everything one actor wrote in a time window can be [taken back at once](cli.md#retract-an-actors-work): `staple retract`, `retract_actor` over MCP, and **Retract their work…** on an actor's name on the Activity tab. Turning it off hides the commands and buttons; what is retracted or voided stays out of every list and protected, and `staple ls --voided` and **Show voided** in the web UI still find a voided record. |

When an experiment graduates it becomes part of staple for everybody: Labs lists it
under *No longer experiments*, its switch goes away and a value stored for it is no
longer read. One that is retired is off for everybody, listed the same way.

An experiment belongs to one of two places, and Labs shows both:

| Where | Stored in | Who it reaches |
|---|---|---|
| **This computer** | this computer's `config.json`, under `labs` | only this computer; never synced |
| **Workspace** | the workspace's settings, as `labs.<id>` | every device and member of the workspace, through sync, with who changed it recorded |

Turn one on or off under **Settings → Labs** in the web UI, or at the terminal:

```bash
staple labs                                  # every experiment here: on or off, and why
staple labs on <id> --person                 # turn one on; --ws <slug> for another workspace
staple labs off <id> --person
staple labs reset <id> --person              # back to its default
```

Only a person turns an experiment on or off. `--person` says you are one, and a
workspace experiment is recorded under your `humanName`, so set that first
(`staple config set humanName "Mira Lane"`). Agents can read which experiments are on
(`show_about`, `get_setting`, `staple labs --json`) and must never change one: the MCP
tools refuse, and so does `staple labs` without `--person`, which an agent never passes. When an agent meets a command or tool that belongs to an experiment that
is off, it gets a `feature_off` refusal (exit 22) naming the command that turns it on,
and tells you.

In a workspace shared with other members, Settings → Labs asks before changing a
workspace experiment and says who it reaches. If two devices change the same
experiment while offline, the row shows that they differ and lets you keep one value.
An experiment that needs another one is paused while that one is off, and comes back
when it is turned on again.

`STAPLE_LABS` turns experiments on or off for one process only, for developing and
testing staple ([Environment variables](#environment-variables)). Nothing it does is
saved, and Settings → Labs shows the experiment locked while it applies.
`staple doctor` reports it.

Going deeper: [Labs in detail](../design/configuration.md#labs) covers how experiments
are stored, gated and synced, and the playbook for adding, graduating and retiring one.

## Environment variables

| Variable | What it does |
|---|---|
| `STAPLE_AGENT` | The name every claim, comment and document is recorded under. Set one per agent, such as `claude` or `codex`. Without it the CLI uses `$USER`, and the MCP server refuses a write that records who acted unless it passes `actor`. |
| `STAPLE_DB` | Pin commands and the MCP server to one workspace database, such as `/path/to/repo/.staple/staple.db`. It wins over the current directory. An explicit `--ws` or `--db`, or an MCP call's `ws`, wins over it. |
| `STAPLE_WS` | For the MCP server: a workspace slug or prefix to use by default. The CLI takes `--ws` instead. |
| `STAPLE_HOME` | Where staple keeps this machine's files, instead of `~/.staple`. |
| `STAPLE_UI_URL` | For the MCP server: the one web UI address every card's Open in Staple button links to, such as `http://127.0.0.1:4400/`. It overrides `port`, `tailnetUrl` and `openDestination` ([Where Open in Staple goes](#where-open-in-staple-goes)). `off` (or `none`, `false`, `0`) leaves the button out, and so does a value that is not an http or https address with a plain path. Its user name, password, fragment and every query field but `view` (a `token` included) are dropped. |
| `STAPLE_LABS` | Force [Labs experiments](#labs-experiments) on or off for this one process: `exampleFlag`, `exampleFlag=on` or `exampleFlag=off`, comma separated. Read once when the process starts and never saved; every other process reads the stored values. For developing and testing staple. Agents never set it. |
| `CLAUDE_CONFIG_DIR`, `CODEX_HOME` | Where Claude Code and Codex keep their files. Budget capture looks there, and falls back to `~/.claude` and `~/.codex`. |

Staple also sets variables for the commands it starts: `STAPLE_EVENT` for
`staple events --exec`, and `STAPLE_AGENT`, `STAPLE_DB`, `STAPLE_RUN` and
`STAPLE_RUN_TICKET` for the sessions `staple run drive` launches.

```bash
STAPLE_AGENT=codex-2 staple start APP-3
```

## Agent hooks

[Agent hooks](agent-hooks.md) are optional. The client runs the configured
`staple` executable. Use `--staple` with its absolute path during installation
if the client has a different search path. The CLI and the client need the
same Staple home, normally `~/.staple`.

The home holds installation records, delivery times and errors, and the sessions
that recently stopped, each with a hashed session reference and the tickets it is
connected to. A session you paired by hand also keeps the workspace's location. Hook
diagnostics omit prompts, transcripts and raw event bodies. Existing
settings files are backed up under `backups/hooks/` before changes.

## Budget capture

Capture is one switch, `staple budget capture on` or `off`, and everything it records
stays on this machine. `staple install --yes` turns it on unless you have already
chosen or pass `--no-telemetry`. With it on, Staple keeps the
[tokens and cost of agent sessions](budget-and-estimates.md#7-see-what-agents-used).

Provider limits also need an account name. One command sets that up and shows the
plan first:

```bash
# the plan; changes nothing
staple budget setup --claude-account personal --codex-account work
# apply it
staple budget setup --claude-account personal --codex-account work --yes
staple budget status             # is it working?
staple budget unsetup --yes      # undo exactly what setup did
```

The account names are labels you choose. `staple budget live on --yes` also asks
the provider for current usage, which is the one budget setting that uses the
network. The web UI does the same under **Settings → Usage**
([the Usage section in detail](../design/web-ui.md#usage--budget)).
[Budget and estimates](budget-and-estimates.md) shows what you get from it.

## Where staple keeps its files

- **Each repository**: `.staple/` beside your code. It holds the workspace database,
  which is git-ignored, and two files to commit: `AGENTS.md`, the protocol for agents,
  and `repository.json`, the repository's identity for cloud sync.
- **This machine**: the staple home, `~/.staple` unless `STAPLE_HOME` says otherwise.
  It holds the list of workspaces, the web UI's token, `config.json`, global
  workspaces and budget readings. Its hub also keeps what each agent conversation
  follows and how far you have read it ([Following work in a
  conversation](mcp-apps.md#following-work-in-a-conversation)); that never syncs to
  another device.

To move the home once it has data in it:

```bash
staple config home /Volumes/work/staple --move --yes
```

It copies and verifies the new home before switching to it, and leaves the old one in
place for you to delete. If `STAPLE_HOME` is set, unset it or the move will not take
effect.

## Checking the setup

```bash
staple doctor
```

It reads everything above and prints one line per check, with the command that fixes
a failed one. It changes nothing; `staple doctor --fix --only <check> --yes` applies
one repair.

Going deeper: [configuration in detail](../design/configuration.md) covers how the
home is found, how settings are defined and validated, and how to add one.
