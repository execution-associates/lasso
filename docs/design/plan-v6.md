## Plan v6: one store for your life and your work

Design only, and only the changes. v5 is built on this branch, and `docs/design/plan.md` is its
spec. Everything not named here stays as built. Sample data is made up, and the sample day is
still Wed Dec 16. Marks: ● on track, ▲ at risk, ◆ off track, ○ quiet.

**The short version.** throne is the one place your tasks are kept, for your life and for your
business, and the place you look at them. Duet is how you talk to it. Personal comes back as an
area you lead yourself, with no bot. It is private: no bot reads it. A new Tasks lens shows every
task in one place. Your Reminders move in once.

```
 REVERSED FROM V5                      NEW                         UNCHANGED
 your personal tasks live here         an area you lead: no bot    status, blocked, owner
 "me" is any task that takes you       private areas               the ladder, pace, health
 in person, not only a work one        the Tasks lens              the board, review, pruning
 Duet reads and writes all of it       "No area" as a place        limits in a bot's instructions
 the Reminders import is back                                      every ask goes to you
 jessica leaves the design                                         a client is a label
```

---

### 1 · Who holds what

This replaces v5's "Where throne stops and Duet starts".

```
 THRONE                                          DUET
 the store: every task, of your life and        the voice: you talk, and it reads and writes
 of your business                               here, as you, with all that you can see
 the picture: Now, Plan, the board              the assistant: it files, reminds, follows up
 the bots' work, and their asks                 it keeps no list of its own
```

One rule: if it is to be remembered, it is written down in throne. Duet has the best voice, and
throne has the picture. Duet takes over what jessica did for you, so she leaves the design:

```
 WAS JESSICA'S                       NOW
 lead of throne and 52 Labs           you lead them: nothing stands between you and the agents
 routing what no bot covers          you: in the Tasks lens, in the review, or by voice
 "your week is ready to review"      throne's own Friday schedule (built)
 your own list, and reminding you    Duet, on top of the tasks kept here
```

---

### 2 · Areas: Personal, and an area you lead

```
 AREA   gains two things
   lead      a bot, as now, or "you": no bot carries it. Its tasks are yours: worked by you,
             by Duet, or by an agent you start. They are never "to route".
   private   only you see it, and Duet, which is you. No bot does, unless you name one on it.

 TASK   gains nothing
   me        back to its broad meaning: it takes you in person. An errand, a call, the DMV.
   no area   allowed, and now it has a place: the last group of the Tasks lens. It is the
             inbox: what was written down and not filed yet.

 YOURS  a word for the screens, not a field: a task marked me, or in an area you lead.
```

- **One Personal area.** It is how your list is kept today: one Personal list beside one per
  business. Inside it, anything that finishes is a project (Taxes 2026, Japan in April), and the
  rest are loose tasks. It gets a mark, a reason and a pace like any other area.
- **Alternative: several life areas** (Home, Health, Money). I would wait. They add rows to Plan
  that are rarely off track, and Personal's projects already give the grouping. Splitting later is
  a move, not a rebuild.
- **"You" as a lead is not only for Personal.** throne and 52 Labs have no bot either, and their
  tasks are yours to hand to agents. norm.game stays "to route": nobody has decided who carries
  it. That is the difference between the two.
- **Private is a switch on the area,** not on a task. Personal is made with it on.

