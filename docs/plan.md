---
title: Planning, from idea to shipped
sidebar_label: Planning
description: The layer above the tracker. Capture ideas, shape them into plans, schedule them on horizons, scaffold the epic and tasks, and follow the work until it ships. Part of every workspace.
---

# Planning, from idea to shipped

> [!NOTE]
> **Part of every workspace.** There is nothing to turn on: a new workspace starts with it, and
> one made by an older build is set up the next time it is opened.

Planning covers the part of the work that comes before tickets. An **idea** holds a plan while
you are still deciding. A **horizon** groups ideas into a delivery slot, such as Now, Next or a
dated release. When an idea is ready, **Scaffold** turns it into an epic with its tasks, and the
horizon tracks that work as a milestone until it ships.

The four things and their jobs:

| Thing | Job |
|---|---|
| Idea | A plan you are still thinking about. It has its own number, `I-STA-12`, no ticket number, and never shows up as work. |
| Horizon | A column of planned work. Every horizon is a [milestone](milestones.md), so it has progress, a state and a place in the queue. |
| Epic and tasks | The executable work, made from the idea's plan. Agents pick them up like any other tickets. |
| Milestone | Delivery tracking. A horizon's milestone counts its work, the planned work in its ideas too, and reads shipped when all of it is done. |

> [!TIP]
> **Features, in the unified workflow.** With the [unified workflow](unified-workflow.md) Labs
> experiment on, the web UI calls this page **Features** and its Horizons lens **Roadmap**. An idea
> and the epic it becomes are one *feature* with one page from Raw to Shipped, an epic created
> without a plan is a feature too (tagged *No plan*), and the page works on *All workspaces*, a
> section per workspace. A person can put such an epic on a horizon
> (`staple idea set <epic> --horizon H --person`, only while it is on). Otherwise the CLI, the
> agent tools and everything below are unchanged.

One idea moves through these states. Each state offers only the actions that fit it, on every
surface (the page, the CLI and the agent tools):

```mermaid
stateDiagram-v2
    state "An idea" as idea {
        [*] --> raw: capture
        raw --> exploring: start exploring (person), or any plan write (anyone)
        raw --> shaped: mark shaped (person)
        exploring --> shaped: mark shaped (person)
        shaped --> exploring: back to exploring (person)
        shaped --> started: Scaffold or Adopt
        exploring --> started: Adopt (stays exploring until marked shaped)
        started --> shipped: all its work done
        exploring --> shipped: delivered outside the tracker (person)
        shaped --> shipped: delivered outside the tracker (person)
        raw --> dropped: drop (person)
        exploring --> dropped: drop (person)
        shaped --> dropped: drop (person)
        dropped --> raw: restore (person)
    }
    state "A horizon" as horizon {
        state "planned" as h_planned
        state "active" as h_active
        state "shipped" as h_shipped
        [*] --> h_planned: created (person)
        h_planned --> h_active: holds open work
        h_active --> h_shipped: all its work done, every idea on it shipped
    }
    note right of horizon
        Shaping, scheduling and planned dates are the person's call;
        an agent may propose shaped
    end note
```

Steps marked (person) are the person's. Restoring a dropped idea can return it to raw,
exploring or shaped: to raw only while it holds no horizon and no planned dates (a raw idea has
neither), to shaped only when its plan passes the shaped gate. The Plan view restores to
exploring. An idea that was made more complete while raw (below) never reads raw again: restored to
raw, it reads exploring. A horizon's state follows the work on it.

## 1. Where it comes from

Every workspace has planning. `staple init` sets a new one up with the `idea` and `milestone`
kinds and two undated horizons, Now and Next; so does `staple init --global`. Horizons are
milestones, so Now and Next take the workspace's first two ticket numbers and the first task you
file is the third.

A workspace that does not have it yet is set up the next time anything opens it: one made by an
older build, one where planning had been turned off, a clone of a repository and a workspace made
to join a shared one. A connected workspace whose device is not bound yet waits for its next sync.
Two devices that set the same workspace up before hearing of each other make the same Now and
Next, and a device that joins a shared workspace which already has horizons gives up the Now and
Next it made for itself, unless you had already put something on them; one you kept under a name
the shared workspace already uses is renamed, such as `Now (before joining)`.

The one exception is a workspace whose issues already use an `idea` kind of their own for other
work. Planning reserves that kind, so it is not set up there, and its commands, tools and the Plan
view say why. Those issues are kept as they are.

### The toolbar

**Plan** has one toolbar. Its tabs choose the lens: **Ideas** and **Horizons**, each with its
count, and **Timeline**. **Show only** narrows every lens to **Needs you** (ideas whose next
step is yours, such as questions to answer), **Late** (late and not shipped) or **Not started**.
Each pill shows how many ideas it keeps and is left out when that is none; press it again to
turn it off. **Filter the plan…** keeps the ideas whose titles hold what you type. Both keep each
match's parent ideas and fold nothing away, and a lens left empty offers **Clear filter**.

## 2. Capture an idea

