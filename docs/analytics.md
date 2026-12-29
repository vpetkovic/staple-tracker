---
title: Analytics
description: See what agent work delivered and what it cost, across every workspace on this computer, and work out the return on AI spend and directing time.
---

# Analytics

Use this page to answer three questions: *what did the agents deliver?*, *what would
that work have cost to hire, against what I paid for AI?* and *how far off do my
estimates run?* Analytics reads what the tracker already holds, so there is
nothing to set up before the first two lenses show figures.

Analytics is a view of **this computer**: it reads every workspace registered
here. A page opened for one workspace (`staple open --single`, `--db`, `STAPLE_DB` or
`openScope workspace`) sees only that one.

## 1. Open it

**Analytics** is at the foot of the rail, after *Integrations*. On a phone it is
in *More*, under *This computer*. `⌘K` then *Go to Analytics* works anywhere.

Beside the page name are five lenses and two filters:

| Control | Does |
| --- | --- |
| *Overview*, *Return*, *Estimates*, *Flows*, *Wrapped* | The five lenses. Each keeps its own scroll position. |
| The workspace filter | *All workspaces*, or one. Every figure, role and ticket list follows it. |
| The period | The last 7, 30 or 90 days, this year, all time, or a custom range. *Estimates* always reads all finished work, so it has no period. |
| The flow | On *Flows* only: all flows, or one, and all its versions or one. |

The address holds the lens, the workspace and the period, so a link opens the same
page.

## 2. Overview: what the agents delivered

Five figures lead. The first four show their change against the period before:


![The Analytics Overview: five figures across the top (agent capacity, features shipped, time to done, agent reliability, return on total cost), then tickets closed per day by workspace and the kinds of work](../site/static/img/screens/analytics-overview-light.webp)

| Figure | Means |
| --- | --- |
| **Agent capacity** | Hours agents spent working, and the number of full-time engineers that is over the period. |
| **Features shipped** | Epics that closed, with the tickets closed. |
| **Time to done** | The typical time from an agent claiming a ticket to it being done. |
| **Agent reliability** | The share of finished attempts that did the job. |
| **Return on total cost** | Hiring value divided by AI spend plus directing time. Open *Return* for the two scenarios. |

Under them, four topics. The topic tabs stay at the top while you scroll.

- **Delivery:** tickets closed over time by workspace, what kind of work it was,
  the features that moved and how much agent time each took, and the bursts the
  work arrived in.
- **Capacity:** agent time over time, where it went, how many agents ran at once,
  and planned effort against agent time.
- **Speed:** how long a ticket takes, the typical time by kind, and the hours of
  the week work lands in.
- **Reliability:** how attempts ended, and which model did the work.

A chart over time has a table behind the small table button in its corner; the
other widgets print their numbers beside their bars. Each says so in words when a
figure rests on part of the data (*Partial: 248 of 346 finished tickets have an
estimate*). The planned-effort widget under *Capacity* opens the *Estimates*
lens.

## 3. Return: hiring against AI

The Return lens compares two costs for the same work.

- **To hire the team:** the people the work would have needed, at an hourly rate
  each.
- **With AI:** what you paid for AI, plus the time of the person directing the
  agents.

**Return on total cost** divides hiring value by AI spend plus the cost of
directing the agents. At 1× the two costs are equal. **ROI percentage** is the
difference between hiring value and total cost, divided by total cost and
multiplied by 100. **Return on AI spend** divides hiring value by the AI bills
alone. Each ratio needs a positive denominator. Cost per ticket uses all
completed tickets, including those without estimates.

![The Return lens with the break-even scale and role breakdown](../site/static/img/screens/analytics-return-light.webp)

Return leads with **completed-ticket estimates**. It prices estimated hours at
each role’s rate and shows how many completed tickets contributed. A parent’s
estimate is excluded when a descendant carries an estimate. Staple estimates
are planning figures and give no guarantee of how long a human would take.

The separate **agent-time equivalent** prices recorded sessions at the same
role rates. It includes retries, failed attempts and unfinished work, so it can
exceed the value of delivered work. It leads when no completed tickets have
estimates.

**Role by role** shows hiring value and assigned bills. An idle role adds no
hiring value. Its paid seats still count in full in the hub’s AI spend.
A metered charge follows its request to the workspace that used it. A linked
subscription can split its fee by each workspace’s share of that account’s
priced usage. Otherwise, bills follow the assigned role’s agent hours, then
its completed tickets when it has no hours. Shared bills and directing time
use activity across the team. Unattributed requests and bills with no activity
stay unallocated. For the same dates, workspace AI costs plus the unallocated
balance equal hub AI expenditure.

**Subscription Performance** divides the estimated API price of covered
requests by subscription fees. For example, $60 of usage on a $100 plan is
0.6×, with a difference against API prices of −$40. Pay-as-you-go requests
are excluded. The comparison affects neither hiring value nor cash cost.
It needs priced usage and a positive fee.

