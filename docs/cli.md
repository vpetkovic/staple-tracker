---
title: CLI
description: Every staple command, grouped by what you are doing, with its main flags and a short example.
---

# CLI

Use this page to find the command for what you are doing. Commands are grouped by
task: tickets, planning, runs, sync, several repositories, the web UI, budget and
estimates, and setup. Each group links to the guide that walks through it.

To look something up from the terminal:

1. `staple help` lists every command and flag.
2. `staple <command> --help` prints one command's part of it, and does nothing else.
   `run`, `queue`, `cloud`, `budget`, `attempt`, `attempts`, `compare`, `timing`,
   `calibrate`, `forecast`, `labs`, `integrations`, `branch` and `checkpoint` have a page of their own, and so do `staple run drive --help` and
   `staple run hook --help`.
3. Every command that has an [MCP tool](mcp-tools.md) behaves the same through it.

## Global flags and `--json`

A global flag goes before the command or after it, with the same meaning:
`staple --json --ws <slug> show <ref>` is `staple show <ref> --json --ws <slug>`. A value
flag before the command takes the next word as its value (`staple --db x.db ls`). A flag
before the command that is not one of these is refused by name; a command's own options
go after the command.

| Flag | What it does |
|---|---|
| `--json` | Machine-readable output: the full objects, ISO-8601 timestamps. `events` prints one JSON object per line. An error is one JSON line on stderr. |
| `--db <path>` | Use this workspace database instead of the one found by walking up from the current directory. `doctor` diagnoses it. |
| `--ws <slug\|prefix>` | Use a registered workspace by name or prefix, from anywhere. It wins over `STAPLE_DB`; `--db` wins over it. `doctor` diagnoses it. |
| `--agent <name>` | Who acts, on any write. It wins over `STAPLE_AGENT`. A verb's own spelling (`comment --author`, `queue next --actor`, `run --actor`, `integrations --actor`) still works and wins when both are given. After `run drive`, `--agent` names the harness instead. |

The workspace is the first of: `--db`, `--ws`, `STAPLE_DB`, then the walk up from the
current directory.

Inside a linked git worktree (`git worktree add`), the current directory resolves to the
workspace of the repository's main checkout, as if you had run the command there. A
worktree whose main checkout cannot be located is refused rather than resolved to a workspace
in some parent directory; pass `--ws` or `--db`.

Writes are recorded under `--agent`, else `STAPLE_AGENT`, else `$USER`.

Durations (`--estimate`, `--if-stale`, `--steal-if-stale`) are `90s`, `30m`, `2h`,
`3d`, or a number of seconds. `run start --until` takes a duration or an ISO time with
a zone. An error under `--json` looks like this:

```json
{"code":"conflict","message":"Checkout refused: status is \"in_progress\" (held by claude), expected one of todo, backlog, blocked. Pick a different task — do not retry.","detail":{"currentStatus":"in_progress","heldBy":"claude","blockers":[]},"retryable":false}
```

Every `code`, its exit status and what to do about it is in
[Errors and exit codes](errors.md).

## Set up and diagnose

Guide: [Install and first workspace](getting-started.md).

