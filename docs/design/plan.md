## Projects, tasks and pace in lasso (v5)

Design only. Sample data is made up. Today is Wed Dec 16. Marks: ● on track, ▲ at risk, ◆ off
track, ○ quiet, ✓ delivered (colour does this work in the real UI). Each screen says which build
phase it belongs to: **P1** to **P4** (section 8).

**The short version.** lasso holds the business: your companies and products, their projects, and
the work your bots carry across them. Your own to-do list is Duet's, and lasso does not try to be
it. Every task here is carried by a bot: the one that covers its area. A task has a plain status
(todo, in progress, done, cancelled), and "blocked" is a mark on top of it. It is blocked on you
only while an ask is open on it, and that is the Inbox. So Now is three short lists: what is asked
of you, the work only you can do, and what is slipping. Plan is everything else, one ladder (Plan
› Area › Project › Milestone › Task) at whatever depth you stop.

**Changed from v4:** personal tasks are out. There is no Personal area, no Reminders import and no
errands in the samples. Projects move into phase 1, because projects are now the point. The voice
tools are written for Duet: it asks lasso what work needs from you and files work tasks here, and
keeps the rest itself. "Me" now means only a work task that takes you in person. No bot reminds
you of those: Duet reads them.

**Settled since:** a client is a label on a project, inside EXA. It is not an area. The Clients
lens (4f) is the cut by client. And an ask always goes to you, for now: "needs you" and "blocked
on you" mean you and nobody else. The three defaults at the end are taken, and the whole design is
to be built on this branch without a stop between phases.

**Kept from v4:** bots own the work, status and blocked are separate, the board, dependencies,
pruning, limits in each bot's instructions. Earlier rounds are in `designs-v2.md` to
`designs-v4.md`.

---

**Where lasso stops and Duet starts**

```
 LASSO                                          DUET
 work that belongs to a business or a project   your own list: errands, home, health, anything
 carried by a bot, done by bots and agents      done by you
 asks: the Inbox                                reminders, your day
 "me": a work task only you can do        →     reads these with needs_me(), beside your own
 a work task you say out loud             ←     files it here with add_task()
```

One rule decides where a thing goes: if a bot will carry it, it is lasso's. If you will, it is
Duet's. The few work tasks that need you in person live in lasso, so the project can see them, and
Duet shows them in your day.

---

### 1 · The ladder · P1 areas, projects and tasks, P2 milestones

```
 PLAN            the business: every company and product you run, one line each         ⌘P
  └ AREA         a company, a product, a community. Ongoing. One bot covers it: its lead.
     └ PROJECT   a deliverable: a target date, maybe a client. It finishes.
        └ MILESTONE   a dated checkpoint inside a project. A section of its page, not a page.
           └ TASK     the unit. A bot carries it. It opens as a sheet.

 short cuts      a task may sit straight in an area (admin, one-offs)
                 a project needs no milestones, and uses its area's lead unless it names one
                 a client is a label on a project, not a level: Plan can be grouped by it
```

Three pages (Plan, an area, a project) and one sheet (a task). Moving along it takes one hand:

```
 →       peek: open the row in place, one level down      Enter   open its page
 ←       fold it, or step up a level                      Esc     step up a level
 j / k   next or previous row                             ⌘K      jump to anything by name
 v       an area or a project as a list, or as a board    b       only what is blocked
 crumbs  Plan › EXA › Acme · Client portal                each crumb is a link
```

The row is the same at every rung: mark, name, why, how much, which bot.

---

### 2 · A task: its status, its bot, and what blocks it · P1, outside and "after" P2

```
 TASK     title · where (area › project › milestone) · due · ★ · repeat · after · notes

 STATUS   todo  →  in progress  →  done            or cancelled
          A todo may never be worked. Old ones are pruned, and never silently (4h).

 OWNER    always a bot: the one you name (@jessica), else the project's lead, else the area's.
          It does the task, or starts an agent on it. No bot covers it: it is "to route".

 BLOCKED  not a status. A mark on top of one, with its reason:
   on you           an ask is open on it, and the ask is in the Inbox. The only "on you".
   outside          on a client, a vendor, a person: since when, and a nudge day
   by a task        it comes after a task that is not done yet

 ME       a mark for the work task that takes you in person: a call, a signature, a
          recording. Its bot still owns it and gets it ready. Duet can read these.
```

Three separate things, so each can be seen by itself: status makes the board, owner makes a bot's
list, blocked makes the Blocked lens.

- **Status is plain on purpose.** Four values, set by whoever works the task: a bot moves it to in
  progress when it or its agent starts, and to done when it finishes.
- **Bots own responsibilities, so routing is automatic.** A bot covers areas (and can be named on
  one project). A task filed in OCAI is clem's without anyone saying so. `@jessica` overrides it.
  Only what no bot covers shows up as "to route", a short list to clear.
- **Blocked on you is an open ask, and nothing else.** When a bot cannot go on without you, it
  asks; the task reads "eba ● asks you" and the card is in the Inbox. Answer it and the task moves
  again. There is nothing to keep in step.
- **Blocked outside** has a nudge day. On that day its bot does what its instructions say for a
  message like that. Today every bot's say the same: draft it and wait for your "send". So a nudge
  reaches you as a card with the draft on it, not as a chore.
- **Blocked by a task** is light: a task can come "after" others. It shows as `after Sample data`
  on the row and as "Blocked by / Blocks" on the sheet. It is not started and nobody is asked
  about it. When the last task before it is done, its bot is told.
