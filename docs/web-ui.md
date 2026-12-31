---
title: Web UI tour
sidebar_label: Tour
description: Open the local web UI and find your way around it, from the task tree and the pickup queue to task detail, autopilot runs and settings.
---

# Web UI tour

Use the web UI to see the whole plan at once and steer it: what is ready, what is
blocked, what agents hold and what needs you. It works on the same tickets as the
CLI and MCP, so a change made anywhere shows up here within seconds.

The screenshots show a demo workspace called `lumen` (prefix `LUM`), with the
[unified workflow](unified-workflow.md) turned on: the rail lists Tasks, Features and
Milestones. Where that experiment changes a page, this tour says so; with it off
(the default) *Features* is *Plan*, *Graph* has a row of its own and your projects are
under *Tasks*. The order is the same either way.

Turn on **Pages** in **Settings → Labs** to keep [workspace references](pages.md)
such as runbooks. Press **G** then **P** to open Pages. In **Documents**, link
a page to the work or promote a ticket document. Pages stay on this computer.

## 1. Open it

```bash
staple open
```

```text
staple ui — all workspaces at http://localhost:4400/?ws=app
  (browser on this machine needs no token; API callers use ~/.staple/ui-token or ?token=25nHEhaY…)
```

One page serves every workspace on this computer's list. Run inside a repository,
your browser opens on that repository's workspace (`/?ws=app`), and every other one
is a click away in the switcher at the top of the rail. Run anywhere else, it opens
where *Workspace on open* in Settings → General says: the workspace this browser used
last (or *All workspaces*) unless you pick one. With no workspace on the list yet, it
opens the [Workspaces](#9-workspaces-and-adding-one) page, ready to add the first one. The
server listens on this machine only and stops on Ctrl-C.

- `staple open --ws web` opens on another workspace from anywhere.
- When the page is already running from this computer, `staple open` opens it
  there and exits instead of starting a second server. Pass `--new` to start
  another anyway; a notice says when the running page is an older or newer staple.
- `staple open --single` serves only this repository's workspace. So do
  `staple open --db <file>`, the `STAPLE_DB` variable, and
  `staple config set openScope workspace` for every launch (a CLI setting; the
  page does not show it). A page opened that way
  shows a small grid button at the top of its rail: it opens *All workspaces* when
  that page is running, or shows the `staple open` command to start it.
- `staple open --port 4410` picks the port. Without `--port`, staple takes 4400,
  or a free port when 4400 is busy.
- `staple open --no-browser` starts the server without opening a tab, which is
  what a service runs. It never reuses a running page.

`staple ui` is the same command, and `--hub` is still accepted: it always serves
every workspace, and with `--db` beside it, says that `--db` does not narrow it.

## 2. Find your way around

On a wide screen the **rail** on the left starts with the workspace you are
looking at. Click its name to switch to another workspace, or to *All
workspaces*; the list shows how much waits on you in each one, and ends with
*Add workspace…* and *Manage workspaces*. Everything under
the name is in that workspace:

- *Inbox* (what waits on you, with a count and a dot when something is new), then the
  work: *Tasks* with your projects under it, *Plan*, *Milestones* and *Graph*. With the
  [unified workflow](unified-workflow.md) on, *Plan* is *Features* (with the
  features in progress under it), Graph is a lens of Tasks and projects are a filter;
- what agents do: *Autopilot* (how much is live and what it is doing), *Queue* (how much of
  the plan is ready, and what an agent would take next) and *Flows* (the steps a ticket goes through, with a count when some
  wait on you).

Your projects and the live runs are lists: the arrow at the end of the row opens and closes
one. A list takes up to five lines, and the rest are behind *more*, in a menu beside the rail.
Staple remembers which lists you left open. The runs that need you come first, and with one
run live *Autopilot* opens that run.

At the foot, a row of icons holds the things about this computer: *Workspaces* (with an amber
mark when one needs attention), *Usage*, *Integrations*,
[*Analytics*](analytics.md), *Settings* and the dark-mode switch. Point at one for its name; on
a touch screen the names are written under them. The page follows your system's light or dark
setting until you use that switch. One row is highlighted: the page you are
on, or the project or run inside it.

Press `[`, or the button at the left of the top bar, to shrink the rail to
icons. The Inbox count and the Autopilot dot stay on the icons, and hovering one
says its name and what it knows, such as what runs are doing or the next pick. On a narrower desk or a tablet (under 1024 px) the rail starts as
icons. This browser remembers your choice for each of the two sizes.

The **top bar** names the page, and the workspace too while the rail is icons.
It shows the sync state if the workspace uses [cloud sync](cloud-sync.md), and
holds the search field and **New task**. With [Pages](pages.md) enabled, choose
**New page** from the **New task** dropdown or the command palette. On **Pages**,
use **New page** in the index toolbar or press **N**.

| Keys | Does |
| --- | --- |
| `⌘K` / Ctrl-K | the command palette: jump to a view, a task, a saved filter or a setting |
| `c` | New task |
| `[` | shrink the rail to icons, or widen it again |
| `j` / `k` | next or previous task while one is open |
| Escape | close what is open |

The [unified workflow](unified-workflow.md#keys) adds `e` (new epic), `i` (capture an
idea), `g` chords to go to a page, `1` to `9` for lenses and tabs, and Cmd/Ctrl+Enter to
open a feature's or milestone's page.

If the page loses touch with staple (the server stopped, or the network dropped),
the counts and dots in the rail and on the phone's tab bar fade a little (the
workspace list and the More sheet stay as they are), and the rail says
*Reconnecting* above its foot until it is back. On a phone the word is in the top bar.