```
┌─ Plan ──────────────────────────────────────────────────────────────────────────────────── ⌘P ─┐
│  [Areas | Upcoming | Blocked | Tasks]                              [Review the week]  [+ New]  │
│  Last 7 days    25 closed ▃▄▃▅▄▆▅▆   3 overdue ▁▁▂▁▁▂▂▃   13 blocked: 3 on you, 6 outside      │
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
│  ▲ Personal     Car registration is 2d overdue          2 projects · 14 open ▃▂▃▃▂▃▃▂  you     │
│                                                                                                │
│  ○ norm.game    Nothing has moved in 19 days            3 open, to route     ▂▁▁▁▁▁▁▁          │
│  ● OCAI         next: call Kaiser, today (you)          1 project · 6 open   ▂▃▂▃▃▂▃▃  clem    │
│  ● throne        v11 is on pace for Dec 30               1 project · 4 open   ▅▆▅▇▆▅▆▇  you     │
│  ● 52 Labs      next: Q4 report, Dec 29                 1 open               ▁▁▂▁▁▁▂▁  you     │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│    No area 3 · to file      To route 3 · norm.game, which no bot covers             [Tasks →]  │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- Personal is a row like any other, and it sorts by its mark like any other. Its lead reads "you".
- The foot line now tells two things apart: tasks with **no area** (to file) and tasks in an area
  **no bot covers** (to route). Both open the Tasks lens on that group.

```
┌────────────────────────────────────────────────────────────────────────────────────────────────┐
│ Plan › Personal      ▲ Car registration is 2d overdue          [List | Board]  [+ New]  [···]  │
│ yours · private: no bot sees this area                                                         │
├──────────────────────────────────────────────────────────────┬─────────────────────────────────┤
│ PROJECTS 2                                   [Open | Done 1] │ YOURS                           │
│                                                              │ no bot carries this area        │
│ ● Taxes 2026                        Apr 15    2 of 6         │ worked by you, by Duet,         │
│   next: gather the 1099s, Jan 15                             │ or by an agent you start        │
│ ● Japan in April                    Mar 20    3 of 8         │                                 │
│   next: book the Kyoto nights, Jan 4                         │ WHO SEES IT                     │
│                                                              │ you                             │
│ TASKS 5    in Personal, in no project                        │ Duet, as you                    │
│ [ ]   Pick up dry cleaning        today    you               │ bots: none               [Add]  │
│ [ ]   Renew the car registration  Dec 14   → DMV · 12d       │                                 │
│ [ ]   Book a dentist cleaning     Tue                        │ AGENTS 0                   New  │
│ [ ] ★ Call Mom about Christmas    Sat      you               │                                 │
│ [ ]   Get the Acme SOW notarized  Thu      you               │ LIBRARY 3                  All  │
│                                                              │ Japan notes           doc · 2d  │
│ + Add a task…                                                │ 2 more                          │
└──────────────────────────────────────────────────────────────┴─────────────────────────────────┘
```

- The page is the area page as built. Only the side panel differs: where a bot's load would be, it
  says the area is yours, and who sees it.
- A row's last column says "you" on a task that takes you in person. The others are blank until
  something stands in their way, or an agent is on them.

---

### 3 · Now: one plate

```
┌─ Now · the middle list ────────────────────────────────────────────────────────────────────────┐
│  ONLY YOU 6                                  yours, from your life and your work, in one list  │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  [ ]   Renew the car registration                Personal    2d over → DMV · 12d               │
│  [ ] ★ Call Kaiser about the sponsor agreement   OCAI        today   clem has your notes       │
│  [ ]   Sign the Acme SOW                         EXA         today   eba put it in your mail   │
│  [ ]   Pick up dry cleaning                      Personal    today                             │
│  [ ]   Write the v11 release notes               throne       today                             │
│  [ ] ★ Record the launch video                   Ticket 500  Fri     stub wrote the script     │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Only you is now everything that is yours:** a task marked me, or a task in an area you lead.
  The rule for showing one is unchanged: due today, overdue, or starred this week.
- Life and work are mixed on purpose, sorted by day. The area column tells them apart.
- **Needs you and Slipping do not change.** Slipping stays what your bots carry. What is yours and
  late is at the top of Only you, where you can act on it.

---

### 4 · Who sees Personal

Today a bot can read the whole Plan. The rule from here:

```
 WHO                     A PRIVATE AREA (Personal)                    EVERY OTHER AREA
 you, in throne           all of it                                    all of it
 Duet, which is you      all of it, to read and to write              all of it
 a bot                   nothing: it is not in plan(), list_tasks(),  as now: the whole
                         slipping(), its brief, the review or         Plan, and it writes
                         any count it is given                        in what it covers
 a bot you name on it    that area, like any other                    as now
 an agent                the one task you started it on               as now
```

```
 A work task that waits for a personal one:

 you see    [ ]   Send Acme the signed SOW       Fri    after Get the Acme SOW notarized
 eba sees   [ ]   Send Acme the signed SOW       Fri    after a private task

 eba is told the day it is free, as for any blocker. It never learns the title, the area
 or the date of what it waited for.
```

- **It is enforced in the server, for the caller.** One filter shapes every Plan read. The UI
  hides nothing by itself, and a bot cannot ask its way around it.
- **A bot cannot write into a private area** it does not see, and cannot hang an ask on a task
  there. When eba needs something from you in person, it makes a "me" task in EXA, as now.