- **"Me" is not an owner, and not a personal list.** It marks the few work tasks a bot cannot
  finish: a call, a signature, a recording. The area's bot still carries it and has the notes
  ready. These are the only tasks lasso hands to Duet, so they sit in your day beside your own.
- **Todos are allowed to die.** One that nobody has touched in 30 days is stale. Stale todos are
  put in front of you in a batch (4h); cancelling keeps them findable. Nothing is deleted
  silently.
- **Repeats** ("every Fri", "every 3 months") make the next copy when one is finished.
- A row's last column is empty for a plain todo. Only what differs is said.

---

### 3 · The shell · P1 the row, P2 the heads

```
  TODAY                                 AFTER
┌────────────────────────────────┐    ┌────────────────────────────────┐
│ LASSO                          │    │ LASSO                          │
│                                │    │ Now      Plan 2      Library   │  ← one row of places
│ ▾ PINNED 2                     │    │ ▾ PINNED 2                     │
│   ● jessica                    │    │   ● jessica                    │
│   ● plan design         lasso  │    │   ● plan design         lasso  │
│ ▾ AGENTS 5            grouped  │    │ ▾ AGENTS 5            grouped  │
│   ▾ lasso · titan         New  │    │   ▾ lasso · titan         New  │
│     ● fix inbox swipe      3m  │    │     ● fix inbox swipe      3m  │
│   ▾ marketing-site · titan     │    │   ▾ ◆ EXA · titan         New  │  ← heads are areas:
│     ● pricing page        40m  │    │     ● pricing page        40m  │      two repos, one head
│   ▾ portal · titan             │    │     ● csv export          22m  │
│     ● csv export          22m  │    │   ▾ ▲ Ticket 500 · titan  New  │  ← a mark only off track
│   ▾ app · titan                │    │     ● checkout flow fix   18m  │
│     ● checkout flow fix   18m  │    │   ▾ OCAI · titan               │
│   ▾ scratch · titan            │    │     ● kaiser deck outline  1h  │
│     ● kaiser deck outline  1h  │    │                                │
│ ▾ BOTS 2                       │    │ ▾ BOTS 2                       │
│   ● eba                        │    │   ● eba                        │
│   ● stub                       │    │   ● stub                       │
│     Asks: Send the launch…     │    │     Asks: Send the launch…     │
│ ▸ DONE 14                      │    │ ▸ DONE 14                      │
├────────────────────────────────┤    ├────────────────────────────────┤
│ [«] [Library]      [gear] [+]  │    │ [«]                [gear] [+]  │  ← the foot gets lighter
└────────────────────────────────┘    └────────────────────────────────┘
```