Below 768 px the UI becomes a phone app. The workspace is the pill at the top;
tap it to switch. The tab bar holds *Inbox*, *Tasks*, *Plan* (or *Features*),
*Milestones* and *More*. *More* holds the rest in the rail's order: *Graph*, *Autopilot*
with how much is live and what it is doing, *Queue* with how much is ready and what is next,
*Flows*, your projects (and *New project*), then a row of icons for *Workspaces*, *Usage*,
*Integrations*, *Analytics* and *Settings*. With one agent running, *Autopilot* there opens its
run. *Edit*, which [reorders the pages](#11-settings), and the dark-mode switch are at the top. Pull a sheet down by its handle to close it. With the
unified workflow on it starts with the features in progress and lists no projects. The address
always describes the page, filters included, so you can bookmark or share a view.

## 3. Tasks: the whole tree

![The Tasks view: epics with their tickets nested beneath, status icons, blockers and who holds what](../site/static/img/screens/tasks-light.webp)

Every ticket, parents over children. Each row shows its status, what it waits on
(*Blocked by 2*), what waits on it, and who holds it (*Working*). A folded epic
shows its progress.

The **quick filters** (*My tasks*, *In progress*, *Blocked*, *High priority*),
**Filter**, **Group**, **Sort** and search shape the list. With the [unified
workflow](unified-workflow.md#tasks-list-and-graph) on, **List | Graph** beside the
page name switches to the graph with the same filters, and each row shows its horizon
(`◇ Now`) and its milestone chip side by side. Change a status from its
icon, and click a ticket to open it (step 7).

A ticket being worked on a flow your workspace made also shows its **stage**: a dot for
each stage, the stage's name, and `r2` from the second round. Point at it to see what it
still takes to leave the stage. Click it for the ticket in its flow, with the diagram
beside everything that has happened to it. On a phone, tap it for the stages as a list,
with **Approve** and **Send back** when the ticket waits on a person.

To act on many tickets at once, select them: Space selects the focused row,
Shift-↑ and Shift-↓ extend the selection, and **Select** in a row's `⋯` menu adds
it without the keyboard. A bar above the list then offers **Queue**, **Priority**,
**Label** and **Cancel…** (Cancel asks once for the whole selection). Each ticket
is changed on its own, as if you had changed it alone. The summary lists the
tickets that changed and the ones that did not, with the reason: already queued,
already that priority, already labelled, already cancelled, or the store's refusal.
Escape or **Clear** empties the selection.

To keep a filter, on Tasks or the Graph press `⌘K` and choose *Save current
filter as…*, then type a name. It keeps the view, its filters and the search
under that name, and every
device of the workspace sees it: *Saved filter: In review* in the palette opens
that view again, filtered as it was saved. *Rename a saved filter…* and *Delete a
saved filter…* are in the palette too, and a name is used once. On *All
workspaces* there is no workspace to keep one in, so pick a workspace first.

## 4. Queue: what agents take next

![The Queue view: the Next up band over the numbered pickup order, with each queued epic expanded into its tickets](../site/static/img/screens/queue-light.webp)

The [pickup queue](queue.md) as one list. **Next up** names the ticket an agent
asking now would get; below it, your plan in order, each queued epic or milestone
expanded into its tickets. Drag rows (or Alt-↑ and Alt-↓) to reorder; *Queue a
task, epic or milestone…* adds work, and a row's `⋯` menu removes it.

**Waits on agreement** holds a start. **Ready · speculative, against SDK-3**
means the producer agreed and work can start while SDK-3 is still open.
**Working · alex · agreement revoked** leaves Alex's claim in place.
Foreign streams say *taken from the sdk queue* so you know where to look.

The [overlap policy](queue.md#file-overlaps) appears as **Overlaps: warn**
or **Overlaps: hold**. **Ready · overlaps APP-3** can still be taken.
**Held · overlaps APP-3** waits on a live claim. **Held · deferred for APP-3**
records a person's decision about the shared files.

### Inbox: what waits on you

**Needs you** opens first. Its count is the number of decisions due in the
selected workspace. On *All workspaces*, a decision shared across workspaces
counts once. A dot means there is something new. Opening the list can clear
the dot. Answering a request clears it from the count.

Switch tabs beside the **Inbox** title. Each tab groups related items under
headings you can fold. Staple remembers those choices by workspace and tab
in this browser. Higher priority comes
first within a group, then the oldest item. If a workspace cannot be read or
the latest refresh failed, the page warns that the count may be incomplete.

| Tab | What appears | How to move it along |
| --- | --- | --- |
| **Needs you** | Approvals, blocks you own, sync conflicts, reviews, merged PRs, external issues, coordination and source changes, urgent follow-ups and run recovery | Use the action on each row. Read marks never answer a decision. |
| **Waiting** | Another owner's request, pending checks, drafts, quiet claims, release requests and snoozed decisions | Inspect the work or wait for the owner, check or reminder. A quiet claim still belongs to its holder. |
| **Updates** | Advisory file overlaps, cleared dependencies, routine run summaries and stale follow-ups | Read what matters. Mark one, a group or the whole tab read. Use **Undo** or open **Read** to restore updates. |

**Approvals and blocks.** Staple uses the name you chose in the browser or
the computer's `humanName` to route named requests. With no identity set,
approvals and blocks stay visible. Open a ticket to approve, request changes
or deal with the blocking action. A pickup hold and a separate block on the
same ticket each have their own row and owner. Choose **Resolve hold** to
inspect the ticket or record how you resolved the hold. Lifting it leaves
other blockers and approvals in force. A sync conflict asks you to compare
the values and choose one.

**Stages and flow versions.** Under **Approvals** too: a ticket whose
[flow](cli.md#leave-a-stage) waits on you, or that used up its rounds. Choose
**Decide** to see the stage's gates and the pull request in the row, then
*Approve* it, or *Send back* with a note saying what to change. At the round cap
you can also *Allow one more round*. One whose stage names somebody else is under
**Waiting**, and opens on the same choices. A flow version an agent proposes opens on
its note and its changes in words: *Review in Flows* to publish it, or *Dismiss*
it and say why.

**Reviews and reports.** A failing check replaces the generic review prompt
for that PR. Other PRs on the ticket that are ready for review stay visible.
Check the saved head and read time before acting. Inspect failures assigned
to you and triage unassigned failures. A failure with a named owner stays in
**Waiting** until your viewer name matches the owner. After a merge,
verify what landed before finishing the ticket. **Preview** an external issue
to create a task, link an existing one or ignore the report for the workspace.

**Coordination and recovery.** A [file overlap](queue.md#file-overlaps)
only needs a decision here when it holds pickup. Open the comparison to
check both tickets and the files involved. For a source change, expand the
row to assess the affected tickets. For a stalled driver, inspect the run and
reattach or stop it. Once you have triaged a stopped run or urgent finding,
**Mark handled** asks you to confirm removing that notice from the workspace.
It leaves the run stopped or the finding open.

**Personal reminders.** Where **Snooze** is available, move a decision to
**Waiting** for an hour or until 9 AM tomorrow in your local time. Use
**Wake now** to bring it back sooner. A group can be snoozed when every
item qualifies. Rerunning checks on the same review leaves its reminder in
place. A new request, owner or PR head can bring work back early.
Snoozes and read marks are local to this browser and shared across its tabs.
**Dismiss** on an eligible update removes the notice from the workspace.

**Notifications.** Turn on *Notify me when a decision needs me* in Settings
or run `staple config set attentionNotifications true`. An open page asks
the browser for permission when you turn the setting on there. The first
read sets the baseline. New decisions and reminders coming due can then
raise desktop notifications. Polls and reloads do not repeat them.

| Keys | Action |
| --- | --- |
| Left / Right on the tabs | Switch tabs |
| ↑ / ↓ or `k` / `j`, Home / End | Move between visible rows |
| Enter or Space | Follow the row's action |
| → / ← | Expand or collapse details |
| `a` / `s` | On an open row at your stage, approve it or start the note that sends it back |
| `r` | Mark an update read or unread |
| `e` | Dismiss an eligible notice on Updates |

The drawer's previous and next follow the visible tickets. When a decision
leaves the list, the drawer advances to another ticket if one remains.
`staple attention` and the MCP tool show the underlying events before
personal routing, grouping, read marks and reminders.

## 5. Graph: how work depends on work

![The graph: tickets as nodes inside their epics, with arrows from each ticket to the work waiting on it](../site/static/img/screens/graph-light.webp)

Tickets that take part in a dependency, inside boxes for their epics, with a curved
arrow from each ticket to the work that waits on it. Point at a ticket to light up
its chain; the rest of the canvas steps back. Point at an arrow to see what it means
(*STA-231 blocks STA-232*).

- **Click to select.** A click rings the ticket, keeps its chain lit and shows a small
  card with its status, what is still in its way, what waits on it and **Open task**.
  Enter or a double click opens it.
- **One bar.** The canvas's controls sit in one bar on its top edge: what is drawn
  (or the selection) on the left, then **View** (Frontier, Path to target, done work),
  **Epics**, Canvas or List, `⋯` (Key, Minimap, Auto-arrange, Copy link, Export) and
  **Full screen**. On a phone, Epics and List move into `⋯`.
- **Full screen.** Press `F` or the bar's button for the graph at the size of the
  window. Esc leaves. On a desk the selected ticket docks beside it with its *Waits
  on* and *Waiting on this* lists, and each row selects that ticket on the graph.
- **Zoom.** Zoomed out, cards show only their status and number, and further out they
  become blocks in their status colour, so a large graph reads as a status map. **Fit**
  shows everything. A large graph opens on the epic with the most unfinished work.
- **Keyboard.** Tab reaches the canvas once. The arrow keys walk along the arrows,
  Space selects, Enter opens, `1` fits and `+` / `-` zoom.

With the [unified workflow](unified-workflow.md#tasks-list-and-graph) on, the graph
is *Tasks › Graph* (an old `?view=graph` link opens it), **List** shows the same
edges as rows, a feature's or milestone's page draws its own part of it on its
**Map** tab, filling the window under the tabs, and a ticket's **Connections** tab
draws its chain.

## 6. Milestones: dated plans

![The Milestones view: Public beta as a section with its due date, progress bar and what is next, a Goal line and its work in order, then Billing audit below it](../site/static/img/screens/milestones-light.webp)

Each open [milestone](milestones.md) is a section, in plan order. With the [unified
workflow](unified-workflow.md#milestones-open-and-shipped) on, the page has **Open**
and **Shipped** lenses, lists no horizons (they are on Features › Roadmap), and a
milestone's name opens its own page. Its header gives
the due date, a progress bar, what needs you (*Waiting for your approval*, *2
blocked*, *behind*) and a line of facts ending in what comes next. Click the name
to open the milestone's details. Its status, its due date and its place in the
queue are in the header's **⋯** menu.

Under the header:

- **Goal** says how many criteria are met and whether the milestone is on pace.
  Click it to see each criterion with its verdict and evidence. It opens by
  itself when the milestone waits for your approval or all its work is finished.
- **Plan**, on a horizon only, unfolds the horizon's ideas. **Open in Plan** goes
  to the Horizons lens.
- **Work, in order** lists the members in the order agents take them: the first
  open row is first. The ticket the queue takes next is marked **next up**. Each
  row shows its progress or status, what it waits on or who is working on it,
  and the note it was added with. Unfold an epic with its chevron. Move a member
  from its **⋯** menu (up, down, to the top, to the bottom) or with Alt-↑ and
  Alt-↓, and remove it from the same menu. If someone else reordered the
  milestone first, the page says so and **Reload** shows their order.
- The last line of the work says how many finished rows are hidden. Click it to
  show that milestone's finished work in place, and again to hide it. The **Done**
  toggle in the top bar is not changed by it.

**Add work**, in the milestone's header beside **Queue**, takes a reference and an
optional note. On a phone it is in the milestone's **⋯** menu.

Finished and cancelled milestones wait on the **Finished** line at the end;
click it to list them, and a milestone's chevron to read its goal and work. They
are a record and cannot be edited. The **Done** toggle only decides whether
finished tasks show inside a milestone's work.

Each section folds with its chevron, and **Collapse all** or **Expand all** above
the outline folds every open one. This browser remembers what you folded, and
whether Finished is open, for each workspace. On a phone, sections start folded
so the first screen is the overview, and the fold control sits beside the page
name.

A link to `?view=milestones&focus=APP-11` scrolls to that milestone, opens it
for this visit and marks it for a moment. The milestone marker on a task row and
**Show in Milestones** on a milestone's details land the same way. With **All
workspaces** chosen, the page lists every workspace's milestones read-only;
click one to switch to its workspace and land on it.

**Plan** sits beside it, always. A plan belongs to one workspace, so on *All workspaces*
the page lists them for you to pick one. It holds ideas that are not work yet, in three lenses.
**Ideas** has a Raw list with a capture field at its top and a pane of exploring cards that say
what shaping still needs; **Horizons** is an outline of ideas ready for a horizon, then each
horizon (Now, Next or your own) with progress, shipped, late and not-started counts;
**Timeline** shows planned windows you drag and resize, with the real dates of started ideas
beside them. **Show only** narrows every lens to the ideas that need you, are late or are not
started. An idea opens in the same panel as a task, with a Plan tab for its plan and only
the actions its state offers, such as scaffolding a shaped idea into an epic and its tasks.
Tasks also shows each task's horizon as a ◇ chip and can group and filter by it. See
[Planning](plan.md). With the [unified workflow](unified-workflow.md#features-ideas-roadmap-and-timeline)
on, Plan is called **Features**, its Horizons lens is **Roadmap**, it lists epics
created directly (tagged *No plan*) beside ideas, and it works on *All workspaces*, a
section per workspace.

### Flows: the steps a ticket goes through

**Flows**, under *Queue* in the rail, draws the process agents follow on a ticket and where
each ticket is in it. To change one, open a stage and press **Edit** (or `E`). Staple's own
flow is protected: **Duplicate to edit** makes a copy that is yours.
[Agent flows](flows.md) builds one and follows a ticket through it.

- Add a stage from the row over the diagram, by dragging it or pressing it, and draw a line
  from a stage's handle to where its outcome goes. Everything has a field in the panel too.
- **Save draft** keeps your changes. Agents follow the published version until you publish.
- **Test draft** runs it against tickets you already finished and says which it would refuse or
  send another way. Select one to see its path on the diagram and why. Unsaved changes are saved to the draft first;
  the test itself writes nothing.
- **Publish…** asks what changed and which active tickets move to the new version. Finished
  tickets keep the one they were done under. It also says what the last test found.
- **Versions** compares any two, and brings an older one back as a draft.

An agent can propose a version. It waits in a purple strip over the diagram, where you
**Review and publish…** it or **Dismiss** it. On a phone you edit the stages as a list.

## 7. Open a task

![An open task with its tabs and Properties](../site/static/img/screens/detail-light.webp)

Select a task to open the drawer on the right. The first three lines give you
the title, the status with a short explanation and the next action, then the
key facts. Select a fact such as priority to change it. **Properties** opens
the full list below the facts and remembers whether you left it open.
**Expand to full screen** puts Properties in a right-hand column instead.

The primary action changes with the task. You can start work, mark it done,
reopen it or take it over after 30 minutes of inactivity. On an open milestone,
**Show in Milestones** takes you to the list where you can edit its work.

On desktop, as the title scrolls away, the 48px bar shows the status, number,
title and primary action. The tabs stay just below it. Review requests, refused actions,
holds and other notices appear together above the tabs. For a linked session,
look here for the masked session code and checkpoint. **Last session** means
the attempt has ended. Usage totals can include work on other tickets.

**Overview** replaces **Details**. A task has seven tabs. An epic with a plan
adds **Plan** after Overview. An unpromoted idea starts on Plan and skips Overview.

| Tab | What you can do |
| --- | --- |
| **Overview** | Read the description, criteria, stage in its flow, latest worklog, blockers, code and latest comment. |
| **Plan** | Check the schedule, decisions and proposed work where a plan exists. |
| **Activity** | Write a comment at the top. Events and comments start newest first. Your preferred order is remembered. An unsent comment stays with this ticket for the browser session and clears when sent. With the [Retract mistaken output](configuration.md#labs-experiments) experiment on, **Retract** on a comment asks for a reason and takes it out of what agents read; on a task that has been through a review it warns first that a decision the comment may record stands. **Show retracted** lists what was taken back with who, when and why, and **Restore** brings one back. An actor's name opens **Retract their work…**: everything they wrote from the day of that line on, or in the window you set, taken back [in one go](cli.md#retract-an-actors-work) after a preview. |
| **Documents** | Read a document, compare revisions or restore a version. With the Labs experiment *Retract mistaken output* on, **Revert** goes back to a revision and asks why, and a document can be retracted: agents, search and the plan stop reading it. **Retracted** lists those with who, when and why, and **Restore** brings one back if it still fits the ticket ([the rules](cli.md#take-a-document-back)). |
| **Files** | Images load as you scroll through the grid. Open an image in the lightbox or a supported file in the preview panel. Tab stays inside the viewer. Escape closes it and returns focus to the file. |
| **Connections** | Follow parent and child tasks, dependencies, pull requests and issues. Old **External links** and **Map** links still take you to the matching section or map here. |
| **Time** | Compare estimates with actual work and check the [forecast](budget-and-estimates.md). |
| **For agents** | Inspect and copy the ticket context and check its estimated size in tokens. |

Use **J** for the next task and **K** for the previous one. The same tab stays
open when available. Otherwise the next task opens on its first tab. On the tab
strip, arrow keys move focus and Enter or Space opens the focused tab. The drawer
remembers how far you scrolled in each tab during your visit. Full-screen Graph
and a record page's Map keep their own keyboard controls.

**On a phone**, use Back, the list position and the arrows at the top. **More**
holds tabs that don't fit. Properties opens from the bottom. The bottom dock
keeps the primary action, **Write a comment** and **More actions** within reach.
The comment button opens Activity with the cursor in the box. A refused action
appears just above the dock controls.

When approval is pending, **Approve…** in the dock takes you to the review
checklist. Choose which tasks to release, approve all of them or send the work
back with a note. See [Approval gates](approval-gates.md).

With the `retraction` [Labs experiment](configuration.md#labs-experiments) on, `⋯`
also has **Void…**, for a ticket, epic or idea that should never have existed. It shows
what goes with it and what changes elsewhere, or what stops it, and asks for a reason.
A voided ticket leaves every list and count, and opens from its link with who voided it, when and why, and **Restore**.
On an epic that Scaffold made, `⋯` has **Undo scaffold…** too: it voids the tasks the scaffold made
and makes the epic an idea again, at the same address ([Undo a scaffold](plan.md#undo-a-scaffold)).
**Show voided** (⊘, beside Done on Tasks and beside the filter on Plan) lists what was voided above
the rest, each with a badge and who, when and why. On a phone it is the last row of Tasks' Filter
menu and beside Plan's open filter (with the unified workflow, in Features' **⋯** menu). It is off each time the page loads,
and is there whether or not the experiment is on. With the unified workflow, Features lists the
voided epics with no idea behind them there too.
To drop real work, cancel it instead ([Void a mistake](cli.md#void-a-mistake)).

With the [unified workflow](unified-workflow.md#a-features-or-a-milestones-page)
on, choose **Open full view** (Cmd/Ctrl+Enter) on a feature or milestone. Its page
opens on Overview and fills the content area with its track, figures and tabs.

The open ticket is part of the address, so a link opens it directly:
`?issue=APP-12`, or `?ws=app&issue=APP-12` to name its workspace. The ticket
stays open through a reload, Back closes it, and a ref that does not exist shows
*not found* instead of an empty drawer.

## 8. Watch autopilot runs

*Autopilot* lists every [autopilot run](runs.md): the ones running now, then the
earlier ones. Pick one to see it in full: its name, what it is working on now and
whether a driver is attached, its limits (tickets, time, usage) and how far along
it is, each ticket it took with how that went, and what it will take next.
The milestone owner's run also shows the goal criteria. An ended run opens with why it
ended and the one thing to do about it. **Pause**, **Resume** and **Stop** are on
the run. Every run has its own address (`?view=autopilot&run=<run id>`), and every
ticket it names opens from there.

For a [shared milestone](runs.md#run-a-milestone-across-workspaces), expand
one group to see the live runs in each stream, including runs on stream
epics. **Pause all** and **Stop all** act across the workspaces. **Tickets
taken** shows which contracts were still speculative at pickup.

In the **Overlap** panel, check the tickets and shared files. **Defer**
asks one agent to checkpoint and release at its next handoff. **Proceed
anyway** lets both continue without another warning for this pair and
these files. Only a person can choose. Neither action stops a session.

When several workers run on the same epic or milestone in a workspace, *Running now*
shows its title once. Select a worker underneath to see its ticket and control just that
run. In the rail they are one line, "3 at work", that opens this page. **Pause all**, **Resume all** and **Stop all**
apply to the live workers under that title. If the workers change before you
confirm a stop, check the new list and try again.

Shared progress counts each current leaf ticket once, including work finished
before a worker joined. Cancelled tickets are left out. **History** shows when
workers started and stopped, their tickets, failures and retries. Pick an entry
to open that run. Earlier workers stay with the same initiative. Queue runs
stay separate.

While a run is live, a dot marks *Autopilot*
on the icon rail. On a phone a chip in the top bar says how much is live: tap it for what each
run is doing, what is next in the queue and every run. When a run stops, open pages say why and link to what needs you and to
the run. Agents start runs; the web UI watches, pauses and stops them.

## 9. Workspaces and adding one

*Workspaces*, first at the foot of the rail, is this computer's list of workspaces
(`?view=workspaces`). The top bar reads *This computer › Workspaces*, or the
computer's name (*devbox › Workspaces*) when the page is open from another device,
so you always know whose folders you are looking at.

- **Needs attention** comes first: a workspace whose folder is not where it was
  (*Folder not found*: nothing is removed, since an unplugged drive looks the
  same), one another computer's list has that is not here yet (*Not on devbox*),
  and one whose database cannot be opened. **Locate…** points staple at where the
  folder is now.
- **On this computer** lists the rest: the path (shortened in the middle, so the
  folder's own name stays whole), its sync state (a click opens its sync
  settings), what waits in its Inbox, its open tasks and its last activity.
- A row's `⋯` menu opens it, copies its path, or **Remove from list…**, which
  asks inside the row and says what stays: the folder and its tasks are never
  touched, and you can add it again. A workspace that still syncs from this
  computer is disconnected in its sync settings first. If you remove the
  workspace you are looking at, the page moves to *All workspaces* and a corner
  notice offers **Add it back**.

With no workspace on the list, the page is *Add your first workspace*: **Add a
folder**, or create one without a folder, find the ones already in a folder, or
join from a teammate's link.

**Add workspace** (the top bar's button on this page, the switcher's *Add
workspace…*, `N` on the page, or `⌘K`) opens a dialog with four tabs. Bare
`staple` run in a folder that is not a Git repository opens the page here with
the dialog on *From a folder* and that folder already chosen, its preview on
screen; nothing is written until you confirm.

- **From a folder.** Browse the folders of the computer that runs staple, or type
  a path: `~` is that computer's home folder and Tab completes the folder name.
  Only folders are listed, never files, with a word for what each one is: *Git*,
  *Workspace*, *Older workspace* (tasks kept in `.tasks`), *On your list* or *No
  access*. Choosing a folder shows what adding it would do before anything is
  written: a new workspace lists the files it will create (with the `.gitignore`
  that keeps the database out of Git on by default), its name and its prefix; an
  existing one is added to your list as it is. An older `.tasks` workspace is
  added where it is, and moves to `.staple/staple.db` only if you tick *Move it
  to .staple/staple.db*. A Git worktree or a folder inside another workspace
  points you to the workspace it belongs to (*Make this folder its own
  workspace* is still there for a nested one). `/`, your home folder and the
  folders inside staple's own folder are refused, the same as `staple init`
  refuses them. From
  another device the browser says *Folders on devbox*, because the folders are
  the host's, not your phone's.
- **Without a folder.** A workspace staple keeps in its own folder, for work not
  tied to a project.
- **Find in a folder.** Search a folder, six levels deep, for workspaces that
  already exist, then tick the ones to add. **Stop** ends a search early;
  adding changes your list only.
- **From a link.** Paste a teammate's share link to join their workspace
  ([cloud sync](cloud-sync.md)).

If the folder changed between the preview and your confirmation, staple refuses
and shows the folder again rather than doing something you did not see. On a
phone the dialog is a full-height sheet in two steps (choose the folder, then
review and confirm), and its tabs read *Folder*, *No folder*, *Find* and *Link*.

## 10. Analytics and Usage

**Analytics** is about the whole computer: what agents delivered across every
workspace, the return on your AI spend against hiring, and, under its *Estimates*
lens, how long work really takes against its estimate. See [Analytics](analytics.md).

**Usage** is about this computer. It shows each agent's turns, tokens and cost over
the last 7 days, the tickets each one is working, and your provider limits with
whether your pace keeps a reserve. [Budget and estimates](budget-and-estimates.md)
covers the limits and [where the token and cost figures come from](budget-and-estimates.md#7-see-what-agents-used).

## 11. Settings

Open **Settings** from the foot of the rail (in *More* on a phone), or `⌘K` then
*Settings*.

- **This computer:** *General* (the default port, whether a browser opens, *Workspace
  on open* — defaulting to the last workspace this browser used, or settable to
  *All workspaces* or a specific workspace — and *Your name*, which Approve and
  Request changes clicked in a [view in an agent's thread](mcp-apps.md) are
  recorded under), *Updates* (this computer's version and how it stays
  [current](updates.md)), *Integrations*, *Plugins* and *Usage*. Open **Usage → Agent hooks**
  to check delivery on this computer, change a client between Observe, Assist and
  Autopilot, and expand it for setup and recovery. [Budget capture](budget-and-estimates.md) has separate controls.
  On a desk Settings opens here, on *General*; a phone opens on the list.
  - [Plugins](plugins.md) lists what’s installed on this computer. Open a row
    to see what it adds, which workspaces allow access and whether it needs
    attention. **Turn off** asks for confirmation and keeps saved links.
    Copy the other commands to a terminal to review changes there.
  - *Navigation* puts the pages of the menu in your own order: drag a row by its handle, or
    use its arrows (Alt-↑ and Alt-↓ also work). The rail, the phone's tabs and *More*, and
    the palette's *Go to* list follow at once. *Inbox* is always first, the next three pages
    are a phone's tabs, and nothing can be hidden. On a phone the same list is under
    *More → Edit*, and `⌘K` finds it as *Customize navigation*. The order is saved for this
    computer, so every browser and phone that opens its staple shows it; another computer
    keeps its own. *Reset to default* undoes it.

    ![Settings on its Navigation page: the pages in one list with drag handles and arrows, a Phone tab mark on the first three, and the line where the rail's second group starts](../site/static/img/screens/settings-navigation-light.webp)

- **Workspace:** *Statuses* and *Task types* (rename, add, reorder; turn on
  milestones here), *Projects* (add, rename, re-point or remove one), *Queue* (the queue's advisory or strict policy) and *Flows*, for
  the workspace you pick in the row under the heading. [Planning](plan.md) has no
  switch: every workspace has it.
  - *Flows* holds the [`flows.*` settings](configuration.md#workspace-settings): the
    [flow](cli.md#agent-flows) the workspace and each task type follow, what a new flow
    starts with, the gates every flow keeps, whether a review with no known session
    counts, which ticket rows show the stage, and who publishes. Each says who changed
    it last and when. Only flows with a published version can be chosen.
- **Sync & sharing:** *Workspace sync* (that workspace's [cloud sync](cloud-sync.md)),
  *Members*, *Sync overview* (how each workspace on this computer syncs; adding
  and removing them is on the *Workspaces* page, which it links to), *Workspace
  list backup* and *Your computers* (every computer signed in to your sync service).
- **Experimental → Labs:** features you can try before they are part of staple for
  everybody ([Labs experiments](configuration.md#labs-experiments)). The page has two
  groups. *This computer* holds experiments stored on this computer only. *Workspace*
  holds experiments synced to everyone in the workspace you pick beside it, or in
  each workspace with *All workspaces*, where every experiment is listed once with a
  switch per workspace. Each row has a stage tag (*Experimental* or *Beta*) and its
  switch, with who changed it last under the switch. Its *Details* say what changes
  when it is on, what happens to what it made when it is off, when a change takes
  effect, where it is stored, and the `staple labs` command for it. The nav item
  shows how many are on. Turning one off keeps everything it made.
  - In a workspace shared with other members, a change asks first, naming the
    members and devices it reaches.
  - A row may also show one of these: *Paused* while an experiment it needs is off;
    locked with *Set by server environment* while `STAPLE_LABS` forces it; *On at
    next start* or *Off at next start* for one that is read when staple starts and
    was changed since; or amber *Differs on two
    devices* after two devices changed it offline, with one button that keeps this
    device's value and one that takes the other's (such as *Keep on* and *Turn off*).
  - A change from the CLI, another tab or another device appears within one refresh.
  - With no experiments the page says so. Experiments that recently became part of
    staple or were removed are listed under *No longer experiments*.
- **A view that belongs to an experiment** appears in the rail, the More sheet and the
  palette only while the experiment is on, and wears its stage tag (*Experimental* or
  *Beta*) beside its name in the top bar; the tag opens its row in Labs. A link to it
  while it is off opens a calm locked page that says what is kept, with *Open Labs
  settings* and, when it is on in another workspace, *Go to* that workspace. It never
  redirects. On *All workspaces* it shows
  only the workspaces where the experiment is on, with one line naming the ones it
  leaves out. This version has no such view yet.
- **This version's experiment** is *Unified workflow*, under *This computer*: it
  organises the web UI as Tasks, Features and Milestones. See [Tasks, Features and
  Milestones](unified-workflow.md).

## Next

- [Tasks, Features and Milestones](unified-workflow.md): the unified workflow experiment.
- [Analytics](analytics.md): what the work delivered, the return on AI spend, and estimate accuracy.
- [Budget and estimates](budget-and-estimates.md): estimating tickets, and the Usage view.
- [Several repositories](hub.md): one page over every workspace.
- [Configuration](configuration.md): every setting the Settings sheet edits.

Going deeper: [the web UI in detail](../design/web-ui.md) covers every control,
cue and route.