Open **Plan**. In the **Ideas** lens, type in **Capture an idea…** at the top of the Raw list and
press Enter. On Horizons and the Timeline, **+ Idea** opens the same field: the idea lands in
Raw, you stay on the lens you are on, and **View** takes you to it. The idea starts **raw**. It
is not a task: it never appears in Tasks, the queue or an agent's `next`, and it takes no ticket
number. It takes an **idea number** instead, `I-<PREFIX>-<n>` (`I-STA-12` in a workspace whose
tickets are `STA-n`), from a counter of its own. The number shows beside the idea's title on every
lens and in its panel, and every surface finds the idea by it: the CLI, the agent tools, the page
(type it in the plan's filter, or open `?ref=I-STA-12`) and the hub, which reads the workspace
from the prefix. In its own workspace `I-12` is enough, as `12` is enough for `STA-12`.

```bash
staple idea new "Gift cards at checkout" --brief "Buyers pay with a card balance, alone or split with a card"
staple idea ask I-STA-12 "Do gift cards expire?"
```

Agents capture ideas as well. What they file as an idea and what as a ticket, and how an idea
matures, is in [Idea or ticket](#idea-or-ticket).

### Idea numbers

- **Permanent.** A number is never handed out twice, not after the idea is promoted, scaffolded
  or dropped.
- **Kept after it becomes an epic.** Scaffold and Promote give the record a ticket number, and
  the idea number stays with it: the panel reads `STA-40 · I-STA-12`, and `I-STA-12` still opens
  it, on this device and on every other one.
- **Like ticket numbers across devices.** Two devices that capture ideas offline can both mint
  `I-STA-12`. The one captured first in the shared log keeps it; the other device renumbers its own
  idea to the next free number, with a comment saying so, and the old number keeps naming it
  there. Nobody is asked to resolve anything.
- **Ideas from before.** Ideas captured before idea numbers existed are numbered in the order they
  were captured, the next time the workspace is opened or synced. Records already
  promoted get the number they keep beside their ticket number.

### A ticket that should have been an idea

A brainstorm filed as a ticket, or a new capability somebody found while working a ticket and
filed as work, can become an idea after the fact:

```bash
staple idea convert STA-287
```

The same record becomes a raw idea at the end of the plan, with the next idea number. Its comments,
documents, files and history stay, and `STA-287` still opens it, on this device and on every other
one (`staple show` prints `I-STA-14 · was STA-287`). Its children become its sub-ideas, each the
same way. A parent that is ordinary tracker work is left, because an idea's parent is an idea.

Only a ticket nobody has started converts. It is refused, with every reason, when the ticket or
anything under it is checked out or leased by this device, was ever started, is done or cancelled,
waits behind a review gate, has work on a recorded branch, blocks or waits on other work, is in the
pickup queue or a milestone, is linked to an idea, or still holds a stand-in number sync has not
settled. Agents use it too (`convert_to_idea`).

If another device starts, queues or moves the ticket before it hears of the conversion, every
device ends with the same record, an idea that still holds that checkout, queue place or parent.
Release, dequeue or move it by hand.

An idea opens in the same panel as a task. Its **Plan** tab holds the brief, the plan sections,
open questions and decisions. Connections, Documents, Files, Activity, **For agents** (the
payload an agent reads) and **Time** sit beside it. Sub-ideas go under a parent with **Part of**.

## 3. Explore it

Move the idea to **Exploring** while questions are open: press **Explore** on its Raw row, drag
it to Exploring, or use its ⋯ menu. An exploring idea can reserve a horizon (it stays in the
Ideas lens with a ◇ chip such as ◇ Next) and get planned dates. Ask questions, answer them,
record decisions. Agents help here: they can add questions, answer them and fill in the plan.

**Working on a raw idea explores it.** Whoever makes a raw idea more complete moves it to
exploring, you or an agent: writing a plan section or a breakdown row, asking, answering or
deferring a question, recording a decision, or linking research. Capturing it (an import
included) and editing its title or brief do not. Nothing moves an idea to shaped on its own.

An exploring card says what shaping still needs (**To shape:** …), how much of the plan is
written (`7/10 written`, the required sections first on its meter), its open questions and the
horizon it is aimed at. Once the plan passes the gate it offers **Mark shaped**.

**An agent may propose shaped.** When the plan passes the gate, an agent can propose the idea
shaped (`staple idea propose <ref> --note "why"`, or `update_idea` with `propose_shaped`). The
idea's card and its panel then say **proposed shaped**, it shows under **Needs you**, and its
panel says who proposed it, when and why. **Accept shaped** marks it shaped in one action (held to
the gate, so it waits if the plan was emptied since); **Dismiss** sets the proposal aside. At the
terminal: `staple idea set <ref> --maturity shaped --person` accepts it and
`staple idea set <ref> --dismiss-proposal --person` dismisses it. Any maturity move you make, and
marking it delivered outside the tracker, settles the proposal. A raw card that was proposed shows
**Accept shaped** in place of **Explore**.

## 4. Shape it

An idea is a plan an agent can build from. The **Plan** tab has ten sections:

- **Goal**★
- Context and constraints
- Decisions
- Open questions
- **Task breakdown**★, a row per task with a key, title, estimate, what it depends on, when it
  is done, an owner and notes
- **Acceptance criteria**★
- Dependencies
- Out of scope
- Risks
- Sources and files

**Mark shaped** works only when the plan passes the shaped gate:

- a goal, acceptance criteria, and at least one breakdown row, every row with a title. A parent
  whose work is its sub-ideas needs no rows of its own: one sub-idea that is not dropped stands
  in for the breakdown;
- no two rows with one key, no row depending on a key the breakdown does not hold, and no
  depends-on cycle (a cycle is named by its rows, `1 → 2 → 1`);
- every open question answered or **deferred**, which leaves it open on purpose.

The Plan tab opens on **Where it stands**: a checklist of what the gate still asks for, the
required sections already written ticked, and the open questions with **Answered** and
**Defer**. Under it are the properties (Horizon, Part of, Planned) and a row of chips, one per
section, that scroll to it. The breakdown is a table (#, Task, Est., After); a row opens in place
to edit, and **+ Task** adds one. Sections not written yet wait as chips on one line.

A row without its own "done when" **inherits** the plan's acceptance criteria. The plan shows
that, and when the task is created it carries the label `acceptance-inherited` until someone
writes a sharper one.

A shaped idea moves from the Ideas lens to **Not scheduled** at the top of the
**Horizons** lens. If someone later edits it so it no longer passes, it stays shaped and reads
**shaped · plan incomplete**, with Scaffold held back until the plan passes again.

A plan you already have as a file comes in whole. In the Plan view, **Import** on the toolbar
(any lens) takes a `.md`, `.html` or `.jsx` file: a plan written in Markdown, or a chat export or a
design you kept from ChatGPT or claude.ai. Pick the file and the stage it starts at, then press
**Import**. Nothing is imported until you do. From a terminal:

```bash
staple idea import plans/gift-cards.md --maturity exploring --person
staple idea import exports/passkeys-chat.html
```

The original is attached to the idea under **Files**, unchanged. A Markdown file maps to the
idea's sections: the first `#` heading is its title, the text before the first `##` its brief, and
the headings and task tables fill Goal, Task breakdown, Acceptance criteria and the rest; the
import lists anything it kept under Context because it did not fit the section it was in. An HTML
page gives the idea its title (the page's `<title>` or first heading), a JSX file its file name,
and the rest stays in the file. Any other kind of file is refused and nothing is written.

**Let an agent classify it** is the default stage. The idea starts raw, and its next step,
*to classify*, asks an agent to read the file, fill the plan from it (which moves the idea to
exploring) and propose it shaped once it passes the gate, or leave it raw when it is only a raw
thought (`staple idea set I-STA-12 --classified`). Agents find the step on the idea
(`nextStep` in `get_idea` and `list_ideas`, `step` in `staple idea show`, *(to classify)* in
`staple idea ls`), whether or not it is on a horizon; a pickup's plan steps list it only while a
horizon carries it (a sub-idea of a scheduled idea). A file over 256 KiB keeps its bytes on the
device that imported it, so classify it there. Pick **Raw**, **Exploring** or **Shaped** instead and no agent is asked; shaped is held
to the shaped gate. An imported idea has no sub-ideas
yet, so importing straight into shaped needs breakdown rows; import a parent as exploring, add
its sub-ideas, then mark it shaped.

#### Plan files already in the workspace

Plans you already keep in the repository show up in a tray. Open **Import**, then **Plan files in
this workspace…** under the form. The tray lists the plan files under the workspace root (the
folder that holds `.staple/`): Markdown files in the root, and every `.md`, `.html` and `.jsx`
under `plans/`, in any case, so `Plans/` counts too. It leaves out README, AGENTS, CLAUDE,
CHANGELOG, CONTRIBUTING, LICENSE and the like, anything whose name starts with `_` (templates),
`assets/` folders, handoffs (`Handoffs/`, `handoff-*.md`), hidden folders and `node_modules`.

A folder below `plans/` that holds an `assets/` folder is one plan when it has a main file: the one
named for the folder, else `plan`, `index` or `readme`, else its only Markdown file. The main file
becomes the idea, and every file in the folder is attached with it. A folder of several plans that
share an `assets/` folder lists each plan on its own. A plan whose status reads done,
completed or implemented (front matter `status:`, a `Status:` line or a `## Status` heading near
the top), or that sits
in a `done/`, `completed/` or `implemented/` folder, is marked **done**. **Select all** leaves done
plans out.

Each file is in one of four groups, matched by its path and its content hash:

| Group | Means |
|---|---|
| **New** | No idea came from it |
| **Changed since import** | An idea came from this path, and the file has changed since. **Import again** makes a new idea |
| **Imported** | An idea came from it as it stands, at this path or with the same content at another one. If two ideas came from it, as two devices importing it offline make, the row names both |
| **Ignored** | You ignored it (this path, or this content). **Unignore** lists it again. Importing a file's content ends an ignore of it, on every device |

**Import** takes one file, **Import selected** takes the ones you ticked (all or none), and
**Ignore** hides one without importing it. An import works like an uploaded file: no stage chosen,
so an agent classifies it. Nothing is imported until you press one of these. Opening the tray only
reads the files. Agents cannot import or ignore plan files.

**Change** beside *Looking in* edits where the tray looks: repo-relative paths, one per line, in
the workspace setting `plan.discoveryPaths` (default `*.md` and `plans/**`). `*` matches within a
folder name and `**` matches any depth. A plain path is that file, or everything under that folder.
The paths, the imports and the ignores sync to every device, and each device reads its own
checkout. Ignores from two devices both land, even when their checkouts differ.

```bash
staple idea files                                # list them, with their group
staple idea files import plans/passkeys.md plans/sso --person
staple idea files ignore roadmap.md --person
staple settings set plan.discoveryPaths '["*.md", "plans/**", "docs/superpowers/plans/**"]'
```

### Sub-ideas and blockers

An idea can wait on another one. Under **Blocked by** on its Plan tab, add the idea it waits on by
its number (`I-12`); the list also shows the ideas that wait on this one. From an agent or the
terminal:

```bash
staple idea block I-STA-7 I-STA-3      # I-STA-7 waits on I-STA-3
staple idea unblock I-STA-7 I-STA-3
```

MCP `update_idea` takes the same edges as `add_blockers` and `remove_blockers`. An idea cannot wait
on itself, on an idea above or beneath it (a parent's work already holds its sub-ideas'), or on one
that already waits on it. Lines in the **Dependencies** section that name another record (`C2`,
its ticket number) still count, as they always did: the plan step waits on them and the Timeline
draws them. Only a **Blocked by** edge holds Scaffold back.

A sub-idea and its parent can be at different stages and on different horizons. A shaped sub-idea
can be scheduled on any horizon while its parent is still being explored (SSO on Now still being
worked out, its passkeys sub-idea shaped and parked on Next). It is not built yet, though: until
**every idea above it is shaped** and **every idea it waits on has shipped** (or been dropped), it
reads **shaped · waiting on parent** (or **waiting on blockers**), and Scaffold and Promote are
held back with the reason. An idea above it that is dropped holds it too, until the sub-idea is
moved out or the parent restored. A sub-idea also waits on what its parent waits on. A parent's own
Scaffold leaves a held sub-idea for its own turn and its preview names it; the parent's plan step
waits for it as for any sub-idea that waits.

If a parent goes back to exploring, or is dropped, after its sub-ideas were scaffolded, nothing is
cancelled. Their epics read **parent not shaped**, and each of their open tickets is flagged in its
detail and in `staple show`: "its parent idea "SSO" went back to exploring since this was scaffolded".
The flag goes away when the parent is shaped again.

## 5. Schedule it on a horizon

The **Horizons** lens is an outline: **Not scheduled**, the shaped, started and shipped ideas
with no horizon, then a section per horizon. Drag a shaped idea onto a horizon's section, or use
its ⋯ menu. While you drag, a rail of targets pins to the top so a far horizon is in reach, and
only the places the idea's state allows light up. Dragging takes a mouse or a pen and a Plan area at least
760 px wide; otherwise use the ⋯ menu.

Give a horizon a date (**add a date**) and it becomes a release line: it shows on the Timeline
and in **Milestones**, and ideas planned past it are flagged. A horizon without a date is a
grouping you chose, like Now or Next. It keeps the same lifecycle but stays out of the
Milestones list.

You never add an idea's work to the horizon's milestone by hand. The work of every idea on a
horizon is the milestone's membership, so moving the idea moves its work. A ticket you put in a
milestone yourself stays where you put it.

Add a horizon with **+ Horizon** (on a phone, at the end of the outline); rename, date and remove
it from its header and ⋯ menu. Each horizon has its own name, in any case, so
`idea ls --horizon <name>` and `list_ideas` know which one you mean; they list what the horizon carries, sub-ideas
following a parent on it included, and the dropped ideas scheduled on it. Removing one leaves its
ideas with no horizon. A horizon that still holds open work, or sits in the queue, cannot be
removed until you move that work or take it off the queue. The refusal names what to move.

Each section folds with its chevron, **Not scheduled** too once it holds ideas. **Collapse all**
or **Expand all**, beside **+ Horizon**, folds or opens every section at once. Where the Plan area
is narrower than 900 px it is a small text button at the right end of the outline's first line.
This browser remembers your folds for each workspace. Until you fold one, a shipped horizon
starts folded and the rest start open. While **Show only** or the filter is on, nothing folds and
the button is held; your folds come back when you clear them.

A task's horizon chip in **Tasks** opens this lens on that horizon: the page scrolls to its
section, opens it for that visit and outlines it for a moment. Your remembered folds do not change.
Folding that section closes it again; folding another section leaves it open. **Collapse all**
counts it as open, and pressing **Collapse all** or **Expand all** applies to every section.

### Finish and archive a horizon

A horizon you are done with can be **archived**: its ⋯ menu offers **Archive** once nothing on it
is left open. It leaves the Horizons lens for **History**, reached from the line `History · N
archived` at the end of the outline, and stops being a place work can be moved to. What it
carries stays on it. Archive is held back, with the reason under it, while the horizon is in the
queue, waits for your approval, or holds an idea that has not shipped. Restore it from History.
If work comes back to an archived horizon it shows on the outline again until you restore or
re-archive it.

With the unified workflow on, Features › Roadmap goes further: a finished horizon leaves the
Roadmap as soon as it ships, onto one line with **Archive all** and **View in History**. While a
filter is on, Archive all archives the ones shown; a queued one is skipped and the line says
`Archive 2 of 3`. **Finish horizon…** in a horizon's ⋯ shows only what is left on it, with
**Move remaining to…**; the page says the horizon is finished only when the server does. Removing
a horizon asks first, says how many features lose it, and offers Archive instead; what shipped on
it is then listed in History under *Shipped without a horizon*. A new horizon
whose name an archived one holds offers to rename the archived one (`Q3 · Sep 2026`) or restore it.

### How a horizon reads

A horizon reads the same in three places: its section in the **Horizons** lens, its drawer, and
the **Plan** line of its section in **Milestones**. Each shows the same header and the same outline.

The header gives the name and date (`Mar 5, 2027 · in 99 days`); a bar split into done, open
and planned work with its percentage, **Needs you: n** when n of its next steps wait on you, and
its late, not started and shipped counts; then `3 ideas (+1 parent) · 2 members`, the ideas on
it with parent ideas counted apart and the tickets in its milestone, and its ideas by state
(`1 shipped · 1 started · 1 exploring`).

Each idea is a row: **Idea** (with late or not started), **Progress** (a bar, or the state in
words such as *Shaped · 9 planned*), **Next** and **Planned** (`Nov 10 – Jan 9`). A parent is a
group with its sub-ideas indented under it. Next says what the idea needs, in a few words:

| it reads | meaning |
|---|---|
| starts Dec 1 / waits on Audit trail | shaped, not its turn yet: its planned start is later, or an idea it depends on has not shipped |
| ready to scaffold | its turn has come: an agent can build its tickets |
| needs you: 2 questions | still being explored, with questions for you |
| plan needed | its plan is missing something the shaped gate asks for |
| ready to mark shaped | its plan is complete: mark it shaped |
| to develop | a sub-idea not developed yet |

A sub-idea scheduled on another horizon, or on none, is shown dimmed with *on Later* or
*unscheduled*. It counts there, not here. An idea still being explored that you scheduled on the
horizon shows as a **reserved row**: its state and questions, with no ⋯ menu and no drag. It is
also still a card in the **Ideas** lens. An idea delivered outside the tracker shows *Shipped*
with *outside the tracker*. Two or more shipped sub-ideas under one parent gather into one line,
`3 shipped: …`, which opens to show them.

The arrow keys move between rows and open or fold a group; Enter opens the idea. Below 760 px of
Plan width each row takes two lines, groups start folded, and nothing is dragged. Every number
comes from the server, so the three places always agree. A horizon at `100% incomplete` stays
open and is never folded away.

## 6. Scaffold, or adopt what exists

Open a shaped idea and press **Scaffold epic and tasks**. The preview opens in **Where it
stands**: the epic (this same record, now with a ticket number beside its idea number) and one task per breakdown row
with its estimate, blockers from depends-on and its done-when. Confirm, and it creates exactly
that preview. Each task also gets a context page, so an agent can work it from the ticket alone.
If the plan changed after the preview, the confirm is refused and you preview again.

Each task remembers where it came from. Its detail shows a **from I-STA-4 · row R2** chip that
opens the idea in Plan, `staple show` prints the same line, and its context page opens with
"Scaffolded from idea I-STA-4, breakdown row R2". The page is written once, so it keeps the
number and key they had at scaffold; the chip and `staple show` read them as they stand now, with
the row's key as the breakdown holds it, and "a removed row" once the row is gone from the plan.

```bash
staple idea scaffold <id>                    # preview, prints the fingerprint
staple idea scaffold <id> --confirm <fingerprint>
```

The idea itself becomes the epic and keeps its documents, comments, files and history. Shaped sub-ideas become child epics the same way. A parent with no rows of its own becomes its epic and
its shaped sub-ideas' epics, and no task of its own; a sub-idea still exploring stays an idea and
is not in the preview. Scaffolding again later creates only what is missing: rows written since,
and sub-ideas shaped since, as child epics. A retry never creates anything twice. So when you
shape a sub-idea after its parent was scaffolded, scaffold the parent again (or the sub-idea on
its own). A parent scaffolded with no rows of its own can be scaffolded again while it stays
rowless; once it gains rows of its own, it offers Scaffold again only after a task of one of them
exists, so until then scaffold the new sub-idea on its own.

#### Undo a scaffold

The breakdown was wrong, or the idea was not ready? Undo the scaffold instead of cancelling its
tasks one by one. It is part of the Labs experiment `retraction`
(`staple labs on retraction --person`), and it is yours to do: an agent can only propose it.

```bash
staple idea unscaffold APP-12                                     # what it would take; nothing written, exit 2
staple idea unscaffold APP-12 --reason "wrong breakdown" --person
```

In the web UI it is **Undo scaffold…** in the epic's `⋯` menu, with the same preview and a reason.

- **What goes.** Every task the scaffold made is [voided](cli.md#void-a-mistake), wherever it was
  moved since, and so are the tasks of the sub-ideas scaffolded with it. The epic's plan document
  is [retracted](cli.md#take-a-document-back) and its acceptance criteria cleared, if the scaffold
  wrote them and nobody changed them. The epic also leaves the pickup queue, milestones and dependencies.
- **What comes back.** The epic is the idea it was, shaped, under its idea number, and so is each
  sub-idea. Its plan, horizon, dates, baseline, comments and files stay. Its ticket number still
  opens it.
- **What stays.** A plan document or criteria that somebody changed, and criteria staple has no
  record of writing: a ticket you turned into an idea may have had its own. An epic you promoted yourself
  stays an epic and only loses its tasks, as does one scaffolded before staple recorded who
  promoted it. The preview names each of these.
- **What refuses it.** A task that is claimed, started, done, gated, on a branch or linked to an
  external issue or pull request. Work somebody added under the epic, or under one of its tasks.
  Work the idea was linked to for delivery. Every reason is named, and nothing is written.

Then correct the plan and scaffold it again. The epic takes the ticket number it had and the tasks
are new tickets. The voided ones do not come back: `staple void restore` refuses them and says so,
and restoring the idea or its epic after a void of its own leaves them voided.

Two devices may undo and scaffold one idea at once, offline. Its idea number names it throughout. If
one ends with an idea and the other with an epic, `staple cloud conflicts` asks which it is, and its
number follows your answer.

Two alternatives:

- **Promote to epic** turns the idea into the epic without creating tasks. Break it down as you
  would any epic.
- **Adopt existing work** links tickets that already exist. An idea can link several. An
  exploring idea can adopt too, when tickets already exist for something still being worked out.
  It then reads started, but its maturity stays exploring: you can still mark it shaped, and its
  questions are still asked, answered and deferred.

**Research and POCs are not delivery.** A spike, a proof of concept or a research ticket done while
an idea is still being worked out is linked as exploration work: **Link research or a POC** under
**Research and POCs** on the idea's Plan tab, `staple idea adopt <id> <issue> --research`, or
`start_idea` with `research`. It shows in its own list on the idea (and under Connections), and it
does not make the idea started, count toward its progress or dates, or join its horizon. A raw
idea can link research too, which moves it to exploring. An exploring, shaped, started or shipped
idea can link and unlink research (`staple idea unlink`
removes either kind of link); a dropped idea keeps its research until it is restored, and one that
holds research is restored to exploring or shaped, not raw. Linking an issue the other way moves it
between the two lists.

### An idea found while working a ticket

When work on a ticket turns up a new capability nobody planned, capture it as an idea and name
the ticket that sparked it:

```bash
staple idea new "Bulk export of reports" --sparked-by STA-42
```

Over MCP, `capture_idea` takes `sparked_by`. The idea shows **sparked by STA-42**, and the
ticket lists it under **Sparked ideas**, each opening in Plan. A ticket can spark any number of
ideas; an idea names one ticket, and an idea or a milestone is refused as its spark (an idea that
is part of another is its sub-idea). The link stays when the idea is later scaffolded into an epic.

## 7. From started to shipped

Once it is scaffolded, promoted or linked to work, the idea reads **started**. Its progress and
real dates now come from that work, and it reads **shipped**, with ✓ and the date, when all of it
is done. A horizon reads **active** while it holds open work and **shipped** when its milestone is
done; its section then starts folded to a ✓ summary, unless you opened it before.

**What progress counts.** Progress counts work items. A ticket counts once it exists, done or
open, and each breakdown row of an idea that has no tickets yet counts as one **planned** item.
So a horizon whose tickets are nearly all done, with three ideas still waiting to be scaffolded,
reads the share of all its work that is done, not of the tickets alone. The horizon header, its
drawer, the **Milestones** view ([How a horizon reads](#how-a-horizon-reads)), `staple horizon ls`, `staple milestone show` and the agent tools
all show the same numbers and the same percentage. An idea with no work, no rows and no
sub-ideas has no size yet: it is counted as **unsized**, never as no work. A parent idea's
sub-ideas carry its size, so its own breakdown, which usually names them, is not counted again;
its rows count once they are tickets. Counts of ideas name the sub-ideas, with the parent counted
apart (`3 ideas (+1 parent)`). Every surface prints the same whole percent, rounded down; a
horizon whose counted work has all landed while an idea on it has no size yet, or is not shipped,
reads `100% incomplete`, never plain 100%.

**A horizon waits for its ideas.** A horizon is not shipped while an idea scheduled on it is not:
closing its last ticket leaves it open while another idea on it is still to be built, or still
being explored. A parent idea scheduled on a horizon brings its sub-ideas with it: a sub-idea
with no horizon of its own counts, and waits, on its parent's horizon, and one you schedule on
another horizon counts there instead. Drop the idea or move it to another horizon and the horizon
ships on the work it holds. This holds on every device, including one that has the records but
is not set up for planning yet: there `staple milestone show` prints `held by plan` with how many
ideas hold it, and closing it by hand is refused with the same count.

A parent idea's state is its own. Work under its sub-ideas shows on the parent as progress, dates
and late or not-started counts, but it never starts, ships or reopens the parent.

The planned window an idea has when it starts is kept as its **baseline**. Re-plan later and the
old window stays visible behind the new one, so a slip is easy to see. **Reset baseline to the
plan** in the ⋯ menu makes the current window the new baseline.

### Delivered outside the tracker

Some work shipped before the tracker existed, or somewhere it does not reach. Mark the idea
**delivered outside the tracker** instead of inventing a ticket for it. Open it, press
**Delivered outside the tracker…** at the end of its Plan tab, and set the day it was delivered
and, if you like, a note about where and how. It then reads **shipped**, with ✓, the day and
*outside the tracker*, and takes no ticket number. The mark sits in **Where it stands**.

```bash
staple idea set <id> --delivered 2026-10-03 --note "Shipped by hand before the tracker" --person
staple idea set <id> --undelivered --person      # clear the mark
```

An exploring or shaped idea offers the mark. The delivery day is the idea's actual end, so it reads
**late** only when that day is after its planned end or its horizon's date. A marked idea can still
be renamed and given a new brief, questions and decisions; **Clear the delivered mark** puts it back
where it was. Linking open work to it later reopens it, as it would any shipped idea; from then on
its window and lateness follow that work, and once it lands the idea's end is the later of the
delivery day and the work's end.

A marked idea counts as done work: its breakdown rows, at least one, all done, on its own bar, in
its parent's rollup and on its horizon, where `milestone show` names them as delivered outside the
tracker. It no longer holds its horizon open.

## 8. Read the Timeline

The **Timeline** lens draws each idea on a month axis, grouped by the horizon that carries it, as
**Horizons** places it: a sub-idea scheduled on no horizon of its own sits under its parent in its
parent's horizon. Then the ideas no horizon carries.

- **planned**: the window you set, or a diamond when it has only a target. With a mouse or a
  pen, drag the bar to move it and its ends to change the dates, or move a focused bar a week
  with the arrow keys. On a touch screen a finger pans the chart; tap the idea and change its
  dates under **Planned**;
- **actual**: a solid line under the bar from the first start to the last finish of its work,
  then dashed to the forecast end, hatched where it runs past the plan. Work that landed with no
  start on record, and an idea delivered outside the tracker, mark the day it landed;
- **baseline**: a dashed outline behind the bar when the plan moved after the work started.

A label after each bar says where it ends (`shipped Nov 14`, `to Jan 30`, or in red `61d past Sep
26`). **Range** fits 3 mo, 6 mo, a Year or All across; **Today** scrolls back to the red Today
line, and each dated horizon has a dashed line with a ◆ tag. Ideas with no dates are listed at
the end of their group. Below 760 px of Plan width each name sits above its bar.

Links show for the row you hover or select, and the other rows dim; **Show all links** draws
every one. An arrow runs from an idea to every idea that depends on it, red when the dependent
one starts first; until it ships, that idea carries a red notch at the start of its bar.

A dependency counts only when a line of the Dependencies section starts with the other idea's
ticket number, the key its title starts with (C2 in "C2 Checkout API"), or a row key from its
breakdown (42.1). A key two ideas share
counts for neither, except that a sub-idea's title key wins over the same key on a row of any of
its ancestors: when a parent's rows are keyed R1, R2 like its sub-ideas, a sibling's "R1" names
the sub-idea. An idea never depends on its own parent or sub-ideas, at any depth: the parent's
own "R1" is its own row, and a sub-idea naming a key only its parent's rows hold depends on
nothing. No arrow runs between an idea and its parent.

Two flags, never merged into one count:

- **late** (red): the work finished, or is forecast to finish, after the planned end or the
  horizon's date, or that day has passed while it is open;
- **not started** (amber): nothing is linked or promoted yet, and the planned start has passed.

## 9. Horizons in Tasks

In **Tasks**, every task that belongs to a horizon shows a ◇ chip with its name. On a phone the
chip is short; tap it for the whole name. **Group: Horizon** sections the list by horizon in plan
order, then *No horizon*. The **Horizon** filter keeps the work of the horizons you pick.
Horizons are not rows in Tasks; plain milestones still are.

## 10. Queue a horizon and set how far agents go

A horizon's header has **Queue**, which puts the whole horizon in the [pickup queue](queue.md)
the way queueing a milestone does. It reads *Queued* once it is there.

Beside it is the horizon's **run setting**: how far agents take the horizon when they pick up its
work, and its goal. Nothing starts from it. Agents get it as an instruction with every ticket of
the horizon, through `queue next`, `get_task`, `run continue` and run briefs.

| Setting | What agents do | How it ends |
|---|---|---|
| Until its work is done | Take its work from the queue until every member has landed | Ships with its last member |
| Until its goal is met | A [goal run](runs.md) works the members, checks each criterion with evidence and may add the tickets the goal still needs | Waits for your approval to close |
| Stop for review after each epic | Finish one epic and stop until you release the next | Ships with its last member |

With no setting, agents work the horizon like any milestone. A goal run over a horizon is
refused unless you chose **Until its goal is met**. Stopping that run does not approve the goal;
the horizon reads *Waiting for your approval* until you approve it or request changes.

```bash
staple horizon set Now --run goal --goal "Gift cards pay at checkout" --person
```

### What agents do with the ideas that are not tickets yet

A horizon also hands agents its **plan steps**: for each idea it carries that still needs
planning, what it needs next and who acts. Agents get them beside the ticket on every pickup
(`queue next`, `next_task`, `run continue`), and as the `horizon-plan` instruction on every ticket
of the horizon. They take tickets first; with none left, they take the first step that is theirs
and stop for you on the rest.

| The idea | Step | Who |
|---|---|---|
| Exploring, with open questions | Answer the questions (deferred ones are left out) | You: the agent brings them to you and records your answers |
| Exploring, the plan not written enough to shape | Write the plan sections the gate names | Agent |
| Exploring, ready to shape | Mark it shaped | You |
| Raw or exploring, proposed shaped by an agent and passing the gate | Accept the proposal (Mark shaped) or dismiss it | You |
| Shaped, but edited since so it fails the gate | Fix the plan | Agent |
| Shaped, no tickets, its planned start ahead, an idea it depends on not shipped, or an idea above it not shaped | Wait | Nobody yet |
| Shaped, no tickets, its turn has come | Re-check the breakdown, then Scaffold (or Adopt) | Agent |
| Raw, or exploring but not scheduled itself, under a scheduled idea | Brainstorm it | Agent |
| Raw, imported from a file with no stage chosen (on a horizon or not) | Classify it: read the file, fill the plan, propose it shaped or leave it raw | Agent |

A shaped idea with no tickets is not a to-do: it **waits** until its planned start (or its
parent's, when it has none), until the ideas it depends on ship, and until every idea above it is
shaped, and agents never scaffold it before then. A parent whose sub-ideas are not all due waits too, since scaffolding it would build
them; agents scaffold its due sub-ideas one by one instead. To release one early, move its planned
start. When a horizon has no ticket left and
still lists steps, a run over it stops with `planning_needed`, lists the steps (the agent takes
the first one that is its own, and stops for you on the rest) and, when they all wait, says when
the earliest one starts. The horizon itself stays
*planned* (nothing to queue) until its ideas become tickets.

## What agents can and cannot do

> [!IMPORTANT]
> **Agents capture and write. The person steers.**
>
> Agents can capture raw ideas, import them from files (always raw, to classify; importing the workspace's own plan files is yours), edit titles and briefs, write plan sections and breakdown rows,
> add, answer and defer questions, record decisions, adopt or unlink work, link research and POCs,
> say which ideas an idea waits on (Blocked by), and scaffold or
> promote an idea **you** marked shaped (preview first, then confirm). Their plan writes move a raw
> idea to exploring, and they may propose an idea shaped for you to accept.
>
> Agents cannot mark an idea shaped or move its maturity by hand, schedule ideas on horizons, set dates or order, re-parent ideas,
> mark an idea delivered outside the tracker, reset baselines, create or change horizons, or set a horizon's run setting.
> These need you, in the web UI or with `--person` on the CLI, which records the change
> under your name. An agent that tries gets a `validation` refusal saying what it may do instead.

### Idea or ticket

Agents read these rules in the generated `.staple/AGENTS.md`, the Staple skill and the
`create_task` and `capture_idea` tool descriptions, and file their work by them.

Decide what a new piece of work is before you file it. First match wins. The CLI column leaves out the leading `staple`.

| You have | File it as | MCP | CLI |
|---|---|---|---|
| What the findings rules fix here: something the ticket you hold needs to meet its criteria or outcome, a defect included | No new record: the fix goes in that ticket's branch and pull request | none | none |
| A defect, a review finding the findings rules file (a blocker, follow-up or independent one), upkeep, or work the ticket's or its epic's plan already calls for | A `bug`, `chore` or `task` ticket; a finding is filed as the findings rules say (`found_in`, and `blocks` for a blocker) | `create_task` with `kind`, or with `found_in` | `new <title> --kind bug`, `new <title> --found-in <ref>` |
| Research or a proof of concept for an idea still being worked out | A `spike` ticket, linked to the idea as research | `create_task` with `kind: "spike"`, then `start_idea` with `research` | `new <title> --kind spike`, `idea adopt <idea> <ref> --research` |
| A new capability nobody planned, found while working a ticket | An idea sparked by that ticket | `capture_idea` with `sparked_by` | `idea new <title> --sparked-by <ref>` |
| A brainstorm: something to discuss, a "what if", an outcome nobody has settled | A raw idea | `capture_idea` | `idea new <title>` |
| Settled work: the breakdown of an idea the person marked shaped, or an outcome they asked for as work | Tickets; for a shaped idea, Scaffold makes them | `scaffold_idea`, `create_task` | `idea scaffold <idea>`, `new <title>` |

Ask of anything you find while working a ticket: does this ticket need it to meet
its criteria or outcome? If not, is it a defect, a review finding, upkeep, or work
the ticket's or its epic's plan already calls for? Then it is a ticket. If none of these,
it is a new capability: an idea sparked by the ticket, never a ticket filed beside it,
even when it extends what the epic builds. For example, while working one rung of an exercise
catalogue you find that every exercise needs a structural key naming its family.
Nobody planned that, so it is an idea sparked by the rung's ticket. Never file a
ticket to hold a brainstorm. A ticket that should have been an idea and that nobody
has started becomes one with `convert_to_idea`.

An idea's maturity is raw, exploring or shaped (or dropped):

- **Raw**: captured for discussion, such as "App supports passkey sign-in".
  Capturing or importing it, and editing its title or brief, leave it raw.
- **Exploring**: being worked until every section is shaped. Writing a plan section
  or a breakdown row, asking, answering or deferring a question, recording a
  decision, or linking research or a POC moves a raw idea to exploring by itself.
  Do that work; never set the stage by hand.
- **Shaped**: brainstormed with the person, the details settled, with enough context
  and a plan for an agent to start. Only the person marks an idea shaped. When its
  plan passes the gate, propose it (`update_idea` with `propose_shaped`) and it
  waits under their Needs you.
- Dropping an idea, restoring a dropped one and moving a shaped one back to
  exploring are the person's too.
- A shaped sub-idea can sit on any horizon while an idea above it is still
  exploring, but it is not scaffolded until every idea above it is shaped and every
  idea it or one above it waits on has shipped or been dropped. Research and POCs never start an
  idea or count as its delivery.

## What each state offers

| State | Offers |
|---|---|
| Raw | Edit, ask, decide, start exploring, mark shaped, propose shaped, drop, move under another idea, reorder, link research and POCs (which explores it); dismiss a proposal while one stands |
| Exploring | The same, plus schedule on a horizon, plan dates, adopt existing work, unlink research and POCs, and mark delivered outside the tracker |
| Shaped | Edit, schedule, plan dates, scaffold, promote, adopt, link or unlink research and POCs, mark delivered outside the tracker, back to exploring, drop |
| Started | Re-plan, adopt more work, unlink work, link or unlink research and POCs, reset the baseline, open the epic; scaffold again only if it was scaffolded; mark shaped, propose shaped or dismiss a proposal if it started while exploring |
| Shipped | Open the epic, link more work (open work reopens it), or link and unlink research. An idea that was never promoted takes no more edits, unless it was marked delivered outside the tracker: then it is still edited, and you can clear the mark. |
| Dropped | Restore |
| Horizon planned | Rename, date, reorder, run setting, remove |
| Horizon active | Rename, date, reorder, queue, run setting |
| Horizon shipped | Remove |

A raw idea is never scheduled, promoted or linked to work, and a started idea never offers
promotion again. Ask for an action a state does not offer and the refusal names the state and
what it offers.

## Reference

| CLI | MCP | What |
|---|---|---|
| `staple idea ls`, `staple plan show` | `list_ideas` | Horizons and ideas with state and flags |
| `staple idea show <ref>` | `get_idea` | One idea, by its idea number (`I-STA-12`), ticket number once promoted, or id: plan, questions, decisions, links and what it offers |
| `staple horizon ls` | `list_horizons` | Horizons in order, with their run setting and plan steps. The CLI leaves archived ones out unless `--archived`; `list_horizons` lists every horizon with `archived`, `effectivelyArchived` and `reopened` |
| `staple idea new` | `capture_idea` | Capture a raw idea |
| `staple idea set`, `ask`, `resolve`, `defer`, `decide` | `update_idea` | Edit an idea and its questions |
| `staple idea propose [--note T]` | `update_idea` (`propose_shaped`) | Propose an idea shaped for the person to accept |
| `staple idea set --maturity shaped --person`, `--dismiss-proposal --person` | | Accept or dismiss a proposal |
| `staple idea set --delivered D [--note T] --person`, `--undelivered` | | Mark an idea delivered outside the tracker, or clear the mark |
| `staple idea plan`, `task` | `update_idea` (`plan`) | Write plan sections and breakdown rows |
| `staple idea import <file>` | `import_idea` | Create an idea from a `.md`, `.html` or `.jsx` file, the original under Files |
| `staple idea files` | | List the plan files under the workspace root: new, changed since import, imported or ignored |
| `staple idea files import <path>... --person`, `ignore`, `unignore` | | Import plan files one or many at a time, or ignore one (the person's) |
| `staple idea set --classified` | `update_idea` (`classified`) | Settle an import's classify step: it stays raw on purpose |
| `staple idea scaffold [--confirm FP]` | `scaffold_idea` | Preview, then create the epic and its tasks |
| `staple idea unscaffold [--reason R --person]` | `unscaffold_idea` | [Undo a scaffold](#undo-a-scaffold) made by mistake. Over MCP an agent proposes it and the person confirms on the card |
| `staple idea promote`, `adopt` | `start_idea` | Promote the idea in place, or adopt a ticket |
| `staple idea adopt --research` | `start_idea` (`research`) | Link a research or POC ticket; it does not start the idea |
| `staple idea unlink` | `unlink_idea` | Remove a link, work or research |
| `staple idea convert <ref>` | `convert_to_idea` | Turn an unstarted ticket that should have been an idea into one; its ticket number still names it |
| `staple idea reset-baseline --person` | | Make the current window the baseline |
| `staple horizon new`, `set`, `mv`, `rm` (`--person`) | | Define horizons and their run setting |

The full command list is in the [CLI reference](cli.md#the-plan) and the tools in
[MCP tools](mcp-tools.md#planning). The design contract is
[design/plan.md](https://github.com/vpetkovic/staple-tracker/blob/master/design/plan.md).

## Next

- [Milestones and goals](milestones.md): what a horizon's milestone tracks.
- [The pickup queue](queue.md): how a queued horizon expands to its work.
- [Autopilot runs](runs.md): goal runs over a horizon.
