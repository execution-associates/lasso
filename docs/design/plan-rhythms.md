## Plan: rhythms

A rhythm is a rate to keep: Duolingo daily, LinkedIn three times a week, the newsletter every
Friday. It is not a task. A miss does not pile up; it is a gap. A repeating task ("pay quarterly
taxes every 3 months") stays a task: each copy is owed, and a late one stays overdue.

The test that tells them apart: **when you miss one, does it pile up?** Yes: a repeating task. No: a
rhythm.

### 1 · The model

```
 RHYTHM   name · area (or none) · how often · who (a bot, or you) · paused
   how often   daily                    every day
               weekly, n times          "3/week": any n days, Mon to Sun
               on days                  "every Fri", "Mon Wed Fri"
   who         a bot named on it, else the area's lead (a bot, or you), as tasks route
   paused      a pause stops counting: no misses, no mark

 HIT      rhythm · day · by (owner, Duet, bot:clem, job:<id>) · at · note
          at most one hit a day per rhythm; logging it again is a no-op
```

- A week runs **Monday to Sunday**, in the server's time zone, the same week as the review.
- A day is done when it has a hit. A **due day** is every day for daily, the named days for on
  days, and for n/week any day of the week until n hits are in.
- Rhythms never count in task pace, closed counts, a group's task count or "open" counts.
- A rhythm in a private area is private with it, under the same filter as tasks.

### 2 · Marks

```
 daily, on days   on track   no miss among the last 7 due days
                  at risk    1 or 2 misses among the last 7 due days     "missed Tue"
                  off track  3 or more                                   "missed 3 of the last 7"
 n/week           on track   last week met, and this week can still be met
                  at risk    this week cannot be met any more, or last week was missed
                                                                         "1 of 3 this week, 2 days left"
                  off track  the last 2 weeks both missed                 "missed 2 weeks running"
```

- Today does not count as a miss until it is over.
- A rhythm younger than its first full period is on track.
- **An area takes a rhythm's mark at most as at risk.** A missed Duolingo can put Personal at risk,
  never off track. Its reason line can be the rhythm's ("LinkedIn: 1 of 3 this week"), when it is
  the worst thing in the area.

### 3 · Where they show

```
 Now      a slim line under Only you, only yours that are due today and not done:
          RHYTHMS TODAY   ○ Duolingo  12-day streak   ○ Workout  2 of 3        click to log

 Area     a RHYTHMS section after PROJECTS, one row each, with a strip:
          Duolingo        daily      ●●●●●○●●●●●●●◌   12-day streak         you
          Workout         3/week     ▮▮▯ ▮▮▮ ▮▯▯ ▮▮·   this week 2 of 3      you
          LinkedIn post   3/week     ▮▮▮ ▮▮▯ ▮▯▯ ▮··   ▲ 1 of 3, 2 days left  clem
          Newsletter      every Fri  ● ● ● ○ ●        ▲ missed Dec 5         clem
          ● hit · ○ missed · ◌ today, open · ▮ a hit in a week · ▯ a miss · · days still to come

 Bot      its brief and its day list the rhythms it carries that are due today
 Review   "Rhythms" in the week: each one's week, misses first
 Tasks    beside the tasks, never among them or in their counts:
          by area or bot   each group's rhythms as a block at its top, the area row
                           with a short strip (7 days, or 2 weeks)
          by project, status or due   one "Rhythms" group, first
          board            one slim row of chips above the lanes
```

- In the Tasks lens the Area and Bot menus apply to rhythms, Me keeps yours, Blocked hides them,
  and Due this week keeps those due today. A **Rhythms** switch at the foot, beside Show stale and
  Show closed, hides them; it is on by default and remembered. Rhythms take no part in picking
  tasks or the task menu; a rhythm keeps its own ⋯ menu (pause, edit, archive).

- The daily strip is the last 14 days. The weekly strip is the last 4 weeks, one cell per needed
  hit.
- The streak is in days for daily, due days for on days, and weeks met for n/week.
- Clicking a rhythm's open circle (Now, or the area row) logs today's hit; clicking again removes it.
- A past cell of a daily or on-days strip is a button too: a day it counts, kept or missed, flips
  ("Dec 12: not kept. Mark kept"), with a notice and Undo. Days before it began, days it was paused,
  days it does not count, today's other button and days to come never flip.
- Right-click (or long-press) any rhythm row or chip, in an area, the Tasks lens, Now or the review,
  or use its ⋯, for its menu: Message its carrier (while that bot or agent is live) and Message
  Duet, Log today or Take back today, Log a past day… (a calendar of last week and this one:
  ● kept, ○ missed, today ringed, days it does not count dimmed; a click or Enter flips a day,
  the arrows walk them), Edit…, Pause or Resume, Copy link, Archive. Edit opens the form in place, on its area's
  page when the row is elsewhere.
- `log_hit` takes a past `day` with or without `undo`, and refuses a day after today.

### 4 · Tools

```
 list_rhythms(area?)                     the views, as plan() gives them
 add_rhythm(name, area?, every, owner?)  every: "daily" · "3/week" · "every fri" · "mon wed fri"
 update_rhythm(id, …)                    name, area, every, owner, paused, archived
 log_hit(rhythm, day?, note?, undo?)     rhythm: an id or a name ("duolingo"); day: today by default
```

- `log_hit` by name matches case-insensitively among the caller's visible rhythms; an ambiguous name
  is refused with the candidates. Its reply says the streak after: "Duolingo: 13-day streak."
- A bot may log a hit on a rhythm it carries. A lasso job that posts can call it.
- Duet: "did my Duolingo" → `log_hit("duolingo")`.