```
┌─ main footer · unchanged, on every page ─────────────────────────────────────────────────┐
│ [Inbox 4 ⌘J]              CLAUDE CODE  5H ▓▓░░ 42%  WK ▓▓▓░ 61%              [Search ⌘K] │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

Unchanged from v3: the place is Plan, the heads in Agents are areas, and Plan's number counts what
is at risk or off track. Phone: Plan takes Settings' tab (the phone frame is in `designs-v2.md`).

---

### 4a · Now · P1 the first two lists, P2 Slipping

```
┌─ Now ──────────────────────────────────────────────────────────────────────────────────────────┐
│ Next: OCAI board sync · in 40m · Zoom                                                          │
│                                                                                                │
│  NEEDS YOU 4                                                              the Inbox, as today  │
│  ┌─ stub · Ticket 500 › Launch ──────────────┐  ┌─ eba · EXA › Acme · Client portal ────────┐  │
│  │ Send the launch email to all 4,210?       │  │ The report layouts are ready. Sign off?   │  │
│  │ [1 Send]  [2 Test list first]  [3 Hold]   │  │ [1 Approve]  [2 Changes…]  [3 Open them]  │  │
│  └───────────────────────────────────────────┘  └───────────────────────────────────────────┘  │
│  ┌─ eba · EXA › Data migration ──────────────┐  ┌─ fix inbox swipe · lasso ─────────────────┐  │
│  │ Northwind has had it 9 days. Nudge them?  │  │ Allow   bun test packages/ui              │  │
│  │ [1 Send draft]  [2 Wait]  [3 I'll call]   │  │ [y Allow]  [d Deny]                       │  │
│  └───────────────────────────────────────────┘  └───────────────────────────────────────────┘  │
│                                                                                                │
│  ONLY YOU 3                                  work that takes you in person · Duet reads these  │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  [ ] ★ Call Kaiser about the sponsor agreement   OCAI        today   clem has your notes       │
│  [ ]   Sign the Acme SOW                         EXA         today   eba put it in your mail   │
│  [ ] ★ Record the launch video                   Ticket 500  Fri     stub wrote the script     │
│                                                                                                │
│  SLIPPING 3                              what your bots carry that is off its date     Plan →  │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  ◆ Invoice Acme for November    12d overdue · after Reconcile November hours      eba          │
│  ▲ Acme · Client portal         on pace for Jan 13, 5d after its target           eba          │
│  ▲ Seed list QA                 2d overdue · in progress                          stub         │
│    the rest is in hand: 54 open · 16 in progress · 12 blocked · 4 to route                     │
│                                                                                                │
│  WORKING 4  ·  FINISHED SINCE YOU LOOKED 2  ·  QUIET 4  ·  DONE 14          (as today)         │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Now holds what only you can settle, and nothing your bots are simply getting on with:

- **Needs you** is the Inbox, unchanged. With tasks, an ask says which task it hangs on, and
  answering it unblocks that task. A due nudge arrives here too (the third card).
- **Only you** is the "me" tasks for today, any of them that is overdue, and starred ones this
  week. The last column is what the bot has ready for you. Nothing personal is here: that list is
  Duet's, and Duet reads these three from lasso.
- **Slipping** is the reason behind every mark that is not ●, worst first, five rows at most, each
  with the bot that carries it. On a good day it is one line: "nothing is slipping".
- There is no list of everything. That is Plan.

---

### 4b · Plan: everything · P1 the rows, P3 the trend

```
┌─ Plan ──────────────────────────────────────────────────────────────────────────────────── ⌘P ─┐
│  [Areas | Clients | Upcoming | Blocked]                            [Review the week]  [+ New]  │
│  Last 7 days    23 closed ▃▄▃▅▄▆▅▆   2 overdue ▁▁▂▁▁▂▂▂   12 blocked: 3 on you, 5 outside      │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  ◆ EXA          1 of 4 projects off track               4 projects · 31 open ▃▄▅▄▆▅▆▆  eba     │
│      ◆ Q4 close                     Invoice Acme is 12d overdue, behind a task   Dec 31        │
│      ▲ Acme · Client portal         on pace for Jan 13, 5d after its target      Jan 8         │
│      ▲ Northwind · Data migration   stalled: waiting on Northwind 9d             Dec 19        │
│      1 more, on track                                                                          │
│                                                                                                │
│  ▲ Ticket 500   Launch is at risk                       1 project · 8 open   ▂▃▃▅▃▅▆▅  stub    │
│      ▲ Launch                       Seed list QA is 2d overdue · 9 days left     Dec 25        │
│                                                                                                │
│  ○ norm.game    Nothing has moved in 19 days            3 open, to route     ▂▁▁▁▁▁▁▁          │
│  ● OCAI         next: call Kaiser, today (you)          1 project · 6 open   ▂▃▂▃▃▂▃▃  clem    │
│  ● lasso        v11 is on pace for Dec 30               1 project · 4 open   ▅▆▅▇▆▅▆▇  jessica │
│  ● 52 Labs      next: Q4 report, Dec 29                 1 open               ▁▁▂▁▁▁▂▁  jessica │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│    To route 4   3 in norm.game, which no bot covers · 1 with no area             [Route them]  │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- One line per area, worst first, with the bot that covers it at the right. The small chart is
  tasks closed per week, eight weeks.
- **Detail only where there is trouble:** an area that is not on track shows the projects that put
  it there. `→` on any row shows the rest.
- norm.game is quiet for a reason the row can now give: no bot covers it.
- The lenses cut the same tasks four ways: by area, by client (4f), by date, by what blocks them
  (4g).

---

### 4c · An area · P1, the marks P2

```
┌────────────────────────────────────────────────────────────────────────────────────────────────┐
│ Plan › EXA      ◆ 1 of 4 projects off track · lead eba         [List | Board]  [+ New]  [···]  │
├──────────────────────────────────────────────────────────────┬─────────────────────────────────┤
│ PROJECTS 4                                   [Open | Done 3] │ LEAD                            │
│                                                              │ eba   ● working                 │
│ ◆ Q4 close                          Dec 31    2 of 6         │ carries 31 · 10 in progress     │
│   Invoice Acme is 12d overdue, behind a task                 │ 2 asks open     [Open chat]     │
│ ▲ Acme · Client portal              Jan 8     24 of 38       │                                 │
│   3.5/wk · on pace for Jan 13, 5d late        ▅▅▆▆▆█▆█       │ AGENTS 2                   New  │
│ ▲ Northwind · Data migration        Dec 19    7 of 12        │ ● pricing page             40m  │
│   stalled: waiting on Northwind 9d                           │ ● csv export               22m  │
│ ● Acme · December retainer          Dec 31    5 of 8         │                                 │
│   too early to project · nothing late                        │ LIBRARY 9                  All  │
│                                                              │ Rate card             doc · 3d  │
│ TASKS 5    in EXA, in no project                             │ Acme SOW v2           doc · 1w  │
│ [ ]   Renew E&O insurance         Jan 5    → carrier · 12d   │ 7 more                          │
│ [ ]   Sign the Acme SOW           today    you               │                                 │
│ [ ]   Update the rate card                 after Renew E&O   │ REPOS 3                    Add  │
│ 2 more, todo                                                 │ exa/marketing-site         New  │
│                                                              │ exa/legal                  New  │
│ + Add a task…                                                │ acme/portal                New  │
└──────────────────────────────────────────────────────────────┴─────────────────────────────────┘
```

- Projects are two lines each: what it is, then why it has its mark. Loose tasks sit below.
- The lead panel is the bot's load: what it carries, what is in progress, how many asks it has
  open with you.

---

### 4d · A project, as a list · P1, milestones and blocked P2, PACE and UPDATE P3

```
┌────────────────────────────────────────────────────────────────────────────────────────────────┐
│ Plan › EXA › Acme · Client portal                             [List | Board]  [+ Task]  [···]  │
│ ▲ at risk · on pace to end 5d late · client Acme · target Jan 8 · lead eba                     │
│                                                                                                │
│ PACE    24 of 38 · 3.5/wk · on pace for Jan 13 · scope +2/wk   ▅▅▆▆▆█▆█                [Open]  │
│ UPDATE  Fri · eba: "Billing shipped. Reports is bigger than scoped: 4 tasks added."   [All 6]  │
├──────────────────────────────────────────────────────────────┬─────────────────────────────────┤
│ ▸ Auth and accounts      Nov 20   9 of 9     done            │ LEAD                            │
│ ▸ Billing                Dec 11   11 of 11   done            │ eba   ● working                 │
│                                                              │ on: Usage report query          │
│ ▾ Reports                Dec 23   4 of 12    8 left, 7 days  │ today: closed 2, started 1      │
│ [ ] ★ Usage report query          Thu      eba ● working     │ agent, asked you 1 [Open chat]  │
│ [ ]   CSV export                  Fri      csv export ● 22m  │                                 │
│ [ ] ★ Report layouts              Fri      eba ● asks you    │ WHERE IT STANDS        14 open  │
│ [ ]   Sample data for the charts           → Acme · 3d       │ in progress                 4   │
│ [ ]   Chart components            Mon      after Sample data │ todo                       10   │
│   3 more, todo                                               │                                 │
│                                                              │ blocked                     4   │
│ ▾ Launch                 Jan 8    0 of 6                     │   on you                    1   │
│ [ ]   UAT with Acme's team        Jan 5    after Reports     │   on Acme              1 · 3d   │
│   5 more, todo                                               │   by a task                 2   │
│                                                              │                                 │
│ + Add a task…        + Add a milestone…                      │ AGENTS 1 · LIBRARY 4 · REPOS 1  │
└──────────────────────────────────────────────────────────────┴─────────────────────────────────┘
```

- **The last column says how the task stands:** a bot or an agent on it with its live mark, or why
  it is blocked: an ask, an outside wait (`→ Acme · 3d`), the task it comes after.
- **Where it stands** adds the open tasks up by status, then says how many of them are blocked and
  on what. It answers "why is this not moving" before you ask.
- **PACE and UPDATE are one line each.** `[Open]` on the PACE line:

```
┌─ Pace · Acme · Client portal ──────────────────────────────────────────────────────────────────┐
│                                                                                                │
│  40 ┤                   ── ── ── ── ── ··             ── scope       38   (22 on Oct 26)       │
│  35 ┤             ── ──          ·· ··                ·· at this pace                          │
│  30 ┤       ── ──             ··                      ██ done        24                        │
│  25 ┤ ── ──                ▆▆                                                                  │
│  20 ┤                ▃▃ ██ ██                         pace       3.5 / wk     last 4: 3 4 3 4  │
│  15 ┤             ▅▅ ██ ██ ██                         scope      +2 / wk      last 4: 2 2 2 2  │
│  10 ┤       ▃▃ ██ ██ ██ ██ ██                         on pace for   Jan 13    5d after target  │
│   5 ┤ ▃▃ ▆▆ ██ ██ ██ ██ ██ ██                         if scope keeps growing  Feb 19           │
│     └─────────────────────────────────────            held up by    Sample data (Acme, 3d)     │
│       26  2  9 16 23 30  7 14 21 28  4 11                                                      │
│           Nov           Dec         Jan               closed/wk  ▅▅▆▆▆█▆█   steady             │
│                            ↑ today    ↑ target Jan 8  overdue    ▁▁▁▂▁▁▁▁   none now           │
├────────────────────────────────────────────────────────────────────────────────────────────────┤
│ UPDATES                                                                                        │
│ Fri Dec 11 · ▲ at risk · written and posted by eba                                             │
│   Moved        Billing shipped (11 of 11). Auth is in UAT with Acme.                           │
│   Next         Reports: usage query Thu, CSV export Fri.                                       │
│   In the way   Reports grew by 4. Acme owes sample data. The layouts need your sign-off.       │
│ Fri Dec 4  · ● on track · eba                                                 4 earlier        │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

### 4e · The same project, as a board · P2

`v` on an area or a project. It is a layout, not a page: same header, same tasks, same keys.

```
┌─ Plan › EXA › Acme · Client portal ───────────────────────────────────────── [List | Board] v ─┐
│  ▲ at risk · on pace to end 5d late · 14 open         [Blocked only] b     [All milestones ▾]  │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│ TODO 10                       │ IN PROGRESS 4                 │ DONE 24         │ CANCELLED 2  │
│                               │                               │                 │              │
│ Chart components              │ ★ Usage report query          │ ▸ show          │ ▸ show       │
│   Mon · blocked: Sample data  │   Thu · eba ● working         │                 │              │
│                               │                               │                 │              │
│ UAT with Acme's team          │ CSV export                    │ last done       │              │
│   Jan 5 · blocked: Reports    │   Fri · csv export ● 22m      │ Invoice PDFs    │              │
│                               │                               │   Fri · eba     │              │
│ Report filters                │ ★ Report layouts              │ Stripe webhooks │              │
│   Tue                         │   Fri · blocked: asks you     │   Thu · eba     │              │
│                               │                               │                 │              │
│ Scheduled email reports       │ Sample data for the charts    │                 │              │
│   Dec 22                      │   blocked: → Acme · 3d        │                 │              │
│                               │                               │                 │              │
│ 6 more                        │                               │                 │              │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Columns are the four statuses.** Done and Cancelled are a count that opens in place, with the
  last few closed showing.
- **Blocked is a line on the card, never a column,** so a card keeps its status while it waits:
  "Report layouts" is in progress and blocked on you. `b` keeps only the blocked cards, in both
  layouts.
- Dragging a card, or `[` and `]`, changes its status. Mostly the bots do that.
- The list groups by milestone and the board by status. That is the whole difference.

---

### 4f · Plan by client · P3

For the agency: the same projects, grouped by who they are for.

```
┌─ Plan · Clients ───────────────────────────────────────────────────────────────────────────────┐
│  [Areas | Clients | Upcoming | Blocked]                            [Review the week]  [+ New]  │
│  This week    1 delivered · 2 at risk · 1 stalled on its client · 1 blocked on you             │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│                                                                           blocked              │
│                        target   on pace for       todo   in progress  on you   on them   upd.  │
│  Acme                                                                                          │
│   ▲ Client portal      Jan 8    Jan 13 · 5d late  10     4            1        1 · 3d    Fri   │
│   ● December retainer  Dec 31   too early         2      1                               Fri   │
│  Northwind                                                                                     │
│   ▲ Data migration     Dec 19   stalled 9d        2      3                     3 · 9d    Dec 4 │
│  Halcyon                                                                                       │
│   ✓ Brand site         Dec 18   delivered Tue                                            Tue   │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  Work with no client (Q4 close, OCAI, Ticket 500, lasso) is under Areas.                       │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- "On pace for" against the target is a client project in two columns.
- The next four say where its open work is: todo, in progress, and of those how many are blocked
  on you (asks) or on the client (count, and the oldest wait).
- Northwind reads at a glance: three things started, and all three have been with the client for
  nine days.

---

### 4g · Plan by what blocks it · P2

```
┌─ Plan · Blocked: what cannot move, and why ────────────────────────────────────────────────────┐
│  [Areas | Clients | Upcoming | Blocked]                                          oldest first  │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│ ON YOU 3                      │ OUTSIDE 5                     │ BY ANOTHER TASK 4              │
│ who asks, where, how long     │ each with its nudge day       │ and how that task stands       │
│                               │                               │                                │
│ Report layouts                │ Northwind · prod credentials  │ Invoice Acme for November      │
│   eba · Acme portal · 1d      │   EXA · 9d · nudge: asked you │   after Reconcile hours ● eba  │
│ Send the launch email         │ Carrier · E&O quote           │ Chart components               │
│   stub · Ticket 500 · 2h      │   EXA · 12d · nudge Fri       │   after Sample data → Acme 3d  │
│ Fix inbox swipe               │ Kaiser · signed agreement     │ UAT with Acme's team           │
│   its agent · lasso · 3m      │   OCAI · 4d · nudge Thu       │   after Reports, 8 left        │
│                               │ Acme · sample data            │ Update the rate card           │
│                               │   EXA · 3d · nudge Fri        │   after Renew E&O → carrier    │
│                               │ Stripe · payout hold          │                                │
│                               │   Ticket 500 · 2d · nudge Mon │                                │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  TO ROUTE 4     3 in norm.game, which no bot covers · 1 with no area             [Route them]  │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **On you** is the Inbox seen from the tasks' side: which work each ask is holding up.
- **Outside** is the follow-up list. Its bot nudges on the day, through you: the fourth ask in the
  Inbox is Northwind's nudge, and its task stays in this column.
- **By another task** shows each blocked task with how its blocker stands, so a chain reads to its
  end: the invoice waits on the hours, and eba is on the hours.
- **To route** is cleared here or in the review: pick a bot, or give the area one.

---

### 4h · The weekly review, and pruning · P3

It earns its place for one reason: worked-out health is only as good as the dates under it, and
this is the ten minutes a week that keeps them true. jessica puts "Your week is ready to review"
in the Inbox on Friday; the button is always on Plan.

```
┌─ Review · week of Dec 14 ──────────────────────────────────────────────────────────────────────┐
│  Fri Dec 18 · last reviewed Fri Dec 11                                        [Mark reviewed]  │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  1  DELIVERED       23 tasks closed  ▃▄▃▅▄▆▅▆    EXA 9 · Ticket 500 6 · lasso 4 · others 4     │
│     ✓ Halcyon · Brand site, delivered Tue, 3 days early                                        │
│     ✓ Ticket 500 · Launch › Email ready, milestone closed Thu                                  │
│                                                                                                │
│  2  SLIPPED 2       a new day, another bot, or cancel     [1 +1d] [2 +1w] [3 move] [4 cancel]  │
│     Invoice Acme for November      EXA › Q4 close         14d overdue · eba                    │
│     Seed list QA                   Ticket 500 › Launch    4d overdue · stub                    │
│                                                                                                │
│  3  STALLED 2       blocked outside for over a week          [1 nudge] [2 call it] [3 cancel]  │
│     Northwind · prod credentials   EXA › Data migration   11d                                  │
│     Carrier · E&O quote            EXA                    14d                                  │
│                                                                                                │
│  4  TO ROUTE 4      no bot covers these      [1 eba] [2 stub] [3 clem] [4 jessica] [5 cancel]  │
│     Renew the norm.game domain     norm.game              Dec 30          3 more               │
│                                                                                                │
│  5  PRUNE 8         todos nobody has touched in 30 days       [1 cancel] [2 keep] [3 date it]  │
│     Redo the case-study template   EXA                    64d                [a cancel all 8]  │
│     Try the new Stripe tax forms   Ticket 500             41d             6 more               │
│                                                                                                │
│  6  UPDATES 2       posted by your leads this morning                   [Enter read] [e edit]  │
│     Acme · Client portal · eba    ▲ On pace for Jan 13. Reports grew by 4…                     │
│     Ticket 500 · Launch · stub     ▲ Email v3 is ready. Seed list QA is the last gate…         │
│                                                                                                │
│  7  NEXT WEEK       Sat  Northwind's target date passes: move it?                              │
│                     Wed  Reports milestone, 8 left        Fri  Ticket 500 launch               │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- One page, seven short lists. `j`/`k` move, the digits act on the row, as on Now's cards.
- **Prune** lists todos nobody has touched in 30 days, oldest first. Cancel them one at a time or
  all at once, keep one (it is not asked about for another 30 days), or give it a date. A todo
  with a date ahead of it, or one that another task waits on, is never stale.
- Between reviews a bot can do the same for what it covers, as one ask (P4):

```
┌─ eba · EXA ──────────────────────────────────────────────────────────────┐
│ 5 todos in EXA have not been touched in 30 days.                         │
│ The oldest is "Redo the case-study template", 64 days.                   │
│                                                                          │
│ [1 Cancel all 5]   [2 Let me pick]   [3 Keep them 30 more days]          │
└──────────────────────────────────────────────────────────────────────────┘
```

- Cancelled tasks leave the scope and stay findable. Pruning shows on the burnup as a step down.
- The review is drawn as it would look this Friday, so its day counts run two ahead of the other
  screens.

---

### 4i · Capturing a task · P1

```
┌─ New task ──────────────────────────────────────────────────────────────────────────── ⌘E ─┐
│                                                                                            │
│  Reconcile November hours #exa q4 fri !▏                                                   │
│                                                                                            │
├────────────────────────────────────────────────────────────────────────────────────────────┤
│  EXA › Q4 close      Fri Dec 18      ★      eba, its lead                                  │
│  #where              a day           !      @bot to choose another · @me if only you can   │
├────────────────────────────────────────────────────────────────────────────────────────────┤
│  ↵ add, and stay for the next       ⌘↵ add and start an agent       Esc close              │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

```
┌────────────────────────────────────────────────────────────────────────────────────────────┐
│  Invoice Acme for November #exa q4 dec 4 after reconcile▏                                  │
├────────────────────────────────────────────────────────────────────────────────────────────┤
│  EXA › Q4 close      Fri Dec 4       ☆      eba      after Reconcile November hours        │
├────────────────────────────────────────────────────────────────────────────────────────────┤
│  Sign the Acme SOW #exa today @me▏                                                         │
├────────────────────────────────────────────────────────────────────────────────────────────┤
│  EXA                 today           ☆      you · eba gets it ready                        │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

- ⌘E from anywhere, `+` › New task, or ⌘K's last row. It starts in the area or project you are
  looking at, as a todo.
- The owner chip is filled in before you type it: the bot that covers the place. `@` is only for
  the exception.
- `after` names the task it waits for, by a few of its words.

---

### 5 · Pace, exactly · P3

Pace uses rolling seven-day periods ending today in the server's time zone. The weekly review
starts on Monday. Each past week uses the task status, dates and location recorded at the time.

A project's numbers, all from its tasks:

```
 scope         tasks in the project that were not cancelled. Each counts as one.
 done          tasks with the status done
 pace          tasks done per week, the mean of the last 4 weeks
 growth        tasks added per week, the mean of the last 4 weeks
 on pace for   today + (scope − done) ÷ pace              the date it ends if the scope holds
 if it grows   today + (scope − done) ÷ (pace − growth)   the date if scope grows as it has;
                                                          "not converging" when growth ≥ pace
 held up by    the open blocker with the most work behind it, when that is over a third of
               what is left
 trend         overdue tasks at each week's end, 8 weeks; done per week, 8 weeks
```

Acme's portal: 38 − 24 = 14 left, at 3.5 a week is 4 weeks, so Jan 13 against a target of Jan 8.
Its scope has grown by 2 a week; if that goes on, 14 ÷ 1.5 is over 9 weeks, Feb 19. That second
date is scope creep with a day on it.

**When to trust it.** A projection is drawn only when the project has **3 weeks of history and at
least 6 tasks done in the last 4**. Below that the line reads "5 of 8 · too early to project" and
the mark uses dates alone. Tasks are not equal, so milestones and areas are never projected.

**What dependencies add.** Counting cannot see a chain. So two things are read from "after": a
dated task behind a blocker that is late, stalled or blocked outside is late itself, and the row
says behind what ("12d overdue · after Reconcile November hours"). And when much of what is left
sits behind one open task, the pace line names it as "held up by", because the projection is only
true once that task moves.

**The health rule** (first match wins, and the row says which):

```
 ◆ off track   the target date has passed, or something is over a week overdue
 ▲ at risk     on pace to finish after the target · or something is overdue · or a milestone is
               late · or a dated task is behind a late blocker · or an ask has waited on you
               over a day · or something has been blocked outside for over a week
 ○ quiet       open tasks, and nothing has moved in 14 days
 ● on track    none of the above
```

**Updates** are a short written status, at most weekly: the mark, then Moved / Next / In the way.
The lead writes it on Friday; you can write one too.

---

### 6 · From Duet, by voice · P1 to P3, marked on each tool

Duet is where you talk. lasso gives it eight tools for the business side, so one voice reaches
both lists. Bots use the same tools, limited to what they cover.

```
 P1  needs_me()                        asks, the work only you can do, what is slipping
 P1  add_task(text, where?, due?, …)   text is read like the capture line. Says where it went
                                       and which bot has it.
 P1  update_task(task, …)              status, due, star, move, owner, me, repeat; from P2:
                                       after, blocked outside + nudge
 P1  list_tasks(where?, owner?, status?, blocked?, due?)   any slice: "what is stub
                                       carrying", "what is blocked on Acme", "old todos"
 P1  my_brief()                        for a bot: what it carries, what unblocked, what slips
 P2  plan(at?, by?)                    one screen of the ladder: everything, an area, a project;
                                       by area or by client. Marks, reasons, and pace from P3.
 P2  slipping(window?)                 overdue, late on pace, stalled, held up behind a task
 P3  post_update(project, text)        a written status, by you or by a lead
```

`task`, `where`, `owner` and `after` take plain words. lasso matches them; when two things match
it returns both, so Duet asks you which. Every write says what it did, where it went and which bot
has it.

```
 "What's on my plate today?"                       Duet reads its own list, and asks lasso:
     needs_me()
     ← From work: four asks are waiting; the oldest is eba's, on the Acme report layouts.
       Two things only you can do today: call Kaiser, and sign the Acme SOW. And three
       things are slipping, the Acme invoice worst, twelve days.

 "Remind me to pick up the dry cleaning."            Duet keeps it. lasso is not called.

 "Add book the venue for the January meetup to OCAI, due Friday."
     add_task(text: "Book the venue for the January meetup", where: "OCAI", due: "Friday")
     ← Added to OCAI, January meetup, due Friday. Clem has it.

 "I need to sign the Acme SOW today."
     add_task(text: "Sign the Acme SOW", where: "Acme", due: "today", me: true)
     ← Added to EXA for today, marked as yours. eba will have it in your mail.

 "I signed the SOW."
     update_task(task: "Acme SOW", status: "done")

 "The chart work can't start until Acme sends the sample data."
     update_task(task: "chart components", after: "sample data")
     ← Chart components now waits for Sample data, which is with Acme, three days.

 "What's slipping this week?"
     slipping(window: "week")
     ← Three things. The Acme invoice is twelve days overdue; it waits on the November
       hours, which eba is on. The Acme portal is on pace for January 13th, five days
       late, and its scope is still growing. Seed list QA is two days over; stub is on it.
```

How a phrase finds its place and its bot:

```
 "Book the venue for the January meetup"   where: "OCAI"   due: "Friday"

  WHERE   1  what was said    "OCAI" is an area. Names, clients and nicknames match ("T500").
          2  where it was     nothing: voice has no page. From a page or an agent, its
                              project. From a bot, the area it covers.
          3  the words        "January meetup" is a project in OCAI. The deepest sure match wins.
          4  otherwise        the area alone, or no area. Never a guess.

  WHO     the bot you named, else the project's lead, else the area's: clem.
          No area, or no bot covers it: it is "to route", and the reply says so.
  NOT     anything personal. Duet keeps that, and lasso is never called.

  →  OCAI › January meetup · Book the venue for the January meetup · Fri Dec 18 · todo · clem
  ←  "Added to OCAI, January meetup, due Friday. Clem has it."   wrong? "Give it to jessica."
```

---

### 7 · Bots carry the work · P1 the tools and the brief, P4 the schedule

What each bot covers is the whole of the routing table:

```
 eba       EXA, and its client projects       carries 31 · 10 in progress · 2 asks open
 stub      Ticket 500                         carries 8  · 3 in progress  · 1 ask open
 clem      OCAI                               carries 6  · 1 in progress
 jessica   lasso · 52 Labs                    carries 5  · 2 in progress
           and across all of it: she routes what no bot covers
 nobody    norm.game                          3 to route
```

By default, lasso messages leads at 08:00 on weekdays and asks for updates at 15:00 on Fridays,
in server time. Settings › Server controls both times and the switch for scheduled briefs.
A lead gets a message only for newly unblocked work, slips, stale todos or updates due.
The message leaves the brief unread. Calling `my_brief()` marks changes as seen, including
slips flagged `new` because the mark got worse since that bot's last brief.

A bot reads its brief when it wakes, on a schedule or when something of its changes:

```
 my_brief()   eba · covers EXA

   CARRYING       31 open: 10 in progress, 21 todo. Next, in order: ★ Usage report query (Thu)
                  · Reconcile November hours (Fri, ★, it holds up the Acme invoice)
   UNBLOCKED      nothing since your last brief
   BLOCKED        on Stephan: Report layouts (asked 1d ago) · Nudge Northwind? (1h)
                  outside: Sample data, Acme 3d · Prod credentials, Northwind 9d
   HIS TO DO      Sign the Acme SOW, today: have it in his mail by 9.
   SLIPPING       Acme · Client portal   on pace for Jan 13, target Jan 8, scope +2/wk
                  Invoice Acme for November   12d overdue, behind Reconcile November hours
   STALE          5 todos untouched for 30 days: propose pruning them, in one ask
   DUE FROM YOU   Friday's update for Acme · Client portal
```

- **It works its list in order,** doing a task itself or starting an agent on it (the task then
  shows that agent), and moving its status as it goes. It asks only when it cannot go on.
- **It is told when a task is free.** "Unblocked" lists what stopped waiting since its last brief.
- **It gets ready what is yours to do.** A "me" task in its area is in its brief, with what it
  should have waiting for you. It does not remind you: Duet has the task in your day.
- **It writes Friday's update,** and it raises a slip once, as an ask, when a mark gets worse. The
  answers are things lasso can then do:

```
┌─ eba · EXA › Acme · Client portal ───────────────────────────────────────┐
│ Client portal is on pace for Jan 13, five days after its target.         │
│ Reports grew by 4 tasks since it was scoped.                             │
│                                                                          │
│ [1 Move the target to Jan 15]   [2 Move 3 Reports tasks to a phase 2]    │
│ [3 Put a second agent on Reports]   [4 Leave it]                         │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Its work shows on the project page** in three places: the last column of the rows it is on,
  the "today" line of the lead panel, and its name on the update.

**What a bot may do is in its instructions, not in lasso.** This is how jessica works today, and
tasks change none of it:

```
 LASSO KNOWS                                  THE BOT'S INSTRUCTIONS SAY
 which bot leads each area and project        what that means, and whom it works for
 the tasks, their status, what blocks them    how to work them: itself, or an agent on each
 that an ask is open, and what was answered   when to ask: what goes out only on your "send",
                                              and the few things it may send without one
 when a task slips, stalls or goes stale      when that is worth a message, and when to stay
                                              silent
```

- **lasso adds no permission switches for bots.** Reading is open. What reaches a third party is
  drafted and waits for your yes on that message, except the few kinds a bot's instructions let it
  send (jessica answers recruiters and books their calls). Each bot stays silent unless something
  clears its bar.
- **The ask is the gate.** The card carries the draft or the decision, and your answer is the
  go-ahead. To let eba nudge clients without asking, you change a sentence in its CLAUDE.md, and
  those cards stop coming. Nothing in lasso has to change.
- **The same goes inside lasso.** Whether a bot may move a target date or cancel work is a line in
  its instructions. The sample cards assume it asks.
- **One line changes in phase 1:** each lead's instructions say the work it carries is tracked in
  lasso. Nothing changes about where your personal list is kept.

---

### 8 · Still calm, and the build order

```
 WHAT YOU SEE                                 ONE STEP AWAY
 Now: asks, only-you, slipping                Plan, or Upcoming: everything, by date
 Plan: one line per area                      → its projects in place · Enter its page
 an area: its projects, two lines each        Enter a project
 a project as a list, by milestone            v  the same tasks as a board, by status
 a project: one PACE line, one UPDATE line    [Open] the chart and every update
 a task row: title, day, how it stands        the sheet: notes, history, blocked by, blocks
 a todo: nothing in its last column           its bot, on the sheet
 Done and Cancelled: a count                  ▸ the tasks
 nothing about clients                        the Clients lens, when you want that cut
```

Four phases, in build order. They are an order of work, not checkpoints: all four are built on
this branch, one after the other, and you are asked only when something is truly blocked on you.

```
 1  PROJECTS, TASKS AND THEIR BOTS    the work your bots carry gets written down
    areas, each with the bot that covers it · projects with a target date · tasks (status,
    due, ★, me, repeat) · routing, and "to route" · ⌘E capture · Plan with Areas and
    Upcoming · plain area and project pages · Now: Needs you and Only you · the
    Now/Plan/Library row · tools for Duet and for bots: needs_me, add_task, update_task,
    list_tasks, my_brief · an ask can hang on a task (blocked on you) · each lead files
    what it already carries, once, and its instructions say its work is tracked in lasso

 2  HEALTH AND WHAT IS BLOCKED    you can see where every project stands
    milestones, the client label · blocked outside, with a nudge day its bot acts on ·
    "after": tasks that wait for tasks, and the bot is told when one is free · the board ·
    repos, agents, docs and pages attach · the mark and its reason · Slipping on Now · rail
    heads become areas · the Blocked lens · ⌘K finds all of it · voice: plan, slipping

 3  PACE AND REVIEW    the Linear part
    the pace line and its panel (burnup, closed per week, overdue trend, projected finish,
    "held up by") · late-on-pace joins the health rule · the Clients lens · written
    updates · the weekly review, with Prune

 4  BOTS THAT RUN THE WEEK
    a scheduled brief · the lead writes Friday's update · one ask per slip, and one ask to
    prune, with answers lasso can carry out · jessica routes what no bot covers · what a
    bot did today, on its project's page
```

**Later, on purpose:** task sizes (S/M/L) to weight pace · a status page to share with a client ·
hours and billing against a project · tasks for other people, and asks a partner can answer (both
wait for the multi-user work) · manual order within a column · a dependency graph to look at ·
personal tasks (Duet's, on purpose) · push for tasks (push stays for the Inbox; a bot that wants
you asks).

### Defaults taken, so the build does not wait

- **Pace counts every task as one.** Sizes stay in Later, and come forward only if the numbers
  mislead.
- **Duet pulls.** It calls `needs_me()` and files work with `add_task()`. lasso pushes nothing to
  it.
- **Nothing is imported.** Each lead files what it already carries, once.

### Open questions, none of them blocking

1. **One lead per area, with jessica routing the rest?** If two bots should share an area, the
   split has to be written in their instructions, and a task there needs its `@bot` typed.
2. **Is "Plan" the right word** for the place?
3. **The numbers:** a week overdue for off track, a day for an ask, 14 days for quiet, 30 days for
   a stale todo, 3 weeks and 6 tasks before a projection, a third of the work for "held up by".
4. **Keys:** ⌘E to capture, ⌘P for Plan (it takes the browser's Print), `v` for the board.
