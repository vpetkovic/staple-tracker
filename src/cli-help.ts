import { ISSUE_STATUSES, STATUS_CATEGORIES } from "./core/types.js";
import { pagesOn } from "./core/pages-flag.js";

const PAGE_HELP = `  page ls [--project P] [--tag T] [--archived | --retracted | --all]
  page search <query> [--project P] [--tag T] [--limit N] [--include-ticket-docs]
  page <name> [--revision R | --revisions]
              Read a workspace page or its history. R is a revision number or UUID.
  page <name> --put <file|-> [--title T] [--project P] [--tag T]... [--base R] [--summary S]
              Create or revise. Supply --base with the current revision for every update.
  page <name> --details [--title T] [--project P|none] [--tag T]...
              Edit details without a revision. The name is fixed.
  page <name> --revert R --reason <text> [--base R] --person
  page <name> --archive|--unarchive --person
  page <name> --retract --reason <text> [--base R] --person
  page <name> --restore [--reason <text>] [--base R] --person
              These decisions require your configured humanName.
  page link <name> <ref> [--pin [R]]
              New links follow the latest. --pin pins the current head or revision R.
              A repeat link keeps an existing pin. Unlink and link again to follow the latest.
  page unlink <name> <ref>
  page promote <ref> <key> --name <name> [--title T] [--project P] [--tag T]...
              Copy a ticket or idea document to a new page and link it live.`;

