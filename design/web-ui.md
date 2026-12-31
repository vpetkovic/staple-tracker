# The web UI

How the web UI is built and what each view does in detail, for people working on staple: layout, every control, the routes each view reads and writes, auth, the stack and the theme. The user guide is [docs/web-ui.md](../docs/web-ui.md).

```bash
staple open      # serves the app and opens it in your browser
```

One command, no daemon: the server runs in the foreground and Ctrl-C closes it
along with every database handle, then exits 130 (143 for SIGTERM). A second
Ctrl-C or SIGTERM while it is closing is absorbed, not treated as a harder kill.
It prints `staple ui — <mode> at http://localhost:<port><landing>` (`all workspaces at …/?ws=app`,
or `workspace "app" at …/`) and a second line
saying that a browser on this machine needs no token and where API callers find
it (see [Auth](#auth)). The port is `config port` (4400 by default); an implicit
port that is busy falls back to a free one, an explicit `--port` that is taken
fails. By default it serves every workspace on this computer's list (`mode:
"hub"`) and opens the browser on the one it was run in (`/?ws=<slug>`), or on `/`
outside any workspace; `--single`, `--db`, `STAPLE_DB` and `openScope=workspace`
serve one workspace (`mode: "workspace"`), and `--hub` always serves every one.
A launch that finds the all-workspaces page already running from the same home
opens it and exits instead of binding a second port. The whole rule, and the
reuse probe, are in [cli.md](cli.md#opening-the-web-ui). Whether a browser
opens follows `--browser` / `--no-browser`, then `config
browser=auto|always|never`. `staple ui` is an alias.

## Views

One view per entry of `VIEWS` in `src/ui/app/src/lib/session.ts`, plus the
surfaces that open on top of any of them.

| View | What it shows | How to reach it |
| --- | --- | --- |
| [Inbox](#inbox) | What waits on a person: tickets at a person's stage, gates, proposed flow versions, reviews, blockers a person owns, stopped runs, silent claims, sync conflicts | The rail's first row and the first phone tab; "Go to Inbox"; `?view=inbox` (`?view=attention` lands there) |
| [Autopilot](#autopilot-runs) | Every autopilot run and one run in full; a notice when one stops | *Autopilot* in the rail and the live runs that open under it, and in More on a phone; a task's run line; a stop notice; `?view=autopilot`, `?view=autopilot&run=<run id>` |
| [Tasks](#tasks) | Every issue as one tree, parents over children, with grouping, sorting, filters, search and the pickup cues | *Tasks* in the rail and the second phone tab; "Go to Tasks"; a project row under it (in More on a phone); `?view=tasks` |
| [Queue](#queue) | The pickup order as one dense list: what an agent would take next, the plan with what each queued epic or milestone expands to, the open work after it, and the editor for it; one section per workspace on *All workspaces* | *Queue* in the rail and in More on a phone; "Go to Queue"; `?view=queue` |
| [Graph](#graph) | Issues as a node graph: epics as containers, dependencies as edges | *Graph* in the rail and in More on a phone; "Go to Graph"; `?view=graph` |
| [Plan](#plan-navigation-and-horizon-cues) | Ideas and horizons, in three lenses; on *All workspaces*, which workspace's | *Plan* in the rail and the third phone tab; "Go to Plan"; `?view=plan` (with `plan-lens`) |
| [Milestones](#milestones) | Open milestones as an outline in plan order, each section with its progress, goal and work in order; finished ones on a shelf | *Milestones* in the rail and the fourth phone tab; "Go to Milestones"; a row's milestone marker; a milestone's **Show in Milestones**; `?view=milestones&focus=<identifier>` |
| [Analytics](#analytics) | What agent work delivered and cost across this computer, in five lenses: Overview, Return, Estimates, Flows and Wrapped | *Analytics* at the rail's foot, after *Integrations*, and under *This computer* in More; "Go to Analytics"; `?view=analytics` (with `lens`, `period`, `from`, `to`, `workspace`, `role`, `lens-flow`, `lens-version`) |
| [Estimates](#estimates) | A lens of Analytics: how long work took against its estimate | The *Estimates* tab of Analytics; "Go to Estimates"; `?view=analytics&lens=estimates` (`?view=estimate-accuracy` lands there) |
| [Workspaces](#workspaces) | This computer's list of workspaces: what needs attention (missing, absent, unreadable) and what is here, with Add workspace, Find in a folder, Locate and Remove from list; the first-run page when the list is empty | *Workspaces*, first at the rail's foot and under *This computer* in More; the switcher's *Manage workspaces*; "Manage workspaces" in the palette; `?view=workspaces`. All-workspaces page only: a one-workspace page sends it to Tasks |
| [Usage](#usage) | This computer's provider limits and the pace against each one | *Usage* at the rail's foot and under *This computer* in More; "Go to Usage"; `?view=budget` |
| [Flows](#flows) | One workspace's flows: the stages drawn, the tickets on them by who has to move, and what happened to each | *Flows* under *Queue* in the rail, and in More on a phone; "Go to Flows"; `?view=flows` (with `workspace` on *All workspaces*, `flow`, `stage`, `ticket`) |
| [Task detail](#task-detail) | One issue with its overview, activity, documents, files, connections, time and context | Click or Enter on any row, node or reference |
| [Settings](#settings) | Statuses, kinds, workflow settings, cloud, usage capture | *Settings* at the rail's foot and in More; the palette; `?settings` |

With the `unifiedWorkflow` Labs experiment on, Plan is called Features and Graph
is a lens of Tasks; no row moves. See
[The unified workflow](#the-unified-workflow).

The command palette (`⌘K`), the New task dialog (`c`), the project dialog and
the dependencies dialog also open over any view. **New task**
(`components/CreateIssueDialog.tsx`) asks for the workspace (in hub mode),
title, description, kind, priority, parent, project, labels, *Blocked by* and
*Blocking*; the relation fields only offer tasks that exist in the target
workspace, nothing is validated in the browser, and a refusal is the store's
own sentence. It posts to `POST /api/action`.

## Layout

The app has two shapes, split at one breakpoint: 768px (`DESK_MIN_WIDTH` in
`lib/use-media.ts`; Tailwind's `md:` is the same width). From 768px it is the
**desk**: a rail, a top bar, a toolbar and the view. Below it, it is a **phone**
app: a top bar, the view, and a tab bar.

**The frame.** The page is the sidebar tint and the content is a card on it:
one hairline, rounded corners, and an 8px gutter round it.
Below 768px the gutter and the radius go and the frame is `100dvh`. In dark
mode the rail and frame are true black, with the content card one shade
lighter. Every shell size is a token in `styles/system-tokens.css`.

**The rail** is the desk's left column. Its head is the scope, everything under
it is in that scope, its foot is the computer, and exactly one row is
highlighted. Top to bottom (`components/nav/NavRail.tsx`):

- **The head**, as tall as the top bar, is the scope: a 20px tile and the
  scope's name ("All workspaces" or the workspace's name). The tile is the app's
  mark for *All workspaces* and the workspace's letter (the first of its prefix)
  for one. On the all-workspaces page the head is the workspace switcher and
  opens the workspace list (below). On a one-workspace page it is the name
  alone, with the **All workspaces door** at its right end (see
  [Workspaces](#workspaces)). On *Usage* the name steps back to the secondary
  tone, because the page is about this computer; choosing a workspace from there
  opens that workspace's Tasks.
- **Inbox and the work**, with no heading: *Inbox*, with its count and a dot when
  something is new to this browser, then the pages a person works in: *Tasks*, whose
  projects open under it, *Plan*, *Milestones* and *Graph*. Plan is always listed
  (see [Plan](#plan-navigation-and-horizon-cues)).
- **What agents do**, 12px below: *Autopilot*, with "n live" and what the runs are
  doing on a second line; its live runs open under it on
  demand (*Lists that open in the rail*, below). *Queue* follows, with how much of the plan is ready and, on a page for one
  workspace, the next pick on a second line ("Next · Draw the form"; the tooltip has the
  ticket and why it is the one), then *Flows*, with a purple dot and a count while tickets
  wait on a person.
- **The foot**, above a hairline at the bottom, is one row of icons in equal columns, 32px
  high: *Workspaces* (all-workspaces page only), *Usage*, *Integrations*, *Analytics*
  (`FOOT_VIEWS`: it reads every workspace on this computer, so it follows Integrations),
  *Settings* and the dark-mode switch (`role="switch"`). Each has its name in a tooltip above it
  and for a screen reader, with what waits there: "Workspaces, 2 need attention". Marks sit on the
  icon's corner as on the narrow rail: an amber dot on *Workspaces* and *Integrations*, the count
  of join requests on *Settings*. The page's own icon is filled; *Integrations* and *Settings*
  open over the page and never are. A finger has no tooltip, so there the foot is the phone's
  tiles (`NavTile.tsx`), named, three to a line. An update of Staple and the year in review keep a
  32px row each above the icons. They read the same whichever workspace is chosen. The page follows the system's
  light or dark setting until someone uses the switch, and only that pick is
  remembered (`staple:theme:v2`, `lib/theme.ts`). The old `staple:theme` key,
  which earlier builds wrote on every load, is never read as a pick and is
  removed.

The zones have no visible labels (a screen reader hears "Inbox and work" and
"Agents") and no zone folds. There is **one order**, `navOrder()` in
`lib/session.ts`: `first` is the work, `second` what agents do, and Inbox leads
both. The full and the narrow rail, the phone's tabs, *More* and the command
palette all read it (`navGroups` in `components/nav/nav-model.ts`), and the rail
draws each row by its view, so moving a view is an edit to the order alone. It is the
default (`DEFAULT_NAV_ORDER` in `lib/nav-order.ts`) until a person puts the pages in
[an order of their own](#the-order-of-the-pages).

Rows are 28px (44px on a touch screen) with 8px corners; a row with a second line
(*Autopilot*, *Queue*) is 44px (52px), its icon and first line where a plain row has
them. The page's row carries
`aria-current="page"` and is filled. **Exactly one row is filled.** When a child
is the place (Tasks narrowed to one project, or a live run open on the Autopilot
page) the child carries `aria-current="true"` and takes the fill. The parent
keeps `aria-current="page"` and is marked `data-child-current`, which draws it in
the foreground tone with no fill. The place moves to a child only when that
child is a row on screen: a filter naming a project the rail does not list (still
loading, a failed read, another workspace's) leaves the fill on Tasks, and so
does a run, a project or a feature whose line is not in view. The lines of every list share one
shape: 28px, on a hairline spine that drops from the parent's icon. A project's
name keeps priority over its workspace caption, which takes at most 40% of the
row and truncates; the row's title has both.

**Lists that open in the rail.** What a row holds opens under it on demand and never
takes more than **five lines**, so the rail does not grow with what it lists
(`components/nav/RailList.tsx`, the rules without a DOM in `rail-lists.ts`). *Autopilot* has
its live runs, *Tasks* the scope's projects and, with the unified workflow on, *Features* the
features with work moving. They behave as one; the live runs, for example:

- **A chevron** at the row's right end, always drawn, 24px (44px under a finger). It is the
  tab stop after its row and is named for the list and its count ("Live runs, 12"). Right
  on the row opens the list and Left closes it; the row itself still goes to its page. This
  browser remembers it (`staple:rail:autopilot-open:v1`, set while open); it starts closed.
- **Closed**, the row says what is going on in one line. **Open**, the lines say it and the
  row is one line again. Each line is one **scope** (an epic, a milestone or a workspace's
  queue), what needs a person first: its state dot, its title and a word ("APP-12",
  "3 at work", "Waiting"). It is a link to the run; a scope several agents work leads to the
  Autopilot page, which lists them. On *All workspaces* its name and tooltip lead with the
  workspace.
- **Up to five scopes are five lines. From six there are four and "n more"**, which opens a
  menu beside the rail: the rest of the scopes, scrolling in itself past eight, then *All
  runs*. Escape returns to "n more", Back closes it. Once nothing is left behind it the menu
  closes, and it never opens by itself.
- **With one live scope** there is no chevron: the row is that run and opens it, at every
  width and from the narrow rail's icon. With several agents on it, it opens the page.
- **Nothing moves under a hand.** While the pointer is in the list, the keyboard's focus is in it
  (`:focus-visible`) or its menu is open, the order holds: a dot and a word change in place, a scope
  that starts joins at the end, one that ends leaves. The order is taken again once they have left; the
  focus a mouse click leaves on a line holds nothing. Focus, either kind, on a run that
  ends goes to the line that takes its place, else the one before, else the row; on one now
  behind "more" it goes to "n more".
- **The open run** fills its line only while that is in view. Folded away, or behind "more",
  the *Autopilot* row keeps the fill, "n more" is named "8 more, with the run that is open"
  and the menu marks the item.

What differs: the projects and the features start open, and this browser remembers a closed one
(`staple:rail:projects-closed:v1`, `staple:rail:features-folded:v1`). Closed, their row's mark is
the count, "7 projects" or "7 moving". *Tasks* has a `+` (*New project*) left of its chevron. The
projects' menu ends in *Projects in Settings*, where a project behind "more" has its settings; the
features' ends in *All features*, on the Roadmap.

**Under forced colours** (Windows High Contrast and the like) backgrounds are
replaced, so the place is an inset 2px outline in the system's `Highlight`
instead of the fill: on the full and narrow rails, the More sheet's rows, and the
pill of the current tab or tile. State dots, badges and the reconnecting dot keep their own
colours (`forced-color-adjust: none`).

**Marks share one register:** right-aligned, `text-label`, tabular, tertiary. A
count is a plain number. Something new or waiting is a 6px accent dot before the
number: the Inbox's new rows. Live is the run's
state dot before "n live", breathing while a run works. *Integrations* shows an
amber dot when a connection needs attention. *Queue* says "8 ready", or an amber dot
and "none ready" while the plan holds open work and none of it can be taken; without
open work in a plan it has no mark, and on *All workspaces* it is the total.

**One module writes what the navigation says about the runs and the queue**
(`lib/nav-status.ts`), so the rail, *More* and their tooltips cannot count or word
one thing two ways. A **scope** is what agents work: an epic, a milestone or one
workspace's queue, however many agents are on it, and "n live" counts scopes. A scope
works while any of its agents does; otherwise it waits, is paused or is stopping. A
milestone shared across workspaces follows its runs the same way while the page holds
every one of them; with some of them in a workspace the page does not read, it says what
the milestone reports, working or paused. The Autopilot page's list item, header and
panel of runs take the state from the same reading (`milestoneDoing`), so they and the
rail never disagree, and a run in that panel with no ticket says its own state. The dot is green while
any scope works or is stopping and amber while every one is held. The narrow rail's
tooltips read the same words: "Autopilot · 4 live · 1 waiting, 3 working · Waiting on
APP-3", "Queue · 8 ready · next: APP-12 Draw the form". The queue's numbers are one read
per change for the scope on screen (`GET /api/queues?summary=1`,
`lib/queue-status.ts`), never one per poll; a read that fails leaves no mark, not a
zero, and on *All workspaces* one workspace that fails leaves no total rather than a low
one. (A workspace this computer cannot open is not part of that total to begin with.)

**While the server does not answer.** The page polls every 1.5s; when its polls
have gone unanswered for 5 seconds (`useConnection` in `lib/useStaple.ts`) the
counts and dots on screen are the last ones heard and may be stale. The rail
says so without shouting. It is marked `data-stale`, and one rule dims every
mark in it (`data-nav-mark`) to 80%: the Inbox count and its dot, "n live" and
its dot, the second lines, the run lines' dots and words, the project counts, and the Settings
and Integrations marks. At 80% a dimmed count or dot still measures at least
3:1 against the rail in both themes. Rows keep their full strength and still
work. One line appears in its own slot between the rail's scrolling body and the
foot's hairline, so however long the list it is always in sight: a 28px status
(`role="status"`, `aria-live="polite"`, the region always present and empty
while the page is live), not a control, with the waiting tone's dot breathing in
the icon column and the word *Reconnecting*. The narrow rail shows the dot alone
in a 36px slot, named *Reconnecting* and with a tooltip. In a short window it stays
at the rail's bottom edge wherever the rail is scrolled, and no row is brought into
view behind it. On a phone the tab bar's marks dim, and the same word with the same
dot takes the run chip's place in the top bar, in a region that is always there. All of it
goes at the first answer.

**Projects hang off Tasks.** The Tasks row carries a `+` (*New project*),
visible on hover and focus and always in the tab order, that opens the project
dialog. The tracked projects are its list, each a line (see
[Projects](#projects)): the name and its open issue count, which gives way to a
gear (*Project settings*) on hover and focus; on a touch screen both show.
Clicking a project switches to Tasks and narrows it to that project's issues,
and nothing else; the row then carries `aria-current="true"` for as long as
Tasks is filtered to exactly it. *Tasks* itself, from the rail, the phone's tab
bar or "Go to Tasks", shows every task: it drops the project narrowing and keeps
the other filters (`navigateTo` in `lib/session.ts` is every menu's way to a
view). On *All workspaces* the rows are captioned with
their workspace, which is what tells two projects with one name apart.

**Two widths.** The rail is *full* (240px, 264px from 1680px;
`--shell-rail-width`) or *narrow* (52px, icons only; `--shell-rail-narrow`), and
on a desk it is always on screen. Narrow, each row is a 36px icon button named
for its row, with a tooltip on its right that says the name and the mark in
words ("Inbox · 23 waiting, 4 new"). The head is the scope's tile, still the
switcher. *Inbox* wears its count as a badge on the icon's corner ("99+" past
99): quiet by default, and in the accent (`--badge-fresh`) while something
waiting is new to this browser. *Autopilot* wears a state dot while a run is
live, *Settings* its join-request count the quiet way, *Integrations* its dot.
The narrow rail shows no sub-rows. Under a finger its buttons keep their 36px
look and get 44px through an invisible hit area.

**Short windows.** Under 640px of height (a phone on its side, a desk at 200% zoom;
the `short:` variant in `styles/theme-tokens.css`) the rail scrolls as one column,
head to foot, instead of holding the foot over a strip of rows. The row of the page
you are on is brought into view when the page or the window's size changes and when
the lists above it, or *Queue*'s second line, first arrive (unless the person has scrolled the
rail on that page), and at no other time: a change in the data, the current line leaving its
list, or a list opened by hand leaves the rail where a person scrolled it. The frame, and the notices in
its corner, keep clear of a phone's notch and rounded corners
(`safe-area-inset-left`, `-right`).

`[` or `⌘\` (Ctrl-\ elsewhere) switches between the two widths, and so does
the toggle at the left end of the top bar. A bare `[` typed into a field, or
pressed while a menu or dialog is open, is not a toggle. The width eases between
the two (`--motion-duration-base`, `--motion-ease-out`) while the rows keep
their own width, and never moves under reduced motion.

The rail remembers its width per desk size (`components/nav/rail-mode.ts`). There
are two size classes: *compact*, 768px to 1023px, which starts narrow, and
*wide*, from 1024px, which starts full. A choice made in one class leaves the
other alone. Both live under `staple:rail:v2` as `{ "wide": …, "compact": … }`,
a class absent until someone chooses in it. A browser with no v2 value reads the
old `staple:rail:v1` once for *wide*: `collapsed` there becomes narrow. v1 is
never written. Every part of the page that asks for the width shares one state,
so the top bar's toggle and the rail cannot disagree.

**The workspace list.** The head, and the top bar's scope while the rail is
narrow, open the workspace list (`components/nav/WorkspaceSwitcher.tsx`): a popover on a desk and a bottom
sheet on a phone. Each workspace is one line: its tile, its name, how much waits
on a person there, and a check on the current one. The count is a plain number
in the marks' register, from the Inbox's own read (every workspace's, so no
second fetch); nothing shows at 0, and *All workspaces* shows the total. Rows
are 36px on a desk and the sheet's 44px on a phone. A workspace's task-number prefix is in
its row's title and still finds it in the search box, which leads the list past
six workspaces. Two footer items close it, inside the same listbox: *Add
workspace…*, which opens the Add workspace dialog, and *Manage workspaces*, which
opens the Workspaces view and carries its "n need attention" mark. The list is a
listbox: arrows, Home, End and Enter work as in the palette, and Escape closes it
and returns the focus to what opened it.

**The top bar** (52px) starts with the rail's toggle (*Collapse navigation* or
*Expand navigation*, `aria-expanded` while the rail is full). Then the page's
name. While the rail is full the bar says only the page ("Tasks"): the rail's
head names the scope beside it. While the rail is narrow it says "All workspaces
› Tasks" or "staple › Tasks", where the scope opens the workspace list in hub
mode. A view about this computer says "This computer › Usage" at either width,
and names the host instead ("devbox › Workspaces") when the page is open from
another device (`host.remote` in `/api/bootstrap`). On Flows on *All workspaces* it
names the workspace drawn at either width, with its tile, and on every scope has
the flow picker beside the page's name. On Workspaces the top bar
trades **New task** for *Find in folder* and a filled **Add workspace**.
Beside it sits the sync pill (below), then, on the right, the palette field
(*Find a task or command*, `⌘K`) and the **New task** button (`c`). The browser
tab is titled `View · Scope · staple`.

**The sync pill** says the workspace's sync state in a word or two
("Synced", "Offline", "2 waiting to send"); a click opens a short card with what
that means and the technical values behind *Show details*. It renders nothing
when the workspace is not connected, and it never prompts you to connect. It
reads `/api/cloud/status` once per workspace shown (on *All workspaces*,
`/api/cloud/workspaces` once), never on the poll. See [Cloud sync](../docs/cloud-sync.md).

**The toolbar** (44px) is only on views that use it (`viewControls` in
`lib/session.ts`): Tasks has all of it, Graph has the filters only, Milestones
has only *Done*, which moves into the top bar, and Queue, Usage and Analytics
have no toolbar. On the left: **Mine | All** where it has a reason (below),
then **Filter** with its count as a badge, then the
**quick filters**, one click each: *My tasks*, *In progress*, *Blocked*, *High
priority*, *Bugs* (only where `bug` is a configured kind) and *Unassigned*
(`components/filters/presets.ts`). Each is an ordinary filter, so a quick
filter and the same filter built in the menu are one thing. *My tasks* asks
once which assignee is you and remembers it in this browser (`staple:me:v1`).

**Show voided** (`components/voided/VoidedSection.tsx`) sits after *Done*, an icon
until it is on; the plan's bar has the same control. While it is on, a **Voided**
section above the list draws what was voided (`/api/issues?voided=1`,
`/api/plan?voided=1`), each with its badge and who, when, with which record and
why. A section and not rows among the rest: a voided record has no place in a
status, a count or an order, and nothing under the section reads its rows. It is
one answer for the whole page, never saved (`lib/show-voided.ts`), and only a
read, so no experiment gates it. A phone's header row is full, so there it is the
last row of the Filter menu, beside Plan's open filter, the last row of Features'
⋯, or of the list of Features on All workspaces. A row voided on one device while
another worked on it stays in the list and wears the badge, in Tasks and on every
lens of the plan alike.

**Mine | All** (`components/members/MineToggle.tsx`) is drawn only when Mine
would leave something out: the workspace has a member list on this computer
and, at the current Done setting with every other filter ignored, a task is
assigned to another member (a removed one included). One member, or a team
where nobody else holds a task: no switch, and the list is whole whatever the
browser remembers; the remembered choice waits for the switch to return
(`mineHasReason` in `lib/members.ts`, asked by the list and the quick filters
alike). It is the 28px segmented switch the List | Graph lens is, reaching 44px
under a finger, and it leads the filter line at every width under either state
of the unified workflow: first in this toolbar with a rule after it, first in
the phone's quick-filter strip (after Tasks' lens when the lens is there). The
list portals it into the line's lead slot (`lib/filter-lead-slot.ts`); it has
no row of its own. Under Mine, *All +2* says what is hidden (named in full for
a screen reader, "All, 2 assigned to jon hidden"), and the list's last line
says it in words: *2 tasks assigned to jon are hidden · Show all*. With the
switch drawn, "me" is this computer's member: *My tasks* reads *Assigned to
me*, never asks, and offers no *Not maya?*.
On the right: **Group**, **Sort**, **Done** and the **search** field. Controls
are 32px. Below 1280px their words drop and they become icon buttons with
tooltips, and the search folds into an icon that opens in place. Escape in the
search clears it; a second Escape leaves the field.

**On a phone** there is no rail and no drawer. The top bar starts with the
workspace switcher as a 32px pill (it opens the workspace list as a sheet), then
the sync state as one icon, search and New task. Under it, the view's name
large, its controls as icon buttons, and the active filters as one
sideways-scrolling row. A bottom **tab bar** holds five tabs
(`components/nav/ViewTabBar.tsx`): *Inbox* with its count (quiet, or in the accent
while something is new), *Tasks*, *Plan*, *Milestones*, and *More*.

The tabs are chosen by rule (`tabViews` in `lib/session.ts`): Inbox, then the first
three views offered, read down the order. A view is offered unless its Labs
experiment is off everywhere in scope, it is Graph while Graph is a lens of Tasks,
or it is Workspaces on a page for one workspace. A view behind an experiment is
never a tab, even while it is on. A tab wears the mark its view has.

**Every bottom sheet shares one frame** (`components/nav/BottomSheet.tsx`): a 36x4 handle in
a 16px zone, a 44px title row that ends in the close button, 8px at the sides, and 8px or the
safe area below. Pulled down by its handle or its title the sheet follows the finger: let go
past 80px it closes, before that it settles back in 0.18s (at once under reduced motion). Its
content keeps its own scroll. The rows of *More* and the workspace list are one of two sizes,
which that file exports: **44px** (a 20px icon, the name at 15px, a mark in the marks' register),
or **52px** for a row that says its state on a second line. A group's label is 28px.

*More* is a sheet with the rest of the rail. It is as tall with ten live runs as with one (385px
with the experiment off) and fits a 320x568 phone without scrolling until projects lengthen it. The
theme switch (`role="switch"`, *Dark mode*) is a 32px icon in its title row, after **Edit**, which
closes the sheet and opens *Edit navigation* ([the order of the pages](#the-order-of-the-pages)). Under it:

- with the unified workflow on, **Features in progress**: up to three, each with its
  percent done, and its workspace before it on *All workspaces*;
- the scope's views that are not tabs, in the rail's order: *Graph*, *Autopilot*, *Queue*
  and *Flows* with its count. While a run is live *Autopilot* is a 52px row: the state dot and
  "n live", and under it what is going on. With one live run of one agent it opens that run,
  otherwise the page. *Queue* is one while there is a next pick: "n ready", and under it the
  ticket an agent asking now is handed. On *All workspaces* it is the total alone;
- **Projects**: each project of the scope with its open count and a settings
  gear, its workspace before the count when the rows span several, then *New
  project*, which stands alone with no heading while there are none. Tapping one narrows Tasks
  to it, and it is marked while Tasks shows exactly it;
- **This computer** (the host's name when remote): the update and the year's Wrapped while there
  is one, then one row of 56px tiles, an icon over its name (`components/nav/NavTile.tsx`):
  *Workspaces* (all-workspaces page only), *Usage*, *Integrations*, *Analytics* and *Settings*.
  The current page's tile is drawn as the current tab is, and a mark sits on its icon's corner
  and in its spoken name.

The sheet closes before it opens a dialog, and the dialog opens with the focus
on the *More* tab, so that is where the focus lands when the dialog closes (on a
desk, a dialog opened from the rail returns it to the row that opened it,
`lib/return-focus.ts`). Escape, the scrim and Back close the sheet, and the focus
returns to the *More* tab. More is drawn as current when the page
is one of its views. The shell's controls keep their drawn size at every width:
under a finger the pill, the narrow rail's buttons and the top bar's search and
New task get 44px through an invisible hit area rather than a bigger box.
A view's own controls still grow to 44px on a touch screen at any width, except
on the [Milestones](#milestones) page, which keeps each control's desk look and
gives it a 32px tap.

**The run chip.** While a run is live, and Autopilot is not one of the tabs, a 32px pill sits
between the workspace and the sync state (`components/nav/RunChip.tsx`): the state dot and
"n live", the count and the colour the rail has at desk width (under 360px the number alone).
Its spoken name adds what is not working: "Autopilot, 4 live, 1 paused". It opens a sheet
(`components/nav/RunsSheet.tsx`) with one 52px row per scope, in the order a person needs
them: the scope, how long it has run, and what it is doing, after its workspace on *All
workspaces*. A row is a link to the one agent's run, a shared milestone's group, or the
Autopilot page where several agents are on it. Under *Next in the queue* is the ticket an
agent asking now is handed and why, then *All runs*; without a next pick a *Queue* row stands
there instead. The sheet outlives the chip: when the last run ends while it is open it says
nothing is running, and the focus goes to search as it closes.

**The address follows the page.** The workspace, the view, the search text, the
done toggle, a milestone focus and every filter are written into the URL (`ws`,
`view`, `q`, `done=1`, `focus`, one parameter per filter dimension;
`lib/session-url.ts`), so a link opens the same page. Going to another view or
workspace pushes a history entry, so Back returns from it; narrowing the list
replaces the entry. What a page says of itself beside those (Analytics' lens,
period and workspace, the flow and ticket of Flows) comes off the address when the
page is left, so no link from the next page carries it; Analytics opens again on
the lens and workspace it was left on. A view the page does not offer (Workspaces,
on a page for one workspace) is Tasks. An address naming a workspace the hub does not have, or a workspace
unregistered while the page is on it, lands on *All workspaces* with the filters
the page showed for it: an address that names a view shows its own (none when it
carries none), never the filters remembered for *All workspaces*. A milestone
focus or a run of that workspace is dropped, as on a switch. The page re-reads on
a change fingerprint polled every 1.5s (`lib/useStaple.ts`), so a write from the
CLI, MCP or another tab shows within one poll. A poll not answered within 8s is
given up and the next one asked, so a request lost to a network change cannot stop
the page refreshing.

### Empty states

A page, or a part of one, with nothing to show answers three questions in one
place and one voice: what is not here, why, and what to do next. Every one is
`EmptyState` from `components/plain/States.tsx`; no view draws its own. The one
exception is Settings' `EmptyState` in `settings/page/blocks.tsx`: a dashed slot
on a form's left edge, a part of the form rather than a page with nothing.

**Two sizes, and a line.**

- **Page** (`size="page"`, the default): the whole page, or a whole drawer, has
  nothing. A 48px soft tile with the icon, a `text-title` title, one
  `text-reading` sentence and at most one action, centred both ways in the
  region left under the page's toolbar, at every width. That region carries the
  `empty-host` utility (`styles/system-tokens.css`) and a height (`h-full`, or
  `min-h-0 flex-1`): it becomes a column only while a page empty state is its
  child, and the state's own auto margins centre it. A scroller that reserves a
  scrollbar gutter gives the gutter up while it holds only a page empty state,
  so the state centres on the same axis as on every other page.
- **Pane** (`size="pane"`): one part has nothing: a column, a tab, a popover,
  or a block above a list that still has rows. A 36px tile, a `text-body` title
  and a `text-label` sentence, in the flow and not centred down. The detail
  drawer's tabs use it (*No documents yet*, *No files on this ticket*, *Nothing
  has happened here yet*).
- **Line**: a hint inside a list that has rows (*Nothing scheduled here yet*).
  Not the component: one tertiary sentence at the list's own text size, on the
  rows' left edge, with no icon and no button. Plan's Ideas columns and Horizons
  sections keep theirs.

**Four kinds.** Why it is empty is `kind`, set on every use and written on the
element as `data-empty-state`:

| kind | meaning | icon | action |
|---|---|---|---|
| `empty` | nothing has been made here yet | the page's own nav icon (`viewIcon` in `components/nav/nav-model.ts`), so an empty page still looks like that page | the page's create command, if it has one |
| `done` | there is work, and all of it is finished and hidden | a check | show it |
| `filtered` | the reader narrowed it to nothing | a crossed filter | undo the narrowing |
| `missing` | a link to something that is not here (a ticket, a run) | a crossed search | go back |

**One action, in one place.** The action is `EmptyStateAction`: an outline
button drawn 32px at every width, whose tap reaches 44px on a touch screen
through an invisible area. While an empty state carries an action, nothing else
on screen draws it: not the page's header, toolbar or phone header slot, and
not the shell. An empty Tasks page and an empty Queue offer **New task**, so the
top bar's own New task (the phone's compose button) is hidden while they show
and is back with the first task; its place in the bar is kept, so nothing moves. Only
a filtered state carries several: one per fix. The filter bar's own *Clear all*
is not repeated beside them; it is the action only when no single fix is on
offer. A command to run is a `CommandLine`, which wraps and never scrolls. A
disclosure for whoever wants more (*Show details*) goes in the `footer`.

**The rules.** Controls in an empty state are drawn at desk size at every
width; none takes the coarse-pointer 44px height. Nothing in it can widen the
page or scroll sideways. The title says what is (not) here in sentence case,
about six words at most, with no full stop. The sentence says what will appear
here or what to do, in one sentence (two short ones at most). An action is
labelled with the same words as the page's own command. Test hooks a page
already had (`data-plan-nothing`, `data-issue-not-found` and the like) ride on
the `EmptyState` itself through its `data-*` passthrough. Loading and errors
are not empty states: they are `LoadingState` and `ProblemState`. A refresh
that fails while the page shows what it loaded keeps it, under one slim
`StaleLine` at the top of the content region.

**Where they are.** Besides the task pages, Analytics and its Estimates lens
with nothing measured, Usage with nothing collected, the Plan Timeline with
nothing to draw (no idea has a horizon or dates; the empty grid and its key are
not drawn behind it), a Plan filter that leaves a lens nothing (*Nothing in the
plan matches*, with **Clear filter**; on Ideas it sits under Raw's capture
field, which stays), and the detail drawer for a ticket that is not there
(**Close**). `test/ui-empty-states-more.test.ts` opens each of these in
Chromium at 390 (touch), 768 and 1440 and measures one empty state of the
right kind, centred within 2px in its region, a page no wider than the window,
no control drawn 40px or taller, and a 44px tap for every button on touch.

### Keyboard

| Keys | Where | Does |
| --- | --- | --- |
| `⌘K` / Ctrl-K | anywhere, even in a field | opens or closes the command palette |
| `c` | anywhere but a field or open dialog | New task |
| `[`, `⌘\` / Ctrl-\ | a desk, outside an open menu or dialog; a bare `[` not in a field (`⌘\` / Ctrl-\ works there too) | switches the rail between full and narrow, the focus staying on the same row |
| ↑ ↓ ← → Home End Enter Space | the Tasks grid | move, fold and unfold, open |
| `s` | a focused task row (desk) | opens the row's status menu |
| `j` / `k`, Alt-↓ / Alt-↑ | task detail | next or previous task in the list on screen |
| Escape | an open surface | closes it (the palette, a dialog, the detail, the workspace list, the More sheet) |
| Alt-↑ / Alt-↓ | Queue and Milestones rows, settings lists, the pages in Settings › Navigation | move the row up or down |
| Alt-Home / Alt-End | Queue rows | move the row to the top or bottom |

The palette's first group lists the views, all but the current one. Recently
used commands lead the list; the "Go to" commands otherwise follow the rail's
order: "Go to Inbox", "Go to Tasks", "Go to Plan", "Go to Milestones", "Go to
Graph", "Go to Autopilot", "Go to Queue", "Go to Flows", "Go to Estimates"
(which opens Analytics on its Estimates lens), "Go to Usage" and "Go to
Analytics". Then "Settings", "Settings: Usage", "Settings: Sync
overview", "Settings: Statuses" and "Customize navigation" (Settings › Navigation), and in hub mode
"Switch to All workspaces" and "Switch to" followed by each workspace's name.

## Tasks

The Tasks view (`views/TreeView.tsx`, `views/tree/`) is every issue of the
scope as one tree, read from `GET /api/issues` (resolved work included, hidden
by the Done toggle until you ask for it). On *All workspaces* it shows every
workspace's issues at once. It has the whole toolbar: Filter, the quick
filters, Group, Sort, Done and search.

**Rows.** A row is 40px on a desk (44px on a touch screen) and one 48px line on
a phone. Left to right it carries the priority signal, the fold chevron, the
status icon (a button: its menu, or `s` on a focused row, changes the status),
the kind glyph, the identifier and the title, then the cues below, the
*Autopilot* badge when a run holds the task, dependency badges (what it waits
on and what waits on it; a click opens the dependencies dialog), labels, a
worklog cue (whether somebody else could pick it up), one avatar for the claim
and the assignee, and the date it last moved. As the window narrows the row
drops the least useful parts first, in a fixed order
(`COLLAPSE_LADDER` in `components/task-list/row-layout.ts`): the second label
below 1280px, label names below 1024px, the worklog cue below 960px, the date
below 880px, the rolled-up plan and cue words below 768px, and the decorative
marks and the identifier below 480px. A folded parent shows its sub-tasks'
progress and, when they are estimated, their plan (*about 6 days of work*; `est
6d5h` on a phone). The `⋯` menu on a row is the [row menu](#queue) (open,
change status, queue). A refused status change shows as a notice under the
row.

**Keyboard.** The grid is one tab stop. ↑ / ↓ move (Shift extends the
selection), → unfolds or steps into the children, ← folds or goes to the
parent, Enter opens the row (or folds a group header), Space selects, Home and
End jump, and Escape clears the selection, then closes the detail.

**Search.** The toolbar's search field narrows the list by text as you type;
it is part of the filter state and of the address (`q`).

### Grouping

The tree is ungrouped by default: one hierarchy, parents over children. The
"Group" control adds an axis (*Status*, *Pickup order*, *Epic*, *Kind* or *Horizon*;
*No grouping* goes back) and each axis is a way of *displaying* the same rows,
never a second copy of them. *Pickup order* reads `GET /api/inbox`: the store's
own dependency-ordered sections, with *Pending approval* first.

**Milestones in the tree.** Ungrouped and under every axis but Epic, a row with
no parent that is a direct member of a milestone is drawn under that milestone,
in the list's copy only; a real parent always wins. A milestone row opens one
level by default.

**Expansion.** Every parent has one expand/collapse state, keyed by the issue
and shared by every axis, so an epic folded in the ungrouped view is folded
under Group by Epic and vice versa; the choice survives the poll, a view switch,
and a reload. On first visit — before you have clicked anything — a parent is
**open when it, or anything beneath it, is active** (in progress, in review, or
blocked) and **folded otherwise**, so live work is on screen and the backlog is
not a wall. Group by Epic uses exactly that default; the epic's own row is the
top of its section, its chevron is the only fold, and nothing is collapsed on
your behalf.

**Epic sections.** Under Group by Epic every row sits under its top-level
ancestor, with the epic itself as the section's first row (dimmed, when the
current filter removed it) and "No epic" last for rows that have none. Adjacent
sections are separated by one rule — 8px of air plus a hairline — whether the
next section is headed by a real epic, a ghost of one, or the "No epic" header,
at every width. There is no gap between an epic and its own first task.

### Row cues

Ungrouped is the normal working view, not the absence of information. Every row
in it carries four readings, and none of them changes the row's height (the
`--row-height` and desk-row sizes in `components/task-list/task-list.css` and
`desktop-row.css`):

- **Status**: the status icon, in its own column.
- **Kind**: the glyph the workspace configured for that kind (see
  [Glyph catalog](#glyph-catalog)). A plain task's glyph is left out on a desk.
- **Pickup**: one glyph, and a number when there is one, right of the
  identifier. Below 480px the marks become one plain pill.
- **Milestone**: a `◇` marker when the row is planned under a milestone, shown
  on a desk as a chip with the milestone's name. It is a button: it opens the
  Milestones view with that milestone focused. When the row's work belongs to a
  horizon of the plan (`row.horizon`: its membership, derived from the plan or put
  there, else its nearest ancestor's), the chip names the horizon with `◇`, in
  every grouping and on landed work too. Below 480px, where this mark is dropped,
  a compact `◇ Now` chip keeps its own slot and gives the full name on a tap.
  *Group: Horizon* sections the list by horizon in the plan's order, then *No
  horizon*, and does not nest members under their milestone again. Horizons
  themselves are not rows when planning is on: `/api/issues` leaves them out.

**The pickup cue speaks the queue's vocabulary** (see [queue.md](queue.md)), one
word per row, first match wins:

| Cue | Glyph | Prints | Means |
| --- | --- | --- | --- |
| Pickable | `▸` | `next` | the one row the resolver would hand an agent right now |
| Queued | `#` | `#5` | eligible, but the plan puts an earlier row first — the **effective** position |
| Queued (container) | `#` | `plan #2` | an epic or milestone the plan holds — the **plan** position |
| Waiting | `⋯` | — | an unresolved blocker, or a blocked status |
| Gated | `⚑` | — | a human review gate holds it, or it stands behind one |
| In flight | `◐` | — | somebody is holding it, or it is already being worked |
| Unqueued | `·` | — | not in the pickup plan — still work, just later |
| Unavailable | `–` | — | its status cannot be checked out |

A **resolved** row has no pickup cue at all: finished work is not waiting for
anything, and saying it is "not pickable" would file it beside work that is stuck.

**Two numbers, and they are not interchangeable.** An actionable row prints its
position in the *effective* order — the sequence an agent receives — and a
container prints the position of the *plan* row it sits at, spelled out as
`plan #2` so the two can never be read as one scale. A container is never in the
effective order (the resolver expands it in place), so it never gets an
effective number, and a leaf never borrows its container's plan number.

**Glyph and word, never colour alone.** No cue carries a hue. Every one of them
has a `title` tooltip and screen-reader text saying the same sentence — the word
first, then what it means, then the position, then the queue resolver's own
reason where there is one ("STA-3 is queued behind STA-9, awaiting approval by
VP"). The milestone marker's accessible name names the milestone and says where
it goes.

**Where the numbers come from.** One read of `GET /api/queue` per poll, joined
onto the list in the browser by identifier, memoised, refreshed by the same 1.5s
fingerprint as everything else. That one join feeds both halves — the number a row
prints and the number **Queue position** sorting orders it by are the same value,
so the list can never sort by anything other than what it shows. The list
*displays* these numbers and can never set them — presentation sort is not the
queue.

**Ungrouped only.** The cues are joined only in the ungrouped view; the grouped
axes render without them. The queue is still read whenever a workspace is in
view, because the row menu needs the plan's `revision` and entries to queue a
task from any shape of the list. In hub mode the cues appear once a workspace is
selected: a plan is a per-workspace sequence, and there is no cross-workspace
order to show.

### Sorting

The "Sort" control sits beside "Group" and names both halves of its own state without
being opened — "Sort: Activity" with a direction arrow on the trigger, and the whole
reading, "Sort: Activity · Most active first", as its accessible name and tooltip, never an arrow you have to
decode. Every mode is a real radio in a labelled group, so Tab and Enter operate it.
The choice is stored **per workspace and per view** under the same
`staple:view:v1` key as the grouping; a scope you have never set uses the default, and
setting one back to the default forgets it rather than pinning it.

**Sorting is not the queue.** Ordering the list by queue position is a statement about
your screen; it cannot move an item in the pickup plan, change checkout eligibility, or
reorder a dependency. See [queue.md](queue.md).

Direction flips the **primary key only** — every tie-break below runs forwards in both
directions, so two rows that tie never swap and "descending, then ascending" is exactly
where you started. Under Queue position, unqueued rows come last in both directions.
Every chain ends in the identifier, which is unique and compared **numerically on the
number part**, so STA-9 precedes STA-10 and the list cannot reshuffle on the 1.5s poll.

| Mode | Orders by | Tie-break chain, in order | Parent rollup |
| --- | --- | --- | --- |
| **Activity** (default) | a live claim first, then the configured status order | priority → newest update → identifier | best activity tier in the subtree |
| **Queue position** | the effective queue position; rows with one before rows without | activity → priority → newest update → identifier | earliest effective position in the subtree |
| **Status** | the workspace's configured status order | priority → newest update → identifier | — |
| **Priority** | critical → high → medium → low | activity → newest update → identifier | — |
| **Updated** | when anything last moved | priority → identifier | latest update in the subtree |
| **Created** | when the ticket was filed | priority → identifier | — |
| **Identifier** | the number, numerically | — (identifiers are unique) | — |
| **Title** | alphabetically, locale-aware | identifier | — |

Only three modes roll a parent up over its descendants, and each is named above; the
other five read the row and nothing else. A rollup counts only rows the current filter
kept, so an order is always accountable from what is on the screen. A status the
workspace order does not mention ranks last but still ranks.

**Queue position has one scale, and it is the effective one.** A row sorts by the
position its own cue prints — the place in the sequence an agent receives. A **container**
never has one (the resolver expands it in place), so it sorts by the *earliest effective
position among the rows it holds*; its `plan #2` caption is a place in the plan, a
different ruler, and the sort never reads it. Anything the queue has no position for —
waiting, gated, in flight, unqueued, resolved — sorts after everything that has one, in
both directions. The numbers come from the same browser-side join as the cues, so the list
always sorts by exactly what it prints.

Sorting orders **siblings**: it never lifts a child out from under its parent, and it
applies inside a group exactly as it does in the ungrouped view. Under Group by Status
the activity tier is inert — every row in a status bucket ranks equally on it — so the
default mode there is priority, then the newest update, then the identifier. Under
*Pickup order* the store's own dependency-ordered rank *is* the activity tier,
so Activity — the default — renders the queue exactly as `/api/inbox` published it,
"Least active first" renders the back of it, and every other mode reorders inside each
section by the key you named. Gate holders still head Pending approval whatever you sort
by: that is what the section is, not an order you chose.

### Filtering

The *Filter* button opens a two-page menu: pick a dimension, then pick values inside
it. **Alternatives inside one dimension are ORed, dimensions are ANDed** — "gated or
waiting, and in Release 1.0" is one question — and an empty selection is the *absence*
of a constraint rather than "match nothing". Every option is enumerated from data the
server sent: statuses and kinds from the workspace vocabulary, assignees and labels
from the rows on the page, milestones from `/api/milestones`, epics from the rows' own
ancestry. Nothing in the menu is a value this build invented.

| Dimension | Values | Read from |
| --- | --- | --- |
| **Status** | the workspace's configured statuses | the issue |
| **Blocked** | Blocked or waiting on another task | the status and the open blockers |
| **Kind** | the kinds present, in the configured order | the issue |
| **Horizon** | the horizons on the page in the plan's order, plus No horizon; offered only when some row is on one | the row's `horizon` |
| **Assignee** | the names on the page, plus Unassigned | the issue |
| **Priority** | Urgent, High, Medium, Low | the issue |
| **Label** | the labels on the page | the issue |
| **Claim** | Working now, Stale claim, Held, Unclaimed | the claim reading |
| **Handoff** | Stale worklog, No worklog | the worklog summary |
| **Gate** | Awaiting approval, Queued behind a gate | the gate siblings |
| **Pickup state** | Pickable, Queued, Waiting, Gated, In flight | the queue resolver |
| **Milestone** | every milestone, by title | milestone **membership** |
| **Epic** | the top-level ancestors present | the row's ancestry |
| **Project** | every tracked project, by name (captioned with its workspace when the page spans several) | the issue's `projectId` |

**Pickup state** is the resolver's own word for the row when the server sends one
([queue.md](queue.md), step 3). When it does not, four of the five are derived locally in the
resolver's order — gated (its own gate, or the gate it stands behind), waiting (an
unresolved blocker or a blocked status), in flight (a claim, a checkout, or a working
status), pickable (everything else) — and a resolved row has no pickup state at all.
*Queued* is the one the browser never derives: it means "eligible, but the plan puts an
earlier row first", and order is the resolver's knowledge, not the page's.

**Milestone is membership, never the tree.** A milestone contains epics and tasks
without reparenting them, so filtering by one selects its members — which may include a
row whose own parent is not a member, and exclude a child of one that is.

**Epic** is the top-level ancestor, and a top-level row is its own epic, so selecting one
keeps the epic and everything under it.

**Chips.** Every active value gets a chip naming its dimension and its value —
"Pickup state: Gated", never a bare "Gated", because a label, an assignee and a
milestone can all be called the same thing. Clicking a chip reopens its own menu, the
`×` removes that one value, and "Clear all" resets to the shipped default (which
re-hides done work).

**Hierarchy survives a filter.** A parent the filter removed is still drawn above its
surviving children, dimmed, as a ghost — it is a bracket around rows rather than a row,
so it is not in any count and it folds like the real one would.

**An empty page says why.** With nothing left, the view names the dimensions
responsible: either the one whose removal would bring rows back and how many (*No
task matches all of these filters. Removing Priority would show 4 tasks.*), or,
with several, one *Remove … · n tasks* button per filter that would, or that they
exclude every row only in combination, or — for a selection that could not match anything whatever the data said,
such as *done* plus *pickable* — that the two cannot both be true and one has to go.

**Filters persist per workspace and per view**, under the same `staple:view:v1` key as
the sort and the grouping. A scope you have never filtered in opens with whatever the
older global filter key (`staple:filters:v1`) holds, so nothing is lost on upgrade. Changing a filter is a
statement about your screen: it cannot touch `queue.policy`, the pickup plan, or any
write path.

### What the view tests prove

Grouping, sorting, filtering and the row cues meet on one page. The tests that hold
that page together are listed here so a change knows what it is up against.

All of them are pure functions or `react-dom/server` markup: the app's component tests
use no jsdom and no screenshots. **A "visual check" below means the rendered markup at a
phone width and a desk width, with class and attribute assertions, plus the
`task-list.css` rule that does the rest.** (One repo test, `test/ui-phone-back.test.ts`,
drives real Chromium through `playwright-core` against the built app, for the phone's
Back behaviour.)

One board — `views/tree/drift-fixture.ts` — backs all four files: two epics, one open
and one folded, a gated child, a stale claim, a done child, a custom kind, a milestone
whose two members sit under different epics, and a `/api/queue` payload covering every
cue state. Every file below reads it, so a claim proved about the model is a claim about
the same rows on the screen.

| File | What it pins |
| --- | --- |
| `views/tree/view-combinations.test.ts` | every sort mode × every grouping axis keeps section membership, the header counts, the nesting and the published visible order; filter combinations keep the ghosts and agree with the counts the menu and the empty state print; a queued milestone member is cued and ordered consistently; a folded epic keeps its rollup and its cue |
| `views/tree/polling-stability.test.ts` | the 1.5s poll changes nothing you chose — sort, filters, folds and cues all survive a fresh payload, a new queue payload moves the cues and nothing else, and the rendered page is identical bar the absolute timestamps |
| `views/tree/view-a11y.test.tsx` | the sort trigger names the mode *and* the direction in all sixteen states; chips and the empty state name the dimension, the value and the count; all six cue words reach a screen reader; `aria-level` and `aria-expanded` on rows and group headers; the controls tab in reading order and the grid has one roving tab stop |
| `views/tree/view-responsive.test.tsx` | all five groupings at 400px and 1440px draw the same sections, rows, levels and cues; labels degrade from names to dots to none; the rolled-up plan is absent, not hidden, on a phone; the row stays one 48px line on a phone; the date and the worklog cue drop in the ladder's order |

Alongside them, `lib/sort-modes.test.ts` walks each mode's key and tie-breaks,
`lib/filter-dimensions.test.ts` and `components/filters/filters-render.test.tsx` walk the
dimensions, `views/tree/tree-model.test.ts` pins placement and ghosts, and
`views/tree/group-header.test.tsx` pins the epic-axis rhythm.

`view-combinations.test.ts` also pins three cross-cutting rules: the chosen
sort reaches the *Pickup order* grouping, **Queue position** orders by the numbers the cues
print, and a container is ranked on the effective scale rather than on its plan index.

## Queue

The Queue view (`views/queue/`) is the editor for the [pickup queue](queue.md): the
order agents take work in, as one dense list the full width of the content card, in
the Inbox's register (sticky sunken headers, one scroller, one tab stop). Everything on
it is the store's answer: `GET /api/queue?all=1&pickup=1` for a workspace, or
`GET /api/queues` for every workspace at once (`use-workspace-queue.ts`). The rail's
"n ready" is this page's own count (`core/queue-summary.ts`). Resolved plan
rows stay in place, dimmed and struck through, so the plan's numbering has no gaps.
The page's own width decides its layout (a container query at 860px), not the window's.

**A workspace page** has a strip: the policy tag (*Advisory order*, or *Strict order*
with a lock), a meter and *19 in the plan: 3 ready · 4 being worked on · 11 waiting · 1
done*, *Clear n finished* when the plan holds resolved entries (it prunes them), *Autopilot
is working this queue* while a live run works this workspace's queue, and **Add to
queue**. The policy tag opens one paragraph on what the policy means and *Change in
Settings*; it does not switch it. On a phone, Add to queue sits on the page's title line.

**All workspaces** lists every workspace's plan in its own section, in registry order:
*4 plans across 6 workspaces. Each workspace keeps its own order.* with *Collapse all*
(on the title line on a phone), then each section's sticky header (fold, the workspace,
its policy, its counts, Add to queue). A workspace whose plan could not be read is a
banner above the sections. Containers start folded here and open on a workspace page.

**Next.** The first row under every header names the task an agent asking right now
would be handed, and why that one: *First in the order*, or *#5 in the order · ahead of
it: 4 being worked on, 1 waiting*, or, for a pick from the open work after the plan,
that the plan has nothing ready or that there is no plan. A click shows that task in the
list (opening its container and paging as needed) and flashes it; *Open* opens it. With
nothing pickable it turns amber: *Nothing can be picked up right now*, with what is
waiting and being worked on. It is the only place the word Next appears; the pick's own
row in the list wears the same tint.

**The order.** The plan's entries in plan order. An entry's gutter is its plan position,
which is also its drag handle. Each row has a state column with one vocabulary, a mark
and words, never colour alone: *Ready*; *Working · holder* (with *quiet 8d* once idle for
30 minutes or more, the app's stale-claim rule); *Waiting on APP-3, APP-4* (each a link
to that row); *Blocked on a person*; *Needs your approval*; *In review*; *Another
member's*; *Done*; or the store's own sentence. A queued epic or milestone rolls up as a meter and *10 tasks · 2 ready · 4
being worked on*, and opens to its tasks in the order an agent meets them, each with its
pickup number (`#5`, dimmed while claimed), under a caption for each epic between the
entry and the task; five first, then *103 more in APP-10 · Show all 108*. An entry the
order already reached through an earlier one says *Already in the order at #76, inside
APP-10*. An entry's note is a line under it.

**After the plan.** Every other open task follows in one folded line, *After the plan ·
61 open tasks · agents take these in list order once the plan runs out*; open, the same
rows without numbers, each with *Add*, ten first. With no plan it is *Open work*, open on
a workspace page, under a *No plan yet* block with Add to queue.

**Reordering.** Drag an entry by its number (a 2px line shows where it lands; pointer
events, so a mouse and a finger are one path), Alt-↑ / Alt-↓ and Alt-Home / Alt-End on a
focused entry, or the row menu's moves. Every path ends in one `POST /api/queue/reorder`
carrying the plan's `revision` as `baseRevision`, and the new place is announced
(*APP-12 is now 1 of 3*). While a section's write is out its handles are inert and the
entry being written is dimmed. Alt and an arrow on a task under an entry does nothing.

**The keyboard.** The rows of every open section are one tab stop: ↑ / ↓ (and k / j),
Home / End, → / ← to open and fold a container, Enter or Space to open the task.

**The row menu** (`components/QueueRowMenu.tsx`, the `⋯` on every row): on an entry
*Open*, *Move to the top*, *Move up*, *Move down*, *Move to the bottom* with their keys,
and *Remove from the plan*, disabled while somebody holds the row, naming them; on a task
under an entry or after the plan *Open*, *Queue next* and *Queue last*.

**Adding.** *Add to queue* opens a search over this workspace's open work that is not in
the plan and adds the one you pick to the end. It never offers to create a task.

**A stale reorder.** The store refuses a write built on an old `revision` and changes
nothing, so the page re-reads and puts an amber line under the header: *The plan changed
somewhere else, so your move was not saved. The order below is the current one.* with
**Apply my move again** (re-applies the intent to the current plan, keeping what the
other writer added and dropping what they removed) and **Dismiss**. Any other refusal is
the store's own sentence in the shared refusal panel.

`views/queue/queue-render.test.tsx` renders the pieces to static markup;
`queue-words.test.ts`, `queue-lines.test.ts`, `queue-drag.test.ts`, `queue-model.test.ts`
and `queue-summary.test.ts` pin the words, which rows are drawn, the drop slot, the plan
join and the counts.

## Graph

The Graph view (`views/GraphView.tsx`, `views/graph/`) draws the dependency
graph from `GET /api/graph` with React Flow, laid out left to right by dagre.
Only issues that take part in a dependency are drawn. The toolbar's filters
apply here too (the same predicates as Tasks, joined on identifier). One canvas
(`GraphCanvas.tsx`) draws three surfaces: *Tasks › Graph*, a feature's or
milestone's **Map**, and a ticket's **Connections**. They differ only in size
and in what the bar offers. Full screen is the same canvas at the window's size.

**Surfaces.** *Tasks › Graph* runs full bleed under the filter row. A record
page's Map runs from its tabs to the bottom of the window (at least 22rem), so
the Key, zoom control and minimap are on screen when the tab opens. In the
drawer, the Map is `clamp(22rem, 62vh, 44rem)` and Connections is
`clamp(20rem, 52vh, 34rem)`. Connections marks its ticket without tracing from
it, since everything drawn there is already its chain. Loading, empty, could
not load and *the filter hides everything* are drawn inside the frame with the
bar in place, so Relate still works on an empty Map.

**The bar.** A 40px bar inside the canvas frame (48px in full screen) replaces
the old sentence, legend and toolbar rows. The left side says what is drawn
(*34 tasks · 33 links · 6 epics*), or the selection (*STA-232 waits on 16 · 7
wait on it ✕*) while there is one. The right side holds, in order: Relate and
Lanes (Map, Connections), **View**, **Epics**, Canvas|List, `⋯` (Key, Minimap,
Auto-arrange, Copy link, Export) and Full screen. On a phone, Epics, List and
Relate move into `⋯`, one row each. Every control is drawn at 28 to 32px, and
under a finger it is reached through an invisible area of at least 44 × 44px.

- **View** (*View: Frontier · done settled*): a mode, *Off*, *Frontier* (only
  what could be picked up right now; a blue *Ready* mark that survives hover and
  selection) or *Path to target* (only the unfinished work between now and the
  selected issue; disabled until one is selected). Done work can be *Shown*,
  *Settled* (quieter still) or *Hidden* (its edges bridge across it). The done
  setting starts from the page's Done toggle.
- **Epics**: the picker lists the epics as a tree, with search and *Collapse all*
  / *Expand all*. Ticking epics narrows the canvas to them and their child epics.
  `/api/graph` on *All workspaces* carries no parents, so the hub graph is flat
  and the picker is hidden.
- **Copy link** puts the canvas state in the address as `?graph=` (mode, done,
  selected and collapsed epics, the target), so a shared link opens the same
  canvas and reopens the target.
- **Export**: *PNG (for a slide)* or *SVG (vector, editable)*, saved as
  `staple-graph-YYYY-MM-DD` with a caption naming the scope and the date.
- **Auto-arrange** drops dragged positions and applies the default layout.
- **The Key** names only what the canvas draws. It opens by itself only when
  there is more than Blocks to explain; otherwise `⋯` carries a dot.

**Full screen.** An in-app overlay over the whole window, shell included, made
from the same canvas, not a second copy, so the view, zoom and selection carry
across. `F` or the bar's button toggles it, and Esc or a phone's Back leaves it.
The bar carries the record's name and *Exit Esc*. On a desk the selected ticket
docks as a 344px inspector whose *Waits on* and *Waiting on this* rows select
their ticket on the canvas, and open it when it is not drawn. On a phone it is a
sheet at the bottom of the canvas. Opening a ticket from full screen stacks the
detail above it, and closing the detail returns to full screen.

**Selecting.** A click selects. The selected ticket gets a ring, its chain stays
lit, and a peek card at the stage's top right shows its status, number, title,
three facts (open blockers, what waits on it, then progress, estimate or the size
of its chain) and **Open task**. Enter, a double click or Open task opens the
[detail](#task-detail). Esc steps back one level at a time: menu, selection,
focus, full screen.

**One hierarchy.** Everything on the canvas is drawn at one of five strengths:
rest, lit (on the chain), origin (pointed at, or the keyboard's card), selected,
or stepped back. A stepped-back card keeps an opaque fill and its content drops to
30% (34% in dark), so an arrow never shows through a card. A stepped-back arrow
keeps its colour at 26% (32% in dark), always quieter than the cards it joins.
Opacity never states a fact: done work is settled (a muted fill and title),
outside work is dashed and tagged *outside*, and planned work is dashed and tagged
*planned*. `styles/graph.css` is the only place a strength is written. Hover
waits 70ms before it traces (40ms from card to card), keeps the trace 120ms after
the pointer leaves, and never removes the selection's ring. Pointing at an epic
box's header lights only the box, and the empty space inside a box pans.

**Arrows.** One curve per arrow, drawn under the cards and over the epic boxes,
running from an issue to the work that waits on it. *Verified with* is dashed,
*may affect* is dotted, an arrow behind its source wears the one warning hue, and
an arrow that stands for several dependencies or crosses hidden work carries a
pill (`×3`, `hidden`). Pointing at an arrow lights it and both its ends, and a pill
at its midpoint says what it means (*STA-231 blocks STA-232*).

**Epics.** An expanded epic is an opaque box around its members, with its progress
(*3/4 done*) and a *collapse* chevron in its header. A collapsed epic is one card
with a stacked edge and its done count, and its chevron expands it. With more
than 24 issues drawn, every epic starts collapsed. Opening or closing one epic
re-lays out that level only and zooms to it; *Expand all* refits. A record's Map
does not draw the record as a box around itself.

**Zoom and framing.** The canvas opens on everything when everything fits
readably. Otherwise it opens on the epic with the most unfinished work that has
something ready, with the minimap on. The zoom control (−, the zoom as a number,
+, and **Fit**) replaces React Flow's controls. Zoom is semantic:

| Zoom | A card shows | An epic shows | Arrows |
| --- | --- | --- | --- |
| 68% and up | status, number, two-line title | its header | as above |
| 30% to 68% | status and number, 11px on screen | a frame label in its header strip, 11px on screen | 1.1px on screen, lit 1.9px |
| under 30% | a block in its status colour | the frame label, where the box is at least 96px wide | 0.9px on screen, no heads |

Dragged positions are kept per mode and workspace in the browser
(`staple:graph-positions:v2:…`) and saved when a drag ends. On a phone the Key
starts closed and there is no minimap.

**Keyboard.** The canvas is one tab stop (it never adds a stop per card). Right
and Left walk along the arrows, Up and Down move within a column, Space selects,
Enter opens, Esc unwinds, `F` toggles full screen, `1` fits, `+` and `-` zoom,
`?` toggles the Key and `M` the minimap. The focused card wears the house focus
ring over every other state.

**Scope.** With one workspace chosen in hub mode, the canvas shows that
workspace's issues plus each issue in another workspace that blocks one of them
or is blocked by one (`views/graph/graph-scope.ts`). *All workspaces* shows the
whole hub graph.

## Milestones

The Milestones view (`views/milestones/MilestonesView.tsx`) is the planning view
for [milestones](milestones.md): dated, human-ordered plans that contain epics
and tasks without moving them. One workspace's page is an outline
(`views/milestones/MilestonesOutline.tsx`), the shape of Plan's Horizons lens
(`views/plan/HorizonsLens.tsx`): one scroller of stacked sections, one per open
milestone, with the lens's paddings, type sizes, hairlines and sticky headers. A
horizon and a plain milestone read alike, and a page of many milestones scans as
a column of headers. The two panes it replaced showed one milestone at a time
beside a list of cards.

The page reads every milestone, finished ones included (`GET /api/milestones`
with `all`), so which milestones it lists does not depend on the *Done* toggle.
The toggle, the same one the Tasks view uses, decides only whether finished rows
show inside a milestone's work. Widths are the page's own container
(`@container/ms`), not the window: "under 760px" below is `MILESTONES_NARROW` in
`views/milestones/milestones-memory.ts`.

**Turned off.** A workspace without the `milestone` kind shows *Milestones are
not turned on in staple.* (the workspace's name) and a **Turn on milestones in Settings** button
that opens that workspace's *Task types* in [Settings](#settings).

**The outline, top to bottom.** On a desk, the page's toolbar (below). Then one
section per open milestone, sorted by plan position, then target date, then
identifier (`sortMilestones`): an unplanned milestone sits below every planned
one, and a date never reorders a plan. Then the Finished shelf. Under 760px, a full-width
**Add a milestone** row ends it. While the list loads, two skeleton sections
shaped like a header stand in. A workspace with no milestones says *No
milestones here yet* with a **+ Milestone** button. With only finished ones, one
quiet line says *No open milestones* above the shelf. A list that fails is the
page's error; a section whose own read fails shows the error with **Retry** in
that section and leaves the others alone.

**A section's header** (`views/milestones/MilestoneSection.tsx`) is sticky. Its
first line: the fold chevron; the glyph (a ring filled to the server's percent,
red when the milestone is overdue, the check when done, a dotted struck ring when
cancelled); the name, which opens the milestone's [detail](#task-detail); the due
date in words with its calendar button; then *Queued #2* when the milestone has
its own row in the pickup plan, or **Queue** when it has none; and `⋯`. The
second line is the progress bar with its percent and the flags: *Waiting for
your approval*, *2 blocked* and *behind* (the pace check's verdict). An overdue
milestone gets no flag: the red date and the red glyph already say it. The third
line is one sentence of facts: *2 of 10 tasks finished.*, what waits (*3 are
blocked: 2 wait on other tasks, 1 on a person.*), the cancelled tasks the count
leaves out, and *Next up: STA-67, 3 ahead of it in the queue.* (*first in the queue* when nothing is ahead: the number is the ticket's place in the whole pickup order, so it is said as what is ahead rather than as a rank that reads like a place in this milestone)

The header draws from the list row alone, so a folded section asks the server
for nothing more. The one-milestone reads (`views/milestones/useMilestoneWork.ts`:
the milestone view and its issue detail) start when the section is unfolded, when
its `⋯` is first opened, or when it waits for an approval.

**The status lives in `⋯`.** There is no status pill in the header. The store
derives a milestone's status from its members, so the page and the Tasks list
give one answer, and a person changes it rarely: a pill on every header would
offer a control nobody needs at every glance. The `⋯` menu holds *Open details*;
*Status*, a submenu of the detail's own status items with the same hold-back
reasons, and *Ask for approval* where it is offered (`detail/IssueActions.tsx`,
one controller and one set of rules); *Change due date*; *Queue* or *Remove
from the queue*; and *Collapse* or *Expand*. A queue write that is refused shows
the store's sentence in the section.

**The gate.** A milestone with a gate shows the task detail's approve and
send-back block under its header, through the same action controller, refusals
and signing, whether the section is folded or not: it is what the person is
asked to act on.

**The due date** (`views/milestones/MilestoneDue.tsx`) is said in words: the
target a person set (*Due 15 Oct, in 18 days*, *Due today*, *Due tomorrow*,
*Was due 12 Oct, 3 days ago*, and only *Was due 12 Oct* once the milestone is
finished or cancelled); with no target, a projection from the work still
estimated in it, *Due ~3 Oct (estimated)*, or *Due no earlier than ~3 Oct
(estimated)* when some open tasks cannot be forecast; a finished milestone with
no target says *Finished 3 Oct* (*Closed 3 Oct* when cancelled), from its
`closedAt`; and otherwise *No due date*. The projection is now plus the view's
`remaining.forecastSeconds` ([milestones](milestones.md)), all open work summed
rather than the critical path, and it is never stored; its tooltip gives the
estimated and forecast hours and how many open tasks it leaves out. Overdue is
judged on the reader's local calendar day, so the words, the red and the facts
agree. The calendar button beside an open milestone's date (*Set a due date*,
or *Change the due date*), and *Change due date* in `⋯`, open a date field
holding the set target, or pre-filled from the projection when there is none;
**Save** writes the milestone's own target through `POST /api/milestone/update`,
the same write as `staple milestone set --target`, and a set target has a
**Use the estimate** (or **Clear date**) button that removes it. The milestone's
task detail shows the same control as its Due property.

**The Goal line.** Under the header, unless the section is folded: one row with
the lens's line metrics, *Goal*, *1 of 4 met*, the pace pill (*On track*,
*Behind*, *Overdue*, …) and, while folded and from 760px, *Next:* and the first
criterion that is not met. It opens the criteria in place: each criterion as the
milestone's detail draws it (`CriterionRow` in `detail/MilestoneGoal.tsx`), the
marks the check cleared as quiet lines under them (`ClearedMarks`, the one
component the drawer uses too: *bob's met mark on "Old wording" was cleared: its
criterion was removed.*, *alice's earlier unmet mark on "Ships" was replaced by
a later one.*), then the pace sentence. It starts open when judging is the job:
the milestone waits for approval, or all its work is finished and it is not
closed (`goalStartsOpen`). Otherwise it starts folded, because on most days the
goal is context and the work is the job.

**The Plan line.** A milestone that is a [horizon](plan.md#presentation), with
planning on, gets a second line like the Goal line: *Plan*, *17 ideas* and an
**Open in Plan** link to the Horizons lens. It unfolds the horizon's summary and
outline in place (`HorizonPlanTree`), and starts folded.

**The work.** The members (`views/milestones/WorkTree.tsx`) are drawn in the
Plan outline's grammar, so a horizon's ideas and a milestone's tickets read as
one kind of tree: Plan's grid and column widths by the tree's own width, its
18px depth guides and chevron, a 14px status glyph, its hairlines and its
two-line form under 760px. It does not render the Tasks list's row; it reuses
that row's parts for what a cell says (the status glyph, the parent rollup, the
dependency, claim and pull request cues, the who badge, the date). A sunken
strip names the columns: *Work, in order* with the item count, *Progress*, *Now*
and, from 1040px, *Updated*. Every row starts chevron, glyph, title at one x for
its depth: there are no leading priority bars and no kind icon slot, because a
slot only some kinds fill left ragged gaps. After the title, quietly: the
identifier, the kind as a word when it is not a task or an epic, the *next up*
flag and the member's note. *Progress* is the rollup bar and count for a row
with children and the status in words for a leaf; *Now* is what stands in the
way or who is on it; *Updated* carries the priority, the assignee and the date.
Each member starts as one line and its chevron unfolds its children, which
follow it read-only: membership never rewrites hierarchy and neither does this
list.

**The order has no numbers.** The rows are in the order work is taken in, which
is the member order the queue expands, so a number added nothing and, with Done
hiding earlier members, read as gaps (1, 4, 7). The one place that matters at a
glance is marked instead: the ticket the queue takes next, and the member that
holds it, carry a *next up* flag. A direct member's exact place is in its menu
(*2 of 3 in the order*) and in `aria-posinset` / `aria-setsize`, and a move is
announced (*Moved to 2 of 3*).

**The note** a member was added with sits on the member's own line after the
identifier, quiet and truncated, whole in its `title`. It takes only the room the
title leaves. As a second line under some rows it made rows different heights;
on hover alone it would be lost on a phone and when scanning, which is when it
is useful.

**Finished work.** Done hidden hides the same rows here as in the Tasks list: a
hidden row's open children take its place, each saying which parent it is in,
and the first of them carries the hidden member's controls. One line at the end
of the tree, drawn as Plan draws its gathered shipped line, says *9 finished
hidden · show*. It is that milestone's own switch: it shows its finished rows in
place for the visit and then reads *9 finished shown · hide*; it does not move
the app-wide Done toggle, and it is the only count of them. When every member
is finished and hidden the section says so instead of calling the milestone
empty (`views/milestones/HiddenDone.tsx`). A milestone with no members says
*Nothing is in this milestone yet. Add an epic or a task.*

**Editing the work.** A row's `⋯` (shown on hover and focus from 760px, always
on a touch screen) opens on the member's place, then *Open details*, *Move up*,
*Move down*, *Move to top*, *Move to bottom* and *Remove from this milestone*.
There are no arrow buttons on the row: they repeated the menu. The keyboard is
the Tasks list's: the arrows, Home and End move between rows, Enter and Space
open the task, right and left unfold and fold an epic, and Alt-↑ / Alt-↓ move a
member. A click on a row opens the task; the controls stop their clicks. **Add
work** is a button in the section's header, left of Queue, that opens a popover
with a reference field, an optional note and **Add**; Enter adds and keeps it
open for the next one, a refused add keeps what was typed and says why, and
Escape closes it. It works on a folded section without unfolding it. Under 760px
it is *Add work* in the section's menu. Writes go to `POST /api/milestone/add`, `/remove` and `/reorder`,
each carrying the view's `revision` as `baseRevision`; the store refuses a stale
one with `revision_conflict` and the section shows *Member order changed
elsewhere.* with the store's sentence and a **Reload**, because the fix is to
read again. Any other refusal is the store's own sentence. Both sit at the top of
that section's work, and while a write is in flight that section's controls are
disabled. There is no drag.

**The Finished shelf.** One line on the sunken surface, *Finished 9 · show*,
folded by default. Open, it lists each finished or cancelled milestone as one
40px line, the most recently closed first: a chevron, the glyph, the name (it
opens the detail), the progress sentence (*All 9 tasks are finished.*) and when
it was due or finished (*Was due 7 Oct*, *Finished 3 Oct*, *Closed 3 Oct*). Its
chevron opens its Goal line and its work under it. A finished milestone is a
record: its work is listed whatever the Done toggle says, its members offer
*Open details* only, there is no Add work, and its date has no calendar.

**Folding, and what is remembered.** Every open section folds with its chevron,
and the choice is remembered per workspace and per milestone in this browser,
under `staple:milestones:v1:<workspace>` in `localStorage`:
`{ "folded": { "<milestone id>": true }, "finished": false }`
(`views/milestones/milestones-memory.ts`). It is modelled on Plan's memory
(`views/plan/plan-memory.ts`): the same storage guard, bad or missing data read
as no choice, and the choice for a milestone that no longer exists dropped on the
next save. It survives a reload, a view change and a workspace switch. With no
choice, a section is unfolded from 760px and folded under it, so a phone's first
screen is the overview. **Collapse all / Expand all** is one control: it reads
*Collapse all* while any open section is unfolded, else *Expand all*, and writes
the choice for every open milestone. It is disabled when no milestone is open
and never touches finished ones. The shelf's own open state is remembered
(`finished`). A finished milestone's own fold, a member epic's fold and the Goal
and Plan lines last for the visit and are not stored. A fold is how one reader
scans the page, not a fact about the plan, so it stays in the browser: it does
not sync and is not in the address.

**The page's own controls.** On a desk, a toolbar row under the top bar with
Plan's toolbar metrics (`views/milestones/MilestonesToolbar.tsx`): on the left
the counts, *4 open · 9 finished*; on the right **Collapse all** or **Expand
all** (an outline button with its icon and words) and **+ Milestone**, which
opens the create dialog on the Milestone kind. On the phone shell there is no
toolbar row: the fold control is an icon button beside the page name, in the
header slot Plan's lens tabs use (`data-phone-header-slot`, `usePhoneHeaderSlot`
in `lib/phone-header-slot.ts`), labelled for assistive technology, and **+
Milestone** is the **Add a milestone** row at the end of the outline.

**Under 760px** the header follows Plan's `HorizonHeader`: only its first line
sticks, 44px high with a hairline once it is stuck, holding the chevron, the
glyph, the name, the percent and `⋯`. The bar, the flags and the facts scroll
away under it. The due date moves into the facts as text, and *Queued #2* with
it. The calendar button and **Queue** are not drawn there; their actions are in
`⋯`.

**Control sizes.** A control keeps its desk look at every width. Under 760px its
tap area grows to at least 32px through an invisible hit area (a `before:`
pseudo-element with negative insets), as `HorizonHeader`'s fold button does.
Nothing on the page is drawn as a 44px box, so this page opts out of the shell's
44px touch floor: text buttons are 28px high on a desk and at most 32px on a
phone, and a member row's `⋯` is a 28px ghost icon with a 36px hit area. Boxes of
44px turned the phone page into a column of buttons, and the page is meant to be
read as an outline.

**Landing from a link.** The focused milestone is part of the address,
`?view=milestones&focus=<identifier>` (`session.milestoneFocus`, set through
`session.focusMilestone`). A focus on an open milestone scrolls its section to
the top, unfolds it for the visit without changing what is remembered, and marks
it for about 1.6 seconds with a ring that fades (none with reduced motion). The
section is held at the top for a moment while the sections above it finish
reading, until the person scrolls or presses anything. A focus on a finished one
opens the shelf for the visit, opens that line and scrolls to it. A focus the
list does not carry shows one line at the top, *STA-123 is not in this list.*,
with **Open it** (the detail), and the outline as it is. The page itself never
sets the focus: a name opens the detail. A row's milestone marker, the milestone
detail's **Show in Milestones**, the Inbox and the Autopilot page all arrive
through `focusMilestone`, so they all land this way.

**All workspaces.** With no workspace chosen in hub mode the page is the same
outline, read-only (`views/milestones/AllWorkspacesMilestones.tsx`): for each
workspace a sunken heading strip with its name and counts, then its open
milestones as section headers with no fold chevron, no `⋯` and no calendar. The
whole first line is the control: it switches to that workspace and lands on the
milestone there (`openMilestoneIn`). Then that workspace's own *Finished 9*
line, which opens to its finished milestones, each opening the same way. A
workspace whose read failed keeps its failure line; workspaces with no
milestones, or without the kind, are left out. It takes the full width, with no
heading paragraph: the top bar names the page.

**In the rest of the app.** A row that is a direct member of a milestone and has
no parent is drawn under the milestone in the Tasks tree (in the list's copy
only: a real parent always wins, and the grouped-by-epic view skips it;
`views/tree/milestone-placement.ts`). A row's milestone marker lands on that
milestone here (`?view=milestones&focus=`). An issue's detail names its
milestone, direct or inherited.

**How this section is verified.** `views/milestones/milestones-e2e.test.tsx`
starts the real HTTP server over a scenario workspace, fetches
`/api/milestones`, `/api/milestone`, `/api/issues` and `/api/queue`, and
renders the real sections from those payloads with `react-dom/server`. It pins
one section per plan in plan order with the server's own dates, progress and
next work; that the accessible row order equals the server's member order (the
epic's child indented immediately under it, nothing drawn twice); that every
reorder control carries its member's identifier and only the true edges are
disabled; that each state is a word with the glyph `aria-hidden`; that the
buttons and Alt+Arrow compute one move the store takes verbatim; and that a
genuinely stale `baseRevision`, a real 409 from the real route, renders the
conflict with the store's sentence verbatim while the server keeps the other
writer's order. It also sets a due date through the real update route and clears
it back to the projection, counts blocked and gated members from the queue's
eligibility, and shows the stored status with the detail's approve action, whose
approval lands where the Tasks list reads it. `milestones-render.test.tsx` pins
the outline's parts: the header from the list row alone, the phone form, the
status in `⋯`, the Goal line's opening rule and its cleared marks, the Plan line
for a horizon only, the work's positions, controls and refusals, the shelf, the
default folds and the landing cases. `milestones-memory.test.ts` pins the memory:
per workspace, bad data, pruning and Collapse all. `test/ui-milestones-page.test.ts`
presses the page in Chromium: opening a row, the focus ring, the keyboard,
folding and remembering across a reload, the phone's folded start, reordering
with the buttons, the menu and Alt+arrow, adding and removing, queueing, the
calendar, the gate, every landing, and that no control on a phone is a 44px box.

## Analytics

At the rail's foot, after *Integrations*, **Analytics** (`views/analytics/AnalyticsView.tsx`;
also "Go to Analytics" in the command palette), is about this computer: it reads
every workspace the hub registers and carries its own workspace filter, so the
switcher's choice does not narrow it. `MACHINE_VIEWS` holds it beside Usage, and
`FOOT_VIEWS` puts it under *Integrations*. It has no toolbar.

**The header row.** Five lenses (`DetailTabStrip` inside Radix `Tabs`), then the
workspace filter (hub mode with more than one workspace) and the period (the
last 7, 30 or 90 days, this year, all time, or a custom range; hidden on the
Estimates lens, which reads all finished work). On a phone the lenses and both
filters move into the shell's header slot beside the page name
(`[data-phone-header-slot]`, found again whenever the shell changes shape) and
stay there while the page scrolls. The page is full width. Each lens keeps its
own scroll position, and the address holds `lens`, `period`, `from`, `to`,
`workspace`, on a role's page `role`, and on the Flows lens `lens-flow` and
`lens-version`. The Flows lens adds one control before the period, the flow and
its version; under 1360px, where the row is full, it leads the lens and stays
while the page scrolls.

**One query.** `period.ts` (`toQuery`) turns the period and the workspace into
the query every route takes: `scope` (`hub` or a slug) with `from` and `to`
(all time sends no `from`). The types and the client are
`src/core/analytics/contract.ts` and `lib/analytics-api.ts`; the hooks are in
`lib/use-analytics.ts`. A new period or workspace keeps the previous figures on
screen, dimmed, until the new ones land. A first read that fails shows the
problem state with *Try again*; a scope where nothing has happened shows the
empty state.

**Overview** (`OverviewBoard.tsx`, `overview-parts.tsx`) reads
`GET /api/analytics` (`useAnalytics`), and `GET /api/analytics/roi` (`useRoi`)
only while it is open, for its Return tile. Five figures lead, the first four
with their change against the period before, then four topics behind sticky tabs
(*Delivery*, *Capacity*, *Speed*, *Reliability*). Every widget is fed through
`overview-data.ts`, pure functions from the report to what a widget draws. A
workspace keeps one colour: its slot is its place in the session's workspace
list, so a filter or a new period never repaints it; with more than four
workspaces the three busiest keep their own series and the rest fold into *Other
workspaces*. Each caveat the report carries is said on the widget it limits and
again under *How this is measured*; an unreadable workspace and a clamped *all
time* are a note under the five figures.

**Return** (`ReturnLens.tsx`, `ReturnPage.tsx`) reads `useRoi` and
`useCostModel` and prints the server's figures: `return-model.ts` shapes the
answer for the page and computes nothing the answer carries. The return on total
cost leads, as a range (measured agent time, then estimates) beside
`ReturnRange`; five figures follow; **Role by role** is a table from 820px of
its own width and one card per role below it, with the shared AI, the directing
person and the total as their own rows. Only roles with work in scope are
listed; the others are named in one line, each a link to its page.

A role opens as a page (`RolePage.tsx`, `?role=<id>`), with Back to the table at
the scroll position it was left: four figures, its tickets from
`GET /api/analytics/roi/tickets` (`useRoiTickets`; the first 200 by agent time,
with the total, a filter box and what caught each), and the recognition editor:
the kinds of agent work the role holds, the one-field rules as chips (label,
title word, agent name, ticket kind, workspace), and any other rule read-only.

**Flows** (`FlowsLens.tsx`, `FlowPicker.tsx`) reads `GET /api/analytics/flows`
(`useFlowInsights`): the lens's query, with `flow` (`<workspace>:<flow id>`,
because two workspaces can hold one flow id) and `version`. The figures come from
the replicated stage history and the ticket's attempts (`analytics/flow-rows.ts`,
`analytics/flows.ts`), in the same few statements however many tickets there are;
a database from before flows reads as empty. A ticket on Staple's default flow has
no history and is not counted, which the foot of the lens says. Five figures lead,
then six widgets. *Time in each stage* is the median visit that ended in the
period: the whole stay, the part of it an attempt was at work (solid), and, at a
person's stage, the wait alone in `--viz-person`. Where two lines of a history
carry instants out of order, the later is taken to have happened with the one
before it, and the widget says how many visits that touched. *Waiting now* is as
of now, whatever the period.

Every figure, bar and column opens its tickets in Tasks by a link that carries the
question and not the answer (`lib/figure-link.ts`): `figure=flows?figure=finished&…`
with the scope, the days, the zone, the flow and the version. Tasks asks
`GET /api/analytics/flows/tickets`, once per link, so the address is as short for
thousands of tickets as for one. A strip over the list (`tree/FigureStrip.tsx`) says
what they are, what was asked and as of when. A flow or version that is gone is
refused rather than answered with all of them. The list is a visit: it starts with no
filter, *Mine* does not narrow it, filters chosen over it are held apart from the ones
a person keeps, and going anywhere, or *My list*, ends it.

**Cost setup** (`CostSetupDialog.tsx`) opens only from the Return lens and is
full screen on a phone. It holds the two profiles (*Just me*, *A company*), the
directing person's rate and hours a day, each role's rate, and the AI entries: a
subscription (price a month × how many) or an API bill, assigned to a role or
shared. `cost-edits.ts` maps every edit to the parts of the model it writes;
`saveCostModel` posts them to `POST /api/analytics/cost-model`, the edit shows at
once and the figures follow when the server has re-priced it. A conflict points
at *Settings → Cloud → Conflicts*; a validation refusal is the server's sentence
under the field. The foot says which workspace holds the model and whether it
syncs, with *Move* whenever the hub has another workspace to hold it. *Reset
both profiles* asks first and puts both back to the shipped defaults. A figure
nobody has saved wears *assumed*. The dialog is opened by a button, not a Radix
trigger, so it hands the focus back with `useReturnFocus`.

**The widgets** are `components/analytics/*`, each with its own loading, empty,
error and partial-data states; the charts over time carry a table twin, and the
widgets that print each value beside its mark do not need one. Their data
contracts are in `components/analytics/README.md`.

**How it is verified.** `overview-e2e.test.tsx` and `return-e2e.test.tsx` start
the real HTTP server over workspaces written through the store and render the
lenses from its responses (both profiles, one workspace and the hub, the page
notes); `overview-data.test.ts`, `return-model.test.ts`, `cost-edits.test.ts`
(every edit checked against the server's validator) and `period.test.ts` pin the
adapters; `estimates-redirect.test.ts` pins where the old address lands.

## Estimates

**Estimates** is the third lens of Analytics (`views/analytics/EstimatesLens.tsx`).
It reads the workspace's calibration report, `GET /api/calibration`, the payload
of `staple calibrate --json` and MCP `calibration_cohorts`
([timing-semantics.md](timing-semantics.md#calibration-cohorts), "Calibration cohorts" and
"Confidence ranges"). The old view id `calibration` is kept in `VIEWS` and
unlisted (`UNLISTED_VIEWS`): `viewLanding` in `lib/session.ts` sends it, its
address `?view=estimate-accuracy` and the palette's "Go to Estimates" (also found
by *estimate accuracy* and *calibration*) to Analytics on this lens, for the
workspace that was chosen. It has no period: it reads all finished work.

**One workspace.** A sentence gives the answer (*A 10-hour estimate usually takes
agents about 1.3 h*), from the broadest measured group. **Try an estimate** takes
a number of hours and a kind of work and says what it usually takes and where 8
in 10 past tickets landed. Three figures follow. **By kind of work** is one row
per kind and priority on a shared scale where 100% is the estimate: the bar is
where 8 in 10 past tickets landed (the ratio's p10–p90), the mark is the typical
one, and a confidence pill says how sure the figure is (`cohortConfidence` in
`lib/plain-language.ts`: no samples or no bounds reads *Can't tell yet*, with no
pill; bounds under the
90% target or `small_sample` is *Rough guess*; a quantile under the target is
*Fairly sure*; otherwise *Quite sure*). A row opens to its detail.

**Measured history first; older history apart.** The rows come from the `exact`
set. History rebuilt from logs (`include=reconstructed`) is read when the
remembered preference `staple:estimates-include-older-history` is on, and is
drawn behind *Show older history*, under its own heading, never mixed with the
measured rows.

**All workspaces.** One row per workspace on the same scale, each from that
workspace's broadest measured group; a row chooses the workspace. Each row is
that workspace's own figure. The sentence above the rows is their average,
weighted by tickets, worked out in the browser. A workspace whose report could
not be read is named as left out, never shown as empty.

`views/calibration/CalibrationView.tsx` is no longer routed. Its report
component stays because the forecast tests below render it.

**How the two are verified.** `detail/forecast-e2e.test.tsx` starts the real
HTTP server over `test/fixtures/forecast-scenario.ts`, a scenario written through
the real store (checkouts and comments for the samples, a unit in progress, one
in review, one unestimated, a dependency, reconstructed history rebuilt by the
real `reconstruct`) and the real budget ingestion (a status-line limit read
during a real attempt, a Codex account with no attempt), plus an empty
workspace. It renders `ForecastReportView` and `CalibrationReportView` from the
responses and pins the separate blocks, the lower bounds, the chain, the
confidence and warnings, the unknowns with their reasons, the provisional
reserve, the reconstructed toggle leaving the exact section and the opening
answer identical, and the plain layer over the same payloads: each headline, each
pill's word and icon, each visual's text alternative and legend, the fallback
cohort grouped under its class, each set's per-state summary, and every technical
figure sitting inside a closed *Show details*. `lib/plain-language.test.ts` pins the rounding, the
phrasing and the status mapping on both sides of each threshold (other use and
pace included), including unknown, lower bound, low confidence, in review and no
samples;
`lib/forecast-text.test.ts` pins the technical formats and the rule for which
issues get a forecast. The type mirror is pinned against the store's types in
`test/contract-ui-types.test.ts`.

## Usage

At the rail's foot, with Integrations and Settings, sits **Usage** (also "Go to
Usage" in the command palette, which also finds it by *budget*): this machine's provider limits and each
one's session pressure, `GET /api/budget`, the payload of `staple budget
--json` and MCP `get_budget` ([execution-telemetry.md](execution-telemetry.md#pressure)).
It sits apart from the workspace views because budget readings live in this
machine's hub and never synchronize: the view takes no workspace and shows
the same figures whichever one the switcher names. It has no toolbar, and the
top bar names the scope *This computer*. It also reads `GET /api/budget/polling`
for the live-check state.

**Plain first.** The view opens with one sentence: *Your subscription limits on
this computer, and whether your recent pace keeps a safety reserve of 20% (a
default until you set one). The pace check is an early rule of thumb until a
budget policy is set.*, a pill counting the limits at risk, and the rule's
technical wording behind *Show rule details*. Accounts are named for people
(*Claude (Anthropic)*, *Codex (OpenAI)*) with the operator's label and *measured
on this computer* / *not set up on this computer*. Each limit with a current
reading is a plain card (the same components as the forecast's, see
[Plain-language cards](#plain-language-cards)): a status pill, what is left as
the figure (*78% left*, with its age when stale, *· 12 min ago*), a sentence
with the reset and the verdict (*Resets in 3h 56m. At your current pace you'll
stay above the reserve.*), a solid **Measured** frame (the gauge with the reserve
line; *Using about 4.2% an hour lately; last read 1 min ago.*, *No use lately.*
for an idle limit, *… as of 3h ago* for a stale one) and a dashed **Forecast**
frame labelled *an early rule of thumb until a budget policy is set* (*To keep
the 20% reserve until it resets, use no more than about 15% an hour.*; *Already
at or below the 20% reserve; any more use eats into it.*; *Almost any pace is
safe until the reset.* when the safe pace exceeds everything left). Both frames
say a pace in the same unit, so they compare: one decimal under 10%, per hour for
a short window and per day for a window of two days or more (*about 8.4% a
day*). When the pace reaches the reserve is said once, in the sentence, never
again in the Forecast frame; at a pressure of exactly ×1.00 the sentence says
*you'll use up everything above the 20% reserve by the reset*, which the frame's
safe pace agrees with.
The status is `pressureStatus`, the store's own provisional state and no
threshold of the page's: *unsafe* is **At risk** (with the hatched edge; the
sentence says when the pace reaches the reserve, or that it already has),
*within* is **On track**, no state is **Unknown** with its reason in words. Limits
with no current window collapse into one line per account (*1 Claude limit can't
be read yet: the provider doesn't say when it resets.*); an account with
nothing says why in plain words (*Set up, but no reading has arrived yet.*),
with `staple budget setup` behind *Show details*. A computer with nothing
collected at all is the page's [empty state](#empty-states), and only that: *No
usage readings yet*, one sentence on why, **Refresh** while capture is on or
**Open usage settings** (Settings, on Usage & budget) while it is off, and the
reason with `staple budget setup` behind *Show details*. The header line, its
timestamp and the rule details are not drawn. Everything below is what each
card's (or account's) *Show details* holds.

**One card per limit, two blocks per card.** Accounts are listed as the read
returns them, each limit a card. **Measured**, in a solid frame, is what the
provider reported: the high-water remaining figure, the reset countdown and
its local time, the observed pace (`%/h`, from the window's first reading to
its latest) and the last reading's age and source, with a `stale` mark past
10 minutes. **Forecast**, in a dashed frame labelled *provisional, as of*
the read, is what the pace implies: the sustainable pace (what is left above
the reserve over the time to the reset), the pressure (observed over
sustainable), when the pace uses the limit up and when it reaches the
reserve, safe concurrency, and the confidence of the pace with its warning
chips (few readings, a span under 30 minutes, regressions in the window).
No figure appears in both blocks, and the page computes none of them.

**States.** Each card carries its pressure state as a word and an icon:
*Within*, *Unsafe* or *Unknown*, and the line under it says *(provisional)*
for the first two, since the rule behind them is. Unsafe also gets a red frame and a hatched
left edge, so the state never rests on colour alone, and the header counts
the unsafe limits. Unknown is always the word with the payload's reason
(`stale`, `no_sample_yet`, `window_elapsed`, a missing second reading) in the
italic placeholder style, never a 0. A limit with no current window (it
reset, or its readings carried no reset instant) collapses to one line that
says so. An account with no limits says why (no reading yet, capture off, no
source bound) and names `staple budget setup`; a machine with no budget data
at all is the empty state above. Safe concurrency always reads *Not defined
yet*: it needs an admission policy, and staple has none.

**The reserve and the rule.** The header states the reserve (20% of each
limit, a provisional default until an admission policy sets one) and the
provisional pressure rule (unsafe at ×1.00 or over), both from the payload.

**Live.** The view re-reads every 30 seconds while the page is visible and at
once when it becomes visible again. It does not follow the workspace
fingerprint: budget readings live in the hub, not in a workspace.

**Refresh.** The button runs one real collection
(`POST /api/budget/collection/refresh`, what `staple budget collect` runs: the
passive scan, then, with [live polling](execution-telemetry.md#live-polling)
on, one check with each linked provider, at most once a minute per account),
reads *Checking…* while it runs, then says per provider what happened:
*Updated just now*, or the provider's reason in plain words (*Claude Code's
sign-in on this computer has expired… Sign in to Claude Code again*). With live
checks off it says so and where to turn them on. It works from the phone on
the tailnet, and is the one write gated by the token alone (see
[Auth](#auth)). With live checks on, each account says when it was last checked;
when that check failed, a bordered line above its cards says why and how old
the figures below are. A limit the provider reports with no window running
reads *nothing used since it last reset, so the full allowance is there*
instead of unknown. The last reading's source reads *live check*.
Between reads, the reset countdown and the last reading's age tick by the
seconds the page has held the answer, by the page's own clock, so a device
whose clock is off still counts right; the forecast figures stay as of the
read. At 390 px the two blocks stack, labels keep a fixed column and long
values wrap; nothing scrolls sideways, and the controls keep the app's touch
rules (the chips at 24 px).

## Flows

*Flows*, under *Queue* in the rail, draws how a workspace's tickets move from a claim to
done, and lists the ones on their way. It draws one workspace. On
*All workspaces* the top bar names it, at either width of the rail, and that crumb chooses the
workspace for this page alone (*Show flows for*, kept in
`?workspace=`): it opens on the one last shown, else the first with a ticket that waits on a person
(`lib/flows-place.ts`).

**Beside the page's name** are the flow picker (Staple default first, protected; then the
workspace's flows with their version, where each applies, a count of the tickets that wait on a person
and a *Draft* or *Proposal* tag), a tag for the draft or proposal that waits (the draft's opens it),
and the flow's menu: its round cap and who merges, *Edit*, *Duplicate*, *Versions* and *Show the stored
form*. *New flow…* and *Duplicate* open one dialog: a name, what to start from, and where it applies
(*Nothing yet* unless said). It makes a draft and opens it.

**The band** draws the flow (`components/flows/FlowDiagram.tsx`; where things go is
`flow-layout.ts`, which is pure). Stages stand on one row; one reached only on a condition is raised
above the gap it branches from, and a stage a person placed stays there. Solid is forward, dashed goes
back through one lane shared by every way back to the same stage, dotted is an exit. Colour is a
ticket's state and nothing else. The drawing is at its own size where there is room and smaller where
there is not, until someone moves or zooms it (`+`, `-`, `0` to fit).

A pointer or the focus on a ticket lights the way it took. A flow whose text has not come from the
other device yet says so where it would be drawn, over its tickets.

**The list** under it groups tickets by who has to move: *Needs you*, *Blocked* (a block, a hold or
an open ticket keeps anyone from taking it, and it names whom it waits on), *Working*, *Waiting*
(anyone may claim it), and folded, *Finished today*. The chips over the band pick one state and dim
the others on the drawing.

**One panel** opens beside both, closed until something is pressed: a stage (what its agent is told,
its gates, where its outcomes lead, who is there) or a ticket (what its holder is told now, then
every round: what was recorded, what Staple refused and why, and what became of each finding; the
way it took is lit on the drawing). A ticket on an older version can be moved to the published one,
and one that waits on a person is approved or sent back, with a note, from the panel's foot. The
focus goes to the panel's title once there is one, stays there with a decision, and goes back to
what opened it. Where the page is under 860px wide the panel lies over it.

A workspace nobody made a flow in shows Staple default, drawn, with no tickets: they carry no stage.
On a phone the band is a strip of stages, and the panel is a sheet, with the stages of the version the
ticket is on. Choosing another workspace anywhere closes what was open.

**Editing is a mode of the same canvas** (`mode=edit` in the address, an entry of its own in the
history), entered from a stage's *Edit*, the menu, the draft tag or `E`. The ticket list leaves and the
canvas takes its height; the chips' row becomes the palette, *Undo*, *Redo* and the problem count; New
task gives its place to *Discard*, *Test draft*, *Save draft* and *Publish…*; and a strip says agents
still follow the published version. Staple default is duplicated to be edited.

- *Everything drawn is the block registry's* (`src/core/flows/registry.ts`, `editor-model.ts`): the
  palette, and in `views/flows/edit/BlockForm.tsx` a control for each type of setting. A new kind of
  block needs nothing here. One a newer Staple wrote is shown as written, and is saved byte for byte.
- *Without a pointer*: a block is a button (its stage lands after the selected one), a stage lists its
  ways out, and each has *Goes to*. With one: a block is dropped where it should stand, a stage is
  dragged, and a line is drawn from a handle to another stage, which asks what takes a ticket that way.
  Placing one stage writes down where all of them stand, so no other moves.
- *Problems* are `validateFlow`'s, judged with the workspace's own rules (`GET /api/flow/editor`). Each
  flags its stage and its line, and is said at its field. *Publish…* waits for the last; so does the
  server.
- *A gate the workspace asks of every stage of a kind* is ticked and locked: *Kept by workspace
  settings*. A review by another session or provider starts with the gate that judges it.
- *Nothing unsaved goes unasked*. The shell's setters of the view and the workspace, and the page's of its
  flow, all go through `lib/leave-guard.ts`, so a new way to another page is asked about without asking for
  it. Back and Escape ask too, and so does closing the tab. A version brought back says what it replaces.
- *Nothing saved elsewhere is lost*. A save names the revision it was made from: a draft saved on another
  device is reloaded or left alone for a copy, and a flow removed there can be kept as a new one.
- *A draft older than the published version* says so, and is not published until it takes that version in
  (`src/core/flow-merge.ts`): its own changes go on top, and a stage both changed is flagged. A save keeps
  the version it was begun from, so it never takes back what was published since.
- *A new stage* gets an id no version, draft or proposal of the flow ever used, so a ticket left at a stage
  that is gone is asked about, whatever the new one is called. The core refuses a removed stage's id on
  every surface; only `restore`, a person's, brings the stage itself back.

**Testing** (`views/flows/edit/TestResults.tsx`, `use-draft-test.ts`) saves what is unsaved and runs the
draft against finished tickets (`GET /api/flow/test`, `src/core/flow-test.ts` and `flow-replay.ts`): four
figures, then the tickets by what would have come of them. The one selected has its way lit on the canvas
and says why, and the arrow keys walk them. The way out of a stage it never came to is drawn as assumed.
What nothing recorded can tell is *Not testable*, never the same path. The server reads through a connection opened read-only. The last results, one for each text of
the draft, are a file of this computer's (`<staple home>/flow-tests/`), read by `GET /api/flow/tests`
and never synced: the one of the text on the canvas is shown, so undoing a change brings its test back,
and a fuller test is not replaced by a narrower one. A result of an earlier text stays, with *Tested before
your last 2 changes.* Each says which tickets it took. With no draft there is *Nothing to test yet*.

**Publishing** (`PublishDialog.tsx`) asks for a note, says what changed in words
(`src/core/flow-changes.ts`) and in the stored form, and says what becomes of the active tickets on older
versions or on no flow (`publish-moves.ts`):
- *Move all* is a line. Tickets with no stage to keep, because it is gone or because they began before any
  flow applied, are asked about once for each reason: *Put them at*. No stage is suggested.
- *Choose* lists them, those that need an answer first, each with its version and, where it has none to
  keep, its stage. The rest start at the new version. A line over the list counts what is still open.
- *Move none* is a line.

`flows.offerBulkMove` decides which of the three it starts at. The version and its tickets are one write: a
ticket that went on since it was listed stops all of it. The last test is a line in the body. The footer is
the two buttons, and whatever keeps Publish waiting is said in the body, which is the one thing that scrolls:
over the whole screen on a phone.

**Versions** is a sheet of the draft and every version. Two of them compare. *Restore* makes an older one
the draft, and agents keep what they follow.

**A proposal** is a purple strip over the canvas, which draws the proposed version until something else is
opened. It is reviewed and published, or dismissed with a reason. One made from a version since replaced
is opened as a draft instead.

**On a phone** the draft is a list of its stages, and each opens its settings over the whole screen, in
16px fields, with the last test in a line.

The page reads `GET /api/flows`, `/api/flow`, `/api/flow/tickets` and `/api/flow/trail`; the mark reads
`/api/flows/waiting`. A person's decision is `POST /api/flow/record` or `/api/flow/allow-round`, and what
the editor does is `POST /api/flow/write` with `person: true`.

## Task detail

A row, graph node, breadcrumb, reference chip or palette result opens the same
detail surface. The drawer reads `GET /api/issue` and the address carries
`issue=` and, when needed, `ws=`. Once the issue loads, the selection is pinned
to its internal id so a renumbering cannot change what the reader sees.

### Frame and navigation

- The desktop drawer sits on the right, up to 46rem wide, with 24px gutters
  and 28px between sections. **Expand to full screen** centres the header and
  tabs in a reading column up to 720px wide alongside a sticky 280px Properties
  rail. Both share one scroller. The rail stays open and replaces the facts
  line. **Collapse to drawer** reverses the change. The mode is remembered in
  `staple:detail-mode`.
- The 48px desktop bar holds the breadcrumb, position, previous and next,
  expand or **Open full view**, and close. As the title scrolls out, status, number,
  title and the primary action replace the breadcrumb. The sticky tab strip
  stays below the bar. A failed refresh keeps the last result on screen and
  offers **Try now** below the bar.
- Below 768px, a full-screen sheet uses 16px gutters and 24px section gaps.
  The 48px bar holds Back, the list position and previous and next. The nearest
  parent and reference sit above the title. **More** holds tabs that do not fit
  and keeps the selected tab visible. The dock stays outside the scroller,
  clear of the home indicator. It holds a flexible primary action, **Write a
  comment** and **More actions**, drawn at 36px with 44px touch targets. Comment
  opens Activity and focuses the composer, even when Activity is already open.
- **J** or Alt+Down moves forward and **K** or Alt+Up moves back through the
  visible list without wrapping. Each step keeps the current tab when available
  and falls back to the first tab otherwise. Alt+Left goes back through visited
  tickets. Close with the X, Escape outside a field, the scrim or browser Back.
  Focus returns to the last ticket's row.
- Drawer tabs use manual activation. Arrow keys move focus, then Enter or Space
  selects the tab. The header stays in place while visible. Once the strip
  sticks, each tab remembers its scroll position for this visit. A short or
  loading panel reserves enough height to avoid moving the strip.
- The shell and full-screen Graph share the drawer frame. Fields, menus and
  dialogs handle their own keys. Drawer navigation stays isolated from the
  underlying graph and from a record page's Map. The record page keeps its own
  tab order and standalone Map while reusing the shared tab bodies.

### Header and notices

The first line is the editable title, 24px on desktop and 18px on a phone.
The second pairs the status pill with a sentence and time, followed on desktop
by the primary action and **More actions**. The third line shows the relevant
facts, including kind, priority, assignee, time against plan and pull request
state. Editable facts open their own controls. A missing assignee reads
*Unassigned*. On a phone the facts wrap.

**Properties** starts closed in the drawer and remembers the reader's choice.
It opens a two-column panel under the facts. The expanded rail uses one column.
The phone opens a bottom sheet with 40px rows, 15px values and 16px inputs.
Project, milestone, estimate, labels, dates, provenance, branch and linked work
appear where applicable, with technical details at the foot. Title, kind,
priority and labels use `POST /api/action` with `update`. Project assignment uses
`POST /api/project/assign`. Shared workspaces can offer a member picker.

The primary action follows the task state. *Start work* asks for a working
name once and remembers it in `staple:actor`. Other states offer *Mark done*,
*Reopen* or *Take it over* after 30 minutes of inactivity. The status menu
explains each choice and directs unassigned work to *Start work*. The overflow
menu holds *Stop working on it*, *Free it up*, *Copy task ID* and, on eligible
parents, *Ask for approval*. Only a review request can set the gated status.
A write disables the primary action through the refresh.

A single notice slot between the header and tabs shows the review gate first,
then a refusal, a hold or unblock note, a merged pull request, a live run or
session, and a source that is behind. Phone refusals appear once, above the
dock controls. For a pending gate the dock's **Approve…** scrolls to and
focuses the checklist. The reviewer can approve selected children, approve all
or send the work back with a required note. When no children are queued, the
button describes whether approval closes the record or lets work continue.
Each decision requires the signer's name. The gate routes are
`POST /api/gate/request`, `POST /api/gate/approve` and
`POST /api/gate/request-changes`.

### Drawer tabs

**Overview** replaces **Details**. The seven standard tabs appear in the order
below. An epic with a plan inserts **Plan** second. An unpromoted idea starts
with Plan and omits Overview. Countable collections show their totals.

| Tab | Content and behaviour |
| --- | --- |
| **Overview** | A digest of the description, criteria, worklog, blockers, code and latest comment, with links to the complete lists. Finished sub-tasks start folded. |
| **Plan** | Schedule, sources, decisions, sub-ideas, dependencies and research for a plan record. |
| **Activity** | The composer sits above the timeline. Enter sends and Shift+Enter adds a line. Comments, events and revisions are grouped by day, newest first by default. The order preference persists. Drafts are keyed by workspace and ticket id in session storage, with an in-memory fallback. A successful send clears only the submitted draft. |
| **Documents** | Read and History use `GET /api/document` and `GET /api/revisions`. Compare two revisions in one column or side by side. Restoring with `doc_restore` requires a current base revision. While `labs.retraction` is on it carries a `reason` too, which makes it the recorded revert, and `doc_retract` and `doc_unretract` retract a document and restore it. The issue detail's `retracted.documents` lists the retracted ones, whether the experiment is on or off. |
| **Files** | The grid reserves 16:10 frames and fetches image bytes lazily from `GET /api/file`. The image lightbox and file preview panel trap focus. Escape closes the viewer and restores focus to the original trigger. |
| **Connections** | Parent, sub-tasks, dependencies, pull requests and issues share one tab. The old *External links* deep link (`external-links`) targets the linked work section. The old *Map* link (`map`) chooses the Map view. Both resolve within Connections. |
| **Time** | Planned and actual work, forecast and quality of the figures. |
| **For agents** | Copyable ticket context, optional document bodies, estimated token count and a breakdown of its size. |

**A milestone's detail.** A milestone opens in the same surface. Its status line
reads *3 of 9 tasks finished (33%). Due 11 Oct, in 13 days.*, its primary action
is *Show in Milestones*, which lands on its section of the [Milestones](#milestones)
view (`openMilestoneIn`, through the `focus` address), and Overview carries the
**goal** in place of *Done when* (`detail/MilestoneGoal.tsx`,
`lib/goal-text.ts`): *n/m met*, a summary line, each criterion with its verdict
(*Met*, *Not met*, *Unknown*), its evidence as links (a ticket opens it, a
document opens that document), who marked it and when, and why an unknown one
is unknown; under the criteria, the marks the check cleared, as quiet lines
(`ClearedMarks`, shared with the Milestones page; [milestones.md](milestones.md#goal)
says when a mark is cleared); the pace (*On track*, *Behind*, *Overdue*, …) with its numbers; the
gate, and whether a goal run or a person asked for it; and the goal run working
it. *What is in this milestone* lists the members in order, read-only: they are
edited on the Milestones page. A member a run created says *Created by autopilot*.

A ticket's *Done when* is a plain checklist until one of its criteria is marked
([marks on a ticket's criteria](milestones.md#marks-on-a-tickets-criteria)). From then on it
draws the same rows as a milestone's goal (`MarkedCriteria`), headed *n of m met*, on
Overview and in an epic's goal and acceptance.
A finished or cancelled milestone keeps the ordinary primary, *Reopen*. See
[milestones.md](milestones.md#goal) and [runs.md](runs.md#goal-mode).
`detail/milestone-goal-e2e.test.tsx` pins the goal view against a real goal run, and
`detail/milestone-detail.test.tsx` the primary's words and the cleared marks.

**The dependencies dialog** (`components/DependenciesDialog.tsx`) opens from a
row's dependency badge: *Blocked by* and *Blocks*, read-only.

### Time

The **Time** tab (`detail/tabs/AnalyticsTab.tsx`; the tab id stays `analytics`)
is estimate versus actual for one issue, drawn from the `timing` and
`childrenTiming` the issue payload already carries (see [cli.md](cli.md),
"Estimates vs actuals"). The page adds nothing up itself, so it can never
disagree with `staple show` or with MCP `get_task`, and it runs no stopwatch of
its own: figures move on the 1.5s poll.

**One headline.** Leaf and parent alike open with one sentence-shaped line,
*Planned 6 hours · 4 minutes so far* (*took …* once the work is finished), a bar
that fills as the actual approaches the plan, and the difference said as what it
means: *5 hours 56 minutes left in the plan*, *Took 20 minutes longer than
planned*, *Right on the plan*. Planned is the recursive `subtreePlan`: the
issue's own estimate when one is set, otherwise its descendants', so an epic
nobody estimated over three 4h/3h/4h tasks leads with 11 hours. Actual is the
headline `activeSeconds`, which for a parent is already its children's
aggregate; an epic has no stopwatch of its own. An absence is the words *No
estimate* or *No work recorded*, never a zero or a dash, and with neither the
tab says there is nothing to compare yet and how to get there. Under the card
one muted line carries the caveats: why there is no difference, how many
sub-tasks have no estimate, whether the time is approximate, and time spent
waiting for review, which is named but never counted as work. A screen reader
hears the headline once, as one sentence (planned, actual, difference,
coverage, source), and the drawn card is hidden from it.

**This task and its sub-tasks.** A parent gets a compact block beneath the
headline with two rows. *This task itself* is the estimate typed on the parent
and the time worked on it directly; *Its sub-tasks* is the plan from the tasks
under it and their added-up time. Every figure names its source in words,
because the two plans are alternatives, never addends: the headline takes the
own estimate when it exists, otherwise the sub-tasks'. A leaf has nothing to
break down and shows the headline only.

**Sub-tasks.** Two lines per direct child: status, title and the difference
(*2 hours under the plan*), then *Planned 3 hours · 1 hour 50 minutes spent*.
The plan is the child's *effective* plan, the figure its parent counts it as,
and where it came from is the tooltip on it. A child that is itself a parent
shows its own total. An unfinished child's difference says *so far* while its
clock is fed and *stalled* once it has gone idle, and a line under the list says
what each word means.

**How exact these numbers are.** Last, when there is something to say: the
agent-work figure and its measurement state, the time on the clock and its
state, and, for a parent, a line counting how the finished tasks under it were
measured (*Of the 9 finished tasks under it: 7 measured exactly (78%), …*), read
from `GET /api/timing/quality?parent=` (`staple timing quality --parent`).

In the task list, a folded parent shows the same rolled-up plan beside its
progress bar; it is absent rather than a dash when nothing beneath is
estimated.

**Forecast.** Between the breakdown and the sub-task list, an open parent
shows its forecast, and an open leaf with its own estimate a compact one: both
read `GET /api/forecast?ref=` (`staple forecast --json`, MCP `forecast`; see
[timing-semantics.md](timing-semantics.md#forecasts), "Forecasts") and render it as
returned. The page computes nothing: every figure is a field of the payload,
rounded and phrased for a reader who is not an engineer, with the exact figure
one click away. A resolved issue, or a leaf with no estimate, shows no forecast.
A leaf in review or awaiting approval shows one card, *This task is waiting for
review, so there's no work left to forecast*, with an *In review* pill, and
makes no request: its work was handed over, and the wait is not work.

### Plain-language cards

Every block of the forecast and of [Estimates](#estimates) is a
card (`components/plain/`), built the same way so it reads at a glance:

1. a small title and, where the block has one, a **pill**;
2. **one headline figure** (`16 hours`, `78% left`, `About ¾ of the estimate`);
3. **the answer sentence**, in everyday words (`This should take about 16 hours
   of work.`), which never repeats the figure's own words where it can help it;
4. a **visual** with a text alternative (below);
5. **What does this mean?**, a button that opens two or three sentences inline
   (inline rather than a tooltip, so a touch screen gets it too);
6. **Show details**, a closed disclosure holding every technical figure in its
   exact form: quantiles, bands, bounds and
   the confidence they reach, the fallback path, warning chips, reason codes,
   snapshot ids. Power users and agents lose nothing.

The cards sit in a container-query grid: one column in a narrow detail panel or
on a phone (390 px), two where the panel has room, so they reflow on the width
they are given rather than the window's. Light and dark each have their own
validated steps (below).

**Rounding and phrasing, never meaning** (`lib/plain-language.ts`, pure and
tested in `lib/plain-language.test.ts`). Effort durations round by band: under a
minute says *less than a minute*; under 5 minutes, *a few minutes*; under 90
minutes, the nearest 5 minutes (so a typical *55 minutes* never jumps to *1
hour*); under 10 hours, the nearest half hour (`8½ hours`); under 100 hours, the nearest hour; beyond, the nearest 5 hours. Effort is
never written in days. A range shares its unit (`between 14 and 21 hours`),
reads *up to about 1 hour* when it starts under a minute, and collapses to `about
15 hours` when both ends round alike. A reset countdown reads
like a clock (`3h 56m`, `3 hours`, `4 days 1h`), rounded once to the minute and
carried (3 599 s is *1 hour*, never *60 minutes*); a stale reading's age is short
(`12 min ago`, 3 598 s is *1h*, 23½ hours is *1 day*). *About* goes only before a
number: *a few minutes*, never *about a few minutes*. An estimate ratio (work / estimate) reads *about as long as estimated*
from 0.9 to 1.1; *a little less than estimated* from 0.85, *a little longer than
estimated* up to 1.125 (a 10% overrun is never hidden as "1 times"); from a fifth
up to 0.85, the nearest of *half*, *a third*, *a quarter*, *a fifth*, *two
thirds*, *three quarters*; below a fifth, concretely on a 10-hour estimate (*a
10-hour estimate usually takes about 50 minutes*), never `1/12`; from 1.125 the
nearest quarter to 1.5 (*1¼ times*), then halves to 3 (*twice*), then wholes. A
lower bound always keeps *at least* (and *at most* for what is left, *or more* on
a range); an unknown is always *We can't tell yet* with the payload's reason in
everyday words (`no usage has been measured on this computer`), never 0.
Confidence is a word — high *Quite sure*, medium *Fairly sure*, low *Rough
guess* — shown once, as the card's figure, with a sentence of what it rests on
(`Based on 8 finished tasks with measured time.`) and why it is not surer.

**The status word** (`limitStatus`, the one mapping, tested on both sides of each
threshold). A provider limit is:

| Status | Icon | When (first match wins) |
|---|---|---|
| **Unknown** | question mark | nothing is known to be left (`remainingPercent` null) |
| **At risk** | octagon | already under the reserve (`reserve.alreadyBelow`) |
| **Tight** | triangle | no projection of this work, but the account's pace runs out before the reset (`exhaustion.atPace` = `before_reset`): *At the account's current pace this limit runs out before it resets; what this work adds is unknown.* |
| **Unknown** | question mark | no projection of this work (`work`, `reserve` or `reserve.breachProbability` null) |
| **At risk** | octagon | the work alone runs the limit out (`work.remainingAtResetPercent.expected` < 0) |
| **At risk** | octagon | the worse breach probability (alone, or with other use) ≥ 50% |
| **Tight** | triangle | the worse breach probability ≥ 10% |
| **On track** | check | the worse breach probability < 10% |
| then one step worse | | the burn is a lower bound (`work.lowerBound`) |
| then at least **Tight** | triangle | the account's pace runs out before the reset (`exhaustion.atPace` = `before_reset`) |

The breach probability is the **worse** of the work alone
(`reserve.breachProbability`) and, when the payload has it, the work with the
account's other use (`reserve.withOtherUse.breachProbability`); the sentence says
*Counting other use of this account, …* when the other use is what made it worse.
Then, in order: a lower-bound burn (`work.lowerBound`: part of the work could not
be measured, so the real use can only be higher) moves the result one step worse
(On track → Tight, Tight → At risk), because *On track* is never claimed from part
of the work (*Probably fits, but we could only measure part of this work, so it
may need more.*); and when the account's own pace runs the limit out before the
reset (`exhaustion.atPace` is `before_reset`) the result is at least **Tight**
(*This work fits, but at the account's current pace this limit runs out before it
resets.*). A low-confidence work rate does not change the word; the sentence adds
*(a rough guess: little usage measured so far)*. The completion card's pill is its
confidence word (a neutral outline, dashed for *Rough guess*), *Unknown* when
there is no figure, *Done* when settled. Every pill is a word plus an icon of its
own shape, never colour alone.

**Visuals.** The **likely-range bar** starts at 0 and draws the draws' p10–p90
as the strong *likely* band, the 90% band (p5–p95) as a pale edge with a ≥3:1
outline, and the expected figure as an ink marker with a card-coloured ring; on
estimate accuracy it adds the estimate itself as a dashed line. Its legend says
ONE range, *Most likely between 14 and 19 hours (8 in 10 chances)* (*, or more*
on a lower bound); the pale edge is named only as *Rarely beyond 20 hours*, and
only when that rounds to different words and the figure is not a lower bound,
whose upper ends promise nothing. The exact quantiles and band are under *Show
details*. The **budget
gauge** is the whole allowance, read left to right as what is left: solid for
what this work leaves at the reset, striped for what this work is expected to use
(stripes, not a second hue, so it reads under colour-blindness and in print),
grey for already used, a dashed ink line at the safety reserve. Each visual is
`role="img"` whose name says every mark in words (`78% left now. This work would
use at least 20%, leaving at most 58% when it resets. Safety reserve: 20%.`); the
legend beneath repeats it for sighted readers and is hidden from assistive
technology so nothing is heard twice. The components take figures as props and
only position them, so any other analytics view can reuse them.

**Colour and access** (theme-tokens.css, `--plain-*` and `--viz-*`). Status
tones are tints whose text clears 4.5:1 on its own background in both modes; the
visuals are one blue ramp whose likely band, fill and wide-band edge clear 3:1 on
the card, and the track's outline is drawn at full strength (≥3:1 on the card),
light and dark each chosen and checked against its own surface. The
help button and the details summary are at least 24 px tall (44 px on a coarse
pointer) with a visible focus ring; the disclosure chevron's turn is the only
motion and is off under reduced motion.

### What the forecast shows

- **Work left** (full width): the headline figure, the answer sentence, the
  likely-range bar of the remaining labor, and a *Not counted* line naming how
  many units are in review (*time waiting for review isn't work*) or cannot be
  estimated (the latter only when the headline has not already said it). With no
  figure at all, the *How sure we are* card is left out (there is nothing to be sure
  about) and its technical line and warnings move under *Work left*'s details. A lower bound reads *At least
  1½ hours of work is left, probably more: 1 task can't be estimated yet.* Under
  *Show details*: *Remaining labor* (or *Remaining work* for a leaf) with the
  expected figure, the draws' `p10–p90` and the `90% band`, *(lower bounds)*
  where partial, *Unknown:* with its reason where null; the units in review as
  *Not forecast* and the unknown units with their reason; the unit counts and the
  plan's estimates; and *Effort along the work, not calendar time*. Effort
  figures are hours past a day (`139h`, never `5d19h`).
- **What has to happen in order** (full forecast only): the critical path in
  words (*At least 8½ hours of it has to happen one step after another.*) with
  its own range bar, and a line when some unit waits on work outside the subtree.
  Under *Show details*: *Critical path* with its figures, the chain first to last
  as issue links with each unit's expected remaining work, and every open outside
  blocker by reference (`STA-42 waits on STA-7 (backlog)`). Identifiers never
  break across lines.
- **How sure we are**: the confidence word and sentence. Under *Show details*:
  the line with what the classes' bounds reach against the 90% target and why it
  is not high, and the warning chips in the payload's order. Each chip is a
  button: hover or keyboard focus shows its sentence in the app's tooltip, a
  press opens it inline, and the sentence is in the button's accessible name.
- **Usage**, in its own dashed frame under its own heading, subtitled *Usage
  measured on this computer*: usage data never synchronizes and never blends
  with the completion figures. It opens with *How this work fits your
  subscription limits. We aim to keep 20% of each limit in reserve (a default
  until you set one).*, or *We can't tell yet: no usage has been measured on this
  computer.* Each account is named for people, *Claude (Anthropic)* or *Codex
  (OpenAI)*, with the operator's own label beside it and the raw account
  reference behind the account's *Show account details*. Each limit with a
  reading gets a card, named from its window (*5-hour limit*, *Weekly limit*):
  the status pill, what is left as the figure (with its age when the reading is
  stale, *93% left · 12 min ago*), the reset and the verdict as the sentence
  (*Resets in 3h 56m. This work fits comfortably.*), the gauge, and a *What does
  this mean?* that describes only the marks that card draws. Cards keep their own
  height. The limits that can't be read at all collapse into one line per account
  (*2 other Codex limits can't be read yet: the provider doesn't say when they
  reset.*),
  their technical rows behind the account's *Show account details*.
  Under each card's *Show details*: the limit key, what is left, the
  reset countdown with the read's clock time (`resets in 3h58m (as of 11:02)`),
  the work rate in %/work-hour with its confidence and warnings, what the work
  alone uses and leaves at the reset (across how many windows when more than
  one; *runs the limit out before the reset* in words), and the chance of going
  under the reserve alone and with other use of the account — *at least* on a
  lower-bound burn, *no draw went under the reserve (the burn is a lower bound)*
  instead of an empty *at least 0%*, *(already below it)* when it is. Every
  unknown reads *unknown* with the reason from `missing` and `missingInputs`,
  never 0%. The budget block's own *Show reserve details* names the reserve,
  provisional or not, that the work runs serially from now, and that the data is
  this machine's only.
- **Where these numbers come from**, a closed disclosure: the forecast,
  calibration and budget snapshot ids, the instant, and whether the scope is the
  subtree or the issue itself.

The forecast re-reads on the page's refresh fingerprint.

## Inbox

The root reads `GET /api/attention` once across workspaces. The browser
matches owners against the current viewer and uses `lib/inbox-triage.ts`
to derive three ordered lists. Navigation, workspace counts and desktop
notifications use the same decisions as **Needs you**. The API, CLI and
MCP preserve the individual events and their routing evidence.

- **Needs you** opens first. Count outstanding decisions in the current
  scope. Fold duplicate reasons for the same action. Keep independent
  decisions visible, even when they share a ticket.
- **Waiting** includes work with someone else, checks, drafts, agent
  activity, deferrals and snoozed decisions. A snooze shows its return time
  and **Wake now**. A changed request or head receives its own key.
- **Updates** has Unread and Read filters with per-row, subgroup and tab
  actions and Undo. Read marks and snoozes belong to this browser.
- **Subgroups** have sticky, collapsible headings with counts. The page
  remembers folds per workspace and tab. Phones put the action below the
  reason. The keyboard and ticket drawer walk the visible rows.
- **Decisions** have their own controls. Only an explicit, confirmed action
  on one comparison can defer a ticket or approve an overlap. A pickup hold
  needs a resolution note. Failed reads retain local state and prevent a
  false empty Inbox.

**A ticket at a person's stage** and **a proposed flow version** are decisions,
under *Approvals*. The first is one row for each ticket its flow leaves to a
person, at a person's stage or at the round cap, whatever its status or its pull
request would list it as besides; a pickup hold on it stays its own row. Named
owners route it as they do a gate. Both open in place (`FlowInPlace.tsx`):

- The stage: the flow and its version, what the stage asks, what whoever brought
  the ticket there said, the gates and the pull request, then *Approve* and *Send
  back to …*, which takes a note. Only an outcome alone in passing the ticket is
  *Approve*, filled and on `a`; with several each is a plain button by its name.
  `s` starts the note. *Allow one more round* is there at the cap alone, and a
  send back at the cap takes that round. Each is `POST /api/flow/record` or
  `/api/flow/allow-round`, under the person's name, and names the state the row
  was read at. The row's key names the entry into the stage, so a ticket sent back
  and returned is new to the dot and to the notification, and a poll or a round
  allowed is not.
- The proposal: the note and the changes in words, with *Review in Flows*
  (`?view=flows&workspace=&flow=&proposal=`) and *Dismiss*, which takes an
  optional reason. Nothing is published from the Inbox. It can be snoozed; a
  stage, which holds a ticket, cannot.

See the [Inbox guide](../docs/web-ui.md#inbox-what-waits-on-you) for the
event groups, actions and keyboard shortcuts.

## Autopilot runs

The page watches and stops [autopilot runs](runs.md); it never starts or
continues one. The page shares one `GET /api/runs` per change fingerprint
(`lib/runs.ts`); a run the list does not hold is read on its own
(`GET /api/run`). [runs.md](runs.md#in-the-web-ui) has the full description.

- **The page** (`views/autopilot/`, `?view=autopilot`): from 900px of its own
  width, the run list (*Running now*, *Earlier*) beside one run; narrower, the
  list, or one run with *All runs* back. `?view=autopilot&run=<run id>` is one
  run, and moving between the list and a run is a history step. A wide page
  with no run in its address shows the newest live run, else the newest, without
  writing it to the address, and keeps that one until the page is left or another
  workspace is chosen: a run that starts or ends does not swap the work being read. A
  run that joins a group is read as the group, and a group that comes apart as the run
  of it that goes on.
- **A list item**, a real link to its run (a new tab, a copied address): a state dot, the run's name, how long it has run or how long
  ago it ended; its scope and who ran it; its state as a pill (a working run
  names its ticket) and its tally of done and failed takes. The rail and *Running
  now* count live runs on the same workspace and epic or milestone as one group.
  Its heading names the scope once with each worker underneath. Previous runs
  stay with the same initiative. Queue runs stand alone. Shared progress counts
  current leaves once. Expanding **History** reads `GET /api/runs?ws=…&scopeId=…`
  for all the scope’s runs, including those outside the recent list. **Pause all**,
  **Resume all** and **Stop all** post the displayed live run IDs and scope to
  `/api/run/group`. A changed set of workers refuses the entire action.
- **One run**: its name, state, scope and who ran it, with **Pause** / **Resume**
  and **Stop** while it is live; what it is working on now, for how long, and
  whether a driver is attached (a run with none says in words that it takes
  nothing); for an ended run, why it ended, who ended it and the one thing to
  do about it; tiles for what it has done, what is left, and each limit it has
  (tickets, time, usage); a goal run's criteria; every take in order with its
  outcome, how long it was held, a retry mark and a failure's reason; and for a
  live run what it takes next. Every ticket is a chip (status, reference,
  title, `components/ticket/TicketChip.tsx`) that opens the ticket. Stop asks
  first and takes an optional note: `POST /api/run/stop`; pause and resume are
  `POST /api/run/pause` and `/api/run/resume`.
- **The rail and the tab bar.** *Autopilot*'s row says how many scopes are live and what
  they are doing, and lists them on demand, five lines at most (*Lists that open in the
  rail* in [Layout](#layout)); one live run is the row itself. The narrow rail's *Autopilot* icon wears a dot while a run is live. A
  phone has them in the top bar's run chip and on *Autopilot*'s row in *More*. The number is the
  same everywhere: live scopes (`liveScopes` in `lib/nav-status.ts`), not agents.
- **The badge.** A task a live run holds, the run's scope row and a folded
  parent hiding held work wear an *Autopilot* badge; the task's detail says
  which run is working on it and links to the run. A shared scope links to each worker.
- **Stop notices.** When a run ends, every open page shows a notice within one
  refresh: the run by name, why, the tickets it names as chips, a link to what
  needs a person (*Review*, *Unblock*, *Open*) and *View run*. It sits in the
  corner on a desk, above the tab bar on a phone, and inside the detail while a
  task is open. What this browser has already seen is kept in
  `staple:run-stops:v1`.

`components/autopilot/autopilot-e2e.test.tsx` drives the rail's run lines, the
badge, a stop notice and a stop from the page against a real server and real
runs; `views/autopilot/*.test.*` cover the page.

## Workspaces

This computer's list of workspaces, and every way to change it from the page
(`components/workspaces/`). It exists on the all-workspaces page only
(`ALL_WORKSPACES_VIEWS` in `lib/session.ts`); a one-workspace page that is sent
`?view=workspaces` shows Tasks, and offers the All workspaces door instead. The UI
never says "hub", "fleet" or "registry": it says *All workspaces*, *Workspaces*,
*your list*, *this computer*, and the host's name when the page is open from
another device.

**The view** (`WorkspacesView.tsx`, `workspaces-model.ts`) reads one
`GET /api/hub/workspaces`: each row's slug, prefix, path and display path, its
state (`available`, `missing`, `absent` or `unreadable`), its sync summary, Inbox
and open-task counts, last activity, and which device listed it. Two groups:

- **Needs attention**, first, with an amber dot: *Folder not found* (missing:
  "nothing was removed", since an unplugged drive looks the same), *Not on
  <host>* (absent: another device's list has it), and *Cannot be opened*. Missing
  and absent rows carry **Locate…**; an unreadable row copies its details.
- **On this computer** (*On <host>* when remote): the tile, name and prefix; the
  path shortened in the middle so its last segment stays whole; the sync chip,
  which opens that workspace's sync settings; Inbox; Open tasks; Last activity
  (Inbox and Last activity drop below 1280px). A workspace without a folder reads
  *No folder · kept by Staple*.

A row's `⋯` menu: *Open*, *Open in new tab*, *Copy path*, *Sync settings…* and
*Remove from list…*. Removing confirms inside the row after reading the server's
preview ("Its folder and its N tasks stay where they are, and you can add it
again", with the cross-workspace links that go with it), and is refused, with
*Sync settings…* offered, while the workspace still syncs from this computer. The
filter (from seven workspaces), arrows, Enter, `L` (locate), Delete (remove), `N`
(add) and `/` (filter) work on the list. A foot line links to Settings → Sync &
sharing → Sync overview, which keeps sync only and links back.

**An empty list** is the first-run page (`WorkspacesOnboarding.tsx`) inside the
real shell: *Add your first workspace*, naming the computer that runs staple,
with **Add a folder** and *Create one without a folder*, *Find workspaces in a
folder* and *Join from a link*. `/api/bootstrap` answers 200 with `workspaces:
[]`, so there is always a shell to show it in.

**Live changes.** `/api/bootstrap` and `/api/poll` carry `registryVersion`, a
digest of the list as the server last reconciled it, in the poll's change
fingerprint, so every open tab converges within one poll when a workspace is
added, removed, repointed or goes missing, from this page, another tab or the
CLI. When the workspace on screen leaves the list, the page falls back to *All
workspaces* and a corner notice (`WorkspaceNotice.tsx`; a strip above the tab bar
on a phone) says "<slug> was removed from your list. Its folder and tasks were
not touched." with **Add it back**.

**The Add workspace dialog** (`WorkspaceDialog.tsx`; lazily loaded, like the
other dialogs) opens from the top bar on Workspaces, the switcher's footer, the
palette's *Workspaces* group and `N`, and from the address: `?add=<folder>` (bare
`staple` outside a Git checkout) opens the page on Workspaces with the dialog on
*From a folder* and that folder chosen as if its row were clicked, so the
preview runs and nothing is written. The address loses `add` with
`replaceState`, so a reload does not reopen it; a page for one workspace ignores
it. On a desk it is 920×640 with two panes:
the folder browser on the left, the live preview on the right, the consent line
and the main button in the footer (⌘/Ctrl-Enter). On a phone it is a
full-height sheet in two steps, *Use this folder* then the preview, with 16px
inputs so focus never zooms, and the tabs read *Folder*, *No folder*, *Find* and
*Link*. Its tabs:

- **From a folder.** The path field (`PathField.tsx`) expands `~` on the host and
  ghost-completes the next folder name on Tab; the browser (`FolderBrowser.tsx`)
  lists directories only, with breadcrumbs, a hidden count and the badges *Git*,
  *Workspace*, *Older workspace*, *On your list* and *No access*. Remote, its
  label becomes the banner *Folders on <host>*: "You are browsing the computer
  that runs Staple, not this device." Clicking a folder previews it;
  double-click, Enter or its chevron opens it.
- **Without a folder.** A name, previewed as a workspace kept in the staple home
  (`staple init --global <slug>`).
- **Find in a folder.** A bounded scan job, six levels deep, then a grouped
  checklist (*Ready to add*, *Moved*, *Already on your list*, *Cannot be added*)
  and *Add N workspaces*. **Stop** cancels it, and so does closing the dialog.
- **From a link.** A share link, handed to the join dialog
  ([cloud sync](../docs/cloud-sync.md)).

The preview (`InspectPreview.tsx`, copy in `lib/workspace-text.ts`) is one of
the inspect verdicts: `create` (*New workspace*: the exact files, the
`.staple/.gitignore` switch on by default, the name and the allocated prefix),
`register`, `registered`, `legacy` (*Older workspace*: added where it is;
*Move it to .staple/staple.db* is an unticked opt-in that turns the button into
*Move and add*), `resume`, `absent_match`, `absent_mismatch`, `moved`,
`worktree` and `inside_workspace` (sent to the owning workspace, with *Make this
folder its own workspace* for a nested one), `git_subdir` (*Use the repository
root instead*), `name_taken`, `conflict`, `blocked` (with its `staple doctor`
command), `unsafe` (*Not a project folder*, button disabled), and `not_found` /
`denied`, shown under the path field. Done, it says *Created*, *Added to your
list* or *Located*, with *Open <slug>*.

**Locate** is the same dialog with no tabs, titled *Locate <slug>*: it attaches
an absent row to the folder chosen (after checking it is the same workspace) or
repoints a missing one.

**The All workspaces door** (`nav/AllWorkspacesDoor.tsx`) is how a one-workspace
page reaches the rest: a grid icon at the right end of the rail head (a short
list on the narrow rail and a phone). `/api/bootstrap` `allWorkspaces` decides
it: when a recorded all-workspaces server from the same home answers
`/api/health`, the icon is a plain link to it; when it answers but the page is
remote, it says that page is open on <host> at an address this device cannot
reach; when none answers, it opens a 304px popover with `staple open`, *Copy* and
*Check again*. The palette offers *Open All workspaces*.

**Routes.** Every one is token-gated, and every one that reads folders or
writes is a `POST` behind the Origin check (see [Auth](#auth)), so a phone on the
tailnet can use the whole flow and a foreign page cannot. None journals or makes
a network call.

| Route | Does |
| --- | --- |
| `GET /api/health` | `{ app, version, commit, channel, mode, pid, host, startedAt }`; opens no database. The reuse probe and the door ask it. |
| `GET /api/hub/workspaces` | The inventory the view reads. |
| `POST /api/fs/list` | One folder of the host: directories only (never a file's name or contents), `realpath`-checked, at most 500 listed from at most 10,000 entries read, with the hidden count and each folder's badges; `denied` for one it cannot read. |
| `POST /api/hub/workspaces/inspect` | The read-only verdict above, and for an actionable one a single-use consent ticket (five minutes, in memory) bound to a digest of the verdict. |
| `POST /api/hub/workspaces/add` | Acts on a ticket only: inspects again and refuses (409, `detail.reason: "changed"`) when the verdict no longer reads the same, such as a folder that changed or a prefix taken in between; then adds, creates or migrates, and reconciles. |
| `POST /api/hub/workspaces/locate` | The same for Locate. |
| `POST /api/hub/discover` (`/status`, `/cancel`, `/register`) | Find in a folder as a job: at most 20,000 folders, read in 10ms slices so the server keeps answering, cancellable, at most two running. |

Unsafe targets (`/`, the home folder, the staple home and its subtree, anything
inside `.staple/` or `.tasks/`) are refused in core, the same refusal `staple
init` gives ([cli.md](cli.md#opening-the-web-ui)); one already on the list keeps
opening.

## Choose a workspace

No routed view shows this card any more. It was what Estimates showed on *All
workspaces* while Estimates was a view of its own; as a lens of
[Analytics](#analytics) it lists one row per workspace instead. The component
stays for the unrouted `CalibrationView` its tests render: a **Choose a
workspace** card
(`views/ChooseWorkspace.tsx`, `views/workspace-scope.ts`): a sentence saying why
(*Estimates are checked for each workspace on its own.*), a button per workspace with its prefix, and *What does this mean?*.
Choosing one is the same as choosing it in the switcher, and it becomes the
default answer when New task or Settings ask which workspace. Tasks and Graph
show every workspace at once; Milestones shows its read-only all-workspaces
outline; Queue shows a section per workspace; Usage is not about a workspace at
all, and Analytics carries its own workspace filter.

## Settings

One **Settings** sheet holds everything configurable from the page, for this
computer and for every workspace (`settings/SettingsDialog.tsx`,
`settings/settings-shell.ts`). It opens from the Settings row at the foot of the
rail, from the command palette ("Settings", "Settings: Usage", "Settings: Sync
overview", "Settings: Statuses"), from the sync pill, or by URL: `?settings`
opens it on its list, `?settings=kinds` opens one section, and
`settings-ws=<workspace>` says which workspace a per-workspace section edits.
Opening from the rail pushes one history entry, so Back closes it and lands on
the page you were on; moving between sections or workspaces replaces that entry
rather than adding to it. A deep-link arrival pushed nothing, so closing strips
the parameters in place.

**Two panes.** Left, the sections in groups (`SETTINGS_GROUPS` in
`settings/settings-shell.ts`), each under a plain heading that labels it. *This
computer* is first: *General* (the machine's `config.json` preferences,
`openScope` aside, which it hides because it only decides what the next
`staple open` serves), *Navigation* ([the order of the pages](#the-order-of-the-pages), which is
also a machine preference, hidden from *General*), *Updates*, *Integrations* and *Usage*. A bare `?settings` lands on
*General* whether or not a workspace is chosen (`landingCategory`). *Workspace*,
with its workspace picker on a row of its own under the heading: *Statuses*,
*Task types*, *Projects* (each opens the project dialog; offered with the unified workflow on or
off), *Queue* and *Flows*. *Sync & sharing*, directly under it so the picker is
above every row it governs: *Workspace sync*, *Members*, *Sync overview* (how
each workspace on this computer syncs; it lists no removal, and links to the
[Workspaces](#workspaces) view, which links back), *Workspace list backup* and
*Your computers* (the sync service's, so it is last). *Experimental*: *Labs*. The
registry sections come from `src/core/settings-registry.ts` (the page shows *Task
types*, *Queue* and *General* for the registry's *Kinds*, *Workflow* and *This
machine*); the cloud and usage
sections are the page's own. Right, the selected section, with a line saying
whom it applies to (*Applies to every workspace on this computer*, *Applies to
staple only*). Under the title a line says whether a workspace is being
edited. A per-workspace section carries its own workspace picker, and changing
it re-points the section without closing the sheet. Opened from *All
workspaces* with no workspace remembered, a per-workspace section shows a
*Which workspace?* card (`settings/WorkspaceChooser.tsx`) instead of editing
the first one. Scroll position is kept per section, and selecting one does not
move focus off the list.

### The order of the pages

A person puts the workspace's pages in their own order once, for this computer; the rail, its narrow
form, the phone's tabs and *More*, and the palette's "Go to" all follow. Inbox is always first, the
computer's pages stay in the foot, *More* stays last, and nothing can be hidden.

**One editor, two places** (`components/nav/NavOrderEditor.tsx`): *Settings › Navigation*
(`settings/NavigationSection.tsx`), with 36px rows, and on a phone *More › Edit*, a bottom sheet with
44px rows that does not scroll at 375x667. One list holds Tasks, Plan (or Features), Milestones, Graph,
Autopilot, Queue and Flows with a fixed divider where the rail's second group starts. A row has a handle
(mouse, finger or pen), its icon and name, a pill while it is one of the phone's tabs, and *Move up* and
*Move down*, which cross the divider as a step; Alt with the arrows does the same. After a move the focus
stays on the button, or goes to the row's other one at an end, and a live region says where the row is
("Milestones, 2 of 7, first group"). While Graph is a lens of Tasks it is not listed, a note says so, and
it stays with the page above it, so a move over it and back is no move.

**Stored** as `machine.navigation` in this computer's `config.json`
([configuration.md](configuration.md)): page ids with one `/` between the groups,
`tree,plan,milestones,graph/autopilot,queue,flows`. Not stored, or empty (what Reset stores, for a page
cannot remove a key), is the default. `lib/nav-order.ts` repairs what it reads, so no stored value can
take a page out of the menu: an id it does not know is not drawn and stays in the value, a repeated one
counts once, a missing page goes after the one it follows by default, and an unreadable value is the
default.

**Saved once the moves stop** (`lib/navigation-store.ts`): 600ms after the last one, and as the editor
closes, because each save makes every open page read its data again. The page itself follows each move at
once. The order comes with `/api/bootstrap`, so it is known before the first paint, and a page open on
another device follows with its next read. The last save wins. A refused save puts the saved order back
and says why: in the editor, or, once that is closed, as a notice in the shell's corner (a strip on a
phone, `components/nav/NavigationNotice.tsx`).

**Narrow screens** (below 768px) stack the panes: the list first, then the
section, with *Back to categories* in the header (and the phone's Back) that
returns to the list and puts focus back on the section you were in. The
stacked frame is the whole viewport, so no form is clipped by a centred dialog.

**Full screen.** On wide displays *Enter full screen* takes the sheet edge to
edge and *Exit full screen* brings it back; it is per open and never
persisted. Esc closes, as every dialog in the app does.

What a registry section holds is decided by its `editor`: `statuses` and
`kinds` are the two vocabulary editors below; a `fields` section renders a
control per registered definition (see
[Registry-driven categories](#registry-driven-categories)). `flows` is one more
editor of its own (`settings/FlowsSection.tsx`): several of its settings are a
map or a list drawn as many rows. It drafts and saves as a `fields` section does,
asks `GET /api/flow-settings` for what can be chosen and who changed what, and
shows the store's refusal on the row it is about. Its fields hold 16px text
below 768px, so a phone does not zoom into them.

### Form primitives

Every section is built from one set of primitives (`settings/form/`), so
saving, cancelling, dirty state, inline errors and conflicts behave the same
way everywhere:

- **Field** — a label, a description, the control, an inline error
  (`role="alert"`, tied to the control with `aria-describedby`) and a scope
  tag that says *Workspace* or *Global* and where the value came from
  (`default`, `workspace`, `config`). **Section** groups fields and carries the
  error that belongs to no single field.
- **ActionBar** — *Save changes* / *Cancel* / *Reset to defaults*, sticky at
  the foot of the section, with a *Saved* confirmation after a save. Nothing is
  written until Save; Cancel drops the draft; Reset is offered only by forms
  that have defaults to go back to. While a save is in flight the bar says
  *Saving…* and every control is disabled; a refused save keeps the draft and
  puts the store's sentence on the row or field it names, or on the section
  when it names none. Nothing is paraphrased and nothing is retried.
- **ReorderList** — drag by the handle, or the per-row *Move up* / *Move down*
  buttons, or Alt-arrow on the row. After a keyboard move focus stays on the
  moved row: on the same button, or on the other one when the row reached an
  end and that button became disabled. In a narrow pane the handle and the
  buttons give way to one `⋯` menu per row (*Move up*, *Move down*, *Remove*).
- **Destructive confirmation** — a removal opens an inline confirmation under
  the row, with the migrate-to picker when issues still carry it; the
  confirm button stays disabled until a target is chosen.

**Unsaved changes.** A form with a draft reports it to the shell, and every
way out — the X, Esc, a click outside, the narrow layout's Back, selecting
another section, closing the tab — asks first: *Discard changes* or *Keep
editing*. Nothing leaves a dirty form on a keypress.

**External revisions.** The 1.5s poll republishes the settings envelope while
the sheet is open. A clean form simply shows the new state. A dirty form
remembers the served state it started from; when that moves underneath it
(another tab, an agent through MCP, the CLI) a conflict banner appears and
Save is held until you choose: *Reload* drops the draft and shows the new
state, *Keep my changes* keeps the draft and makes the next save a deliberate
overwrite. The store remains the authority — a batch it refuses after that
comes back as a refusal on the responsible row.

### Statuses and kinds

The status set and the kind vocabulary are workspace data, not staple's
(see [Epics and dependencies](../docs/epics-and-dependencies.md)).

Two lists. Each row has an editable label, a drag handle, and — for statuses —
a category select; removing a row that issues still carry requires a target to
migrate them onto. Reorder by dragging, or with the per-row move buttons, which
are the keyboard path and are always visible rather than revealed on hover (in a
narrow pane, the row's `⋯` menu).
Edits accumulate as a draft — the list shows what Save produces, with the
usage count moved along by a migrate-to removal — and Save posts them as one
ordered, all-or-nothing batch of the same ops the MCP tools take. A refusal
is the store's own sentence, on the row it names. A kind row carries one thing
more: its glyph, which is also the control that changes it (see
[Glyph picker](#glyph-picker)).

Behaviour follows the CATEGORY, never the id. A workspace that adds `pairing` in
`active` gets a claimable status wearing the in-progress glyph and the
in-progress colour, with no new theme token — `styles/app.css` maps the eight
categories onto the existing `--status-task-*` hues.

**Order.** The sheet's list is the CONFIGURED order. Lists and group headers use
the LIST RANK, which the server computes: categories in a fixed sequence (active,
review, gated, blocked, ready, unstarted, then done and cancelled) with the
configured order breaking ties inside each one. So dragging reorders statuses
within a category, and moving one between groups means changing its category.
Rows sort by the same rank, so a header can never sit above rows ordered
differently.

`GET /api/settings` returns the vocabulary, the derived orders, the category set,
and a per-id count of what still carries it. `POST /api/settings` takes
`{ target, ops }` — the same ordered, all-or-nothing op batch as the
`update_statuses` / `update_kinds` MCP tools — and answers with the identical
envelope, so the page re-derives from one response rather than merging. It is
the only route that both reads and writes.

The same envelope carries the **settings registry**
(see [configuration.md](configuration.md#the-settings-registry)): `registry`
lists every category with its scope and editor and every typed definition;
`values` holds this workspace's registered values, each with its `source`
(`default` or `workspace`) and version; `unknownKeys` names stored keys this
build has no definition for; and `global` is the machine's `config.json` with
each value's `source` (`default` or `config`) — served read-only, because its
write path is `staple config set`. `target: "settings"` takes
`{ op: "set", key, value }` / `{ op: "reset", key }` ops for workspace keys
and refuses a global one. `lib/settings.ts` exposes `settingCategories()`,
`settingDefinitions()` and `settingValue()` over the served registry; nothing
in the browser restates a definition.

### Registry-driven categories

A `fields` category is its definitions, rendered as controls chosen by each
one's value schema: a boolean is a switch, an integer a number field with the
schema's bounds, a string a text field whose description carries the pattern
hint, an enum a select over the registry's values. Each control sits in a
Field with the definition's label and description, its scope tag and source,
and its own *Reset* to the default. Values are checked against the schema
before the round trip; the store still refuses on its own terms, and that
sentence lands on the field whose key it names. Save posts `target:
"settings"` ops — `set` per changed key, `reset` for a stored value sent back
to its default. Global-scope definitions render disabled with the sentence
naming `staple config set`. Registering a definition is the whole of adding
it to the page: nothing in the form names a setting.

**Picking up work** (the registry's *Workflow* category, id `queue`) is the
first such section in workspace scope, and its control is the queue policy
([configuration.md](configuration.md#queuepolicy)): a select over `advisory`
and `strict`, with the registry's description stating before you save what
`strict` changes for agents, and the scope tag beside it saying *Workspace ·
default* until a value is stored and *Workspace · workspace* after. The
category, the control and its explanation all come from the registry entry;
`settings/fields-form.test.tsx` renders a second fixture toggle beside it and
pins that none of the shell's files names the setting or the category. *Task
types* carries two registry fields as well: `kinds.default` (the kind a new
ticket gets) and `kinds.appearance` (the glyphs, edited through the
[glyph picker](#glyph-picker)). *This computer* shows the global definitions
(`machine.browser`, `machine.port`, `machine.setupComplete`), disabled, with
the sentence naming `staple config set`.

Adding a setting or a category of your own is a registry entry and nothing
else — the checklist is
[configuration.md → Adding a setting](configuration.md#adding-a-setting). That
the claim holds end to end is asserted rather than assumed:
`test/settings-verification.test.ts` registers a category no build has ever
had, serves it through the real HTTP server and renders this shell from that
envelope, then reads the shell's own sources to prove none of them names it;
`settings/settings-verification.test.tsx` renders every breakpoint with both a
registry-driven and a vocabulary category, and pins the unsaved-changes guard,
the conflict banner's two ways out, and the label, scope, error and
`aria-current` wiring over every field and button on the surface.

### Cloud: the hub registry

Three sections deal with sync, and none of them is in the settings registry:
they read `/api/cloud/status` and write the cloud routes, which act on this
computer's files, because a credential written to the workspace database would
replicate to every device. Opening them makes one network-free request; nothing
leaves the machine without a press. See [Cloud sync](../docs/cloud-sync.md).

- **Sync overview** (the `cloud` section, under Sync & sharing): this computer's connection to the
  sync service. Connecting is two steps: a preview of the service, then a
  connect that carries only the consent id the preview minted.
- **Workspace sync** (`workspace-cloud`, per workspace): whether this workspace syncs, and the devices
  it syncs with, listed only when asked (`/api/cloud/workspace/*`).
- **Workspace list backup** (`hub-registry`): the hub registry panel below.

The **hub registry** panel is the page's half of `staple hub registry`: four
tiles for its state (*Registry id*, *Service*, *Publishing*, *Hub backups*),
then one block per step.

- **Identity.** The hub's registry id, or *None yet*. *Mint an id* is
  `staple hub registry id`; *Take on an existing id* is `staple hub registry
  identity`. Replacing an id asks first, and the question is the server's
  `describeIdentityReplacement` sentence. It is shown whenever there is a
  previous id, because this machine cannot tell whether that id was used. The
  yes names the id the warning was about. If another tab or the CLI changed the
  stored id in the meantime, it is refused. Unavailable while the hub is
  connected.
- **Connection.** A collapsed form for endpoint, enrollment secret, label and
  credential store. *Review connection* shows the hub's own preview; *Connect*
  sends only the ticket and the secret. Connected, it offers *Disconnect the
  hub*, which is local and leaves what was published on the service.
- **Publish.** The publish switch, with `REGISTRY_DISCLOSURE` from the report,
  and *Publish now*. The result lists every group the publish report carries:
  what the service holds that this machine lacks, names that differ between
  here and the registry, link retractions and re-links, and anything that
  could not be published.
- **Backups on the service.** Its own switch, asked of the service first. The
  list is fetched only when *Show backups* is pressed. *Restore…* on a row
  shows the CLI's disclosure, and the confirm button names the backup, its
  epoch and its entity count. The server checks those three against its own
  list and restores nothing if they differ. Afterwards the panel names the
  undo copy, marked *undo* in the list, and previews the adoption of what came
  back.
- **Adopt.** *Preview adoption* lists one decision per incoming workspace and
  per link. *Apply N changes to this machine* carries the preview's digest.
  The server reads the service once, checks that read against the digest and
  applies that same read. If anything moved since the preview, it refuses and
  writes nothing. The count includes clearing a stale opt-out on a row that is
  already here, and that row shows its sentence.

Nothing in the panel reaches the service without a press. The routes are the
eleven `POST /api/hub/registry/*` routes, each named in the method gate.
`test/network-silence.test.ts` drives every one of them in the state where it
must not leave the machine.

### Usage & budget

The *Usage* section (across all workspaces, after *Workspaces on this
computer*) configures provider budget capture without the CLI. Like the cloud sections it is not in the settings
registry: everything it changes is this computer's (`config.json` `telemetry`,
the Claude settings file, `~/Library/LaunchAgents`) and nothing of it is
synced. It is written for a reader who has never seen the CLI, and each plain
sentence is chosen from a value the server sends (a problem `code`, a plan
step's `part` and `action`, a wrapper `state`), never parsed out of a message.
The server's own sentences stay behind *Show details*.

- **At a glance.** On, Off or *Needs attention*, as a word and an icon; the
  privacy note ("readings stay on this computer; nothing is sent anywhere", or
  with live checks on, what is sent and to whom);
  *Turn usage tracking on/off* (`staple budget capture on|off`) behind an
  inline confirmation; *Collect now* (`staple budget collect`) with what it
  found in words; *Check again*.
- **Live checks.** On, Off or *Waiting* (on, but tracking is off);
  *Turn live checks on/off* (`staple budget live on|off`) behind an inline
  confirmation that says, before it is pressed, what is asked, of whom and
  with which sign-in; each linked account with the host it asks, when it was
  last checked, and a failed check's reason.
- **Where readings come from.** Each bound source with its account, the age of
  its newest reading, and how it is fed: the status-line wrapper's state for
  Claude, the watcher's for Codex. The status's problems follow, in everyday
  words.
- **Automatic collection.** *Turn on automatic collection* (or *Check or
  repair automatic collection* once it is on) opens a short form (the two account
  labels, pre-filled from existing bindings; the status-line step and the
  Codex check, both on), then *Show me what will change* asks
  `POST /api/budget/collection/plan` and shows the plan as sentences ("Turn on
  usage tracking", "Add a small step to your Claude status line … (a backup of
  your Claude settings is kept)", "Check your Codex sessions every 5 minutes").
  *Confirm and turn on* sends back only the plan's single-use consent ticket
  and digest. *Turn off automatic collection* shows the unsetup plan the same
  way. A ticket that
  went stale (expired, used, or the machine changed under the plan: 404 or
  409) is never retried: the page asks for the plan again and shows it with
  the reason, to be confirmed again. A plan that refuses has no Confirm. A
  setup that stopped partway (`setup_incomplete`) says so and lists what was
  already done. The flow is `settings/telemetry-flow.ts`.
- **Account links.** List, add, edit and remove bindings (what it reads, the
  folder, the account label, and under *Advanced* the provider). Nothing is
  validated in the browser: the server runs the CLI's own checks, and its
  refusal's `detail.reason` picks the plain sentence on the form ("The account
  label can only use lowercase letters, digits and dashes …"); the CLI's own
  sentence, which names flags, stays under *Show details*. Editing a link is
  one write that replaces the old binding in place, and it is refused when the
  new folder already has a link of its own, so an edit never removes another
  link. Switching what a link reads resets its provider to that source's
  default.

The section is built from the plain-language cards (`components/plain/*`:
`PlainCard`, `StatusPill`, *What does this mean?*, *Show details*) and the
`--plain-*` colour tokens. Its state and handlers live in
`settings/telemetry-controller.ts`, which `TelemetrySection` subscribes to, so
`settings/telemetry-e2e.test.tsx` drives the real handlers against the real
server (with a stub launcher and a stateful fake launchctl in a private HOME,
so setup really plans, installs, fails and removes the watcher).

**From another device.** The app's own page writes from another device too: it
sends the token header (see *The write rule* under Auth). A page on another
origin WITHOUT the header (one that does not hold the token) is refused, and
that refusal carries `detail.reason: "cross_origin"`. This section still turns
its own writes off when opened from another device (below), a choice about
configuring this computer from elsewhere, not a server refusal. `lib/api.ts` treats it as an ordinary refusal, not a dead
token (no token screen), and `describeRefusal` words it once for every view:
*"Changes can only be made from this computer's browser …"*, with the server's
sentence kept as `serverMessage`; the refusal strip (`GuardRefusal`) frames it
as *only from this computer's browser*, not as a store guard. A page not on
`127.0.0.1` or `localhost` says so up front in this section and turns its
write buttons off; `/api/bootstrap` also returns the server's `writeOrigins`,
so a page on `localhost` through a port-forward (another port) is recognised
as remote before anything is pressed.

Problems about one account or folder are one line each, naming it ("No
reading yet from claude-max (Claude status line)…", "The Claude folder … is
linked, but its status line doesn't record usage yet"); a bound folder with no
Claude settings file says exactly that. The subjects come from the status's
own `sources` and `statusline` values, never from the message.

Routes (each the same store or service method as the CLI verb):
`GET /api/budget/collection` (`budget status`), `POST
/api/budget/collection/{plan,setup,unsetup,collect}`, `GET
/api/budget/bindings` (`budget bindings`), `POST /api/budget/capture`
`{enabled}` (`budget capture on|off`), `POST /api/budget/bindings/bind`
`{source, account, provider?, configDir? | codexHome?, replacing?}` (`budget
bind`; `source` is `claude-statusline` or `codex-rollout`, and `replacing`
names the binding an edit replaces), `POST /api/budget/bindings/unbind`
`{source, configDir? | codexHome?}` (`budget unbind`) and `POST
/api/budget/live` `{enabled}` (`budget live on|off`). All are POST-only where
they write, token- and Origin-checked, and skip the post-write sync trigger.
The server also answers `POST /api/budget/forget` (`budget forget`), which the
page does not use.
`test/budget-bindings-http.test.ts` runs each write through the CLI and the
route and compares the two `config.json` files and answers, refusals included;
`settings/telemetry-e2e.test.tsx` drives the page's own API functions against
the real server.

## Glyph catalog

Every kind wears one **appearance** record — `{ source, value, label, fallback }`
— resolved by the server and served on each row of `/api/settings` `kinds[]`,
the same record `staple kinds ls --json` and MCP `list_kinds` answer. The
operator's choices live in the `kinds.appearance` workspace setting (see
[configuration.md](configuration.md#the-settings-registry)); a kind with no
entry wears the built-in mark, and a kind that has none wears a generic one.
`lib/kind-appearance.ts` mirrors the built-in table so the first paint, before
the fetch lands, already shows the right marks, and `kindAppearance(id)` in
`lib/settings.ts` is the accessor every row, group header, form and graph node
resolves through. No
colour travels in the record: hue is a status-category property, and a kind
glyph is monochrome by design.

### One resolver

There is exactly one component in the browser that turns an appearance record
into pixels: `components/task-list/KindGlyph.tsx`. Given no `appearance` prop it
resolves the served record itself through `useKindAppearance(id)` — the
`kindAppearance` accessor wrapped in a `useSyncExternalStore` subscription to the
settings snapshot — and then draws the arm the record names: `emoji` and `svg`
through `SafeGlyph`, `lucide` through the catalog chunk, `none` (and anything
that fails validation, including a Lucide key the catalog does not know) through
its own hand-drawn mark, so a slot is never empty. Because the resolution happens
inside the glyph, every surface gets it by drawing `<KindGlyph kind={…}/>` and
nothing else: ungrouped and grouped rows and the epic-headed sections
(`TaskRowLine`), kind group headers (`views/tree/TreeGrid.tsx`), graph nodes and
the epic picker (`views/graph/`), the create dialog and the detail panel's kind
editor, and the settings preview. And because the subscription is to the same
snapshot the settings editor republishes after its POST — and the 1.5 s
fingerprint poll refetches — **changing a kind's glyph repaints every one of them
without a reload**. The `appearance` prop survives for the one caller drawing
something not saved yet: the picker's preview. The `lucide` arm is asynchronous
(the catalog is its own chunk); the built-in mark is the synchronous fallback
while it loads, cached module-wide so only the first glyph on a page waits.
`components/task-list/kind-glyph.test.tsx` renders all six seeded kinds and one
custom kind at the row, header, graph-node, picker and form sites, and swaps the
published envelope to prove the re-render.

The catalog a `lucide` value names is not a hand-kept list: it is generated
from the INSTALLED `lucide-react`, and checked in. The server validates only
that a value is *shaped* like a key (the manifest is browser code); the
browser's `resolveIcon` decides whether it exists, and an unknown key answers
`undefined` — the cue to draw the fallback.

```bash
npx tsx scripts/gen-lucide-catalog.ts    # after bumping lucide-react, or editing the category table
```

That writes two modules under `src/ui/app/src/lib/`. `icon-catalog.generated.ts`
is data only — the pinned `LUCIDE_VERSION`, the category list, and every canonical
key with its category and aliases. `icon-previews.generated.ts`
names every icon by a real import from `lucide-react`, so a key that does not
exist in the package fails `npm run typecheck` and `npm run build:ui`, not a user.
`test/lucide-catalog-freshness.test.ts` regenerates in memory and fails, with the
command above, if the checked-in text is stale.

The source of truth is the package's own `dynamicIconImports` map. A key that
points at itself is canonical; one that points elsewhere is an alias, and aliases
never become keys — `alert-triangle` collapses onto `triangle-alert`, is recorded
on that entry, and its words join the entry's search terms (Lucide's aliases are
its synonym list: `home` finds `house`). The package ships
no tags or categories, so the category comes from an ordered keyword table in the
generator — first row sharing a word with the key wins, then the same pass over
alias words, then `other`. Deterministic and offline: the same version gives the
same catalog on every machine.

`lib/icon-catalog.ts` is what the app consumes. It rebuilds the human label
("Triangle Alert"), the search terms, and the alias map from the manifest at
load, so the checked-in data stays small enough for the main view to carry
(rows resolve persisted keys synchronously). `resolveIcon(key)` accepts a
canonical key, an alias, or "Triangle Alert" and answers the canonical entry (or
`undefined` — the cue to fall back); `searchIcons(query, { category, limit })` is
ranked (exact key, whole word, prefix, alias word, substring) and stable;
`loadIconComponent(key)` reaches the React component through `import()`, so the
module that names every icon is its own chunk (about 140 kB gzipped) and the main
view never pays for icons it does not draw. Importing the catalog module costs
the manifest alone, about 12 kB gzipped.

### Custom glyphs

When the catalog is not enough, a kind can wear an **emoji** or a **custom
SVG**. Both are validated in core (`src/core/kind-appearance.ts`), and both
are drawn by one browser primitive, `components/task-list/SafeGlyph.tsx`, which
`KindGlyph` delegates an `emoji` or `svg` record to, drawing its own built-in
mark for anything else. The **glyph picker** below is how an operator chooses
one.

An **emoji** value is bounded by grapheme clusters, not bytes: `Intl.Segmenter`
counts what a person sees as one glyph, so a joined family (`👨‍👩‍👧‍👦`, eleven
UTF-16 units) or a flag is one, and the bound is 1 to 2 of them with a ceiling
of 32 units. Whitespace, control characters, lone surrogates and a value with
no visible code point (a bare zero-width joiner) are refused. The browser draws
it as text, which is safe by construction.

A **custom SVG** goes through `src/core/svg-sanitize.ts` — pure string work, no
DOM, no dependency — and only the sanitiser's **canonical output** is ever
stored, served or drawn. The security model has three walls:

1. **The write boundary.** `kinds.appearance` accepts an `svg` value only if it
   is exactly the sanitiser's output (a fixed point: sanitising it again
   returns it unchanged). A raw document is refused with a sentence saying to
   sanitise it first; a hostile one is refused with the reason. The sanitiser
   is an allowlist, not a denylist: `svg`, `g`, `path`, `circle`, `ellipse`,
   `rect`, `line`, `polyline`, `polygon`, `defs`, `clipPath`, `symbol`, `use`
   and a `title`/`desc`, with the presentation and geometry attributes those
   take. It **refuses** `<script>`, `<foreignObject>`, `<style>`, `<image>`,
   `<a>`, animation elements, a nested `<svg>`, every `on*` attribute,
   `javascript:`/`data:`/`vbscript:` URLs in any attribute (including
   entity-encoded spellings), `url(` to anything but a local `#id`, an `href`
   that is not a local `#id`, `@import` or `url(` in a `style`, DOCTYPE and
   entity declarations (so a billion-laughs document never reaches a parser),
   CDATA, processing instructions, undeclared entities, control characters,
   malformed or truncated markup, more than 512 elements or 32 levels, and
   anything over 8 KiB. It **strips** what an editor leaves behind: the XML
   declaration, comments, `xmlns:*`, `class`, `data-*`, `style` (when it
   carries nothing external), unknown attributes, and `width`/`height`/`x`/`y`
   on the root.
2. **The canonical form.** The root is rewritten as
   `<svg xmlns viewBox role="img" aria-label>`: the `viewBox` is normalised
   (derived from a plain width and height when absent) and bounded to ±4096 with
   a positive width and height of at most 4096; absolute sizing is gone, so the
   glyph inherits the caller's box; every `fill` and `stroke` becomes
   `currentColor` unless it is `none`, so the glyph takes the row's colour like
   the built-in marks; and exactly one `<title>` carries the accessible name —
   the document's own root `<title>` if it had one, else the record's `label`,
   else its `aria-label`, else the document is refused. Attributes are written
   in one order with escaped values, so equal drawings give equal strings.
3. **The browser's gate.** `safeGlyph` in `lib/kind-appearance.ts` does not
   trust the wire: before anything is injected it holds the value to the exact
   shape the sanitiser writes (that root, only those elements, no handler, no
   non-local reference) and answers null for everything else. `SafeGlyph`
   places the canonical body inside an `<svg>` it owns — which sets the size,
   the recorded `viewBox` and the accessible name — and that body is the only
   string in the app that ever reaches `dangerouslySetInnerHTML`. Null draws
   the record's terminal `fallback` as text, so an invalid record costs the row
   nothing but its custom mark.

The same suites that prove this live in `test/svg-sanitize.test.ts`,
`test/kind-appearance.test.ts`, `test/store-settings.test.ts` (custom glyphs),
`test/contract-kind-appearance.test.ts` (a hostile save is refused and no
surface carries executable markup) and
`components/task-list/safe-glyph.test.tsx`.

### Glyph picker

Every row of the *Task types* editor carries its glyph, and the glyph *is* the control:
pressing it (*Change glyph for Epic*) opens the picker under that row. Three
tabs, one preview, and one form shape — `{ source, value, label, fallback }`
— whichever tab produced the choice. `settings/glyph-picker/` holds it:
`glyph-picker-model.ts` is every decision as a function, `GlyphPicker.tsx` the
wiring, `GlyphPreview.tsx` the preview.

**The catalog tab** is a search field over names and Lucide's own aliases
(`alert-triangle` finds `triangle-alert`), a category filter over
`ICON_CATEGORIES`, and a live count. The grid is a `listbox` that takes focus
itself and names its active cell through `aria-activedescendant` — which is
what makes a WINDOWED grid navigable at all, since the cell holding the
"focus" need not be in the DOM until the arrow key that reaches it scrolls it
into the window. Arrows step a cell or a row, Home and End jump, Enter or
Space chooses, Escape closes; the index is clamped rather than wrapped. Only a
viewport's worth of cells plus two overscan rows exist at a time and two
spacers stand in for the rest, so scrolling ~1,800 icons costs the DOM a few
dozen nodes. Each cell is a `role="option"` with the icon's label as its
accessible name.

The icon COMPONENTS arrive through `loadIconComponents()` — the `import()`
that makes `icon-previews.generated.ts` its own chunk — and only once the
catalog tab is open, so a page that never opens the picker never fetches them.
Until they land a cell is a placeholder box, and the search, the keyboard and
the choice all work without them. The main bundle therefore carries the
manifest (data only, about 12 kB gzipped — `resolveIcon` answers synchronously)
and never the icon code (about 140 kB gzipped).

**The emoji tab** is one field, held to the same grapheme rule core states
(`isEmojiGlyph`). **The custom SVG tab** posts the raw document to
`POST /api/glyph/sanitize` — core's `sanitizeSvg`, over the wire, writing
nothing; the route exists because the store accepts an `svg` value only as
that function's canonical output and the sanitiser is Node-only code the
browser cannot import. Only the answer becomes a choice; the raw text never
enters the draft, and a refusal is the sanitiser's own sentence.

A **recents** strip remembers the last twelve choices in `localStorage`
(`staple:glyph-recents`). An `svg` is not remembered: a canonical document is
up to 8 KiB, and twelve of those is not what a recents strip is for.

**The preview** is not a second renderer. It hands the appearance the draft
currently holds to the same `KindGlyph` a list row draws, at the row's 12 px
and the graph node's 14 px, so what the picker shows is what those surfaces
show by construction — every source, `lucide` included, since the glyph
resolves all of them itself. Beside it are the accessible name and the terminal
fallback, both bounded exactly as core bounds them, and *Reset to default* —
offered only when this kind has an entry to drop. The picker sits beside the
chooser when the shell is two-pane or full screen and below it when the shell
is stacked, from the same `STACKED_QUERY` the dialog uses, so the two never
disagree about how wide the world is.

**Nothing here writes.** A choice enters a SECOND draft — the
`kinds.appearance` map, posted to `target: "settings"` — held beside the
vocabulary ops rather than inside them, because the store lets that map name
only CONFIGURED kinds: a glyph for a kind the same draft is adding can only be
written after the kinds batch lands. Save therefore posts the ops first and the
map second (one `set` of the whole map, or `reset` when nothing is customised
any more), and a refusal on the second cannot re-post the first. The user sees
ONE form all the same: one dirty state, one ActionBar whose summary counts
both halves, one Cancel that drops both, one unsaved-changes guard, and one
conflict banner for either half moving underneath.

`settings/glyph-picker/glyph-picker-model.test.ts` pins the arithmetic,
`glyph-picker.test.tsx` the markup, and `test/ui-glyph-sanitize.test.ts` the
route.

## Projects

A project is a named container an issue can be filed under — the thing the rail
lists under Tasks and the thing the Project filter narrows by. It is workspace
data: workspace migration **009** adds a `projects` table and a nullable
`issues.project_id`, alongside milestones and the queue.

**Two kinds.** An **unmanaged** project is a name and nothing else. A
**managed** project points at a source, and the source's kind is stored
explicitly rather than inferred from the shape of a string: `github` (a
repository URL like `https://github.com/owner/repo`) or `local` (a folder path).
The record is `{ id, slug, name, kind, sourceKind, source, createdAt, updatedAt }`;
`sourceKind` and `source` are null exactly when the kind is `unmanaged`.

**Rules.** The name is required. A managed project needs both a source kind and
a source; a GitHub source must look like a repository URL; a local path is any
non-empty string — nothing probes the network or the filesystem. An unmanaged
project may not carry a source: sending one is refused rather than dropped. The
rules are pure (`src/core/projects.ts`) and pinned in `test/projects.test.ts`.

**Slug and id.** The slug is derived from the name once, at create time
(`My Project (v2)` → `my-project-v2`, numbered `-2`, `-3` when taken), and a
rename leaves it alone. Every lookup answers to the id or the slug. An issue
points at a project by `projectId` — at most one, exactly like `parentId`, and
null for every issue that predates the migration. Deleting a project lets its
issues go (their `projectId` becomes null in the same transaction) and touches
nothing else about them.

**The dialog.** One dialog creates and edits: a *General* section (name, kind
— and, on a create in hub mode with several workspaces, which one) and a
*Source* section that appears for a managed project (source kind, then the URL
or the path, labelled by kind). Errors sit beside their field once a save has
been tried, in the form's own words; a store refusal renders the store's
sentence unchanged. An edit starts on the served values, saves only when
something changed, and offers *Delete project* behind a confirm that says what
deleting does — the issues stay, unfiled. The draft is a discriminated union on
kind (`components/projects/projectForm.ts`, pinned without a DOM), switching
kind keeps the name and drops or seeds the source, and the sections are a list,
so a new project setting is one more entry.

**Where a project shows up.** The page fetches every workspace's projects once
per poll and narrows them where they are used, so an issue opened from another
workspace still sees its own workspace's projects. The rail lists them under
Tasks, and a phone's More sheet under *Projects*; the **Project** filter dimension offers them by name (captioned with the
workspace when the page spans several) and matches on the id, so a saved filter
survives a rename — and a deleted project's id is dropped from every saved
scope on the next poll, so no chip outlives its project; the
New task dialog has a *Project* select (no project by default, narrowed to the
target workspace); and the detail panel's property block has a *Project* row
that is an editor, like Kind, writing through `/api/project/assign`.

**Routes.** `GET /api/projects` answers `{ workspace, project }` rows — for one
workspace with `?ws=`, and on the all-workspaces page with no `ws` for every workspace at
once, so two projects called `docs` in two workspaces are tellable apart. The
writes are POST-only and Origin-checked, the milestone family's shape:
`/api/project/create`, `/api/project/update` (absent fields keep their value;
changing the kind means changing the source in the same call),
`/api/project/delete` (answers how many issues it let go of) and
`/api/project/assign` (`{ ref, project }`, where `project` is an id, a slug, or
null to take the issue out; answers the refreshed `/api/issue` payload). A task
created through `/api/action` may name a `project`. `/api/issues` rows and the
detail payload carry `issue.projectId`. `test/contract-projects.test.ts` pins the
gate, the refusals and the row shape; `test/store-projects.test.ts` pins the
store. CLI and MCP have no project verbs — `projectId` simply rides along on the
issue shape they already print.

## Auth

Pages served to loopback carry their own token, so the browser never sees a
token screen. The token — for curl, agents, and remote tabs — lives in
`~/.staple/ui-token` (0600) and survives restarts; delete the file to rotate it.

Every `/api/*` route is gated by the per-process token (`X-Staple-Token`,
`Authorization: Bearer`, or `?token=`), compared with `timingSafeEqual`; writes
are `POST`-only and every route pins the methods it accepts.

**The write rule** ("Origin-checked" throughout these docs). A `POST` is accepted
when its `Origin` is absent (curl, the CLI) or is the server's own loopback page
(`http://127.0.0.1:<port>`, `http://localhost:<port>`), **or** when it carries the
token in the `X-Staple-Token` header, compared in constant time. The page sends
that header on every request (`lib/api.ts`), so the app opened through a forwarder
that keeps the browser's own Origin (a phone on the tailnet; the forwarder
rewrites `Host` to loopback, which is what seeds the token into the page) can
write like the page on this computer. A cross-site page cannot set a custom
header without a CORS preflight, and the server grants none: it sets no
`Access-Control-*` header anywhere, and an `OPTIONS` is refused by the token or
method gate like any other method. So a forged form or `fetch` from another site
arrives without the header and is refused (`403`, `detail.reason:
"cross_origin"`). `?token=` and `Bearer` open reads only and never stand in for
the header on a write: a query string rides a plain cross-site form. Pinned in
`test/ui-auth.test.ts` and `lib/api-write-header.test.ts`.

**One exception.** `POST /api/budget/collection/refresh`, the Usage view's
Refresh, is gated by the token alone, in any of its transports, and skips the
Origin check. It takes no input, can only do what the collection schedule
already does, and asks a provider at most once a minute per account, which is
why no other write may join it. `test/budget-refresh-http.test.ts` pins that
every other write still refuses a foreign Origin.

**A forwarder must check the Host it was sent.** Because the forwarder rewrites
`Host` to loopback, the server cannot tell which name the browser used, and a
page on a domain that resolves to the forwarder's address (DNS rebinding) would
be handed the token like the real page — and, with the header rule, could write.
So the forwarder answers only requests whose `Host` is its own tailnet name or
address (`100.x.y.z:<port>`, `<machine>.<tailnet>.ts.net:<port>`) and refuses
every other one (`421 Misdirected Request`) before forwarding anything. That
check lives in the forwarder, not here: this server only ever sees loopback.
The app reads the token out of its own URL once, keeps it in `sessionStorage`,
and strips it from the address bar. Arriving without a valid token renders an
explanation, not a blank page.

## Stack

The page is a Vite + React + TypeScript app in `src/ui/app/`, shipped inside the
package as a prebuilt static bundle that `src/ui/server.ts` reads off disk.

React 19, Tailwind v4, [shadcn/ui](https://ui.shadcn.com) in the *new-york*
style, `radix-ui` primitives, `lucide-react` icons, React Flow (`@xyflow/react`)
and dagre for the graph, `@dnd-kit/core` for drag. All of it is a
**devDependency**: what ships is the built app, not the toolchain that made
it.

## Theme

The styles are four layers, imported in this order by `styles/app.css`:

- `theme-tokens.css` holds 531 CSS custom properties: the light and dark
  scales, the radius and type ladders, motion, the `.status-chip` color-mix
  recipe, and the plain-language card tones (`--plain-*`) and chart ramp
  (`--viz-*`).
- `geist-tokens.css` re-layers colour, type, surfaces and focus onto the Geist
  palette, including the true-black dark mode.
- `system-tokens.css` is the desktop visual system: a seven-step type scale
  (`text-caption` … `text-display`, each with its own line height, registered
  with `cn()` in `lib/utils.ts` so a size and a colour class merge correctly), the
  4px spacing rhythm, named surfaces, one focus ring, and the shell geometry
  (the rail's two widths, top bar and toolbar heights, the gutter, control
  heights) and `--badge-fresh`, the accent a count badge takes while something
  in it is new.
- `app.css` is staple's own layer on top: the status-to-hue mapping and the SVG
  chrome for the dependency graph, which has no Tailwind equivalent.

**Dark surfaces.** The canvas, rail, wells, fields, graph and media stages
share true black (`#000000`). Cards, list rows and the detail drawer use
`#0a0a0a`. Menus, dialogs and sheets use `#141414`, with brighter borders and
control fills to keep them distinct. A modal dims the page with 62% black,
a drawer with 50%. Full-screen detail leaves the scrim transparent.

Primary text stays `#ededed`. Tertiary text (`#8f8f8f`) clears 4.5:1 even on
a selected row, where 12% white overlays the card. The page sets its theme
and browser chrome before first paint and keeps both in sync with the
system or the stored choice.

The load-bearing family is `--status-task-*`: one hue per built-in status, so a
status badge is one variable and light/dark both fall out of the same color-mix.
Since the status set became configurable, the mapping that matters is
`[data-status-category]` — eight categories onto those same hues, declared after
the per-id rules so the category wins. Adding a status never needs a new token.

Working on the app itself is a contributor path — dev server, rebuild loop, and
the rest are in [CONTRIBUTING.md](https://github.com/vpetkovic/staple-tracker/blob/master/CONTRIBUTING.md).


## The unified workflow

The `unifiedWorkflow` Labs experiment ([configuration.md, "Labs"](configuration.md#labs);
person guide [docs/unified-workflow.md](../docs/unified-workflow.md)) reorganises the
page as three kinds of work: Tasks, Features and Milestones. It is a computer
experiment, off by default, read once per request on the server (`unifiedWorkflowOn()`
in `src/ui/server.ts`) and once per bootstrap in the page (`lib/unified-workflow.ts`:
`unifiedWorkflowOn(bootstrap.labs)`, `useUnifiedWorkflow()`). It is fail-closed: an
unknown or missing answer is off. **It changes names and lenses, not the order of
the navigation**, and with it off every view, address, drawer, route and palette
command is what it was without it; each surface below has a flag-off test that pins
that.

It stores nothing and renames nothing. The view ids (`tree`, `plan`, `milestones`,
`graph`), the plan-lens ids (`ideas`, `horizons`, `timeline`), localStorage keys, kinds
and CLI/MCP commands are unchanged; only labels, layout and routing change.

**Rail and registry.** `navGroups(true)` (`components/nav/nav-model.ts`) is the same
order: the `plan` view is labelled Features (`viewLabelFor` in `lib/unified-views.ts`),
and Graph and the project sub-rows have no rows. Features carries `subItems: "features"`, the features in
progress from `GET /api/plan?summary=started` (at most fifty, with a count of the rest),
read only while the experiment is on. The narrow rail, the phone More sheet and the
palette (`components/command-palette/commands.ts`, with old names as aliases: Plan,
Graph, Horizons, Initiative) follow the same model.

**Lenses in the page-name row.** `components/nav/LensControl.tsx` draws a page's
lenses beside its name, or in `[data-phone-header-slot]` on a phone: List | Graph on
Tasks, Ideas | Roadmap | Timeline on Features (`views/plan/FeaturesLensControl.tsx`),
Open | Shipped on Milestones (`views/milestones/milestones-lens.ts`). `1` to `9` pick
one. Tasks › Graph is the `graph` view written as `?view=tasks&lens=graph`
(`withShellState` in `lib/session-url.ts`); List and Graph share one filter scope
(`filterScopeView`), the checked rows and the open ticket.

**Addresses.** Old addresses keep landing (`test/ui-legacy-urls.test.ts`):

| Address | With the experiment on |
| --- | --- |
| `?view=graph[&graph=…][&issue=…]` | Rewritten in place to `?view=tasks&lens=graph`, the layout, ticket and filters kept; no extra history entry |
| `?view=plan[&plan-lens=horizons]` | Features (on Roadmap); the address keeps `view=plan` |
| `?view=milestones&focus=<horizon>` | Lands on the roadmap milestone in Milestones. **Show on Roadmap** opens its Features section |
| `?view=milestones&focus=<milestone>` | Lands on the milestone, switching Open/Shipped to the lens that shows it |
| `?view=tasks&project=<id>` | The Project filter, as before |
| `?issue=I-APP-3` | The epic a promoted idea became, on one workspace or All workspaces (the alias resolves in the store, so it holds with the experiment off too); an idea never promoted opens itself |

**Row cues.** `/api/issues` names a row's horizon and its milestones as two axes
(`horizonsOf(…, { decoupled: true })`, `milestonesOf`): `◇ <horizon>` and a bordered
signpost chip (`+N` for more). A row's place in its flow (`flow` on `/api/issues`) draws `FlowCue` last of the signals, one width at every stage and round of the flow, with no version. On a crowded row its stage's name goes first, then the horizon, milestone and labels narrow, and the title keeps 140px (`desktop-row.css`). A row without one has no element there and keeps its own widths.

**Milestones.** Open groups plain and [roadmap milestones](milestones.md#in-the-unified-workflow)
by date, with **No date** last. The name opens the record, and ⋯ → Open details opens its
drawer. A roadmap milestone adds **Features** beside **Work** and a **Show on Roadmap** link.
On Roadmap, **Open milestone** opens Overview and **Other work** opens Work.

**Record page.** A feature's or milestone's page is the open ticket shown as a page,
`?issue=<ref>&page=full&tab=<id>` (`lib/record-page.ts`, `detail/record/`). It renders
inside the content card, defaults to Overview, keeps its tabs sticky under the top
bar, and draws its track, band and tabs from `detail/record/record-model.ts`. The
tabs come from `PAGE_TABS` in `detail/tabs/registry.ts` and load lazily like the
drawer's. A milestone's Streams, Sources, Readiness and lanes appear only when the data
the API exposes calls for them (progressive disclosure, `detail/record/milestone/`).
Open full view, Cmd/Ctrl+Enter, Back to drawer, Escape and Back go through the overlay
entries of `lib/back-to-close.ts`. `D` toggles the 296px Details panel, open by default
from 1680px (`detail/record/details-pref.ts`). With the experiment off, `page=full` is
ignored and the drawer's own expanded mode is unchanged.

**Graph.** One component draws Tasks › Graph, ticket Connections and the Map tab.
`GET /api/graph?root=<ref>` scopes it to a feature or milestone
(`src/core/scoped-graph.ts`): its work, planned breakdown rows that are not tickets
yet, and the work one edge outside. The line style says what an edge holds, a tile on
the far node marks another workspace, and amber is kept for an edge behind its source.
Off, `root` is ignored.

**Routes.** Every field and parameter added for the workflow is read only while it is
on: `/api/plan` (`scope=all`, `summary=started`, direct work counts and plain epics
with `plan: null`), `/api/milestones` (roadmap metadata), `/api/issues` (the two axes),
`/api/graph` (`root`). `test/unified-workflow-flag.test.ts` pins their flag-off
answers byte for byte.

**Keys.** `lib/go-keys.ts` adds the `G` chords (`G I`, `G A`, `G Q`, `G T`, `G F`,
`G M`); the split **New task** button (`components/nav/CreateMenu.tsx`) adds `E` (new
epic) and `I` (capture an idea), and `C` still creates a task in one step.

**Graduation** follows the [flag lifecycle playbook](configuration.md#graduate-an-experiment):
the checks that read the flag go in the same release, and with them the flag-off
branches above (the Graph and Plan rail rows, Projects in the rail, the
drawer's expanded mode for features and milestones). The view ids and addresses stay,
so the redirects in the table keep working.

## Plan navigation and horizon cues

**Plan is always offered**: in every workspace, on *All workspaces*, and whether
planning is set up or not. With the unified workflow off, the server answers no
plan for *All workspaces*, so the page there does not ask: a card, *Plan belongs to one workspace*, lists the workspaces, each with its tile,
and choosing one switches the page to it and stays on Plan (`ChoosePlanWorkspace` in
`views/plan/PlanView.tsx`). Where planning is not set up the page says so. Rows,
filters and commands that need a plan still ask `planningEnabled`.

The Plan lenses use `detail/tabs/DetailTabStrip.tsx`, shared with `IssueDetailPanel`.
Desktop tabs use its line treatment; phone tabs use its 48px segment track. Radix owns
roving focus, arrow keys and tab/panel relationships. Scroll reveal and edge fades are shared.
Plan remembers its lens, drawer, scroll and the Horizons lens's folds per workspace, while filters use
the shell's existing URL and per-viewer preferences. Every storage access fails safe.

Unscheduled is the absence of a horizon. Optional-date named horizons remain available
in Plan, Tasks grouping, chip and filter. Outside the unified workflow, only dated horizons list in Milestones. Plain
milestones retain their existing listing behavior. The rules are in
[plan.md](plan.md#unscheduled-and-optional-dates), and the synchronized upgrade of an earlier
build's Later column in [plan.md](plan.md#upgrade-from-the-later-column). All of it shows once the
workspace is set up for planning, which every workspace is when it opens.

Milestones and horizon drawers link each planned idea directly to its Plan drawer, by stable id.
Promoted epics link back to that same original idea. Both layouts use the same links.
At phone widths below 480px, a quiet diamond in the row's secondary metadata replaces the
short-name badge. Tap reveals the full name and an Open link. The desktop chip stays.