- **A bot cannot be given a private task.** `@eba` on one is refused, with the two ways out: move
  the task, or let eba see the area.
- **Moving a task out of a private area shows it.** The move says so first: "eba will see this."
- **Nothing private goes into what bots write:** updates, briefs, the counts in the review.
- A lock on a single task, and hiding Personal while you share your screen, are Later.

---

### 5 · The Tasks lens

A fifth tab in Plan, last in the row, so the first four stay the ways in. It is every task in one
place, and the answer to "where is that one".

```
┌─ Plan · Tasks ──────────────────────────────────────────────────────────────────────────── ⌘P ─┐
│  [Areas | Upcoming | Blocked | Tasks]                              [Review the week]  [+ New]  │
│  Group: Area ▾      Area ▾   Bot ▾   [Me]   [Blocked]   [Due this week]      [Board | List] v  │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  ▾ EXA  31 · eba                                                   10 in progress · 8 blocked  │
│     [ ]   Invoice Acme for November      Q4 close               Dec 4   after Reconcile hours  │
│     [ ] ★ Usage report query             Acme · Client portal   Thu     eba ● working          │
│     [ ]   Sign the Acme SOW                                     today   you                    │
│     [ ]   CSV export                     Acme · Client portal   Fri     csv export ● 22m       │
│     [ ] ★ Report layouts                 Acme · Client portal   Fri     eba ● asks you         │
│     26 more                                                                                    │
│  ▸ Ticket 500  8 · stub                                             3 in progress · 2 blocked  │
│  ▾ Personal  14 · you                                               3 in progress · 1 blocked  │
│     [ ]   Renew the car registration                            Dec 14  → DMV · 12d            │
│     [ ]   Pick up dry cleaning                                  today   you                    │
│     [ ]   Get the Acme SOW notarized                            Thu     you                    │
│     [ ] ★ Call Mom about Christmas                              Sat     you                    │
│     [ ]   Book the Kyoto nights          Japan in April         Jan 4                          │
│     9 more                                                                                     │
│  ▸ OCAI  6 · clem                                                   1 in progress · 1 blocked  │
│  ▸ throne  4 · you                                                   2 in progress · 1 blocked  │
│  ▸ 52 Labs  1 · you                                                                            │
│  ▸ norm.game  3 · to route                                                                     │
│  ▾ No area  3                                                                         to file  │
│     [ ]   Look into the Costco business card                                                   │
│     [ ]   Ask the CPA about an S corp for 52 Labs                                              │
│     [ ]   Find a notary near the office                                                        │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  70 open      hidden: 9 stale · 212 closed                        [Show stale]  [Show closed]  │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Grouped by area,** in Plan's order, with "No area" last. The Group menu switches to project,
  status, bot or due.
- **One row of chips.** Area and Bot are menus. Me, Blocked and Due this week are switches. Me
  means yours. The existing `b` still means blocked only.
- **Each group shows its first five,** soonest due first, and "26 more" opens the rest in place. A
  folded group keeps its count and its lead. Folds are remembered.
- **Stale and closed are hidden** until you ask for them. The foot says how many.
- **A task needs no area.** "No area" is the inbox: what was said and not filed. Filing one is a
  drag to a group, or `#area` in its sheet. Routing norm.game's three is the same gesture.

`v` gives the board, as on an area or a project:

```
┌─ Plan · Tasks ──────────────────────────────────────────────────────────────────────────── ⌘P ─┐
│  [Areas | Upcoming | Blocked | Tasks]                              [Review the week]  [+ New]  │
│  Group: Area ▾      Area ▾   Bot ▾   [Me]   [Blocked]   [Due this week]      [Board | List] v  │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│               │ TODO 51                    │ IN PROGRESS 19             │ DONE 7d  │ CANCELLED │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│ ▾ EXA         │ 21                         │ 10                         │ ▸ 9      │ ▸ 2       │
│   eba         │ Invoice Acme for November  │ ★ Usage report query       │          │           │
│               │   Dec 4 · after Reconcile… │   Thu · eba ● working      │          │           │
│               │ Chart components           │ CSV export                 │          │           │
│               │   Mon · after Sample data  │   Fri · csv export ● 22m   │          │           │
│               │ Sign the Acme SOW          │ ★ Report layouts           │          │           │
│               │   today · you              │   Fri · blocked: asks you  │          │           │
│               │ 18 more                    │ 7 more                     │          │           │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│ ▸ Ticket 500  │ 5                          │ 3                          │ ▸ 6      │           │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│ ▾ Personal    │ 11                         │ 3                          │ ▸ 2      │ ▸ 1       │
│   you         │ Pick up dry cleaning       │ Renew the car registration │          │           │
│               │   today · you              │   Dec 14 · → DMV · 12d     │          │           │
│               │ Get the Acme SOW notarized │ Gather the 1099s           │          │           │
│               │   Thu · you                │   Jan 15 · Taxes 2026      │          │           │
│               │ 9 more                     │ 1 more                     │          │           │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│ ▸ OCAI        │ 5                          │ 1                          │ ▸ 2      │           │
│ ▸ throne       │ 2                          │ 2                          │ ▸ 4      │           │
│ ▸ 52 Labs     │ 1                          │                            │          │           │
│ ▸ norm.game   │ 3                          │                            │          │           │
│ ▸ No area     │ 3                          │                            │          │           │
│ ────────────────────────────────────────────────────────────────────────────────────────────── │
│  70 open      hidden: 9 stale · the rest of what is closed        [Show stale]  [Show closed]  │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **A lane per group, a column per status.** A folded lane is one line of counts, so the board is
  first a table of where everything stands: eight lines for everything you have.
- **An open lane shows three cards a column,** then "18 more". Done and Cancelled stay folded to a
  count, as on a project's board.
- Grouped by status, the board has one lane. Dragging a card across columns changes its status.
  Dragging it to another lane moves it, with the private warning when that applies.

---

### 6 · Duet, a full client

This replaces the voice rows of v5's section 6, and its line "NOT anything personal". Duet calls
throne as you. It reads and writes everything you can, Personal included.

```
 TOOL                 WHAT CHANGES
 needs_me()           one plate: the asks, what is yours today from life and work, what slips
 add_task             a place is never guessed. Nothing said and no sure match: it gets no
                      area, and the reply says so. Duet usually names the place.
 list_tasks           + text: words in titles and notes. With a status it finds closed ones,
                      so "what did I do about the car" has an answer.
 update_task          + note: adds a dated line to the task's notes. Context builds up on
                      the task, where you can read it too.
 add_area,            + private, and lead may be "you"
 update_area
 import_reminders     new, yours only, run once (section 7)
 every other tool     unchanged. Duet calls them as you, so nothing is held back from it.
```

```
 "What's on my plate today?"
     needs_me()
     ← Four asks are waiting; the oldest is eba's, on the Acme report layouts. Five things
       are yours today: the car registration, which is two days over, the call with
       Kaiser, the Acme SOW, the dry cleaning and the v11 release notes. And three things
       your bots carry are slipping, the Acme invoice worst, twelve days.

 "Remind me to pick up the dry cleaning tomorrow."
     add_task(text: "Pick up the dry cleaning", where: "Personal", due: "tomorrow", me: true)
     ← Added to Personal for tomorrow.

 "Add: look into the Costco business card."
     add_task(text: "Look into the Costco business card")
     ← Added, with no area yet.

 "What did Mom say about Christmas?"
     list_tasks(text: "mom christmas")
     ← On "Call Mom about Christmas" you noted on Sunday that she prefers the 23rd.

 "Add to that: she's bringing the dog."
     update_task(task: "Call Mom", note: "She is bringing the dog.")

 "I can't send Acme the SOW until I get it notarized."
     add_task(text: "Get the Acme SOW notarized", where: "Personal", due: "Thursday", me: true)
     update_task(task: "Send Acme the signed SOW", after: "notarized")
     ← Sending the SOW now waits for the notary, on your list for Thursday. eba sees only
       that it waits.

 "What's slipping this week?"                              unchanged
```

- **Duet does the reminding.** It reads the days here and rings you its own way. throne's push
  stays for the Inbox.
- **Filing by voice:** what you say names the place, or Duet does. throne never guesses one. A task
  with no area is in "No area" and in `needs_me()` until it is filed.
- **Context builds on the task.** A note is a dated line you can read on the task's sheet. That is
  the first step to throne as Duet's store. Longer context is an open question below.

---

### 7 · Your Reminders move in, once

The import is back. Your list has the shape of the Plan already: one list per area, and an Inbox.
The counts below are made up.

```
 REMINDERS LIST                        BECOMES                                     OPEN
 Personal                              Personal: yours, private                      41
 EXA · OCAI · Ticket 500               the area of that name, and its lead's         28
 52 Labs · norm.game                   the area of that name                          4
 KSA · ONBENCH · VisiQuate ·           a new area each, yours, not private           23
 SPARK6 · h-bar
 Inbox                                 no area                                        6
 Reminders (the old list)              skipped: over a thousand completed items

 A REMINDER'S                          BECOMES A TASK'S
 title, notes                          title, notes
 due date                              due. A time of day is kept as a line in the notes.
 flag, or high priority                ★
 list                                  area
 completed                             not imported