export const HELP = `staple — local-first task tracker for coding agents

Workspace
  (no command) [--yes]                  set this repo up if it needs it, then open the UI
              as staple open does (on this workspace, with every other one a
              click away); a new workspace is only made inside a Git checkout:
              in any other folder nothing is written and the UI opens on All
              workspaces, passing this folder on as the one to add (staple init
              makes one there anyway); --yes skips the questions and takes the
              defaults — the same choices staple init --yes makes (a legacy
              .tasks repo is migrated; the legacy database is retained);
              with no terminal, --yes still does the setup but refuses to start
              the server and prints the follow-up commands, exit 0 (outside a
              Git checkout it exits 2 and writes nothing); without --yes it
              exits 2 and names the explicit commands instead of prompting
  init [--slug s] [--global <slug>] [--yes] [--no-gitignore] [--json]
              create + register a workspace and EXIT — never starts the UI;
              repo-local also writes .staple/AGENTS.md, the working protocol for
              agents on this repo — an existing one is never overwritten — and
              .staple/.gitignore, which ignores the database but NOT AGENTS.md;
              a new workspace is set up for planning (horizons Now and Next take
              its first two numbers);
              a legacy .tasks repo is opened where it is unless --yes migrates it;
              refuses to create one in /, your home folder, the staple home
              or inside a .staple/.tasks folder (one already listed there opens)
  guide [--export <new-file>] [--json]  compare this repository's AGENTS.md with
              the installed template. Export a separate copy to merge by hand.
              Existing files are always preserved.
  migrate [--dir p] [--yes]             move a legacy .tasks/tasks.db workspace to
              .staple/staple.db, or resume one a crash interrupted; previews and
              exits 2 without --yes; the legacy database is retained, never deleted
  install [status] [--from p] [--yes] [--update-path] [--check-updates] [--rollback]
              install/switch a user-owned staple runtime under <home>/runtime;
              previews and exits 2 without --yes; PATH edits need --update-path
  update status                         local version, consent, releases and blockers (offline)
  update check [--channel stable|nightly]  check once without enabling daily checks
  update [--to v] [--channel stable|nightly] [--when-idle] [--no-restart] [--no-skills]
              [--replace-modified] [--progress-file path] [--trigger settings|rail|cli|policy] [--yes]
              preview and exit 2, or install with --yes
  update history [--limit N]            recent updates, newest first
  update rollback [--no-restart] [--yes]  preview or restore the previous runtime
  update prune [--yes]                  preview or prune older versions
  update skip <version|clear>           skip a release or undo a skip
  update snooze [--for 1d|clear]        pause or resume notifications
  update cancel                         cancel before the runtime switch
  update fleet status [--refresh]       cached computers, or contact the service
  update fleet policy set [--mode off|notify|auto] [--channel stable|nightly]
              [--target latest|version] [--window HH:MM-HH:MM|none] [--priority deviceId|none] [--trigger-all]
  skill status                          the Staple agent skill in Claude Code, Codex and
              ~/.agents, and in registered repositories (read-only there): managed,
              modified, adoptable, foreign or conflict
  skill install [--harness claude|codex|agents|all] [--yes]
              add the bundled skill to the harnesses named (all by default); previews
              and exits 2 without --yes; a linked, unknown or duplicate skill already
              there is left alone, exit 4
  skill update [--replace-modified] [--yes]
              update every skill Staple installed or released; previews and exits 2
              without --yes; a skill you edited is kept unless --replace-modified,
              which backs it up to SKILL.md.bak-<time> first; restart agent sessions
              afterwards
  add <path> [--slug s] [--migrate] --yes
              register ONE named project (never scans); previews every change
              and exits 2 without --yes; an already-registered path just refreshes;
              a new workspace is set up for planning
  discover <root> [--depth 6] [--all-found|--select a,b] [--yes]
              find workspaces beneath ONE explicit root — both layouts, bounded
              depth, no symlinks, no other filesystems; previews by default and
              registers ONLY hub rows, only for what you select; never registers
              an ambiguous directory and never initializes anything
  hub [ls|links|events]                 registry, cross-links, cross-workspace events
  hub unregister <slug|prefix> [--with-links]
              drop ONE registry row and release its prefix; the workspace database
              and every file beside it are left untouched, so staple init there
              registers it again; refuses while cross-workspace links name it
              unless --with-links removes those too
  hub prune [--yes] [--with-links]      drop every row whose recorded path is gone;
              previews and writes nothing without --yes; a dead row named by
              cross-links is kept and reported unless --with-links
  hub unlink <blocker> <blocked>        remove ONE cross-workspace link; the removal is
              recorded, so the next registry publish removes it from the registry
              too and an adopt here does not bring it back
  hub registry [status|id]              this machine's hub on a sync service: is it
              connected, and is publishing on. Local files only; no request.
  hub registry identity <hubId>         take on the registry identity another machine
              published under — the step that makes a lost machine recoverable
  hub registry connect --endpoint U --token S
              connect the HUB itself as a repository; publishing stays OFF
  hub registry publish [--enable|--disable]
              grant or withdraw the consent to publish this machine's workspace
              LIST; with neither flag, publish it now. Only ever adds: names are sent
              once, and nothing another machine published is removed, so any number
              of machines can publish one registry. Granting prints exactly what is
              uploaded. No other consent implies this one.
  hub registry adopt [--apply]          adopt the registry the service holds: its
              workspaces, its links, and the links other machines removed; previews
              and writes nothing to this hub without --apply
  hub registry backup <enable|disable|create|ls|rm>
              point-in-time copies of the registry — a further decision
  hub registry restore <backupId> [--apply]
              rewind the registry ON THE SERVICE to a backup, then adopt what comes
              back; reports one decision per incoming workspace
  doctor [--json] [--dir p] [--home p]  read-only diagnosis of home, config, hub, workspace,
              schema, migration journals, experiments, UI port, runtime and assets;
              exits 1 when a check fails and prints the exact repair commands
  doctor --fix --only <check> --yes     apply ONE named idempotent repair; bare --fix is
              refused with or without --yes, and --only without --yes previews;
              a failed migration additionally needs --keep legacy|new
  config [show]                         effective machine settings and where each came from
  config get <key>                      effective value and source for one key
  config set <key> <value>              browser | port | setupComplete | humanName (your name:
              Approve and Request changes clicked in a Staple view are recorded
              under it; empty falls back to the gate's owner) |
              attentionNotifications (true: an open web page notifies when the
              Inbox gains a row; off by default) | startupWorkspace (last | all |
              workspace:<slug>; which workspace a fresh hub page opens on; last
              by default) | navigation (the order of the web UI's pages, one / between
              the two groups: tree,plan,milestones,graph/autopilot,queue,flows;
              empty for the default) | openScope (all | workspace; what staple open serves
              when no flag says: all workspaces, or only the current one as
              --single does; all by default) | tailnetUrl (the web UI address
              other devices reach, for Open in Staple on an agent's card; no
              token, query or fragment; empty by default) | openDestination
              (ask | local | tailnet; which address that card opens without
              asking once tailnetUrl is set; ask by default) |
              updates.{check,channel,mode,idleWindow,followHub,retainVersions,registry,requireSignatures}
  config home <path> --move --yes       relocate ~/.staple, verify, then repoint the
              bootstrap locator; the old home is retained until you delete it
              --home <path> targets a home other than the resolved one
  settings [ls]                         this WORKSPACE's registered settings, each with
              its value and where it came from (default | workspace)
  settings get <key>                    one setting, e.g. queue.policy
  settings set <key> <value> [--person] write one; queue.policy takes advisory | strict.
              --person records it as your decision (needs humanName); a
              person-only setting (labs.<id>) is refused without it
  labs [ls] [--ws W]                    the experiments on this computer and in this
              workspace: on or off, where that came from, who changed it, and
              STAPLE_LABS entries this staple ignores (staple labs --help)
  labs on|off|reset <id> [--ws W] --person
              turn an experiment on or off, or back to its default, in its own
              store (a workspace's synced settings, or this computer's
              config.json); a person's decision only, agents read experiments
  flow [list|show|versions|diff|moves] ...    the process agents follow on a ticket: every flow,
              one of them, or the one a ticket follows (staple flow --help)
  flow gates <ref>    what a ticket on a flow still needs to leave its stage
  flow record <ref> <outcome> [-m TEXT] [--person [--allow-round]]
              what came of the stage it is in, held to its gates; at a stage that
              waits on a person, their decision
  flow allow-round <ref> [-m TEXT] --person
              one more round for a ticket at its flow's cap
  flow duplicate|draft|discard|propose <flow> ...
              write a draft, or propose a version for a person to publish
  flow publish|restore|adopt|dismiss|scope|remove <flow> ... --person
  flow move <ref> --to-version V [--stage S] [--flow F] --person
              what agents follow is a person's to decide

Local workspace backups (offline, person only)
  backup export <file> [--force]        save a private copy including local attachments
  backup restore <file> [--into <dir>] [--yes]
              preview and exit 2. Add --yes to restore, or --into for a new workspace

Cloud (optional, off until you turn it on — see staple cloud --help)
  cloud [status] [--refresh]            this machine's relationship to a sync service.
              Local and silent: it reads files and makes NO request. --refresh is
              the only form that contacts the endpoint
  cloud connect --endpoint <url> --token <secret> [--yes]
              show the service, the repository id and where the credential will be
              stored, then connect once you agree. Nothing is sent before you do,
              and a successful connection leaves automatic sync OFF
  cloud sync                            push what this device journaled, then apply what the
              others did. The only thing that moves data in manual mode; a first run on a
              fresh clone hydrates the database, and an interrupted run resumes
  cloud disconnect [--yes]              remove this device's credential and stop all later
              cloud traffic; local data and pending operations are preserved, the
              remote state is untouched and other devices are unaffected
  cloud auto on|off                     THIS device's consent to sync without being asked
  cloud devices [ls|revoke <id>]        devices registered to this repository; revoking is
              server-side and effective on that device's next request
  cloud join ['<link>'] [--yes]         join a shared workspace from a member's invite link (no
              clone needed): preview first, then a short code a member approves. No
              secret travels over chat; once joined, the workspace syncs automatically
  cloud requests                        pending join requests
  cloud approve <code> (--as <name> | --to <member>)
              admit a new person (owner only) or add a device to a member
  cloud deny <code>                     refuse a pending join request
  cloud members [ls|rename <m> <name>|remove <m> --confirm <name>]
              who is in the workspace; removing is owner only and revokes their devices
  cloud move --to <url> [--hub] [--yes]  switch to a copy of the sync service without rejoining
  cloud share-endpoint [--yes]          publish the service address in .staple/repository.json
  cloud backup enable|disable           THIS device's consent to keep point-in-time copies
              on the service. A THIRD consent: neither connecting nor automatic sync
              turns it on. Disabling stops new backups and deletes none
  cloud backup create|ls|rm <id>        take, list and delete backups. Disaster recovery,
              not convergence: none of these moves a cursor or changes what syncs
  cloud restore <backupId> --confirm <repositoryId>
              put the repository back to that backup. Takes a pre-restore backup first,
              re-materialises the contents into a NEW epoch and moves every device onto
              it. DISCARDS anything synchronized since. Never merges database files
  cloud conflicts [--all]               fields two devices set to different things. Both
              values are kept and NEITHER is applied; the rest of the repository keeps
              synchronizing around it. Local read, no request
  cloud resolve <id> --take local|remote | --value <text> [--person]
              settle one explicitly. Emits a new operation carrying the choice so the
              other devices agree; never rewrites what disagreed, never picks for you.
              An experiment's (labs.<id>) conflict needs --person
  cloud purge --confirm <repositoryId>  DESTROY the remote state. Separately named because
              it is not disconnecting; discloses what is stored before it will accept
              the confirmation, and never touches your local database

Tasks
  create|new <title> [--paths p1,p2] [-d text] [-p prio] [--parent REF] [--assignee A]
              [--blocked-by R1,R2] [--status S] [--criteria "a;b"]
              [--found-in REF [--blocks [SCOPE]]]  file a review finding: record the
              ticket it was found in; --blocks makes it a blocker of that ticket, or of
              SCOPE (its parent chain or milestone, by identifier) in the same write
              [--kind K]                epic|task|bug|chore|spike (default task),
              or whatever "staple kinds ls" shows for this workspace
              [--estimate <dur>]        record the plan-time estimate AT PLAN TIME
  ls [--status s1,s2] [--kind k1,k2] [--assignee A] [-q text] [--all] [--mine] [--voided]
              --mine: in a shared workspace, leave out work assigned to another
              member (yours, unassigned and agents' stay) and say how much it hid;
              --voided: the voided records instead, with who voided each, when and
              why. Nothing else lists one, --all included; tree, board and inbox
              take it too
  show <ref> [--comments-before N] [--records-before N]
              context with the newest 20 comments and flow records, or an earlier page of either
              [--retracted]             and what was retracted on it: who, when and why
  explain <ref>                         trace open blocker chains to their status and owner
  tree [ref] [--voided]                 subtask tree
  compare <ref> [<ref> ...]             total labor, estimate coverage and critical path
              of each named issue, side by side, with no tree dump: every planned
              unit once (own estimate over descendants), unplanned units named,
              the planned and remaining in-subtree blockedBy paths; staple compare --help
  timing quality [--kind K] [--parent REF] [--since T] [--include S] [--exclude S]
              one quality state per timing record (exact, timing-floor, approximate,
              reconstructed, missing) and coverage over the eligible population (done
              leaves); --exclude drops states from the analysis, never from the counts;
              staple timing --help
  calibrate [--kind K] [--priority P] [--parent REF] [--since T] [--include reconstructed]
            [--for REF [--model M]]
              calibration cohorts over trusted samples (done, own estimate, exact
              work): kind, priority, work type, area and model, sparse cohorts
              falling back to broader classes, with coverage and a snapshot id;
              quantiles, 90% bounds (or what they reach), heavy tails, timing
              floors and warnings; --for forecasts an issue's duration;
              reconstructed history only on request, as its own cohorts;
              staple calibrate --help
  forecast <ref> [--reserve P] [--account A] [--model M]
              completion: remaining labor and the longest chain of remaining
              work over the plan's units, from calibrated durations less work
              done, with resampled bands; budget, apart: per provider limit on
              this machine, pace, exhaustion, the work's burn and the
              probability it leaves less than the reserve at the reset;
              staple forecast --help
  board [--voided]                      terminal kanban
  inbox [--assignee A] [--hub] [--mine] [--voided]
              ready vs queued vs blocked (pickup order);
              QUEUED is work a HUMAN has to release (see Approval gates below) and
              checkout of it is refused; BLOCKED is work waiting on other WORK;
              --hub = all workspaces; --mine as for ls
  attention [--hub]                     the work waiting on a PERSON: tickets at a
              person's stage, gates, resubmitted gates, proposed flow versions,
              blockers a person owns, reviews, failing checks, open tickets
              with merged PRs, tickets made ready by closed cross-workspace blockers,
              stopped runs, live runs whose driver stopped, silent claims, sync
              conflicts, urgent or stale findings and runs with parked follow-ups
              attention dismiss <ref|run-id|key>    see staple attention --help
  catchup [<ref>] [--all] [--behind N]  read-only catch-up briefing for stale or drifted
              work: PR state (merged/closed/failing), local git drift and overlapping
              files against the default branch, silent claims, worklog standing, and
              open dependents (blocks); staple catchup --help

Flow
  start|checkout <ref> [--agent A] [--steal-if-stale <dur>] [--override -m <why>]
              atomic checkout -> in_progress; --steal-if-stale ALSO takes over an
              issue held by another agent that has been silent at least <dur>;
              --override takes a row out of turn under queue.policy = strict, or
              steps over a cross-repository blocker (staple link), and records
              who did it and why (the reason is mandatory). It never bypasses a
              local blocker, a gate or a live claim. A predicted overlap under
              queue.overlapPolicy = hold also exits 10 (detail.code overlap_hold)
              and needs a person to authorize --override -m <why>
  done <ref> [--agent A|--person] [-m comment] [--behind-reason <why>]
              complete and notify dependents. When behind a source, explain why
              with --behind-reason or use the -m comment as the reason
  update <ref> [--paths p1,p2] [--status <status>] [--behind-reason <why>]
  cancel <ref> [--agent A|--person] [-m comment]
  status <ref> <status> [--agent A|--person] [--estimate <dur>|--no-estimate]
              any status, guards enforced; --estimate/--no-estimate re-record
              the estimate in the same write as the move
  estimate <ref> <dur> | estimate <ref> --clear   [--agent A]
              change ONLY the estimate: no status to restate, no claim needed.
              A value it already has is a no-op ("changed": false). Only --clear
              erases; an empty or missing <dur> is refused (exit 2)
  branch <ref> [<name> [--base <commit>] | --clear] [--discover]
              the branch the ticket is worked on and every pull request linked to
              it; record the branch at checkout. --discover looks for the branch's
              pull requests through the local gh and links them (read-only at
              GitHub; never changes status). See staple branch --help
  checkpoint <ref> [--done T] [--next T] [--files T] [--branch NAME]
              the handoff in one call: replace the worklog with Done, Next and
              Files touched (an omitted section is written empty) and, with
              --branch, record the branch too. The holder's moves out of
              active work (but cancel) and release are refused until it is
              current. See staple checkpoint --help
  flow review <ref> --verdict pass|changes --reviewer <id> --findings N [-m TEXT]
              record a review of the ticket's work; anyone may, not only its
              holder. Prints the review's id, which its findings name
  flow evidence <ref> --command TEXT --exit N --summary TEXT
              record a check that was run and what it returned
  flow finding <ref> --review <id> --n K --disposition D [--ticket REF] [-m TEXT]
              record how finding K of that review was answered. D: fix-here,
              blocker, follow-up, independent or note-only; the middle three may
              name the ticket it was filed as. Answered again, it is another
              record. All three are stamped with what the environment says of
              the agent session writing them, hashed: a guard against accidental
              self-review, not proof. staple show lists them
  release <ref> [--agent A] [--if-stale <dur>]
              give a claim back -> todo; --if-stale frees a claim whose holder
              has been silent at least <dur> (any caller)
              --agent names who acts, as on checkout; else $STAPLE_AGENT, else $USER

Execution attempts (one agent's tenure on one issue; opened and ended by the verbs above)
  checkout|status|done ... [--harness ID] [--harness-session ID]
              [--model M] [--account A [--provider P]] [--attempt-key K]   self-reported, all optional
  release|status|done ... --outcome failed --reason R   only the agent can say it failed
  attempt pause|resume|milestone|heartbeat|interrupt <ref> [--reason R] [-m label] [--role R | --attempt ID]
  attempt open|end <ref> --role orchestrator   coordinate an issue without claiming it
  attempt reconstruct                   rebuild attempts from events recorded before them
  attempts <ref> [--limit N] [--cursor C]
              every attempt on the issue as it reads now, oldest first, bounded
              (default 50, max 500) with truncation and coverage stated
  attempt <attempt-id>                  one attempt: transitions, chain, budget burn
  --ack-renumber  on any write: a number sync renumbered on this device is refused
              while the issue that left it is checked out, leased here, or moved
              under a day ago — this writes to whatever holds it now. Or use the id
  block <ref> --owner O --action TEXT   mark blocked with an unblock descriptor; both
              are required and non-blank (exit 2 otherwise), and a re-run replaces both
  block <ref> --hold --owner O --action TEXT   prevent pickup until explicitly resolved
  block <ref> --resolve -m TEXT          lift a pickup hold and record the decision
  blocked-by <ref> R1,R2 | --none       replace the dependency set; only --none clears
              it, and a missing or empty list is refused (exit 2)
  criteria <ref> [--set "a;b" | --clear | --rm 2,3 --add "c"] [--agent A]
              edit the acceptance criteria instead of recreating the ticket: --set
              replaces them, --rm removes by position (as listed now), then --add
              appends (repeatable; ";" splits). No flag lists them numbered. A
              criterion's mark follows its words; one removed is cleared, and the
              output says so
  criteria <ref> --mark N met|unmet|unknown [--evidence E]... [-m note] [--agent A]
              judge criterion N, as listed. met needs evidence: a ticket (it counts
              while done), <ref>:<document key>, attachment:<id>, an https URL or
              text; repeat --evidence for more. show and get_task then carry what
              each mark is still worth. On a milestone it is milestone criterion
  move <ref> --parent REF | --none [--agent A]
              move a ticket and everything under it to another parent, or to the
              top level; a loop, the depth cap, an idea and the tree of a pending
              gate are refused. Both parents re-derive their status; a child made
              to block its parent until done now blocks the new one
  void <ref> [--reason R --person [--expect FINGERPRINT]]
              take a ticket, epic or idea that should never have existed, and
              everything under it, out of what agents read (a mistake; cancel is
              for work decided against). Without --person: what it would take and
              what refuses it, nothing written, exit 2. Refused while anything in
              it is claimed, started, done, gated, on a branch or linked to an
              external issue or pull request. Labs experiment "retraction"
  void restore <ref> --person
              bring it back as it was, with everything voided with it, saying what
              could not come back
  retract --actor A --since T [--until T] [--except REF,REF]
              [--confirm FINGERPRINT --reason R --person]
              take back everything one actor wrote from T on, all of it or none:
              records are voided, scaffolds undone, comments retracted, documents
              put back to what they said before. T is an ISO instant with a zone or
              a duration back from now (2h, 3d). Without --confirm: what it would
              take, each with its inverse, what is in the way and what it cannot
              reverse, nothing written, exit 2. --except leaves those records and
              what is above them standing. Each thing comes back on its own.
              Labs experiment "retraction"
  wait <ref> [--timeout S] [--interval MS]
              block until <ref> is ready (no unresolved blockers) or finished;
              --interval default 500ms, no --timeout means wait forever
  verify <ref...> --source <producer> --evidence <url|ticket|attachment:id|note> [--note <text>]
                     [--expected <revision>] [--json]  repeat --evidence for additional items
  verify <ref...> --source <producer> --not-affected -m <reason> [--expected <revision>]
  verify <ref...> --source <producer> --follow-up [--title <text>] [--expected <revision>]
  verdict withdraw <ref> --source <producer> --verdict <id> --person [<name>] [--reason <text>]
              Only a person can withdraw a verdict. Omit the name to use your configured humanName.
  source change <source> [--from <rev>] [--to <rev>] [--for <consumer>] [--all]
  source reconcile                      queue reviews for confirmed changes and retire stale ones
  source set <ref> --name <name> --kind paths|tags|outcome|manual
              For paths, pass --repo <remote> and repeat --path <pattern>.
              For tags, pass --repo <remote> --pattern <pattern> [--next-release <tag>].
              Updates preserve the existing agreement or revocation.
              Both accept --branch <name>. Tags also accept --path and --prereleases.
  source show <ref>                     show the agreement, revision and who uses it
  source bump <ref> -m <why>            record a manual revision with a note
  contract agree <ref>                  agree the declared source, or supply source set options
  contract revoke <ref> -m <reason>     hold new work again and notify claimants
  link <blocker> <blocked>              cross-workspace dependency (identifiers, via hub)
  relate [set] <consumer> <producer> --type contract|may-affect [--watches <paths>]
  relate scope <consumer> <producer> --watches <paths> | --clear-watches
              repeat --watches or separate paths with commas
  link --questions                      choose a relation by what the work needs
  link <ticket> <milestone> --type verified-with --checkpoint <position-or-id>
  link <producer> <consumer> --type blocks|contract|may-affect
                                        sync a dependency in the consumer workspace
                                        [--check | --remove | --replace <old-type>]
  comment <ref> <text> [--author A]
  comment retract <comment-id> --reason R [--person]
              hide a mistaken comment from what agents read, keeping it in the history:
              your own, on a ticket you hold; any comment with --person
  comment restore <comment-id> --person  bring a retracted comment back

Approval gates
  gate check <ref> [--blocks sources-current,verified-current,checkpoints-met]
  gate <ref> --recall R1,R2              withdraw approval for selected unstarted tickets
  gate <ref> --owner O [-m text]        park a PARENT behind a human review: it goes
              awaiting_approval, its claim is cleared, and every open descendant is
              QUEUED — listed apart in inbox and refused at checkout (exit 9 / gated).
              Resolved work is never queued, and neither is a parent with nothing
              open under it. Refused on a leaf (use in_review) and while a gate is
              already pending; re-gating after request-changes is how you resubmit.
              A milestone with members is gateable: the gate holds its close for
              review and queues nothing through membership
  approve <ref> [--children R1,R2] [-m text]
              with no --children: resolve the gate, release the whole subtree and
              re-derive the parent from its children. With --children: release only
              those (and everything under them) and leave the parent parked.
              A ticket that waits on a person at a stage of its flow takes --person:
              your decision there, as staple flow record pass
  request-changes <ref> -m text         SEND IT BACK. Posts your note as a comment on
              <ref>, returns it to todo for the next agent, and keeps the queued
              children parked until you approve. Nobody is re-checked-out and the
              queue holds until an approve or a fresh gate cycle. The note is required.
              With --person, at a person's stage, it is staple flow record send_back

Milestones
  milestone ls [--all]                  dated, human-ordered plans (issues of the reserved
              "milestone" kind — run "staple kinds add milestone" once to enable);
              --all includes done and cancelled ones
  milestone show <ref>                  dates, derived state, progress, ordered members,
              the goal check (each criterion met/unmet/unknown with its evidence)
              and the pace against the target date
  milestone new <title> [-d desc] [--criteria "a;b"] [--target D] [--start D]
              [--from-epic <ref>] [--preview]
              --criteria are the milestone's goal (its acceptance criteria);
              --from-epic adds the epic as the ONE member (its children come along
              by descent, nothing is re-parented); --preview prints the exact plan
              and writes nothing; D is a UTC calendar day, YYYY-MM-DD
  milestone set <ref> [-d desc] [--criteria "a;b"] [--target D|none] [--start D|none]
              the dates and the goal (-d "" and --criteria "" clear); title,
              assignee and status are edited with the ordinary commands
  milestone criterion <ref> <n> (--met|--unmet|--unknown) [--evidence E]... [-m note]
              [--follow-up "<title>" [--follow-up-description D]] [--run <id>]
              judge criterion n: E is a ticket (ABC-12, counts while done), a
              document (ABC-12:plan) or text; --met needs evidence. --follow-up
              (unmet only) files a ticket through your live goal run, capped
              With coordination on, ticket evidence can be in any workspace.
  milestone checkpoint add|rm <milestone> <n|id> <ticket> [--base N]
  milestone checkpoint relink <milestone> <n> <ticket> --from <old-id>
              Verified with links follow a checkpoint when it moves. After a
              reword, choose its replacement. Use milestone show --json for
              saved IDs. Offline, use the issue ID and optional --repository-id.
  milestone add <milestone> <ref> [--reference|--before R|--after R|--at N] [--base N] [-m note]
  milestone rm <milestone> <ref> [--reference] [--base N]
              With coordination enabled, another workspace's ticket is added by
              reference. Use --reference for a local ticket without moving it.
              Remove an offline reference by its issueId from show --json with --reference.
  milestone mv <ref> (--before R|--after R|--at N|--to <milestone>) [--base N]
  milestone stream ls <milestone>
  milestone stream add <milestone> (--epic <ref>|--workspace <slug>) --name <name> [--base N]
  milestone stream mv <milestone> <stream> (--before S|--after S|--at N) [--base N]
  milestone stream rm <milestone> <stream> [--base N]
              With coordination enabled, group existing work by workspace or
              named epic. The first matching epic wins. Select a stream by name
              or key from stream ls --json. Removing a stream keeps its tickets.
  milestone reorder <milestone> <r1,r2,...> [--base N]
              --base N is the members revision "show" printed; a stale base is
              refused (exit 7) and the order stands. Membership never changes an
              issue's parent, blockers, status or claim

The plan (in every workspace: the "idea" and "milestone" kinds and the horizons Now and
Next, which are milestones, are set up when a workspace is first opened)
  plan show                            the horizons in order with their late and
              not-started counts
  idea ls [--maturity M] [--horizon H] [--voided]
              ideas with stage, horizon and progress; ideas are
              never queued, checked out, picked by next or listed by ls. An idea has
              no ticket number until it is promoted; it has an idea number, I-<PREFIX>-<n>,
              from capture on, kept once promoted. Any <ref> takes it (I-STA-12, I-12),
              the ticket number once promoted, or the id.
              --horizon H (identifier or name) lists what H carries, sub-ideas
              following a parent on H included, and the dropped ideas on H.
              --voided: the voided ones instead, with who voided each, when and why
  idea new <title> [--brief T] [--parent REF] [--sparked-by TICKET]
              capture a raw idea (an agent captures raw ideas only): a brainstorm, or a new
              capability nobody planned (--sparked-by names the ticket whose work turned it
              up, shown on both records); a defect is a ticket (new), and what the ticket you
              hold needs is fixed in it. Only the person marks an idea shaped. Writing its plan
              sections, task rows, questions, decisions or linked research (anyone's) moves
              a raw idea to exploring; capture, import and title or brief edits do not
  idea show <ref>                       stage, windows, plan sections, questions, decisions, links
  idea plan <ref> [--goal T] [--context T|-] [--acceptance T]... [--dependency T]...
              [--out-of-scope T] [--risks T] [--source T]...
              write plan sections; a list flag given replaces that list whole
  idea task <ref> add|set|rm <key> [title] [--estimate E] [--depends K,K] [--acceptance T]
              [--owner O] [--notes T]
              one task breakdown row (key, title, estimate, depends-on, acceptance)
  idea import <file> [--parent REF] [--horizon H] [--maturity M]
              create an idea from a .md, .html or .jsx file, the original attached under
              Files; Markdown maps to its sections and task table (prints what it kept in
              Context instead of its section), HTML gives its title, JSX its file name.
              --maturity and --horizon are the person's (--person; a horizon takes a
              maturity past raw, and is named by its identifier); with no --maturity it
              waits to be classified: its step asks an agent to read the file, fill the
              plan and propose it shaped, or leave it raw with idea set --classified
  idea files [--json]                   plan files under the workspace root: Markdown in the root
              and everything under plans/ (in any case), or what the plan.discoveryPaths
              setting names; README, AGENTS, CLAUDE, CHANGELOG and their kind, _ templates,
              assets/ and handoffs are left out, and a folder with assets/ is one plan.
              Each reads new, imported, changed since import or ignored (by path and
              content hash), and done when its status or folder says so. Lists only:
              nothing is imported on its own
  idea files import <path>... [--maturity M] [--horizon H] --person
              import one or many listed plan files, all or none, each as an idea with its
              original (a folder: every file in it) under Files; the person's
  idea files ignore|unignore <path> --person
              stop listing a plan file as new, or list it again; the person's
  idea set <ref> [--title T] [--brief T]
              the agent's edits; with --person also --maturity raw|exploring|shaped|dropped,
              --horizon H|none, --parent REF|none, --start D|none, --target D|none,
              --before REF|end, and --delivered D [--note T] (it was delivered outside the
              tracker on day D: it reads shipped with no ticket) or --undelivered;
              --maturity shaped --person accepts a proposal, --dismiss-proposal --person
              sets it aside; --classified (anyone's) settles an import's classify step:
              the file was read and it stays raw on purpose. With the unifiedWorkflow
              experiment on, <ref> may be a plain epic (one with no idea behind it):
              --horizon H|none --person schedules it, and nothing else is set on it here
  idea propose <ref> [--note T]         propose a raw or exploring idea shaped (anyone's, held
              to the shaped gate): shown under Needs you until the person accepts or
              dismisses it; it never shapes the idea
  idea promote <ref>                    the idea becomes an epic on the same record and takes
              its ticket number, keeping its idea number; only a shaped idea offers it
  idea scaffold <ref> [--confirm FP]   without --confirm, the preview: the epic and every task it
              would make (estimate, blockers, acceptance, a context document each), what
              holds it back, and its fingerprint; --confirm FP makes exactly that preview
              and is refused when the plan changed since; a retry makes only what is missing.
              Each task keeps the idea and row it came from: show prints "from I-STA-n · row K".
              A sub-idea is scaffolded (or promoted) only once every idea above it is shaped
              and what it is blocked by has shipped; until then it reads "shaped · waiting on
              parent" and may still be scheduled on any horizon. A parent going back to
              exploring or dropped flags the tickets already scaffolded beneath it, never
              cancels them
  idea unscaffold <ref> [--reason R --person [--expect FINGERPRINT]]
              undo a scaffold made by mistake: void every task it made, here and under
              the sub-ideas scaffolded with it, take back the plan document and
              acceptance criteria it wrote unless somebody changed them, and make the
              epic the idea it was, under its idea number. Without --person: what it
              would take and what refuses it, nothing written, exit 2. Scaffolding
              again makes fresh tickets under the epic's old number; the voided ones do
              not come back. Labs experiment "retraction"
  idea convert <ref>                    a ticket that should have been an idea becomes a raw idea
              on the same record: its comments, documents, files and history stay, and its
              ticket number still names it. Its children become its sub-ideas. Refused,
              with the reasons, when it or anything under it is claimed, started, resolved,
              has a dependency, is queued, is in a milestone or is linked to an idea; a
              parent that is tracker work is left
  idea adopt <ref> <issue> [--research] link existing work to the idea; an exploring or shaped
              idea offers it (it then reads started), a raw one does not. --research
              links it as research or a POC instead: listed on its own, it does not
              start the idea or count toward its progress or horizon; a raw idea takes
              research too, which moves it to exploring
  idea unlink <ref> <issue>             remove a link, work or research
  idea block <ref> <idea>               the idea waits on another plan record: until that one has
              shipped (or is dropped) its Scaffold and Promote are refused and its plan
              step waits. Refused for itself, an idea above or beneath it, or a loop
  idea unblock <ref> <idea>             remove that edge. Text in the Dependencies section keeps
              naming records it waits on; only these edges hold Scaffold back
  idea ask <ref> <question>             add an open question
  idea resolve <ref> <n> [--reopen]     resolve question n (1-based)
  idea defer <ref> <n> [--reopen]       leave question n open on purpose: it no longer holds
              shaping back (shaping needs a goal, a task breakdown or a sub-idea that is not
              dropped, acceptance criteria, and every question answered or deferred)
  idea decide <ref> <decision>          record a decision
  idea reset-baseline <ref> --person    the current planned window becomes the baseline
  horizon ls [--archived]               the Roadmap's horizons; --archived lists the archived ones
  horizon new <name> [--date D] --person
  horizon set <ref> [--name N] [--date D|none] [--run work|goal|epic|none] [--goal TEXT]... [--no-goal] --person
  horizon mv <ref> (--before H|--end) --person
  horizon archive <ref> --person        done with it: moves to History; what it carries stays on it
  horizon unarchive <ref> --person      back on the Roadmap
  horizon rm <ref> --person             cancels the horizon; what it has not delivered becomes unscheduled.
              A horizon is a milestone: its ideas' work is its membership
              --person records a steering write as the person's, under the machine's
              configured humanName; maturity, horizons, dates and the baseline need it

The pickup queue
  queue [--all] [--effective]           the PLAN (what a human ordered), with each
              queued container's expansion indented under it and a "-> n" cue giving
              each leaf's EFFECTIVE position; --effective prints effective order with
              its eligibility column; --all keeps resolved entries visible
  overlaps [--json]                     live shared files, decisions and unchecked branches
  overlap defer|proceed <ref> --with <otherRef> --files p1,p2 --person
  next [--scope <ref|follow-ups>]       same as queue next
  queue next [--actor A] [--scope <ref|follow-ups>]
              the one row an agent should take, and every row it stepped over
              with why (resolved, gated, blocked, claimed); --scope limits both to
              an epic, milestone, parent or detached findings (follow-ups)
  queue add <ref> [--before R|--after R|--at N] [--base N] [-m note] [--override -m why]
              queue a task, an epic or a milestone; a container is never picked up
              itself, it expands to its open leaf work. With queue.requireEstimate
              on, work with no estimate is refused, naming it; a person queues it
              anyway with --override -m <why>, which is recorded
  queue rm <ref> [--base N]
  queue mv <ref> (--before R|--after R|--at N) [--base N]
  queue reorder <r1,r2,...> [--base N]  every entry, once, in the new order, atomically
  queue prune [--base N]                drop the done and cancelled entries
              --base N is the queue revision a listing printed; a stale base is
              refused (exit 7) and the order stands. With queue.policy = strict
              (see "staple settings"), an agent claiming a later row is refused
              out_of_order (exit 10) naming what to take; a human may step over the
              plan with "checkout <ref> --override -m <why>", which is recorded

Autopilot runs
  run start --scope <queue|follow-ups|ref> [--max-tickets N] [--until T] [--ceiling P [--ceiling-account A]] [--override -m why]
              [--followups park|drain_high|drain_all] [--followup-cap N]
              [--gate-owner W] [--goal-cap N] [--instructions <file>]...
              --instructions: this run's own instructions, handed to every ticket it takes
              one agent working the queue, follow-ups, an epic, a parent or a milestone,
              ticket after ticket; one live run per actor per scope. Under strict
              queue.policy it follows the whole plan unless started with --override.
              A milestone run is a goal run: it gates the milestone to W and ends goal_met
  run status [<run-id>] [--all]         a run and whether a stop rule trips now:
              stopped_by_human, touched_main_line, budget, failure_streak, scope_gone, vp_blocked,
              gate_pending, planning_needed, goal_met, scope_empty (staple run --help)
  run stop [<run-id>] [-m why]          stop a run, recorded as stopped_by_human
  run pause|resume [<run-id>]           hold a run without ending it, and let it go on
  run continue [--run <id>] [--outcome done|failed] [--reason R]
              after each ticket: record how it ended, then take (already claimed),
              wait (paused, waiting_on_others, out_of_order) or stop (a stop
              reason, or no_run)
  run drive [--run <id> | --scope <queue|follow-ups|ref> ...] --agent <claude|codex|custom>
              loop continue with a fresh headless agent session per ticket
              (staple run drive --help)

Documents & events
  plugins add <source> [--yes] [--json]   install a local directory or github:owner/repo@tag-or-full-commit
  plugins list [--json]                    list plugins on this computer
  plugins info <id> [--ws <slug>] [--json]  show source, content and access
  plugins enable <id> [--ws <slug>] [--yes] [--grant <name> | --grant-requested | --no-grants]
              Enable providers on this computer. Use --ws for commands and events.
  plugins grants <id> --ws <slug> [--grant <name>] [--revoke <name>] [--yes]
  plugins configure <id> --ws <slug> [--set key=value] [--config <file|->] [--yes]
              Enable also accepts these configuration flags. Use environment variable names for credentials.
  plugins run <id> <command> [json | --input <file> | -] --ws <slug|prefix> [--json]
              Run an enabled workspace command. Use - to read JSON from stdin.
  plugins watch --ws <slug> [--plugin <id> | --subscription <id>/<name> [--replay-from <seq>]] [--json]
              Deliver local events until stopped. Replay may repeat an effect.
  plugins subscriptions --ws <slug> [--json]
  plugins subscriptions retry|skip|reset <id>/<name> --ws <slug>
  plugins disable <id> [--ws <slug>]       stop access immediately
  plugins update <id> [--to <tag|commit|directory>] [--yes] [--json]
  plugins rollback <id> [--yes] [--json]  restore the previous version and local data
  plugins doctor [<id>] [--probe] [--json]  check files and access, or run a handshake with --probe
  plugins remove <id> [--yes] [--purge-state] [--json]
              Remove the plugin. Keep cached links and connections.
              Local state stays unless you pass --purge-state.
  integrations <action>                connections, health, search, resolve, preview, link, create, unlink, refresh, stack, share, discover
              See staple integrations --help. Uses installed gh; no provider writes.

  file attach <ref> <path> [--caption C] [--filename N]
              attach a file; the type is sniffed from the bytes
  file ls <ref>                         list a ticket's files (metadata only)
  file get <id> --out <path>            write one file's bytes to a path
  file rm <id>                          remove a file
${pagesOn() ? PAGE_HELP + "\n" : ""}  doc <ref> <key>                       read (latest)
  doc <ref> <key> --put <file|->        write (--base N for optimistic concurrency)
              --instructions makes it an instruction document, delivered to every
              ticket beneath <ref> and to runs that take them; --no-instructions
              stops it being one; neither keeps what the current revision says
  doc <ref> <key> --revisions           history, a retraction marked
  doc <ref> <key> --revert N --reason R [--base N] [--person]
              write revision N forward as the current one, its instruction flag included
  doc <ref> <key> --retract --reason R [--base N] [--person]
              take the document out of everything that reads it, instructions too; the
              history keeps it. An agent reverts or retracts only its own document, on
              a ticket it holds; --person does it as you (needs humanName)
  doc <ref> <key> --restore [--reason R] --person
              bring a retracted document back as it last read, if it still fits the
              record. In a synced workspace these three may ask for a sync first. They are the
              Labs experiment retraction (exit 22 while it is off)
  instructions <ref> [--run <id>]       the instructions that apply to a ticket, nearest
              first: its own, its parents', its milestone's, then the run's
  events [--since N]                    workspace event log (blockers_resolved, ...)
  events --follow [--since N] [--interval MS] [--exec CMD] [--max N]
              tail new events (from the head of the log, or --since N);
              --exec runs CMD per event with the event JSON as the last argument
              and in $STAPLE_EVENT — a failing hook is logged, never fatal;
              --max N exits after N events (bounded runs, CI, tests)

UI
  open [--port 4400] [--single] [--new] [--browser|--no-browser]
              local web UI (board, tree, graph, detail) in the FOREGROUND, serving
              every workspace on this computer's list; inside a workspace, or with
              --ws <slug>, the browser opens on that workspace (/?ws=<slug>), and
              elsewhere on All workspaces (/); --single, --db <path>, STAPLE_DB or
              config openScope=workspace serve only the one workspace instead;
              --hub is kept as an alias for the default (it always serves every
              workspace, and warns that a --db beside it does not narrow it);
              when that page is already running from this staple home (it answers
              GET /api/health with your ui-token on the port), a launch from a
              terminal (or with --browser) opens it there, or prints its address
              with no display, and exits 0, with a notice if its version differs;
              --new starts another server anyway (--no-browser always starts
              one); Ctrl-C closes the server and every database handle; an
              implicit port that is busy falls back to a free one, an explicit
              --port collision fails; the browser follows config
              browser=auto|always|never
  ui [--port 4400] [--single]           compatibility alias for open

ACP agents
  acp [--harness ID] [--model M] [--provider P --account A] -- <executable> [args...]
              pass ACP over stdio and add staple MCP to sessions that lack it.
              Use an installed ACP command. Capture is opt-in with budget capture on.
  acp usage [--json]   latest 100 sessions, context, cumulative cost and reported turn tokens

Provider budget
  budget ingest --source claude-statusline|codex-rollout|manual|provider …
              record provider usage readings on this machine (opt-in: budget
              capture on; use --account or budget bind); staple budget --help
  budget [--account A] [--reserve P]    each account's current windows: latest reading,
              high-water remaining, status, and the provisional pressure (observed
              pace against the pace that keeps P% at the reset; default a
              provisional 20%); unknown is never shown as 0
  budget history --account A [--since T] [--limit N] [--cursor C]
              one account's readings, bounded, with capture gaps listed
  budget forget <reading-id>... [--yes]
              remove wrong readings; without --yes only the preview (each
              reading, its window, and the limit's current window and reading
              after); a window left empty goes and the one it displaced returns
  budget setup [--claude-account A] [--codex-account B] [--yes]
              one consent: capture on, bindings, the Claude status-line wrapper
              and the Codex watcher; without --yes only the plan. budget unsetup
              [--yes] reverses it exactly; budget status and budget collect

Durations (<dur>): 90s, 30m, 2h, 3d, or a bare number of seconds.
Claim liveness: in_progress rows show "held <dur> · silent <dur>" in ls/show; the
              same numbers ride in --json as "claim". Nothing expires a claim on
              its own — a takeover only ever happens because you asked for one.
Estimates:    --estimate takes a <dur> and is what makes estimate-vs-actual honest,
              so record it when you PLAN, not when you finish. Re-estimate later
              with "staple estimate <ref> <dur>". Actuals are derived
              from started_at/completed_at and never stored; show prints
              "time   est 2h · ran 3h10m" and --json carries "timing" (with
              children rollups over DIRECT children) beside the issue.

Global flags (before or after the command, with the same meaning):
              --db <path>, --ws <slug|prefix>  (default: walk up for .staple/staple.db,
                      then a legacy .tasks/tasks.db); doctor diagnoses that workspace
              --json  machine-readable output (store objects, full ISO-8601 timestamps;
                      events emits NDJSON; errors are single-line JSON on stderr)
              --agent <name>  who acts on any write; else $STAPLE_AGENT, else $USER.
                      A verb's own --author or --actor wins when given; after
                      run drive, --agent names the harness instead
              e.g.  staple --json --ws <slug> show <ref>
                    staple show <ref> --json --ws <slug>
                    staple --agent <name> --db <path> new "<title>" --json
                    staple doctor --ws <slug> --json
Workspace vocabulary
  statuses ls                           configured statuses, in configured order
  statuses add <id> --category C [--label L] [--after <id>]
              C is one of ${STATUS_CATEGORIES.join("|")}
              — every behaviour (checkout, derived epic status, resolved, pickup
              order) keys off the CATEGORY, never off the id
  statuses rename <id> --label "New Label"
  statuses recategorize <id> --category C
  statuses reorder a,b,c                 the new order, ALL of them; drives sort
  statuses rm <id> [--migrate-to <id>]   --migrate-to required while issues use it
  kinds ls|add|rename|reorder|rm         same verbs, no categories

Statuses (built-in seed; run "staple statuses ls" for this workspace's actual set):
          ${ISSUE_STATUSES.join(" ")}

Exit codes: 0 ok · 1 unknown · 2 validation · 3 not_found · 4 conflict
            5 duplicate · 6 cycle · 7 revision_conflict · 8 timeout (wait)
            9 gated (a review gate above this issue is unresolved — a human, not a retry)
            10 out_of_order (the pickup plan says something else comes first — take detail.expected[0])
            cloud sync: 11 auth · 12 forbidden · 13 revoked · 14 epoch_changed
            15 cursor_invalid · 16 payload_too_large · 17 schema_ahead · 18 protocol_unsupported
            19 rate_limited · 20 unavailable · 21 offline (19–21 are retryable; try again later)
            22 feature_off (a Labs experiment is off — a person turns it on, detail.enable)`;