Open **Where the money went** to see each bill by month. **Invoice** marks
a reconciled bill, **Reported** a provider charge, **Estimated** a calculated
price, **Manual** an entered amount and **Assumed** a preset. **This computer**
identifies local evidence. **Partial** flags gaps. The coverage details show
priced and captured requests, unclassified or unlinked usage, foreign amounts,
unmatched sessions and lifetime snapshots excluded from the period. Return,
Overview and Wrapped hide return multiples when expenditure is unknown.

Open a role for its page: the four figures with where each comes from, the
tickets it caught with why (the 200 with the most agent time when there are
more), and how staple recognizes it.


![A role's page for Design Engineer: agent time, estimates and the cost to hire, the tickets it caught with what caught each, and the editor for the kinds of agent work it holds](../site/static/img/screens/analytics-role-light.webp)

### How a role is recognized

staple has no record of what kind of agent did a ticket, so it reads the ticket.
Two things decide the role, and both are on the role's page:

- **Kinds of agent work.** staple sorts every finished ticket into engineering,
  design, documentation, research or orchestration, from its labels, its agent's
  name and the words in its title. Each kind belongs to one role, and you can
  move a kind to another role.
- **Also any ticket with.** Chips you add yourself: a ticket label, a word in the
  title, part of an agent's name, a ticket kind or a whole workspace. A ticket
  that has one of a role's chips is that role's work, whatever its kind.

Chips are tried first, and the role that holds engineering takes whatever nothing
else matched, so every ticket lands on exactly one role. The ticket list beside
the editor says what caught each ticket, and updates once a change is saved.

## 4. Cost setup

Every figure the return rests on is set in **Cost setup**, opened from the Return
lens. It is not part of Settings.

There are two profiles, and each keeps its own figures:

| Profile | For | Leads with |
| --- | --- | --- |
| **Just me** | One person directing agents and paying for their own AI. Your time is counted at what it would earn elsewhere. | *Your AI plans*: each plan, its price a month and how many of it you have. One person's plans serve every role, so they are counted once. |
| **A company** | A company that pays an employee to direct the agents and buys AI for the people in each role. | *The team*: for each role, what the person costs an hour and the seats of a plan or the API bill the company pays for that role. |

For each profile, set the hourly rates for directing and hiring. Directing
time defaults to hours per active day multiplied by the days agents ran across
the hub. Enter **Actual hours** for the month in which the selected period
ends to replace that month’s calculation. Enter the whole month’s hours,
including active review time and excluding time waiting for approval.
Zero is a valid override. Clear the field to resume the daily estimate.
Partial months use the fraction of calendar days selected.

A new expense starts in the last month of the selected period. **From** and
**To** are inclusive months. Leave **To** blank for an ongoing bill, or set
both to the same month for a one-off charge. Staple prorates monthly fees
by calendar day and multiplies subscriptions by their seat count.

The **Just me** profile suggests a $200 subscription. Accept the price,
customize it or remove it. An empty profile has unknown AI spend until you
confirm a free setup. Adding an expense clears that confirmation. Return
withholds a verdict while spend is unknown or assumed. Existing saved
profiles retain their amounts and dates.

### AI Accounts and monthly invoices

In **AI Accounts**, choose the billing month and classify each sign-in found
by [Usage](budget-and-estimates.md#7-see-what-agents-used).

- **Subscription** links usage to a plan. Set the fee, quantity and dates
  on the plan. Choose **Priced usage** or **Agent hours** for allocation.
- **Pay as you go** links usage to an API bill. Add a bill below if needed.
- **Free / included** confirms no additional expense for that usage.
- **Unclassified** leaves the expense unresolved.

Duplicate sign-ins appear together. Link accounts on one bill to the same
entry. Sign-in mappings stay on this computer. The setup stores stable bill
identifiers, so another computer can link its own sign-ins to the same bills.
If you stopped paying, set the last month on each old bill and confirm free
months without removing your history.

**Manual** uses the monthly amount you enter and works without capture.
Existing bills keep that behavior. **Automatic** uses eligible charges
captured on this computer. If pricing is incomplete, a positive monthly
fallback replaces the entire month’s capture. Without a fallback, missing
prices can leave spend unknown. Foreign charges stay separate. Enter an
invoice converted to your profile currency to reconcile them.

**Monthly invoice** compares captured charges with the invoice total and
shows the difference and the amount counted in Return across all workspaces.
The invoice replaces the month’s charges or fallback, even when the invoice
is zero. Clear it to resume the previous method. An invoice syncs with your
setup. For part of a month, Staple uses the share of captured daily spend
when all captured requests on the bill have comparable daily prices and
their total is positive. Otherwise it uses the share of calendar days.
The breakdown shows which method applied.

Changes are saved as you make them. The setup is kept in one workspace, named at
the foot of the dialog, and covers every workspace on this computer. If that
workspace is connected to [cloud sync](cloud-sync.md) the setup follows you to
your other devices; if it is not, the dialog says *Saved on this computer only*.
**Move** puts it in another workspace of your choice, for instance one that
syncs. *Reset both profiles* asks first, then puts the two profiles' figures back
to the defaults (marked *assumed* again) and keeps your roles and chips.

### How token-only requests are priced

Return and Wrapped use a versioned local catalog of USD API rates when a
request has token counts but no price. A reported charge, an API-equivalent
price or a session total that covers the request always takes precedence,
even when the amount is zero. Staple calculates estimates when you open
the report and leaves the captured records unchanged.

The catalog uses the model and the request’s UTC date. Each rate applies
from its start date up to, but excluding, its end date. The catalog supports
service tiers and uses the default tier when none was recorded. It prices
fresh input, cache reads, cache writes and output separately. Codex output
already includes reasoning tokens. Staple counts them once and uses the
recorded total to distinguish separate Gemini thoughts from those already
included in output.

The **Estimated** pill marks catalog prices (`model_priced`). For a
subscription such as Codex Pro, the estimate contributes to API-equivalent
usage and leverage. Only the fee counts toward expenditure. For an
**Automatic** pay-as-you-go bill, an estimate can count toward spend until
a monthly invoice replaces it. **Where the money went** separates estimated
amounts from reported charges, even after reconciliation.

Unknown models, dates outside the catalog’s effective ranges and incomplete
token breakdowns leave the price unknown. **Usage coverage** counts these
requests as unpriced (`unpricedRequests`) so you can see the gap.

## 5. Estimates: how far off they run

The Estimates lens says how long work really takes against its estimate.


![The Estimates lens for one workspace: a 10-hour estimate usually takes agents about 5.9 h, a box to try an estimate, and each kind of work on one scale](../site/static/img/screens/analytics-estimates-light.webp)

- One sentence gives the answer (*A 10-hour estimate usually takes agents about
  1.3 h*).
- **Try an estimate:** type a number of hours, pick a kind of work, and read what
  it usually takes and where 8 in 10 past tickets landed.
- **By kind of work:** every kind and priority as one row on one scale, where
  100% is the estimate. The bar is where 8 in 10 past tickets landed and the mark
  is the typical one. A row says how sure the figure is, and opens to the detail.

With *All workspaces* chosen, there is one row per workspace; choose one to see it
by kind of work. Each row is worked out for that workspace on its own, because
estimating habits differ between projects; the sentence above the rows is their
average, weighted by how many tickets each rests on. The same report is
`staple calibrate`; see [Budget and estimates](budget-and-estimates.md).

## 6. Flows: how tickets move through your process

The Flows lens reads the stage history of tickets that follow a flow you made: how
long each stage takes, how many rounds, and what waits on whom. Tickets on
Staple's default flow keep no stage history, so they are not counted.

| Figure | Means |
| --- | --- |
| **Finished** | Tickets that reached the end of the flow in the period, those a person closed by hand included. |
| **Claim to done** | The median time from a ticket's first claim to its finish. |
| **Rounds** | How many rounds a finished ticket took on average. A round begins when work is sent back. |
| **Gate refusals** | Outcomes Staple refused because a gate was not met, of all the outcomes recorded. |
| **Round cap** | Tickets that ran out of rounds and went to a person. |

- **Time in each stage:** the median stay at each stage. The solid part of a bar is
  the time an agent was at work; the rest is waiting. A person's stage shows only
  the wait.
- **Waiting now:** the tickets that have sat at their stage longest, as of now.
- **Rounds** and **Gate refusals:** how the finished tickets spread over rounds, and
  which gate refuses most.
- **Round cap and version moves:** which tickets reached the cap, and which a person
  moved to another version of the flow.
- **Finished per day:** the finished tickets over time.

Every figure, bar and column opens the tickets behind it in *Tasks*. A line above the
list says which tickets they are, for which flow and days, and as of when. Your own
filters stay as they were: *My list*, or going to another page and back, returns to
them.

With *All workspaces* chosen, each flow is named with its workspace. When two
computers whose clocks disagree worked the same ticket, a stay is never counted as
less than zero, and the widget says how many were affected.

## What the figures do not know

- **Agent time is not human time.** It is the length of the agents' sessions, each
  counted for at most 12 hours so a session left open does not inflate it.
- **Estimates cover part of the work.** Only tickets with an estimate count, and
  each row says how many that is.
- **Roles are a reading, not a record.** They come from the rule you can see and
  change.
- **Your time is your figure.** Directing hours come from your monthly
  entries or the daily estimate for months without one.
- **Capture is local.** Reconcile monthly bills to include spending on other computers.
- **The model is often not logged.** Work is grouped by the model each session
  reported. A session that reported only its tool is shown under the tool
  (*Claude, model not logged*), and one that reported neither as *No model
  logged*. Nothing is guessed from the agent's name.

## Next

- [Budget and estimates](budget-and-estimates.md): estimating tickets, and the Usage view.
- [Web UI tour](web-ui.md): every other view.
- [Several repositories](hub.md): one page over every workspace.
- [Agent flows](flows.md#8-see-where-everything-is): the stages and rounds the *Flows* lens reads.