```

```
┌─ Import from Reminders ────────────────────────────────────────────────────────────────────┐
│ 102 tasks added from 12 lists. 5 areas are new: KSA, ONBENCH, VisiQuate, SPARK6, h-bar.    │
│ Nothing in Reminders was changed.                                                          │
│                                                                                            │
│ [Open them in Tasks]      [Undo the import]  for 7 days, for tasks nobody has touched      │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **It runs once, and it does not ask.** Nothing is lost by it: Reminders is left as it is, and
  the import can be undone for a week.
- **It can be run again safely.** Each task remembers its reminder, so a second run adds only what
  is new.
- Imported tasks count as touched on the day they arrive. The ones you never look at turn stale in
  30 days and come up in the review's Prune, which is how an old list gets cleaned.
- After it, Duet writes here. Reminders goes quiet without being emptied.

---

### 8 · What to build

Who carries what, after v6:

```
 eba      EXA, and its client projects
 stub     Ticket 500
 clem     OCAI
 you      Personal (private) · throne · 52 Labs        with Duet as your voice
 nobody   norm.game                                    3 to route
```

Six pieces, in this order. None waits for an answer below.

```
 A  AREAS YOU LEAD, AND PRIVATE AREAS
    Area: lead may be "you" · + private · + the bots that may see it. A task in an area
    you lead has owner "you" and is never to route. One filter, in the server, shapes every
    Plan read for its caller: a bot gets no private area in plan, list_tasks, slipping,
    my_brief, review or any count, and a blocker in one reads "a private task". @bot on a
    private task is refused unless that bot may see the area. A move out of a private area
    says who will now see the task. Personal is created: yours, private.

 B  ONE PLATE
    "Yours" is me, or an area you lead. Now's Only you and needs_me() use it. The word
    "work" leaves the me field's comment, the tool descriptions and the New task box.

 C  THE TASKS LENS
    a fifth tab · the Group menu (area, project, status, bot, due) · five filter chips ·
    the list · the board with a lane per group · stale and closed hidden, with the two
    switches · "No area" as the last group · Plan's foot line points at it

 D  DUET
    list_tasks takes text · update_task takes note · add_task with no place and no sure
    match makes a task with no area and says so · a caller that says it is Duet is shown
    as Duet in a task's history

 E  THE REMINDERS IMPORT
    import_reminders, through the gateway's Reminders connector · each task remembers its
    reminder, so a second run adds nothing · the result card and its undo

 F  THE WORDS
    docs/design/plan.md: the throne and Duet box, section 6's rows and its NOT line, the
    me bullet, jessica's rows, "business area" in add_area's description
```

Unchanged on purpose: pace and the health rule, the review (its Slipped and Prune lists now hold
yours too, and an area you lead owes no Friday update), capture (`#personal` and
`@me` work as any place and mark do), and every limit a bot has in its instructions.

### Open questions for Stephan

Each has the default the build uses until you say otherwise.

1. **One Personal area, or several?** Default: one, with projects inside it.
2. **Should any bot see Personal?** Default: none. You can name one on the area later. A work task
   that waits on a personal one shows a bot only "a private task".
3. **Does a task need a time of day?** A task has a day. A reminder's time is kept in its notes,
   and ringing you is Duet's job. If throne should hold the time and alert you itself, that is a
   new field and a new kind of push.
4. **Which Reminders lists move in?** Default: every list but the old one. KSA, ONBENCH,
   VisiQuate, SPARK6 and h-bar become areas you lead. Reminders itself is not changed.
5. **Are throne and 52 Labs yours to lead,** or should a bot have them? Default: yours.
6. **Where does Duet keep what is not a task?** Default: as notes on tasks, for now. The next step
   would be Library docs that belong to an area and are private with it.
7. **Should Personal count in the rail's Plan number?** Default: yes, an overdue errand puts it at
   risk like anything else. If that number should mean the business only, Personal stays out.