/** Commands whose own module answers `--help` / `-h` with a page of its own. */
export const OWN_HELP: ReadonlySet<string> = new Set([
  "integrations",
  "branch",
  "catchup",
  "checkpoint",
  "attempt",
  "attempts",
  "budget",
  "calibrate",
  "cloud",
  "compare",
  "flow",
  "forecast",
  "labs",
  "queue",
  "run",
  "timing",
]);

/**
 * `staple <command> --help` for a command with no page of its own: its entries in HELP (every
 * line naming it, `start|checkout` style alternatives included, with their continuation
 * lines), so the answer can never disagree with `staple help`. Null for a word HELP does not
 * name.
 */
export function commandHelp(command: string): string | null {
  // `kinds` is documented as "the same verbs" as `statuses`: its page shows them.
  const names = command === "kinds" ? ["kinds", "statuses"] : [command];
  const picked: string[] = [];
  let taking = false;
  for (const line of (command === "page" ? PAGE_HELP : HELP).split("\n")) {
    const entry = /^  (\S+)/.exec(line);
    if (entry) {
      taking = entry[1]!.split("|").some((name) => names.includes(name));
      if (taking) picked.push(line);
    } else if (taking && /^ {3,}\S/.test(line)) {
      picked.push(line);
    } else {
      taking = false;
    }
  }
  if (picked.length === 0) return null;
  return `staple ${command} (from staple help, which lists every command, the global flags and the exit codes)\n\n${picked.join("\n")}`;
}

/** Whether argv asks for help: `--help` or `-h` anywhere before a `--`. */
export function asksForHelp(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).some((arg) => arg === "--help" || arg === "-h");
}