| Command | What it does |
|---|---|
| `staple` | Set this repository up if it needs it, then open the web UI on it, as `staple open` does. A new workspace is made only inside a Git repository; in any other folder nothing is written and the web UI opens on *Workspaces* with **Add workspace** on that folder, showing what adding it would write (with `openScope workspace` there is nothing to open, and it exits 2). `--yes` takes the defaults. |
| `staple init [--yes] [--slug s]` | Create and register a workspace, write `.staple/AGENTS.md` for agents, and exit. `--global <slug>` makes one outside any repository. A workspace is set up for [planning](plan.md), its horizons Now and Next taking the first two ticket numbers in a new one. A slug another workspace already holds is refused (exit 4) before anything is written; retry with `--slug <other>`. A folder at `/`, your home folder, the staple home or anything inside it, or inside a `.staple` or `.tasks` folder is refused (exit 2); `--global` workspaces are the ones kept in the staple home, and a workspace already listed at such a place keeps opening. |
| `staple guide [--export <new-file>] [--json]` | [Compare the agent guide](connect-your-agent.md#review-updates-to-the-guide) with the installed template. Run it inside the repository. It ignores `STAPLE_DB` and takes no `--db` or `--ws`. A linked worktree uses its own guide if present, otherwise the guide beside the main database. JSON reports `current`, `different` or `missing` with the diff and paths. Export creates a separate copy for manual merging and refuses existing paths (exit 4). |
| `staple install [--yes] [--update-path] [--check-updates]` | Install a runtime so `staple` is on your PATH. Add `--check-updates` with `--yes` to enable daily registry checks on this computer. `install status` shows it; `--rollback` returns to the previous one. |
| `staple update status [--json]` | Read the running and selected versions, update state, release notes, and local blockers offline. An unmanaged installation shows the exact manual command. |
| `staple update check [--channel stable\|nightly]` | Check the registry once without enabling daily checks. `STAPLE_NO_UPDATE_CHECK=1` disables registry requests. |
| `staple update [--to version] [--channel stable\|nightly] [--when-idle] [--no-restart] [--no-skills] [--replace-modified] [--yes]` | Preview the full plan and exit 2. Add `--yes` to download, verify, rehearse migrations, switch and restart. `--when-idle` defers the switch while the computer is busy or outside its maintenance window. Modified skills are kept unless you request replacement with a backup. `--progress-file path` mirrors job progress and `--trigger cli\|settings\|rail\|policy` records its source. |
| `staple update history [--limit N]` | Read the local update log offline, newest first. |
| `staple update rollback [--no-restart] [--yes]` | Preview or restore the previous runtime. Database migrations remain in place. |
| `staple update prune [--yes]` | Preview or remove older versions, keeping the current, previous and configured number of additional versions. |
| `staple update skip <version\|clear>` | Skip a release on this computer or clear the skip. |
| `staple update snooze [--for 1d\|clear]` | Snooze notifications for one day or resume them. |
| `staple update cancel` | Request cancellation through migration rehearsal. The switch and restart must finish once they start. |
| `staple update fleet status [--refresh]` | Show the local cache of your computers. Use `--refresh` to contact the service and sync policy. |
| `staple update fleet policy set [--mode off\|notify\|auto] [--channel stable\|nightly] [--target latest\|version] [--window HH:MM-HH:MM\|none] [--priority deviceId\|none] [--trigger-all]` | Change the policy for your computers against its current revision. |
| `staple skill [status] [--json]` | Show the [Staple agent skill](connect-your-agent.md#install-the-reusable-staple-skill) in Claude Code, Codex and `~/.agents`, and in registered repositories, which Staple only reads. |
| `staple skill install [--harness claude\|codex\|agents\|all] [--yes]` | Add the bundled skill to the harnesses named, all three by default. Without `--yes` it previews and exits 2. A skill already there that is linked, unknown or duplicated is left alone (exit 4). |
| `staple skill update [--replace-modified] [--yes]` | Update the skills Staple installed or released. Without `--yes` it previews and exits 2. A skill you edited is kept; `--replace-modified` copies it to `SKILL.md.bak-<time>` and replaces it. |
| `staple doctor [--json] [--db <path> \| --ws <slug>]` | Check the home, config, workspace, UI port, runtime selection, stale update locks, voids another device disagreed with, agent skill conflicts and retained version disk usage, read-only. Without `--db` or `--ws` it checks the workspace found from the current directory (`--dir` names another directory). Exits 1 when a check fails and prints the repair. |
| `staple doctor --fix --only <check> --yes` | Apply one named repair. |
| `staple mcp` | Start the MCP server on stdio. Your agent's client runs it ([Connect your agent](connect-your-agent.md)). |
| `staple config` | This machine's settings and where each came from. |
| `staple config set <key> <value>` | Set `browser`, `port`, `setupComplete`, `humanName`, `attentionNotifications` (an open web page notifies when a decision enters Needs you, off by default), `startupWorkspace` (`last`, `all` or `workspace:<slug>`; which workspace a fresh all-workspaces page opens on; `last` by default), `navigation` (the order of the web UI's pages, such as `tree,plan,milestones,graph/autopilot,queue,flows`; empty for the default), `openScope` (`all` or `workspace`; what `staple open` serves when no flag says; `all` by default), `tailnetUrl` (the web UI address other devices reach, for Open in Staple on an agent's card; no token, query or fragment; empty by default) or `openDestination` (`ask`, `local` or `tailnet`; which address that card opens without asking once `tailnetUrl` is set; `ask` by default). |
| `staple config home <path> --move --yes` | Copy and verify the Staple home before switching to it. Plugin approvals and rollback snapshots follow databases moved with the home. A manual database copy needs fresh approval. |
| `staple settings` | This workspace's settings. `settings get <key>` and `settings set <key> <value>` read and write one. `--person` records the write as yours (it needs `humanName`); a [Labs experiment](configuration.md#labs-experiments) (`labs.<id>`) is refused without it. |
| `staple labs [--ws <slug>] [--json]` | Every [Labs experiment](configuration.md#labs-experiments) on this computer and in this workspace: on, off or paused, where that came from (`default`, `workspace`, `config`, or `env` for `STAPLE_LABS`), who changed it last, and the `STAPLE_LABS` entries this staple ignores. Agents read it; it changes nothing. |
| `staple labs on\|off\|reset <id> [--ws <slug>] --person` | Turn an experiment on or off, or back to its default, as a person. A workspace experiment syncs to every device and member and is recorded under your `humanName`; a computer experiment stays in this computer's `config.json` and takes no `--ws`. Refused without `--person` (a computer experiment also accepts a person at an interactive terminal). Use `staple labs on unifiedWorkflow --person` for [the web workflow](unified-workflow.md) on this computer or `staple labs on coordination --ws app --person` for [coordination](milestones.md#reference-work-across-workspaces) in the app workspace. |
| `staple statuses ls` | This workspace's statuses, in order. `add`, `rename`, `recategorize`, `reorder` and `rm` change them. |
| `staple kinds ls` | This workspace's kinds (`epic`, `task`, `bug`, `chore`, `spike`). Same verbs as `statuses`, except `recategorize`. |

```bash
staple init --yes
staple settings set queue.policy strict
staple statuses add needs_qa --category review --after in_review
staple kinds add milestone --label Milestone      # turns milestones on
```

`staple settings get integrations.pluginMapping` shows the shared list of plugin
containers. Built-in providers keep their own list in `integrations.mapping`.

What each setting does is in [Configuration](configuration.md). A command that belongs to
a Labs experiment that is off is refused with `feature_off` (exit 22), naming the
`staple labs on` command a person runs ([Errors and exit codes](errors.md)).

## Tickets

Guides: [How an agent works a ticket](working-a-ticket.md),
[Handoff and resume](handoff.md).

| Command | What it does |
|---|---|
| `staple new <title>` | File a ticket. `-d text`, `-p priority`, `--parent R`, `--kind K`, `--blocked-by R1,R2`, `--estimate 2h`, `--criteria "a;b"`, `--assignee A`. |
| `staple create <title> --paths p1,p2` | Declare the files a ticket may change. `new` accepts the same flags. |
| `staple update <ref> --paths p1,p2` | Replace the list for [overlap checks](#file-overlaps). Pass `--paths ""` to clear it. |
| `staple new <title> --found-in R [--blocks [S]]` | File a review finding. `--found-in R` records the ticket it was found in: `staple show` lists it under that ticket's findings and names R as its found-in ticket. `--blocks` also makes it a blocker of R, in the same write; `--blocks S` blocks S instead (an identifier such as `APP-1`), which must be R's parent, an ancestor or its milestone. A finding is a blocker while it blocks one of those, and a follow-up otherwise. Blocking a finished ticket is refused, naming the open parent or milestone to block instead. |
| `staple ls` | List open tickets. `--status s1,s2`, `--kind k`, `--assignee A`, `-q text`; `--all` includes finished ones. `--voided` lists the [voided](#void-a-mistake) ones instead. |
| `staple explain <ref>` | Follow each open blocker chain, e.g. `APP-9 <- APP-6 <- APP-3 (in progress, @rowan)`. Each path ends at a root with its status and owner, a cycle or a workspace boundary. The trace visits up to 256 paths, counting intermediate steps. Check `truncated` in JSON for partial results. In the web UI, open **Connections → List**. |
| `staple show <ref> [--comments-before N] [--records-before N] [--retracted]` | Shows the newest 20 comments in chronological order. For an earlier page, pass the number of older comments printed by the previous page (`commentPage.before` in JSON). Stop at zero or when `commentPage` is absent. The page also reports `commentPage.total`. Ticket details include status, claim, time, parents, blockers, findings, comments, documents and files. A scaffolded ticket prints `from I-STA-n · row K`, an idea or its epic `sparked by` its ticket, and a ticket the ideas it `sparked:` (`scaffoldedFrom`, `sparkedBy`, `sparked` in `--json`). A parent also lists the pull requests of its whole subtree, each with the tickets it is linked on and any failing or pending checks (`subtreePullRequests` in `--json`). `--retracted` also lists the [comments](#retract-a-mistaken-comment) and [documents](#take-a-document-back) retracted on the ticket, with who, when and why (`retracted.comments` and `retracted.documents` in `--json`); it works whether or not the experiment is on. |
| `staple tree [ref]` | Tickets as a tree under their epics. `--voided` shows the voided ones instead. |
| `staple board` | A kanban board in the terminal. `--voided` as for `tree`. |
| `staple inbox` | What is ready to take, what waits on a person, and what is blocked, in pickup order. `--hub` covers every workspace. `--voided` lists what was voided instead. |
| `staple attention` | The work waiting on a person, one row each: tickets that reached a person's stage of [their flow](#leave-a-stage), pending and resubmitted gates, versions of a flow an agent proposed, blockers whose owner is a person, tickets in review, pull requests with failing checks on open tickets, open tickets whose pull request merged, tickets made ready because their blockers in other workspaces closed, stopped autopilot runs, live runs whose `staple run drive` process on this machine stopped without detaching, claims silent past `queue.silentClaimMinutes`, revoked agreements, [file overlaps](#file-overlaps), [tickets behind a source](#verify-consumers) grouped by revision, and sync conflicts. Each row names its workspace, how long it has waited and one action. A person's stage, gates and person-owned blockers come first; within a kind the longest waiting comes first. A ready ticket is never listed only because it is in the pickup queue. A blocker's owner counts as a person unless the workspace has only seen that name act as an agent (holding a claim, an attempt or a run, or writing agent comments); members, your `humanName` and gate owners always count. `--hub` covers every workspace; `--json` prints the rows. The `attention` MCP tool returns these same events. The [web Inbox](web-ui.md#inbox-what-waits-on-you) groups them by what needs your attention. |
| `staple attention dismiss <ref\|run-id>` | Dismiss a notice about cleared dependencies, a stopped run, a follow-up or an advisory overlap. A hold or deferred handoff requires an explicit decision. |
| `staple catchup [<ref>] [--all] [--behind N]` | Read-only, zero-network catch-up briefing for one ticket, an epic/parent with its open descendants, or the whole workspace. Reports linked pull-request state (merged, closed without merging, failing checks), local git drift and overlapping files against the default branch, silent claims, worklog standing, unresolved blockers, open `blocks` dependents, signals, and triage posture (`likely_done`, `review_drop`, `needs_reconcile`, `resume`, `fresh`). `--all` includes tickets with no signals in workspace mode; `--behind N` sets the branch-drift threshold (default 5); `--json` matches MCP `catch_up`. |
| `staple start <ref>` | Claim a ticket and move it to `in_progress`. `checkout` is the same command. A milestone, a plan's horizon included, is refused: it holds work and is never claimed itself. |
| `staple done <ref> [-m text] [--behind-reason <why>]` | Finish it. Explain why if [still behind a source](#verify-consumers). `cancel` drops it. |
| `staple release <ref>` | Give the claim back; the ticket returns to `todo`. |
| `staple status <ref> <status>` | Move a ticket to any status the rules allow. |
| `staple criteria <ref>` | Edit a ticket's acceptance criteria instead of recreating it. `--set "a;b"` replaces them, `--clear` empties them, `--rm 2,3` removes by position and `--add "c"` appends (repeatable). With no flag it lists them, numbered. A criterion's met or unmet mark follows its words; the output names any mark the change cleared. |
| `staple criteria <ref> --mark N met` | Judge criterion `N`: `met`, `unmet` or `unknown`, with `--evidence` (repeatable) and a note (`-m`). See [Mark each criterion](working-a-ticket.md#mark-each-criterion). |
| `staple move <ref> --parent R` | Move a ticket, with everything under it, under another parent; `--none` makes it top-level. A loop, the depth cap, an idea and the tree of a pending gate are refused. Both parents re-derive their status, and a child made to block its parent until done now blocks the new one. |
| `staple void <ref> [--reason R --person]` | Take a ticket, epic or idea that should never have existed, with everything under it, out of what agents read ([Void a mistake](#void-a-mistake)). Without `--person` it prints what it would take and what refuses it, writes nothing and exits 2. Part of the [Labs experiment](configuration.md#labs-experiments) `retraction`. |
| `staple void restore <ref> --person` | Bring a voided record back as it was, with everything voided with it, and say what could not come back. |
| `staple branch <ref> [<name>] [--base <sha>]` | The branch a ticket is worked on, its base commit and every pull request linked to it, each with its state (draft, open, merged or closed) and checks. With `<name>` it records the branch; record it at checkout. A changed branch drops the old base unless `--base` comes with it; `--clear` forgets the field. While the field is empty, an existing `Branch pointer: ... branch <name>, base <sha>` comment answers. `--discover` looks for the pull requests whose head is the branch in the GitHub repositories mapped to the workspace, through the local `gh`, and links them; the web UI's poll does the same every two minutes. A merged pull request never finishes the ticket: the output suggests `staple done` instead. See [Provider integrations](integrations.md#pull-requests-for-a-tickets-branch). |
| `staple checkpoint <ref> [--done T] [--next T] [--files T] [--branch NAME]` | The handoff in one call. It replaces the ticket's worklog with one new revision whose whole body is `## Done`, `## Next` and `## Files touched`, in that order, and with `--branch` records the branch as `staple branch <ref> <name>` does, in the same write. A second checkpoint replaces the first; the earlier one stays in `staple doc <ref> worklog --revisions`. An omitted section is written as its heading with nothing under it, so a thin handoff shows; write "none" for a section with nothing to report. One section may be `-` to read it from stdin. A blank `--branch` is refused (exit 2). |
| `staple flow review <ref> --verdict pass\|changes --reviewer <id> --findings N [-m text]` | Record a review of the ticket's work. Anyone may, not only its holder. It prints the review's id, which the answers to its findings name. See [Reviews, checks and findings](#reviews-checks-and-findings). |
| `staple flow evidence <ref> --command <text> --exit N --summary <text>` | Record a check that was run and what it returned. |
| `staple flow finding <ref> --review <id> --n K --disposition <answer> [--ticket <ref>] [-m text]` | Record how finding `K` of that review was answered: `fix-here`, `blocker`, `follow-up`, `independent` or `note-only`. The middle three may name the ticket it was filed as. |
| `staple comment <ref> <text>` | Add a comment. |
| `staple comment retract <comment-id> --reason <text> [--person]` | [Retract a mistaken comment](#retract-a-mistaken-comment) (experiment). |
| `staple comment restore <comment-id> --person` | Bring a retracted comment back (experiment). |
| `staple retract --actor A --since T [--until T]` | Take back everything one actor wrote in a time window. Without `--confirm` it is a preview. See [Retract an actor's work](#retract-an-actors-work) (experiment). |
| `staple doc <ref> <key> --put <file>` | Store a document on a ticket (a plan, a worklog). Without `--put` it prints the latest; `--revisions` lists the history. `--instructions` makes it an [instruction document](runs.md#instructions-for-everything-in-scope), handed to every ticket beneath `<ref>`; `--no-instructions` turns that off. |
| `staple doc <ref> <key> --revert N --reason R` | Go back to revision N, or `--retract` the whole document, or `--restore` a retracted one. See [Take a document back](#take-a-document-back). |
| `staple instructions <ref> [--run <id>]` | The instructions that apply to a ticket, nearest first: its own, its parents', its milestone's, then the run's. |
| `staple file attach <ref> <path>` | Attach a file. The type is sniffed from the bytes. `--caption` and `--filename` are optional. |
| `staple file ls <ref>` | List a ticket's files. Metadata only: type, size, and hash. |
| `staple file get <id> --out <path>` | Write one file's bytes to a path. |
| `staple file rm <id>` | Remove a file. |
| `staple file adopt <ref> [<doc-key>]` | Turn a document that holds base64 evidence (a `Media type:` and `SHA-256:` header over base64) into a real file. Without a key it adopts every such document on the ticket. A document whose bytes do not match its SHA-256 or media type is flagged and not converted. The old revision keeps the bytes. The current document becomes a short note naming the file, unless the file is over 256 KB: its bytes stay on this machine, so the document keeps them for other machines. A second run creates nothing. `--revision N` adopts an older revision. |
| `staple events [--since N]` | The workspace's event log. `--follow` streams new events; `--exec CMD` runs a command for each. |
| `staple wait <ref> [--timeout S]` | Wait until a ticket is ready or finished. |

```bash
staple new "Reset email" --parent APP-1 --blocked-by APP-2 --estimate 90m
staple start APP-2
staple branch APP-2 feat/reset-email --base 3f2a1bc
staple doc APP-2 plan --put plan.md
staple done APP-2 -m "merged"
```

Taking over from an agent that died:

```bash
staple start APP-3 --steal-if-stale 30m        # take over a silent claim
staple release APP-3 --if-stale 2h             # or just free it
```

### Reviews, checks and findings

```bash
staple flow evidence APP-12 --command "npm test" --exit 0 --summary "214 passed"
staple flow review APP-12 --verdict changes --reviewer security --findings 1 -m "The export drops rows"
staple flow finding APP-12 --review 5b1f0c9e --n 1 --disposition fix-here -m "Fixed in 3f2a1bc"
```

A finding names its review by id, or by the first 8 characters or more. `--n` counts that review's
findings from 1. `--ticket` names the ticket made for the finding, never the ticket it was found in.
A record is never changed: to answer a finding differently, record it again. Each text holds up to
4,000 characters; attach longer output as a file.

`staple show <ref>` lists the newest 20 records, under `flowRecords` with `--json`. When there are
older ones, `flowRecords.page` holds the total and how many come before; pass that number to
`--records-before` for the previous page. A ticket without any shows nothing. Records sync like
comments do.

Each record is stamped with who wrote it, as far as its environment says:

- `session`: the agent session, from the variable Claude Code, Codex, Gemini CLI or Antigravity sets
  for the commands it runs, with its `provider` and `model` where they are known. For Codex it is the
  session a thread shares with its sub-agents.
- `process`: the agent program the command or MCP server runs under. It stays the same when the
  session id changes, as it does after `/clear` in Claude Code. It is not read on Windows, where
  no review counts as independent for want of it.

Both are hashed, and both are null where nothing is found. A sub-agent shares its parent's session
and program, so its review carries the same stamp as the work and is no independent review.

Two writers are the same when either part matches, and apart only when both parts are known and
differ. Codex is the exception, because one Codex program can serve several threads and gives each
root thread a session its sub-agents share (`sharedSession`). Between two such sessions the session
alone decides, so two root threads in one program are apart.

The stamp is what the agent's own environment reports. It catches an agent taking its own review for
someone else's by accident. It is not proof of who wrote a record: anyone who can set a variable can
change it.

Codex starts MCP servers without its session variables, so a record made through its MCP server has
no `session`, and a review recorded that way cannot count as independent. Record it from Codex's
shell with `staple flow review`, which has them. `env_vars = ["CODEX_SESSION_ID"]` under
`[mcp_servers.staple]` in Codex's configuration forwards the variable only where Codex itself was
started with it.

A `review: ...` comment still counts as a review for [autopilot runs](runs.md), and so does a
recorded one. A [retracted](#retract-a-mistaken-comment) comment does not. Records on a
[voided](#void-a-mistake) ticket leave the event feed with it, no more can be added, and a finding
filed as a ticket that was voided since no longer names it.

### Retract a mistaken comment

Part of the [Retract mistaken output](configuration.md#labs-experiments) experiment. While it is
off, both commands refuse with `feature_off` (exit 22); what was already retracted stays hidden.

`staple comment retract <comment-id> --reason "why"` takes a wrong comment out of what agents
read: `show`, search, the event feed, the autopilot's review check, the branch a comment names,
analytics. The history keeps it. `staple show <ref>` prints each comment's id while the experiment is on, and
`--json` always has it.

- An agent retracts its own comment, on a ticket it holds. Anything else is refused (exit 2)
  without `--person`, which records the retraction under your `humanName`. Nobody holds an
  idea, so a comment on one is always a person's to retract.
- A comment that records a gate approval or a send-back is refused, for a person too: hiding
  the words would leave the decision standing. Decide the gate again instead.
- On a ticket that has been through a gate, a comment posted without a retry key may record a
  decision from before Staple marked them. An agent is refused, and `--person` prints a warning
  that the decision stands, then retracts it.
- `staple show <ref> --retracted` lists what was retracted: who, when and why.
- `staple comment restore <comment-id> --person` brings a comment back as it was. Only a person
  can.

A retracted comment still counts as activity: the ticket's measured work, its running clock and
the last sign of life from whoever holds it do not change. It syncs like any other edit, so it is hidden, and can
be restored, on every device.

### Take a document back

A wrong document can be put back to an earlier revision or taken out altogether. Both are part of
the Labs experiment `retraction`, off until a person runs `staple labs on retraction --person`;
until then these commands answer `feature_off` (exit 22).

```bash
staple doc APP-12 plan --revert 2 --reason "Revision 3 describes the wrong service"
staple doc APP-12 notes --retract --reason "Written on the wrong ticket"
staple show APP-12 --retracted
staple doc APP-12 notes --restore --person
```

Each writes one new revision and changes no old one, so `--revisions` still shows everything, a
retraction marked `[retracted]`.

- `--revert N` writes revision N's text forward, and whether it was an
  [instruction document](runs.md#instructions-for-everything-in-scope).
- `--retract` makes the document read as absent everywhere: `staple show`, search, the plan, a
  milestone's evidence and the instructions of every ticket beneath. A new `--put` on the key
  starts a new document in its place, with no title until it is given one.
- `--restore` brings a retracted document back as it last read, title included. It is always the
  person's. It is refused (exit 2), saying why, when the text no longer fits the record: a ticket's
  `questions` in prose, once the ticket is an idea and its questions are a checklist. The document
  stays retracted and its text stays in the history.

In a synced workspace all three may ask you to run `staple cloud sync` first, and write nothing
(exit 2). They do when the revision they go back to was written on this computer and has not come
back from a sync, because its number may still change; and when this computer already wrote the same
text under the same name since the last sync, as when you retract a document, restore it and retract
it again.

`--revert` and `--retract` need `--reason`; `--restore` takes one if you give it. `--base N` refuses
the write (exit 7) when somebody wrote a newer revision than the one you read. `--person` records
the write under your `humanName` (`staple config set humanName "Mira Lane"`).

Without `--person` the write is an agent's, and an agent takes back only its own work: on a ticket
it holds, a document whose current revision it wrote. It cannot revert past a revision somebody else
wrote, or retract a document somebody else wrote part of. An idea is never held, so its documents
are the person's to take back. The documents a plan writes itself (`breakdown`, `shape-proposal`,
`classify`, `import-source`, `delivered-note`) are refused for everybody. These refusals are exit 2.

Turning the experiment off keeps what is retracted out of sight. `staple show --retracted` works
either way.

### Retract an actor's work

An agent misread its brief and left a trail: tickets, comments, rewritten documents, a scaffold.
`staple retract` takes back everything one actor wrote in a time window, in one write. It is part of
the same Labs experiment (`staple labs on retraction --person`) and it is yours to do.

```bash
staple retract --actor codex-2 --since 2h                # what it would take; nothing written, exit 2
staple retract --actor codex-2 --since 2026-12-20T10:00:00Z --until 2026-12-20T12:00:00Z
staple retract --actor codex-2 --since 2026-12-20T10:00:00.000Z --confirm 3f9a1c07d2e84b65 \
  --reason "it misread the brief" --person               # take all of it back
```

`--actor` is the name on the work, exactly. `--since` and `--until` take an ISO-8601 instant with a
zone, or a duration back from now (`90m`, `2h`, `3d`); both ends are in the window, and without
`--until` it is still open. The preview ends with the command that confirms it, its window written as
instants.

- **What is taken back, each by its own inverse.** A record they created is
  [voided](#void-a-mistake), with everything under it. A scaffold they confirmed is
  [undone](plan.md#undo-a-scaffold). A comment they wrote is [retracted](#retract-a-mistaken-comment).
  A document whose current revision is theirs goes [back](#take-a-document-back) to the newest
  revision that is not from the window, or is retracted when there is none: what somebody else wrote,
  and what they wrote themselves before the window, stays.
- **What goes along.** Nothing is taken back twice. What is under a voided record, and their comments
  and documents on it, go out of sight with it and come back with it. Their comments and documents on
  the tasks of an undone scaffold go with those tasks and do not come back: scaffolding again makes the
  tasks and their context afresh.
- **What others lose sight of.** Whatever else is on those records is hidden too: what somebody else
  filed under them, and the comments, documents and files that are not the actor's from the window. The
  preview lists all of it under *Also hidden with it*, so read that before you confirm.
- **What stays, and is named.** A document somebody wrote on since, a comment that records a gate
  decision, a document the plan writes itself, a milestone, a horizon.
- **What nothing reverses.** Status moves, claims, dependencies, edits and files on work that stands
  are listed so you can put them right by hand. The list is read from this device's event log: edits
  made on another device that a sync does not repeat here, and anything from before this device
  joined, are not in it, and the output says so.
- **All or none.** One thing in the way (a ticket that is claimed, started, done, gated, on a branch or
  linked to an external issue or pull request, or one filed under a scaffold's task, by anybody: it
  would go with a task that never comes back) refuses the whole write and is named. Move such a ticket
  out, or leave its scaffold standing. A ticket once
  started can never be voided, so `--except APP-5,APP-6` leaves records standing, with what is above
  them; what else the actor wrote on them is still taken back. Cancel those yourself. A scaffold that
  made one of them stays whole, wherever the task was moved, with the plan and context it wrote. What
  leaving a record standing would not clear says what it needs instead: a document that must sync
  first, one on an idea you dropped, or a ticket two devices disagree on.
- **What you saw is what goes.** `--confirm` takes the preview's fingerprint. If anything in it changed
  since, nothing is written and the answer is `revision_conflict` (exit 7): preview again. That
  includes anything anybody did to a record that goes: an edit, a comment, a document, a file.
- **Undoing it.** There is no batch to restore. Each thing comes back with its own command, which the
  output prints: `staple void restore`, `staple comment restore`, `staple doc --restore` or
  `--revert`. A scaffold is made again instead, and a ticket the actor filed on its epic is restored
  after that, because the idea holds no tickets until then: the printed command has both steps.

`--json` prints the same preview or result. Cross-workspace links live in this computer's hub and are
removed after the write; one that could not be is a warning.

### Void a mistake

Cancelling a ticket says you decided against the work, and that stays useful to the next
reader. Voiding says the ticket was a mistake: scaffolded twice, filed in the wrong place,
an idea nobody had. Turn the experiment on first
(`staple labs on retraction --person`), then look before you confirm:

```bash
staple void APP-12                                       # what it would take; nothing written, exit 2
staple void APP-12 --reason "scaffolded twice" --person  # void it and everything under it
staple void restore APP-12 --person                      # bring all of it back
```

- **What it does.** The ticket and everything under it move to your workspace's cancelled
  status; an idea keeps its status, which never moves. All of it says who voided it, when
  and why. Dependencies, queue entries, milestone memberships, the evidence that cites it,
  plan links, idea blockers, horizons and cross-workspace links are taken out, and kept for
  a restore.
- **What refuses it.** Anything in it that is claimed, leased, started, done, behind a
  review gate, on a branch, linked to an external issue or pull request, part of a typed
  dependency, depended on by another workspace, held by a live run or with an open attempt.
  Every reason is named. Cancel work somebody started. Horizons and milestones are never voided.
- **After it.** Lists, searches, the queue, other tickets' context, inherited instructions,
  milestones, the plan, runs, forecasts, analytics and the event feed leave it out, on every
  surface, and `--all` does not bring it back. Nothing can be written to it, by anyone, until it is restored. Whoever still
  holds it can only release it. `staple show` still reads it by its number and leads with the
  void. Its parent no longer counts it.
- **Finding it again.** `staple ls --voided` lists what was voided, with who, when and why.
  `tree`, `board`, `inbox` and `idea ls` take `--voided` too, `list_tasks` and `list_ideas` take
  `voided` over MCP, and Tasks and Plan in the web UI have **Show voided**. It works whether or not the experiment is on.
- **Restoring.** Restore the record that was voided, not one under it. Each ticket returns to
  the status it had, and everything taken out goes back where both ends still exist. What
  cannot come back is listed. A task whose idea's [scaffold was undone](plan.md#undo-a-scaffold)
  since is refused: scaffold the idea again.
- **Who.** You, with `--person`, recorded under your `humanName`. An agent runs the preview
  and tells you.

`--expect <fingerprint>` (from the preview's `--json`) refuses with `revision_conflict` if
anything it would take changed since. Turning the experiment off hides the command and the
buttons; what is voided stays voided, hidden and protected. If another device claimed a ticket
while yours voided it, both stand until you decide: the ticket stays in sight,
`staple doctor` names it, and no agent is handed it. Once you decide for the void, release
the claim (`staple release APP-12`) and it leaves every list.

## Workspace Pages

A person enables [Pages](pages.md) with `staple labs on pages --person`.
Select a workspace with `--ws`. A revision can be a number or a revision UUID.

| Command | What it does |
|---|---|
| `staple page ls [--project P] [--tag T]` | List active pages. Use `--archived`, `--retracted` or `--all` for other states. |
| `staple page search <query> [--project P] [--tag T] [--limit N]` | Search active pages. Add `--include-ticket-docs` for separate document matches. |
| `staple page <name>` | Read the latest revision. Use `--revision R` for one revision or `--revisions` for history. |
| `staple page <name> --put <file> [--base R] [--summary S]` | Create from Markdown (`-` reads stdin). Supply the current `--base` for an update. |
| `staple page <name> --details [--title T] [--project P] [--tag T]...` | Change metadata without revising the text. Use `--project none` to unfile. Title, project and tags also work on creation and promotion. |
| `staple page link <name> <ref> [--pin [R]]` | New links are live. Pin the latest revision with `--pin` or a specific one with `--pin R`. Repeating a link preserves its pin. |
| `staple page unlink <name> <ref>` | Remove the link. Link again without a pin to follow the latest. |
| `staple page promote <ref> <key> --name <name>` | Copy a ticket or idea document into a new page and link it live. |

These commands require a person with a configured `humanName`. Use `--base R`
on revert, retract or restore to guard against an intervening edit.

```text
staple page <name> --revert R --reason <text> --person
staple page <name> --archive --person
staple page <name> --unarchive --person
staple page <name> --retract --reason <text> --person
staple page <name> --restore [--reason <text>] --person
```

## Planning

### Epics and dependencies

Guides: [Plans become tickets](plans-to-tickets.md),
[Epics and dependencies](epics-and-dependencies.md).

| Command | What it does |
|---|---|
| `staple new <title> --kind epic` | File an epic; give tickets `--parent` to put them under it. |
| `staple blocked-by <ref> R1,R2` | Replace a ticket's blockers. Only `--none` clears them; a missing or empty list is refused (exit 2). |
| `staple block <ref> --hold --owner O --action TEXT` | Stop pickup of an open, unclaimed individual ticket. Its status, existing dependencies and approvals stay intact. The queue and inbox skip it. Even direct checkout and order overrides respect the hold. MCP `update_task` accepts `pickup_hold` with `owner` and `action`. |
| `staple block <ref> --resolve -m TEXT` | Remove the pickup hold and record the decision in the ticket history. Other blocks and gates still apply. For MCP, send `pickup_hold: null` with a nonblank `comment`. |
| `staple block <ref> --owner O --action TEXT` | Mark a ticket blocked on a person, saying who and what. Both flags are required and non-blank; a missing or blank one is refused (exit 2) and nothing is written. There is no partial update: re-run `block` with both to change the descriptor. |
| `staple link <blocker> <blocked>` | Make a ticket wait on a ticket in another repository. |

### Choose a relation

Run `staple link --questions` for the four choices, or add `--json` for
their names and effects. In the unified workflow, open a ticket’s
**Connections** tab and choose **Relate**. The question is about that
ticket. The CLI and MCP take the producer first.

| What the work needs | Example |
|---|---|
| Wait for the other ticket to finish | `staple link API-4 APP-7 --type blocks` |
| Wait for agreement on the other ticket’s interface | `staple link API-4 APP-7 --type contract` |
| Verify a ticket at a milestone checkpoint | `staple link APP-7 REL-2 --type verified-with --checkpoint 1` |
| Flag a change that might need another look | `staple link API-4 APP-7 --type may-affect` |

Use `--check` to preview, `--replace <old-type>` to change a ticket pair,
or `--remove` to unlink. Only `verified-with` accepts a checkpoint. Give
its one-based position or stable ID. Verification leaves pickup unchanged.
To unlink after a checkpoint changes, use the saved `criterionId`. If the
ticket’s workspace is offline, use the saved `issueId` as the producer.
Both values are in `checkpointLinks` in `staple milestone show --json` and
MCP `get_milestone`.

MCP `link_tasks` accepts the same `producer`, `consumer`, `type`, and optional
`checkpoint` or `replace`. Set `ws` to the consumer’s workspace. For
verification, the ticket is the producer and the milestone is the consumer.
The default action is `set`. Use `action: "check"` or `action: "remove"`
to preview or unlink.

### Start dependencies

With **Cross-workspace coordination** enabled, use
`staple link API-4 APP-7 --type blocks --ws app` to save a blocker in the
consumer workspace. It follows the producer through renumbering. The consumer
waits until the producer workspace marks the ticket done or cancelled. A
missing workspace holds pickup. Existing hub links still apply. Use
`--type may-affect` for an advisory link that leaves pickup unchanged.

`staple show --json`, MCP `get_task` and the ticket detail API include
`coordination` when the experiment is on or a typed start dependency exists.
It reports execution and dependencies. `waitingOn` lists unresolved hard
blockers and `contracts` lists agreement holds separately. `staple wait`
rechecks foreign producers even when the consumer workspace is idle.

On `queue next` and `checkout`, read `coordination.guidanceLines` (under
`next` for the queue). `speculative` names agreed, unfinished producers.
If agreement is revoked or a producer is cancelled during work, `staple show`
reports `coordination.agreementRevoked` and the claim stays in place.

### Producer contracts

With **Cross-workspace coordination** enabled in Labs, a contract lets a
consumer start as soon as the producer records agreement. The producer can
still be in progress. Use the producer workspace for source changes and
the consumer workspace for the link.

```sh
staple link API-4 APP-7 --type contract --ws app
staple source set API-4 --ws api --name "Equipment API" --kind paths --repo github.com/example/equipment --path 'schemas/**'
staple contract agree API-4 --ws api
staple source show API-4 --ws api
staple contract revoke API-4 --ws api -m "The schema needs a compatibility review"
```

Repeat `--path` for multiple paths. For releases, use `--kind tags --repo <remote>
--pattern 'v*'` with an optional `--next-release v2`. The `outcome` and `manual`
kinds require only a name. You can also give the source options to
`contract agree` to declare and agree in one step. Updating with `source set`
preserves agreement status. Use `--branch` to select a Git branch for paths
or tags and `--prereleases` to include prerelease tags. For a manual source,
record each revision with `staple source bump <ref> -m "<what changed>"`.

`source show` lists consumers visible on this computer and the
[revision it can read](milestones.md#track-source-revisions). Revoking the agreement
or cancelling the producer holds new pickups again. Current claimants keep
their work and see an Inbox notice. Moving a consumer to review releases its
claim. It can finish review, but starting again requires agreement. Completing
the producer does not imply agreement. An unavailable producer or disputed
source also holds pickup. Switching off the experiment leaves stored sources
and hold reasons visible and disables edits. Existing contracts still apply.

### Watch and compare source paths

`relate` takes the consumer first. In the consumer workspace, narrow a
`contract` or `may-affect` link to paths inside the producer's tracked
paths. Repeat `--watches` or separate paths with commas. Use `relate scope`
to edit an existing link, or clear it to watch the whole source.

```bash
staple relate APP-7 API-4 --type contract --watches 'schemas/equipment/**'
staple relate scope APP-7 API-4 --watches 'schemas/equipment/**,schemas/units/**'
staple source change API-4 --for APP-7 --json
staple source change API-4 --from r1 --to r3 --for APP-7 --all
staple relate scope APP-7 API-4 --clear-watches
```

For path and tag sources, omit the revision range to see the
[coalesced review](milestones.md#review-watched-paths). Repeat `--for` to
compare consumers on the same revision. `--all` includes files outside
their watched paths. The web app reads
`GET /api/sources/change?source=API-4&for=APP-7&from=r1&to=r3&all=1`.
Use `staple source reconcile` to refresh [queued reviews](queue.md#source-review-tasks).

### Verify consumers

With coordination enabled, review a `contract` or `may-affect` source with
`staple source show` in the producer workspace. Use `staple verify` in the
consumer workspace. These examples show alternative answers.

```bash
staple verify APP-4 --source SDK-3 --expected v1.21 --evidence APP-8
staple verify APP-4 APP-7 --source SDK-3 --expected v1.21 \
  --evidence https://ci.example.org/runs/42 --evidence "Both clients passed" --json
staple verify APP-7 --source SDK-3 --expected v1.21 --follow-up --title "Adopt the new reset link"
staple verify APP-7 --source SDK-3 --expected v1.21 --not-affected -m "Uses only sign-in"
```

- Verification requires at least one `--evidence`. Repeat it for an HTTPS
  run URL, a ticket, an existing file reference (`attachment:<uuid>` in
  the consumer workspace) or a note. An optional `--note` adds context.
  **Not affected** requires a reason instead.
- Pass the commit, tag, label or revision number you reviewed as `--expected`.
  A mismatch returns `revision_conflict` before any answer is recorded.
  Read the new revision and check it again.
- Multiple refs share one source read and the same answer. Each ticket
  commits separately. Check every entry in `results` for `recorded`,
  `created` (follow-up), `replayed`, `already_decided` or `refused`. Repeating the same decision
  at the same revision returns the existing verdict. If someone else
  recorded a different answer there, review their decision. A refusal
  leaves other successes intact.

To finish while **Behind**, use
`staple done APP-4 --behind-reason "This release still ships SDK v1.20"`
or `staple update APP-4 --status done --behind-reason "..."`. Both accept
the `-m` comment as the reason if the flag is absent. A reason explains
the closure without clearing the warning. [Source changes](milestones.md#verify-a-source-change)
never reopen done tickets automatically.

Only a person may withdraw a verdict. Use the ID of the original answer
to preserve the decision history. The retraction registry lists
`source_verdict` as person-only in `GET /api/retractable`. The web action
uses `POST /api/retract`. The CLI refuses withdrawal when `STAPLE_AGENT`
or `--agent` identifies an agent, even with `--person`.

```bash
staple verdict withdraw APP-7 --source SDK-3 --verdict <id> --person --reason "Wrong build"
```

Run `staple gate check APP-7 --json` to [check coordination flow gates](milestones.md#coordination-flow-gates)
before handing off.

### Approval gates

Guide: [Approval gates](approval-gates.md).

| Command | What it does |
|---|---|
| `staple gate <ref> --owner O [-m text]` | Hold an epic for a person's review. Its open tickets wait until they approve. |
| `staple gate <ref> --recall R1,R2` | Return selected unstarted tickets to this gate. See surviving approvals with `staple show <ref>`. |
| `staple approve <ref>` | Release the whole epic. `--children R1,R2` releases only those. For a ticket that waits on a person at a [stage of its flow](#leave-a-stage), `--person` approves it there. |
| `staple request-changes <ref> -m text` | Send it back with a note. Existing selective approvals survive resubmission. At a person's stage, `--person` sends the ticket back to the stage its flow says. |

### The pickup queue

Guide: [The pickup queue](queue.md).

| Command | What it does |
|---|---|
| `staple queue` | The plan as you ordered it. `--effective` shows the order agents receive. |
| `staple queue next` | The one ticket to take next, and what it skipped and why. `--scope <ref>` stays inside one epic or milestone. |
| `staple queue add <ref>` | Queue a ticket, an epic or a milestone. `--before R`, `--after R`, `--at N` place it. With `queue.requireEstimate` on, work with no estimate is refused, naming each unestimated ticket (an epic or milestone is judged by its open tickets); a person queues it anyway with `--override -m "<why>"`, recorded as a `queue_estimate_overridden` event with the reason as the entry's note. |
| `staple queue mv <ref> --at N` | Move an entry. `queue reorder r1,r2,…` sets the whole order. |
| `staple queue rm <ref>` | Take an entry out. `queue prune` drops the finished ones. |
| `staple start <ref> --override -m <why>` | With a person's authorisation, take a ticket out of turn or step over an overlap hold. Staple records the reason. |

`--base N` on a queue change refuses it if someone changed the queue since you
last listed it.

### File overlaps

Use repository-relative paths, directories ending in `/` or globs. Repeat
`--paths` or separate entries with commas. Quote globs to keep the shell
from expanding them. Scaffold carries `paths` from a plan row to its ticket.

```bash
staple new "Check the reset link" --paths 'src/reset/**' --paths test/reset.test.ts
staple update APP-4 --paths src/reset.ts,test/reset.test.ts
staple overlaps --json
```

`staple overlaps` lists live pairs, shared files, unchecked branches and
decisions. `queue.overlapPolicy` defaults to `warn`. With `hold`, a predicted
overlap skips the ticket at pickup and [refuses checkout](errors.md#exit-codes)
with exit 10 (`detail.code` is `overlap_hold`). A checkpoint, `branch` update
or `attempt heartbeat` can return `overlapWarnings` and `releaseRequested`
without interrupting work.

Only a person decides. Give the full set of shared files from the
[overlap](queue.md#file-overlaps) and choose one of these commands.

```bash
staple overlap defer APP-4 --with APP-3 --files src/reset.ts --person
staple overlap proceed APP-4 --with APP-3 --files src/reset.ts --person
```

`defer` asks APP-4's agent to checkpoint and release at the next handoff.
`proceed` clears the warning for this pair and set of files.

### Milestones

Guide: [Milestones and goals](milestones.md). Run
`staple kinds add milestone --label Milestone` once per workspace first.

| Command | What it does |
|---|---|
| `staple milestone new <title>` | Create one. `--target 2026-10-31`, `--start D`, `--criteria "a;b"`, `--from-epic R`; `--preview` writes nothing. |
| `staple milestone ls` | Milestones in progress. `--all` includes finished ones. |
| `staple milestone show <ref>` | Progress, members, the goal criteria and the pace against the date. |
| `staple milestone add <milestone> <ref>` | Add an epic or ticket. `rm` removes it; `mv <ref> --to M` moves it to another milestone. |
| `staple milestone reorder <milestone> r1,r2,…` | Set the members' order. |
| `staple milestone set <ref>` | Change the dates (`none` clears one), the description or the criteria. |
| `staple milestone criterion <ref> <n> --met --evidence E` | Judge goal criterion `n`: `--met`, `--unmet` or `--unknown`. Evidence is a ticket, `REF:doc` or text. |

```bash
staple milestone new "Launch" --target 2026-10-31 --from-epic APP-1 --criteria "Users can reset;Emails send"
staple milestone criterion APP-7 1 --met --evidence APP-4
```

### The plan

Guide: [Planning](plan.md). Every workspace has it; these commands refuse only where issues use
the reserved `idea` kind for other work. Ideas and horizons sit above the tracker: they are never queued,
checked out or listed by `ls`. Maturity, horizons, dates and the baseline are the person's and
need `--person`, which records the change under `humanName`. Writing a raw idea's plan sections,
task rows, questions, decisions or research moves it to exploring, whoever writes them; capture,
import and title or brief edits do not.

| Command | What it does |
|---|---|
| `staple plan show` / `staple horizon ls` | Horizons in order, with their late and not-started counts and their run setting. |
| `staple idea ls` | Ideas with their idea number, stage, horizon and progress. `--maturity M`, `--horizon H` filter; `--voided` lists the [voided](#void-a-mistake) ones instead. An idea has no ticket number until it is promoted; it has an idea number, `I-<PREFIX>-<n>`, from capture on, kept once promoted. Every `<ref>` takes it (`I-STA-12`, any case, or `I-12` in its own workspace), the ticket number once promoted, or the id. |
| `staple idea new <title>` | Capture a raw idea: a brainstorm, or a new capability nobody planned. A defect is a ticket, and what the ticket you hold needs is fixed in it ([Idea or ticket](plan.md#idea-or-ticket)). `--brief T`, `--parent REF`, `--sparked-by TICKET` (the ticket whose work turned it up: `idea show` prints it, and `staple show` of the ticket lists the idea under `sparked:`). |
| `staple idea show <ref>` | Stage, planned and actual windows, baseline, brief, questions, decisions and links; the ticket that sparked it, and once it is an epic the ideas it sparked. |
| `staple idea set <ref>` | `--title`, `--brief`; with `--person` also `--maturity`, `--horizon H\|none`, `--parent REF\|none`, `--start D\|none`, `--target D\|none`, `--before REF\|end`, and `--delivered D [--note T]` (delivered outside the tracker on day D: it reads shipped with no ticket) or `--undelivered`. `--maturity shaped --person` accepts a proposal; `--dismiss-proposal --person` sets it aside. With the [unified workflow](unified-workflow.md) on, `<ref>` may be an epic with no idea behind it: `--horizon H\|none --person` schedules it on a horizon or takes it off, and nothing else is set on it here; agents are refused. |
| `staple idea propose <ref> [--note T]` | Propose a raw or exploring idea shaped, for the person to accept; anyone's, held to the shaped gate. `idea show` prints `proposed shaped by …` and the Plan view lists it under Needs you. It never shapes the idea. |
| `staple idea promote <ref>` | The idea becomes an epic on the same record and takes its ticket number; its idea number stays with it and still resolves. An agent may promote only a shaped idea. |
| `staple idea scaffold <ref> [--confirm FP]` | Without `--confirm`, the preview: the epic and every task it would make from the breakdown (estimate, blockers, acceptance, a context page each), what holds it back, and its fingerprint. `--confirm FP` makes exactly that preview, and is refused when the plan changed since. A retry makes only what is missing. Each task keeps the idea and row it came from: `staple show` prints `from I-STA-n · row K`, `--json` carries it as `scaffoldedFrom`, and its context page names both. A sub-idea is scaffolded (or promoted) only once every idea above it is shaped and what it is blocked by has shipped; until then `idea ls` and `idea show` read `waiting on parent` (or `waiting on blockers`) and the preview says what holds it back. When a parent goes back to exploring or is dropped after that, `staple show` of each open ticket beneath it prints a `flagged:` line (`scaffoldedFrom.parentUnsettled` in `--json`); nothing is cancelled. |
| `staple idea unscaffold <ref> [--reason R --person]` | [Undo a scaffold](plan.md#undo-a-scaffold) made by mistake: void every task it made, here and under the sub-ideas scaffolded with it, take back the plan document and criteria it wrote unless somebody changed them or nothing records that it wrote them, and make the epic the idea it was. Without `--person` it prints what it would take, what stays and what refuses it, writes nothing and exits 2. `--expect FP` (the preview's `fingerprint` in `--json`) refuses with `revision_conflict` if anything changed since. Scaffolding again makes fresh tickets under the epic's old number. Part of the [Labs experiment](configuration.md#labs-experiments) `retraction`. |
| `staple idea plan <ref>` | Write plan sections: `--goal`, `--context`, `--acceptance`…, `--dependency`…, `--out-of-scope`, `--risks`, `--source`…. |
| `staple idea task <ref> add\|set\|rm <key>` | One breakdown row: title, `--estimate`, `--depends`, `--acceptance`, `--owner`, `--notes`. |
| `staple idea import <file>` | Create an idea from a `.md`, `.html` or `.jsx` file, with `--parent`, and with `--person` `--horizon` and `--maturity`. The original is attached under Files. Markdown maps to sections (it prints what it kept in Context instead of its section); HTML gives its title, JSX its file name. With no `--maturity` the idea waits to be classified: its step asks an agent to read the file, fill the plan and propose it shaped, or leave it raw. Any other file type is refused. |
| `staple idea files` | List the plan files under the workspace root: Markdown in the root and everything under `plans/` (in any case), or what the `plan.discoveryPaths` setting names. Repository documents (README, AGENTS, CLAUDE, CHANGELOG and their kind), `_` templates, `assets/` and handoffs are left out, and a folder with `assets/` is one plan. Each reads new, changed since import, imported or ignored (by path and content hash), and done when its status or folder says so. Lists only. |
| `staple idea files import <path>... --person` | Import one or many listed plan files, all or none, each as an idea with its original (a folder: every file in it) under Files; `--maturity` and `--horizon` as for `idea import`. The person's. |
| `staple idea files ignore\|unignore <path> --person` | Stop listing a plan file as new, or list it again. The person's. |
| `staple idea set <ref> --classified` | The import was read and stays raw on purpose: settles its classify step (anyone's; refused when none stands). Filling its plan or proposing it shaped settles it too. |
| `staple idea defer <ref> <n>` | Leave question `n` open on purpose; it no longer holds shaping back. |
| `staple idea convert <ref>` | A ticket that should have been an idea becomes a raw idea on the same record: its comments, documents, files and history stay, it takes the next idea number, and its ticket number still names it. Its children become its sub-ideas; a parent that is tracker work is left. Refused, naming every reason, when it or anything under it is checked out or leased here, was started, is done or cancelled, waits behind a review gate, has work on a recorded branch, blocks or waits on other work, is queued, is in a milestone, is linked to an idea, or holds a stand-in number sync has not settled. |
| `staple idea adopt <ref> <issue> [--research]` / `unlink` | Link existing work, or remove a link (work or research). `--research` links the issue as research or a POC: it shows in the idea's own research list and does not start the idea or count toward its progress or horizon. A raw idea takes research too, which moves it to exploring. |
| `staple idea block <ref> <idea>` / `unblock` | The idea waits on another plan record, or no longer does. Until that one has shipped (or is dropped) its Scaffold and Promote are refused and its plan step waits; `idea show` lists it under `blocked by`. Refused for itself, an idea above or beneath it, or a loop. Text in `--dependency` keeps naming records it waits on; only these edges hold Scaffold back. |
| `staple idea ask` / `resolve <ref> <n>` / `decide` | Add a question, resolve question `n`, record a decision. |
| `staple idea reset-baseline <ref> --person` | The current planned window becomes the baseline. |
| `staple horizon new <name> --person` | Add a horizon; `--date D` makes it a release line. `set`, `mv --before H\|--end` and `rm` likewise need `--person`. Removing one unschedules what it had not delivered; what shipped keeps its horizon. |
| `staple horizon archive <ref> --person` | Archive a horizon you are done with: it moves to History and out of every move target, and what it carries stays on it. Offered on a planned or shipped horizon with no idea left to ship, no approval waiting and no queue entry. `unarchive` restores it to the Roadmap; `staple horizon ls --archived` lists the archived ones. |
| `staple horizon set <ref> --run work\|goal\|epic\|none --goal TEXT --person` | The horizon's run setting: how far agents take it (until its work is done, until its goal is met, stop for review after each epic) and its goal, one `--goal` per criterion (`--no-goal` clears them). Agents read it with every ticket of the horizon; nothing runs from it. |

### Agent flows

Guide: [Agent flows](flows.md). A flow is the process an agent follows on a ticket. A ticket follows the nearest published
one: its own, its parents' (nearest first), its milestone's, its task type's, the
workspace's, else Staple's own, which describes how Staple works without one. Milestones,
horizons and ideas follow none.

| Command | What it does |
|---|---|
| `staple flow list [--all]` | Every flow: where it applies, its published version, its draft and waiting proposals. `--all` adds removed ones. |
| `staple flow show <flow\|ticket>` | A flow and its `revision`, or the flow a ticket follows, the ones a nearer flow hides, and any setting that names a flow with nothing to follow. For a claimed ticket, also its stage, its round of the cap and its history. A ticket's reference wins over a flow's name. `--stored` prints the text to edit, `--stored --draft` the draft's. |
| `staple flow gates <ticket>` | What a claimed ticket needs to leave the stage it is in. See [The gates of a stage](#the-gates-of-a-stage). |
| `staple flow record <ticket> <outcome> [-m <note>]` | Record what came of the stage a ticket is in, and take it on. `--person` at a stage that waits on one, with `--allow-round` to send a ticket back past its round cap. See [Leave a stage](#leave-a-stage). |
| `staple flow allow-round <ticket> [-m <note>] --person` | One more round for a ticket at its flow's round cap. |
| `staple flow versions <flow>` / `diff <flow> [<from> [<to>]]` | What was published, by whom and why; a line diff of two versions, `current`, `draft` or a proposal. |
| `staple flow moves <flow> [--proposal <id>] [--scope W]` | The active tickets publishing the draft could move to the new version, and the stage each would keep. With no draft, those the published version could take. |
| `staple flow test <flow> [--tickets <ref,ref>] [--since <30d\|date>]` | What the draft would have done with tickets already finished. See [Test a draft](#test-a-draft). |
| `staple flow duplicate <flow> [--name N]` | Copy a flow into a new draft. `staple-default` is protected, and this is how to start from it. The copy applies nowhere until it is published. |
| `staple flow draft <flow> --put <file\|-> --base <revision>` / `discard` | Save the one draft, or drop it. Nobody follows a draft. A stale `--base` is refused with `revision_conflict` (exit 7), and an agent cannot replace a person's draft or another agent's. `--base-version` says which version the text was made from, when that is not the published one. A stage that a version removed does not come back under its old id: a new stage needs a new one, and `restore` brings the old one back. |
| `staple flow propose <flow> --put <file\|-> -m <why>` | Suggest a version. Any number wait beside the draft. `--base-version` names the version it changes, when that is not the published one. |
| `staple flow publish <flow> --base <revision> -m <what changed> --person` | Make the draft, or `--proposal <id>`, the version tickets follow. A version never changes once published. Refused while the flow has problems, or when a newer version came first. `--scope` says where it applies, as `scope` does. `--move <ref[@N][=stage]>`, repeated, takes active tickets along: the version is published and every ticket moved, or nothing is. Without `@N` a ticket is taken as it stands, since this one command is preview and confirm at once. |
| `staple flow move <ref[@N]> --to-version V [--stage S] [--flow F] --person` | Move one active ticket to a newer version. One in review that goes to a stage an agent works is ready to claim again. The version is of the flow that applies to it now, else of the one it is on. `--flow` says which. |
| `staple flow restore <flow> <version>` / `adopt <flow> <proposal> --base <revision> --person` | Put an older version or a proposal in the draft. `--replace` drops the draft there. |
| `staple flow dismiss <flow> <proposal> [-m <why>] --person` | Turn a proposal down. |
| `staple flow scope <flow> <ref\|kind:TYPE\|workspace\|none> --person` | Where a published flow applies. `--replace` takes the place of the flow already there. |
| `staple flow remove <flow> [--base <revision>] [-m <why>] --person` | Nothing follows it any more. Its versions stay, and the proposals waiting on it are dismissed. With `--base`, refused when the flow changed since. |

Its first start puts a ticket on its flow, whether a claim or a status in the active or review
category starts it: it is pinned to the version in effect and begins at that version's first stage. A
ticket that follows Staple's own flow is on none and reads as it always did. So does one that was
ever started before a flow applied, through any release, reopening or new claim, until a person
moves it.

Publishing changes nothing for a ticket on an older version, and neither does a new parent, another
task type, a release, a steal, a block or a reopen: it keeps its version, stage and round. Each
claim and release, and each status written past the flow, is a line of its history. When another flow applies
to it now, the answer of the write and every later read carry `flowChanged`. A write that brings
another flow to many, by moving a parent (`flowChangedBelow`) or changing where a flow applies, names
the first 50 and says how many there are.

A move keeps the ticket's stage where the new version has one of that id, and otherwise needs a
stage named. `@N` is the number `moves` printed: a ticket that moved since is refused with
`revision_conflict` (exit 7). Whoever held the ticket as it was moved reads `flowMoved` on it until
they go on from there or their claim ends. A finished ticket keeps the version it was finished under.

#### Test a draft

`staple flow test <flow>` walks finished tickets through the draft again, from what was recorded of
them, and puts each in one group:

| Group | What it means |
|---|---|
| Would take a different route | The draft sends one of its outcomes elsewhere, starts it elsewhere, or allows another number of rounds. |
| Would be refused | A gate of the draft was not met when an outcome was accepted, or the draft has no path for it. The gates are named. |
| Not testable | Nothing recorded says whether a gate was met, the ticket was closed past its flow, it has no history on this flow, or this Staple cannot read all of the draft. The reason is given, and it never counts as a pass. |
| Same path | Nothing changes for it. |

A gate is judged from the facts its outcome kept. One the ticket was never held to at that stage can
still be told where a record is dated: `branch-set`, `plan-present`, `review-recorded`,
`check-evidence` and `person-decision`. Any other, such as `checks-passing`, is not testable there.
In a workspace that syncs, only a branch-pointer comment dates a branch: other devices may not have
heard when `staple branch` recorded it, and each has to give the same answer.
Conditions ask what the ticket was then. Where that was not kept they ask what it is now, and the
answer says *current value only*. A stage the ticket never came to is taken to have sent it on: the
path marks it *(assumed)*, and its gates are listed as not testable.

It takes the tickets finished on the flow in the last 30 days, the newest 200 at most. `--since` takes
a number of days or a date, and `--tickets` names them instead. It writes nothing to the workspace.
The last results are kept on this computer and never sync, so *Publish…* in the web UI can say what
the last test found, which tickets it took and whether the draft changed since. A test of fewer
tickets does not replace a fuller one of the same draft.

#### The gates of a stage

`staple flow gates APP-12` asks each gate of the stage and answers `met`, `missing` or
`unverifiable`, with what to do about it. Only `met` opens a gate. With `--json`, each also has the
`facts` it was judged from. MCP `check_flow_gate` carries the same under `stage`.

| Gate | Met when |
|---|---|
| `worklog-current` | Whoever holds the ticket wrote its worklog since claiming it, with Done, Next and Files touched. Every stage an agent works has this gate. |
| `branch-set`, `plan-present` | The ticket names its branch; it has a `plan` document. |
| `check-evidence` | The newest check recorded in this stage and round exited 0. At a stage that names a command, only a run recorded with exactly that command counts, spacing aside. The agent recorded it: Staple did not run it. |
| `review-recorded` | A review was recorded since the ticket came to the stage. A `review: ...` comment counts. |
| `independent-review` | Each reviewer the stage asks for has recorded a review, under `--reviewer <its id or name>`, from a [session](#reviews-checks-and-findings) that never built or checked it, in any round, or from another provider where the stage says so. A reviewer who sent the work back may review it again. Which reviewers is fixed when the ticket enters the stage. |
| `findings-classified` | Every finding a review counted has an answer, and a `blocker` names a ticket that blocks this one. |
| `pr-linked` | A linked pull request is on the ticket's branch. One closed without merging is not. |
| `checks-passing` | Every check passes on the head commit of every open pull request on the branch, by copies at most 10 minutes old. With none open, the checks the newest merged one had. |
| `criteria-marked` | Every acceptance criterion is [marked met](working-a-ticket.md#mark-each-criterion). |
| `person-decision` | A person decided. |
| `sources-current`, `verified-current`, `checkpoints-met` | The [coordination gate](milestones.md#coordination-flow-gates) of that name passes. |

`unverifiable` means it cannot be told on this computer: a pull request with no copy here, a copy too
old, a review from a session nobody reported, history or a flow version that has not synced, or
something a newer Staple added. A stage this Staple cannot read whole has the gate `stage`, which is
never met. `staple integrations discover --ref APP-12` reads the
pull request again.

A person sets two rules for the whole workspace, here or under [Settings → Flows](web-ui.md#11-settings):

```bash
staple settings set flows.floor '{"review":["independent-review"]}' --person
staple settings set flows.unverifiedSessions allow --person
```

`flows.floor` lists gates every stage of a kind (`agent`, `check`, `review`, `person`) must have. A
version without one cannot be published. A ticket already on such a version is held to it too, and
its holder reads `floorChanged` on the ticket. `flows.unverifiedSessions` says whether an independent
review counts when nothing shows which session wrote it. The default, `refuse`, leaves the gate
`unverifiable`; `allow` opens it and labels the result `unverified`.

#### The stage, wherever you read the ticket

A ticket on a flow brings its stage along. `staple show`, `checkout`, `queue next` and `run continue`
print it, and carry it with `--json` as `flow` (the version, where it comes from, the round) and
`stage`. So do MCP `get_task`, `checkout_task`, `next_task` and `continue_run`, with the same facts.

```console
$ staple show APP-12
flow   Build and review v2 · at Build · round 2 of 3
       do         Work on the branch.
       fix        Totals are off by one
       to leave   ✓ Worklog current
                  ○ Branch recorded
       record     staple flow record APP-12 done  goes to Security
                    Security when label is security
                    Checks otherwise
```

| `stage` has | What it says |
|---|---|
| `instructions`, `command` | What to do here, and what a check runs. |
| `fix` | The findings of the last round that were kept to be fixed here, and any that nobody has classified (`unanswered`). |
| `gates` | What it takes to leave, as `staple flow gates` answers it. |
| `outcomes` | What can be recorded, its command, and the stage it takes this ticket to now. `paths` lists the conditions when they decide, `person` marks a person's, and `pastCap` one past the round cap. |
| `suggestedAgent`, `reviewers` | Who the stage suggests, and how far from the work each reviewer has to be (`independence`). |
| `newSession` | A review here counts only from another session, or another provider, than did the work. |
| `waitsOn` | Why no agent takes it on: a person decides here, or the ticket is at its round cap. |
| `merge` | Who merges: `person`; `agent-when-gates-pass`, the holder, at this stage; `not-here`, the holder, at another stage. |

`flowMoved`, `flowChanged` and `floorChanged` come beside it when one applies. A ticket on no flow has
none of these, a finished one is asked nothing more, and lists never carry a stage.

#### Leave a stage

A ticket leaves its stage by an outcome: `pass`, `changes`, `fail`, `needs_info`, `escalate`,
`merged`, `send_back`, or the name its flow gives one.

```bash
staple flow record APP-12 done -m "The export keeps every row"
staple flow record APP-12 send_back -m "Name the columns" --person
```

- **Who records it.** The holder, where an agent works, checks or reviews. A person, with `--person`,
  at a stage that waits on one; `send_back` needs a note. There, `staple approve` and
  `staple request-changes` with `--person` record the one outcome that passes the ticket, and the one
  that sends it back. With several, they say which there are.
- **What it needs.** `pass`, `merged` and any outcome that finishes the ticket as done need every gate
  of the stage met. At a review stage they also need `pass` as the latest verdict of every reviewer
  asked for. The rest say the work is not done, and need a current worklog alone.
- **A refusal** exits 2, lists each gate that is not met with what to do, and leaves the ticket as it
  was. It is a line of the ticket's history on every device.
- **Where it goes.** Paths of one name are tried in order, and the first whose conditions hold is
  taken. The answer names it, with the stage, the round and the status. An agent keeps its claim
  between stages it can work. Where the ticket waits on a person it is in the workspace's first status
  of the review category (`in_review`), nobody holds it, and it is one row of `staple attention`, At
  your stage. At an end it is finished. In a flow that begins with a person, a claim starts the
  ticket there and holds nothing: the answer says so (`waitsOnPerson`).
- **Rounds.** `changes`, `fail` and `send_back` begin the next round, unless the flow says otherwise.
  `needs_info` and `escalate` do not. At the cap the ticket takes the stage's `escalate` path, or is
  blocked on the flow's escalation owner, who sees it in the Inbox. No agent lifts that block: a claim
  exits 9 and any status is refused. `allow-round` raises the cap by one for that ticket and sends a
  blocked one where it was going. `send_back --allow-round` does both at once.
- **Merging.** Only a person records `merged`, unless the flow's merge setting is
  `agent-when-gates-pass`. Then an agent may, once every gate is met and the pull request on the
  ticket's branch reads as merged. Staple merges nothing itself.

**A status goes through the flow too**, on the CLI, over MCP and over HTTP, whoever writes it.

- A review, done or cancelled status is recorded as the one outcome that takes the work there, gates and
  all, and the answer carries `flowOutcome`. With none or several it is refused, and the refusal lists
  what can be recorded. `needs_info` and `escalate` are only recorded by name.
- A status that puts the ticket back or blocks it ends the claim and moves nothing. A ticket that waits
  on a person takes none from an agent, who cannot claim it either (exit 9), and no pickup offers it.
- A ticket that a flow will take at its first claim is not reviewed or done before that. It can be
  cancelled.
- A person's own status stands, as a line that says it was written past the flow: one set on the web
  page, or with `--person` on `staple status`, `update`, `done` and `cancel`.
- Reopened, a finished ticket is back at the last stage an agent worked, in the same round. Reopened for
  review, it waits on the person again.
- Finishing the tickets under it does not finish it, and it takes no `staple gate`. One it was behind
  before has no say once the ticket is worked: `approve` and `request-changes` are the stage's, or are
  refused. The gate still holds the tickets under it until this one is finished, and a person can let
  them through before with `staple approve <ref> --children R1,R2 --person`.

`flows.defaultsForNew` sets what a copy of Staple's own flow starts with:

```bash
staple settings set flows.defaultsForNew '{"roundCap":4,"escalationOwner":"sam","merge":"person","independence":"provider"}' --person
```

Where it does not say who may review, the copy asks for a new session (`"independence":"session"`).
Unless anyone may (`none`), its review stage also gets the `independent-review` gate, which holds a
ticket to it.

## Autopilot runs

Guide: [Autopilot runs](runs.md).

| Command | What it does |
|---|---|
| `staple run start --scope <queue\|ref>` | Start one agent working the queue, an epic or a milestone, ticket after ticket. `--max-tickets N`, `--until 4h`, `--ceiling P` (stop at P% of a usage limit). `--instructions <file>` (repeatable) gives the run instructions of its own. |
| `staple run start --milestone <ref> --ws <ws> [--started-by <name>]` | Start [this workspace's part of a milestone](runs.md#run-a-milestone-across-workspaces). Use a ticket number or `<owner>:<ref>`. `--started-by` records the person starting it. |
| `staple run continue` | After each ticket: `take` the next (already claimed), `wait`, or `stop`. `--outcome failed --reason R` records a failure. |
| `staple run status [--all]` | A run, and whether it would stop now and why. |
| `staple run pause` / `resume` | Hold a run without ending it, then let it go on. |
| `staple run stop [-m why]` | End a run. |
| `staple run drive --agent claude` | Drive a run headless: a fresh `claude`, `codex` or custom session per ticket. `--dry-run` shows the next brief. |

```bash
staple run start --scope APP-1 --max-tickets 5 --until 4h
staple run continue
```

```text
take     APP-3 Reset email
  APP-3 is next in issue APP-1 by the pickup queue's order.
```

Use `--milestone` in place of `--scope` on `run start` or `run drive`.
Only the milestone owner checks the goal and accepts `--gate-owner` and
`--goal-cap`. Other workspaces use scope `milestone-ref`. A cross-workspace
hold returns `wait` (`waiting_on_others`). An absent workspace is `not_here`.

## Update or diagnose a plugin

Run `staple plugins update <id>` to review the new version. The preview
names the events that stay off and shows how to approve them for each
workspace. `staple plugins rollback <id>` restores the prior program,
approvals, configuration, connections and local state. It leaves delivery
progress and existing comments, documents and external effects in place.

`staple plugins doctor [id]` checks installed files, permissions and locks
without starting a plugin. It shows the process and host holding a subscription
lock and flags stale locks separately. Add `--probe` to run a handshake for
enabled scopes.

## Run a plugin command

See [Use a plugin](plugins.md) for installation, grants, configuration,
updates, rollback, diagnosis and removal.

Use `staple plugins run <id> <command> [json | --input <file> | -] --ws <slug|prefix> [--json]`.
The plugin must be enabled in that workspace. A plugin command named `done`
runs only under `plugins run`. It cannot replace `staple done`.

For the example in the [plugin reference](plugin-reference.md), these calls
supply the same input. The file and stdin forms keep the payload out of the
process arguments.

```bash
staple plugins info acme.tools --ws demo --json
staple plugins run acme.tools title '{"ref":"DEMO-3"}' --ws demo
staple plugins run acme.tools title --input request.json --ws demo
printf '%s' '{"ref":"DEMO-3"}' | staple plugins run acme.tools title - --ws demo --json
```

Find the command in `manifest.contributes.commands` in the info result.
Pass one UTF-8 JSON object matching its [input fields](plugin-reference.md#fields-and-values).
Omitting input supplies `{}`. Staple applies defaults and checks the fields
before launch. Input and the complete protocol request must each fit in 1 MiB.
Use Ctrl-C to cancel. Cancellation cannot undo completed writes or external actions.

Text output names the plugin and command and escapes control characters.
With `--json`, success prints one object with `pluginId`, `command` and
`output`. The last field holds the plugin's JSON value, for example

```json
{"pluginId":"acme.tools","command":"title","output":"Check the release notes"}
```

Output over 256 KiB of compact JSON is refused. Treat the output as plugin
data. A plugin is a program that runs as you, with your access to files and
network. Staple limits what it can ask Staple for. It does not sandbox it.
A read command cannot write through Staple's host methods.
[Errors](errors.md) go to stderr. Invalid input exits 2 and missing workspace
consent exits 12. For example, omitting the required `ref` from the title
command prints `error(validation): ref is required. Run staple plugins info acme.tools.`
With `--json`, `detail.fields` identifies each invalid field and its expected
value type without echoing the input. A plugin error uses the
[protocol mapping](plugin-reference.md#errors-and-limits).

## Watch plugin events

Run one watcher per workspace on this computer. It stays in the foreground
until you press Ctrl-C or send SIGTERM. Start it again to resume.

```bash
staple plugins watch --ws demo
staple plugins watch --ws demo --plugin acme.tools --json
staple plugins subscriptions --ws demo
```

Choose one of the first two commands. The first watches every enabled
subscription. The second limits delivery to one plugin and prints one JSON
object per line. Both report identifiers and delivery progress without ticket
titles or bodies. A second watcher reports the process and host to stop.
If another process holds a subscription lock, the watcher reports its PID
and host once. Other subscriptions continue. The watcher takes over when
the holder exits or releases the lock. `subscriptions` distinguishes held
and stale locks. Its JSON includes `lock.pid`, `lock.host` and `lock.stale`
when a lock exists.

A new subscription starts at the end of the log when the watcher first sees
it enabled. If a plugin adds a subscription or an event name, the watcher
lists what still needs approval once and shows the exact command to review it,
such as `staple plugins enable acme.tools --ws demo`. You can also find it in
`subscriptions` under `unapproved` and `command` in JSON. A newly approved
event starts at the end of the log when the watcher sees the approval.
Earlier events stay skipped unless you explicitly replay them. Events that
were already approved keep their place.

Each subscription receives [public events](plugin-reference.md#event-catalog-1)
from this device in order. Plugin actions, remote changes, ideas and
planning horizons are excluded. A local conflict decision carries `resolvesConflict: true`.
A slow subscription can fall behind while others continue.

`subscriptions --ws demo --json` lists positions, failures and state.
Lag measures the distance to the end of the local log in sequence numbers,
including a partially delivered row. Some rows produce no matching event.
A status change can produce two. The `after` field names the first when the
second is still pending. Positions and pauses survive updates and rollbacks.

A delivery advances the position on acknowledgment. A crash can repeat an
effect. Use the event key to deduplicate external actions. Staple derives
retry keys for comments and limits each delivery to five host writes.
Failed deliveries back off. Repeated crashes can delay retries for five
minutes. After five failed attempts the subscription pauses.

```bash
staple plugins subscriptions retry acme.tools/notify --ws demo
staple plugins subscriptions skip acme.tools/notify --ws demo
staple plugins subscriptions reset acme.tools/notify --ws demo
staple plugins watch --ws demo --subscription acme.tools/notify --replay-from 42
```

Choose one recovery action. Retry clears the failure count. Skip discards
one pending delivery. Reset discards the backlog and resumes at the current
head. Replay starts at the requested sequence, inclusive, for the named
subscription. Stop the other watcher before replaying. A reset after a
restore or a replay can deliver an event twice.

The watcher checks the database file every second. Moving or replacing it
stops the watcher. Check the workspace before restarting.

If the device changes, including its first connection, or the log no longer
matches a saved position, check the workspace and the subscription status
before choosing reset or replay. Pruning old events alone requires no reset.

For a shell hook, `staple events --follow --exec CMD` still runs the command
for each log event, including changes received from other devices. It passes
the event as the last argument and in `STAPLE_EVENT`. Use `--since N` to
resume that stream after sequence N. Plugin cursors apply only to the watcher.

## Agent hooks

Follow [Agent hooks](agent-hooks.md) for client names, trust and recovery.
These commands are examples for separate operations. Use one installation
mode at a time. Add `--json` for machine-readable results.

| Command | What it does |
| --- | --- |
| `staple run hook status --check` | Inspect user settings and test every adapter offline. Add a client name to narrow the result. |
| `staple run hook status codex --project` | Check a repository’s settings. Use `--dir` to name the directory. |
| `staple run hook install gemini --user --observe --print` | Preview delivery logging. Omit `--print` to apply. |
| `staple run hook install codex --user --assist --print` | Preview connecting sessions to the tickets they check out. Omit `--print` to apply. |
| `staple run hook pair APP-9 --provider codex --code 1234abcd --remind` | Turn on checkpoint reminders, or attach a session Staple could not identify. |
| `staple run hook unpair --provider codex --code 1234abcd` | End the selected pairing without releasing the ticket. |
| `staple run hook clear codex` | Clear delivery timestamps and errors while keeping session choices and pairings. |
| `staple run hook remove codex --user` | Preview managed removal. Add `--yes` to apply it with a backup. |
| `staple run hook install claude --project` | Install the default Autopilot hook. Without a scope the installer only prints the entry. |
| `staple run hook bind --provider claude` | Bind the session to a live run. Supply `--run` to choose a run. |
| `staple run hook unbind --run <run-id>` | Remove a run’s bindings without stopping it. |

## Local workspace backups

[Back up a workspace to a file](workspace-backup.md) offline. Both commands are for people only.

| Command | What it does |
|---|---|
| `staple backup export <file> [--force]` | Save the workspace and local attachment bytes to one private SQLite file. Use `--force` to replace an existing file outside Staple’s home and workspace data folders. |
| `staple backup restore <file> [--into <dir>] [--yes]` | Preview and exit 2. Add `--yes` to save a safety copy and replace a disconnected workspace, or use `--into` for a folder without a workspace database. Readers can stay open. Local sync state resets. |

## Cloud sync

Guide: [Cloud sync](cloud-sync.md). Off until you connect.

| Command | What it does |
|---|---|
| `staple cloud` | This machine's connection, read from local files. `--refresh` asks the service. |
| `staple cloud connect --endpoint U --token S` | Connect after showing what will be sent. Automatic sync stays off. |
| `staple cloud move --to URL [--hub] [--yes]` | Preview a new sync address for this workspace or, with `--hub`, just the hub registry. Freeze the old service before copying. The preview checks public capabilities only. With `--yes`, Staple sends the existing credential to the new address, verifies the copy and switches all local checkouts. A published address in the current checkout changes in Git. |
| `staple cloud sync` | Send this machine's changes and fetch the others'. `--all` does every connected workspace. |
| `staple cloud auto on\|off` | Let this machine sync without being asked. |
| `staple cloud conflicts` | Fields two machines set differently. `cloud resolve <id> --take local\|remote` settles one. |
| `staple cloud share [--as N]` | Make a share link, the command to paste and a ready-to-send message for a teammate. Sharing makes automatic sync mandatory once they join. |
| `staple cloud join '<link>'` | Join from a share link, with no clone needed: shows a code that a member approves. Plain `cloud join` in a clone works too; `--endpoint U` if the repository does not name one. |
| `staple cloud requests` | Join requests waiting for approval. |
| `staple cloud approve <code> --as N \| --to N` | Admit a new person (owner) or add a device to an existing member. `cloud deny <code>` refuses one. |
| `staple cloud members` | Who shares this workspace, with their devices. `members rename`, `members remove <name> --confirm <name>` (owner). |
| `staple cloud share-endpoint` | Write the service address into `.staple/repository.json` so `join` needs no arguments. |
| `staple ls --mine` | Hide tickets assigned to other members. `inbox --mine` too; `queue next --any-assignee` stops skipping them. |
| `staple cloud devices` | Machines connected to this repository. `devices revoke <id>` cuts one off. |
| `staple cloud backup enable` | Allow backups on the service. `backup create`, `backup ls`, `backup rm`; `cloud restore <id> --confirm <repo>` rewinds. |
| `staple cloud lease acquire <ref>` | Claim a ticket across machines, not only on this one. |
| `staple cloud disconnect` | Remove this machine's credential. Local data stays. |

`staple cloud --help` covers the rest, including `fork-id` and `purge`.

## Several repositories

Guide: [Several repositories](hub.md).

| Command | What it does |
|---|---|
| `staple hub` | Every workspace registered on this machine. `hub links` and `hub events` cover the ones between them. |
| `staple discover <root>` | Find workspaces under a folder; `--all-found --yes` or `--select a,b --yes` registers them. |
| `staple add <path> --yes` | Register one repository. A new workspace is set up for planning. The web UI's *Workspaces* page adds, finds and locates workspaces too. |
| `staple hub unregister <slug>` | Drop one entry. The workspace itself is untouched. |
| `staple hub prune [--yes]` | Drop entries whose folder is gone. Without `--yes` it only shows them. |
| `staple hub unlink <blocker> <blocked>` | Remove a cross-repository link. |
| `staple hub registry` | Share this machine's list of workspaces through the sync service: `connect`, `publish --enable`, `adopt --apply`. |

## The web UI

Guide: [Tour](web-ui.md).

| Command | What it does |
|---|---|
| `staple open` | Serve the web UI for every workspace on this computer's list and open it: on the workspace you are in (`/?ws=<slug>`), the one `--ws` names, or elsewhere where `startupWorkspace` says (the last workspace or *All workspaces* this browser used, by default). When that page is already running from this computer it opens it there and exits 0; `--new` starts another server anyway. `--port 4400`, `--no-browser` (always starts a server). Ctrl-C stops it. |
| `staple open --single` | Serve only the current workspace. `--db <file>`, `STAPLE_DB` and `config set openScope workspace` do the same; `--hub` always serves every workspace, and warns when `--db` is beside it. |
| `staple ui` | The same as `staple open`. |

## Budget and estimates

Guide: [Budget and estimates](budget-and-estimates.md).

| Command | What it does |
|---|---|
| `staple estimate <ref> <dur>` | Change only the estimate. `--clear` removes it. |
| `staple compare <ref> [<ref>…]` | Total labor, how much of it is estimated, and the longest dependency chain, side by side. |
| `staple forecast <ref>` | How much work is left, from how long similar work took, and what it costs your usage limits. |
| `staple calibrate` | How long each kind of work takes against its estimate. `--for <ref>` forecasts one ticket. |
| `staple timing quality` | How much of the recorded time can be trusted. |
| `staple attempts <ref>` | Every agent session on a ticket. `staple attempt <id>` shows one. |
| `staple attempt pause <ref> --reason R` | Report a pause on the ticket you hold. `resume`, `milestone -m label` and `interrupt` too. |
| `staple attempt heartbeat <ref>` | Say the session on the ticket you hold is still alive, so the claim does not read as silent while you work without writing. Machine-local: no event, nothing synced. |
| `staple acp [--harness ID] [--model M] [--provider P --account A] -- <command> [args...]` | [Connect an installed ACP agent](connect-your-agent.md#use-an-installed-acp-agent) over stdio. |
| `staple acp usage [--json]` | Latest 100 local sessions with reported context, cumulative cost or turn tokens. |
| `staple budget` | Each account's usage limits: what is left, when it resets, and your pace. |
| `staple budget setup --claude-account A --yes` | Turn on capture of Claude Code and Codex account limits in one step. Without `--yes` it shows the plan. `budget unsetup --yes` reverses it. |
| `staple budget status` | Whether capture is working, and what is missing. |
| `staple budget capture on\|off` | Turn capture on or off by hand. `budget bind` names the account a harness spends from; `budget bindings` lists them and `budget unbind` removes one. |
| `staple budget ingest --source S` | Record a reading by hand (`manual`), from a Claude Code status line (`claude-statusline`), a Codex session file (`codex-rollout`) or a [provider limit report](budget-and-estimates.md#report-a-provider-limit) (`provider`). `host-usage` reads one request's tokens and cost from [the app running the agent](budget-and-estimates.md#usage-reported-by-a-host). |
| `staple budget collect` | Read new Claude Code transcripts and Codex session files now for [tokens and cost](budget-and-estimates.md#7-see-what-agents-used). Setup can run it every few minutes. |
| `staple budget live on --yes` | Also ask the provider for current usage. Off by default. |
| `staple budget history --account A` | One account's readings. `budget forget <id> --yes` removes a wrong one. |

```bash
staple compare APP-1
```

```text
APP-1 · Password reset (epic, in_progress)
  labor 6h (own estimate; units beneath add up to 4h30m) · 3 of 3 units planned · 1 cancelled
  planned path 4h30m · APP-2 > APP-3 > APP-4
  remaining path 2h30m · APP-3 > APP-4
```

Checkout, `status` and `done` also take `--harness`, `--harness-session`, `--model`, `--provider` and `--account`, so
time and usage land under the right model and account. Inside Claude Code, Codex or Antigravity, Staple fills in
the harness and session itself.

Going deeper: [the CLI in detail](../design/cli.md) has every command's JSON
shape, refusal and rule.
