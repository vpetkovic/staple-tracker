---
title: Tasks, Features and Milestones (Labs)
sidebar_label: Tasks, Features and Milestones
description: Try the unified workflow, a Labs experiment that organises the web UI as Tasks, Features and Milestones, with Graph, Roadmap and Timeline as ways of looking at them.
---

# Tasks, Features and Milestones

The **unified workflow** is a [Labs experiment](configuration.md#labs-experiments) for
the web UI. It organises the work as three kinds: **Tasks**, **Features** and
**Milestones**. Graph, Roadmap and Timeline become ways of looking at them, and a
feature or a milestone gets one page that follows it from idea to shipped.

- Tasks are the work.
- A feature is work with a story, from an idea to shipped.
- A milestone is a promise: a date, work from anywhere, and what must be true.
- A horizon says when.

It changes the web UI on this computer. The CLI, the MCP tools, what agents read and
every ticket, idea, epic, milestone and horizon stay as they are, with one addition: a
person can put an epic created without a plan on a horizon (see
[Features](#features-ideas-roadmap-and-timeline)).

![Features › Roadmap: the Now and Next horizons with their features, each led by a five-step track, and Not scheduled folded at the end](../site/static/img/screens/features-light.webp)

The screenshots show a demo workspace called `lumen` (prefix `LUM`).

## Turn it on

It is off until you turn it on. It belongs to this computer, so it applies to every
workspace you open here and to no other device.

- In the web UI: **Settings → Labs**, under *This computer*, switch on **Unified
  workflow**. The page changes at once.
- At the terminal:

  ```bash
  staple labs on unifiedWorkflow --person
  staple labs                       # on, off, and where that came from
  staple labs off unifiedWorkflow --person
  ```

Only a person turns it on or off. An agent reads it (`staple labs --json`, or
`show_about`'s `labs`) and is refused if it tries. `STAPLE_LABS=unifiedWorkflow`
forces it for one process while you develop staple; it is never saved.

**Turning it off** brings back the rail, pages and drawer you had before, at once. The experiment stores nothing of its own, so nothing is lost. The one thing
you can only do while it is on is schedule an epic with no plan on a horizon (see
[Features](#features-ideas-roadmap-and-timeline)); that epic stays on its horizon
after you turn it off.

## What the words mean

The app uses three words for work. Storage, the CLI and MCP keep their own names, so
the commands you script and the tools an agent calls keep working as they did.

| In the app | What it is | At the terminal and over MCP |
| --- | --- | --- |
| **Task** | A ticket: a task, a bug or a chore | `staple new`, `create_task` |
| **Feature** | An idea (`I-APP-3`), or an epic: one an idea was promoted to, or one created directly (its Stage reads *no plan* to a screen reader and in its tooltip) | `staple idea …`, `staple new --kind epic` |
| **Milestone** | A milestone: a date, work from any epic and a goal | `staple milestone …` |
| **Horizon** | When work is planned (Now, Next or your own); shown on Features › Roadmap, never on Milestones | `staple plan show`, `staple idea set <ref> --horizon H --person` |

A task can be on a horizon and in a milestone at once. Its row shows both: the horizon
as `◇ Now` and the milestone as a bordered signpost chip.

## The rail

Turning it on moves nothing in the rail. *Inbox* leads, then the work, which is now
**Tasks**, **Features** and **Milestones**, then *Autopilot*, *Queue* and *Flows*.

- **Features** lists the features with work moving under it, newest activity first, each
  with its title and its percent done: up to five lines, the rest behind *more*. The arrow at
  the end of its row closes the list, and the row then says how many are moving.
  Work is moving when a task under the feature is in progress, in review or checked out,
  or something under it changed in the last seven days. A started feature that has gone
  quiet stays on the Roadmap but leaves the rail. The phone's *More* sheet starts with
  three of them.
- **Plan** is Features, in the same place. **Graph** has no row: it is a lens of Tasks.
- **Projects** leave the rail. They stay a Filter on Tasks, Tasks can be grouped by
  Project, *Settings → Projects* creates and edits them, and *New project* is in the
  command palette.

The narrow icon rail reads the same, and a phone's tabs are *Inbox*, *Tasks*, *Features*,
*Milestones* and *More*. The command palette (`⌘K`) still finds the old names: *Plan*, *Graph*, *Horizons* and
*Initiative* each find the place they became, and *Plan* and *Horizons* say what it was
called (*was Horizons*).

## Tasks: List and Graph

![Tasks with its List and Graph lens control beside the page name, each row showing its horizon ◇ Now and its milestone chip side by side](../site/static/img/screens/unified-tasks-light.webp)

Tasks looks and works as it always did: the same rows, Filter, quick filters, Group,
Sort, Done, search and selection. Two things are added:

- **List | Graph** beside the page name (in the header on a phone). Both lenses share
  one set of filters, the rows you checked and the open ticket. Each lens is its own
  address, so Back, Forward and a reload return to it.
- **Two cues on a row:** its horizon (`◇ Now`) and its milestone (a bordered signpost
  chip, with `+1` when it is in more than one). Click the horizon to open Features ›
  Roadmap on that horizon, and the chip to open the milestone's page. On a phone both
  share one slot, and a tap names each.

*Show on map*, in a ticket's `⋯` menu, opens Tasks › Graph with that ticket open and in
view.

The graph's lines say what an edge holds: *Blocks* is solid, *Verified with* dashed and
*May affect* dotted. Work in another workspace carries that workspace's tile rather
than a line style, and amber is kept for an edge that is behind its source. The legend
lists only what is on the canvas, and **List** in the graph's toolbar reads the same
edges as rows.

![Tasks › Graph: tickets inside their epics, with arrows from each ticket to the work waiting on it](../site/static/img/screens/unified-graph-light.webp)

## Features: Ideas, Roadmap and Timeline

Features is the Plan page under its new name, with the same three lenses beside the
page name: **Ideas**, **Roadmap** (Plan's Horizons) and **Timeline**.

- **Roadmap** is Features' default lens. It lists ideas, epics promoted from ideas and
  epics created directly, all as one kind of row: a ring for where the feature stands,
  its title and number, then **Stage** (a five-step track, Raw to Shipped, and the
  word), **Progress**, **Next** (one signal: who is on it, what waits on you, what is
  overdue, then its activity) and **Dates**. An epic with no plan draws its first three
  steps as one dashed span and reads *Not started* until work under it begins, then
  *Started*. Each open horizon is a section with its features by phase (In progress,
  Up next, Exploring) and its shipped ones behind one *N shipped features* line that
  opens them below it. **Not scheduled** follows the horizons with its first rows and
  *View all*.
- **Finished horizons leave the Roadmap.** One line says how many there are, with
  **Archive all** and **View in History**. A horizon's ⋯ offers **Finish horizon…**
  once something on it has shipped: move what is left to another horizon in one go.
  **History** (`← Roadmap / History`) lists finished, archived and unused horizons and
  features shipped without a horizon. **All not scheduled** (`← Roadmap / Not
  scheduled`) adds filters, a sort, checkboxes (or `x`) and **Move to horizon…**. Both
  are addresses of their own (`plan-sub=history`, `plan-sub=not-scheduled`), so Back
  returns to the Roadmap where you were.
- **Moves say what they did.** Moving a feature from its ⋯ (or `m`), by dragging it, or
  in bulk leaves a one-line notice with **Undo**, which puts each feature back on the
  horizon it was on. A refusal is listed by name.
- **On All workspaces** it shows every workspace's features on one page, a section per
  workspace, on all three lenses. You no longer have to pick a workspace first.
- **An epic with no plan** can be put on a horizon by a person: its *Horizon* property
  in the app, or `staple idea set <epic> --horizon <horizon> --person`. Its tasks then
  carry that horizon's `◇` and count toward its progress. Agents are refused.

How ideas are captured, shaped, scheduled and scaffolded is unchanged; see
[Planning](plan.md).

## Milestones: Open and Shipped

![The Milestones page with its Open and Shipped lenses: Public beta with its progress, goal and work in order, and Billing audit below](../site/static/img/screens/unified-milestones-light.webp)

Milestones has **Open** and **Shipped** lenses beside the page name and remembers the
one you chose. It lists milestones only: horizons are on Features › Roadmap. On All
workspaces it is sectioned by workspace. A milestone's section works as it did
([Milestones and goals](milestones.md)); its name opens its page.

## A feature's or a milestone's page

A row still opens the drawer. The drawer of a feature or a milestone has **Open full view**
(or press Cmd+Enter, Ctrl+Enter elsewhere), and Cmd/Ctrl+Enter on a feature or
milestone row in any list opens the page directly. So do the milestone chip, a *Part
of* link, a rail feature row and a palette result.

![A feature's page: the Features crumb, its idea and ticket numbers, its horizon and milestone, the five-step track at Started, a band of figures, and the Overview tab with Needs you, In flight, Next up, Waiting on, and its goal and acceptance](../site/static/img/screens/feature-page-light.webp)

The page opens inside the content card, with the rail still beside it. From the top:

- the record's numbers (copy buttons), its horizon, milestone and parent, and its main
  action;
- the **track**: for a feature its state from Raw to Shipped (a dashed *No plan* span
  for an epic with no plan), for a milestone its numbered checkpoints and target day;
- a **band of figures**, each with its label: progress, forecast, what needs you, what
  waits, what is in flight, effort;
- the **tabs**, which stay under the top bar as you scroll. Every page opens on
  **Overview**.

| A feature's tabs | What they show |
| --- | --- |
| **Overview** | What the feature needs now. Exploring or shaping: what is still missing and a proposal to mark it shaped. Shaped: Ready to scaffold. Started: Needs you, In flight, Next up, Waiting on, its sub-features, and its goal and acceptance |
| **Plan** | The plan sections, questions and decisions (an idea's or a promoted feature's) |
| **Work** | Its live tickets and the planned rows of sub-features that are not tickets yet, grouped by sub-feature in plan order, with *Scaffold* beside each one that has planned rows |
| **Map** | Its work as a graph: planned rows dashed with a hollow ring, work outside it dashed and dimmed. *List* shows the same edges as rows |
| **Timeline** | Planned, actual and forecast for the feature and its sub-features, the days its tasks ran, and the estimate against actual |
| **Activity**, **Documents**, **Files**, **For agents** | As in the drawer, and **External links** when it has any |

A milestone's page starts small: **Overview** (its work in order and its checkpoints),
**Work** (the list you reorder and add to), **Map**, **Activity**, **Documents** and
**Files** (and **External links** when it has any). More appears only when the milestone needs it. When its work spans streams
or workspaces, tracks a source or has a checkpoint edge, the page adds stream cards,
its sources, a **Readiness** tab with contracts inside it, and lanes with a Checkpoints
column on its Map. Use [Compatibility and Verification](milestones.md#verify-a-source-change)
to see which work is behind a release and which checks still need evidence.

![A milestone's page: the Milestones crumb, its numbered checkpoints and target day, its figures, and the Overview tab with its work in order beside its checkpoints](../site/static/img/screens/milestone-page-light.webp)

The address names the page: `?issue=APP-12&page=full&tab=work`. A link to an idea's
number (`?issue=I-APP-3`) opens the epic it became once it is promoted. **Details** (`d`) opens a panel of
properties beside the page; it is open by default from 1680 px and this browser
remembers your choice. Back, Escape and *Back to drawer* return to the drawer the page
was opened from. On a phone the page fills the screen under the phone's own header.

## Keys

With the experiment on, these keys are added to the ones on the [tour](web-ui.md):

| Keys | Does |
| --- | --- |
| `c` | New task, in one step as before |
| `e` / `i` | New epic / capture a new idea |
| `g` then `i`, `a`, `q`, `t`, `f` or `m` | Go to Inbox, Autopilot, Queue, Tasks, Features or Milestones |
| `1` to `9` | Choose a page's lens, or a record page's tab |
| Cmd+Enter / Ctrl+Enter | Open the page of the feature or milestone that is open or focused |
| `d` | Show or hide the Details panel on a record page |

Click **New task** in the top bar or press `c` to create a task. The arrow beside
**New task** opens a menu for a new task, epic, idea or milestone. Each entry
explains when to use it and shows its shortcut if it has one.

With [Pages](pages.md) enabled, the menu and the command palette also offer
**New page**. On **Pages**, use **New page** in the index toolbar or press `n`.

## Old addresses keep working

Links, bookmarks and saved filters from before keep landing where they meant to. With
the experiment on:

| You open | It shows |
| --- | --- |
| `?view=graph` (with its layout, open ticket and filters) | Tasks › Graph, `?view=tasks&lens=graph`, with the same layout, ticket and filters |
| `?view=plan` | Features (its address keeps `view=plan`) |
| `?view=plan&plan-lens=horizons` | Features › Roadmap |
| `?view=milestones&focus=<horizon>` | Features › Roadmap, landed on that horizon |
| `?view=milestones&focus=<milestone>` | Milestones, landed on that milestone |
| `?view=tasks&project=<id>` | Tasks narrowed to that project, as before |
| `?issue=I-APP-3` | The epic the idea became, once it is promoted (with the experiment off too) |

With it off, each of these does exactly what it did before.

## When it graduates

The experiment is how this design is tried before it is part of staple for everybody.
When it graduates, it becomes the web UI for everyone, and the release notes say so.
Labs lists it under *No longer experiments* for a while, the switch goes away, and a
value stored for it (on or off) is no longer read: the earlier layout does not come
back. Nothing moves or needs migrating, because the experiment never changed how work
is stored: the same tickets, commands, view ids and addresses carry over, and the old
addresses above keep landing. Until then, turning it off brings the previous web UI
back at once.

## Next

- [Web UI tour](web-ui.md): every page of the web UI.
- [Planning](plan.md): ideas, horizons and scaffolding.
- [Milestones and goals](milestones.md): dates, goals and the work in a milestone.
- [Configuration](configuration.md#labs-experiments): how Labs experiments are stored.
