// Plan: Stephan's areas (his businesses and his life), projects, milestones and tasks, as the server
// serves them and the UI draws them. The server works out everything derived
// (a task's bot, what blocks it, each mark and its reason, pace), so the UI
// and the MCP tools only show it. docs/design/plan.md is the design.
import { Schema } from "effect"

/** A calendar day, `YYYY-MM-DD`, in the server's time zone. */
export const Day = Schema.String
export type Day = typeof Day.Type

export const TaskStatus = Schema.Literals(["todo", "in_progress", "done", "cancelled"])
export type TaskStatus = typeof TaskStatus.Type

/** A mark, worst first: off track, at risk, quiet, on track; delivered for a finished project. */
export const Mark = Schema.Literals(["off_track", "at_risk", "quiet", "on_track", "delivered"])
export type Mark = typeof Mark.Type

/** A mark and the one sentence that says why ("Invoice Acme is 12d overdue"). */
export const Health = Schema.Struct({ mark: Mark, reason: Schema.String })
export type Health = typeof Health.Type

/** Who leads an area when no bot does: Stephan himself. Its tasks are his, never to route. */
export const leadYou = "you"

/** A company, a product, a community, a part of life. Ongoing. Its lead covers it: a bot, or "you". */
export const Area = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** Other names a phrase may use for it ("T500"). */
  aliases: Schema.Array(Schema.String),
  /** The bot that covers it, or "you" (leadYou): his own; null: nobody does, so its tasks are to route. */
  lead: Schema.NullOr(Schema.String),
  /** Only Stephan (and Duet, as him) sees it, and the bots in seenBy. Personal is private. */
  private: Schema.Boolean,
  /** The bots that may see a private area. */
  seenBy: Schema.Array(Schema.String),
  /** Repository names (as list_repos gives them) whose agents belong here. */
  repos: Schema.Array(Schema.String),
  position: Schema.Number,
  archived: Schema.Boolean,
  createdAt: Schema.Number,
})
export type Area = typeof Area.Type

export const ProjectState = Schema.Literals(["active", "delivered", "cancelled"])
export type ProjectState = typeof ProjectState.Type

/** A deliverable inside an area: a target date, maybe a client. It finishes. */
export const Project = Schema.Struct({
  id: Schema.String,
  areaId: Schema.String,
  name: Schema.String,
  /** A label, not a level: who the project is for. */
  client: Schema.NullOr(Schema.String),
  target: Schema.NullOr(Day),
  /** Its own lead; null uses its area's. */
  lead: Schema.NullOr(Schema.String),
  repos: Schema.Array(Schema.String),
  state: ProjectState,
  /** When it was delivered or cancelled. */
  closedAt: Schema.NullOr(Schema.Number),
  note: Schema.String,
  createdAt: Schema.Number,
})
export type Project = typeof Project.Type

/** A dated checkpoint inside a project: a section of its page. */
export const Milestone = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  name: Schema.String,
  due: Schema.NullOr(Day),
  position: Schema.Number,
})
export type Milestone = typeof Milestone.Type

/** Waiting on a client, a vendor, a person, with a day its bot nudges them. */
export const OutsideWait = Schema.Struct({
  who: Schema.String,
  since: Schema.Number,
  nudgeOn: Schema.NullOr(Day),
})
export type OutsideWait = typeof OutsideWait.Type

/** A task as stored: what someone set. */
export const Task = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  notes: Schema.String,
  areaId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  milestoneId: Schema.NullOr(Schema.String),
  status: TaskStatus,
  due: Schema.NullOr(Day),
  starred: Schema.Boolean,
  /** A task that takes Stephan in person: an errand, a call, a signature. Its bot, if any, still owns it. */
  me: Schema.Boolean,
  /** The bot named on it; null routes it (project lead, else area lead). */
  owner: Schema.NullOr(Schema.String),
  /** "every fri", "every 2 weeks", "monthly on the 1st", "every 3 months". */
  repeat: Schema.NullOr(Schema.String),
  outside: Schema.NullOr(OutsideWait),
  /** Ids of the tasks it comes after. */
  after: Schema.Array(Schema.String),
  /** The agent working it, by address (t7, laptop/t2), when one was started on it. */
  agent: Schema.NullOr(Schema.String),
  /** Who wrote it down: "owner", "bot:eba", "agent:t7". */
  createdBy: Schema.String,
  createdAt: Schema.Number,
  /** The last time anyone changed it. A todo untouched for 30 days is stale. */
  touchedAt: Schema.Number,
  /** When it was kept from pruning, so it is not proposed again for 30 days. */
  keptAt: Schema.NullOr(Schema.Number),
  closedAt: Schema.NullOr(Schema.Number),
})
export type Task = typeof Task.Type

/** Why a task cannot move. "you" is only ever an open ask. */
export const Block = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("you"),
    askId: Schema.String,
    /** The bot or agent that asked. */
    by: Schema.String,
    question: Schema.String,
    since: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("outside"),
    who: Schema.String,
    since: Schema.Number,
    nudgeOn: Schema.NullOr(Day),
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    /** Empty when the blocker is in a private area the caller does not see. */
    taskId: Schema.String,
    /** "a private task" when the caller does not see it. */
    title: Schema.String,
    status: TaskStatus,
    /** Set when the blocker is hidden from the caller: only the day it is freed is told. */
    private: Schema.optionalKey(Schema.Boolean),
  }),
])
export type Block = typeof Block.Type

/** How the task's bot was found; null owner: none covers it, so it is to route. */
export const OwnerSource = Schema.Literals(["named", "project", "area"])

/** A task with what the server works out about it. */
export const TaskView = Schema.Struct({
  ...Task.fields,
  /** The bot that carries it after routing, or "you" when the lead it reached is his own. */
  carriedBy: Schema.NullOr(Schema.String),
  /** His: marked me, or carried by "you". Now's Only you and needs_me() draw from these. */
  yours: Schema.Boolean,
  carriedHow: Schema.NullOr(OwnerSource),
  blocks: Schema.Array(Block),
  /** Ids of open tasks that come after this one. */
  blocking: Schema.Array(Schema.String),
  overdue: Schema.Boolean,
  stale: Schema.Boolean,
  /** Plan › EXA › Acme · Client portal › Reports, as words. */
  where: Schema.String,
})
export type TaskView = typeof TaskView.Type

/** How often a rhythm wants a hit. A week runs Monday to Sunday. docs/design/plan-rhythms.md. */
export const Cadence = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("daily") }),
  /** n hits on any days of the week. */
  Schema.Struct({ kind: Schema.Literal("weekly"), times: Schema.Number }),
  /** On these weekdays, 0 Monday to 6 Sunday. */
  Schema.Struct({ kind: Schema.Literal("days"), days: Schema.Array(Schema.Number) }),
])
export type Cadence = typeof Cadence.Type

/** A rate to keep (Duolingo daily, LinkedIn 3/week). Not a task: a miss is a gap, not a debt. */
export const Rhythm = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  areaId: Schema.NullOr(Schema.String),
  cadence: Cadence,
  /** "daily", "3/week", "every Fri", "Mon Wed Fri": how it was said. */
  every: Schema.String,
  /** The bot named on it; null routes it as a task does (area lead, a bot or "you"). */
  owner: Schema.NullOr(Schema.String),
  paused: Schema.Boolean,
  archived: Schema.Boolean,
  createdAt: Schema.Number,
})
export type Rhythm = typeof Rhythm.Type

/** One day a rhythm was kept. At most one a day per rhythm. */
export const RhythmHit = Schema.Struct({
  rhythmId: Schema.String,
  day: Day,
  /** "owner", "duet", "bot:clem", "job:<id>". */
  by: Schema.String,
  at: Schema.Number,
  note: Schema.String,
})
export type RhythmHit = typeof RhythmHit.Type

/** A rhythm with what the server works out: who carries it, its mark, its streak and strip. */
export const RhythmView = Schema.Struct({
  ...Rhythm.fields,
  carriedBy: Schema.NullOr(Schema.String),
  /** Carried by "you". Now's Rhythms today draws from these. */
  yours: Schema.Boolean,
  health: Health,
  /** Days for daily, due days for on days, weeks met for weekly. */
  streak: Schema.Number,
  /** Today is a due day and has no hit yet. */
  dueToday: Schema.Boolean,
  doneToday: Schema.Boolean,
  /** This week so far: hits, and the hits it wants (the due days, or n). */
  week: Schema.Struct({ hits: Schema.Number, wants: Schema.Number, daysLeft: Schema.Number }),
  /** Daily and on days: the last 14 days, oldest first. */
  days: Schema.Array(
    Schema.Struct({ day: Day, state: Schema.Literals(["hit", "miss", "off", "open", "future"]) }),
  ),
  /** Weekly: the last 4 weeks, oldest first, each with its hits and what it wanted. */
  weeks: Schema.Array(Schema.Struct({ week: Day, hits: Schema.Number, wants: Schema.Number })),
})
export type RhythmView = typeof RhythmView.Type

/** A project's numbers, all from its tasks; each task counts as one. */
export const Pace = Schema.Struct({
  scope: Schema.Number,
  done: Schema.Number,
  /** Done per week, the mean of the last 4. */
  perWeek: Schema.Number,
  /** Added per week, the mean of the last 4. */
  growthPerWeek: Schema.Number,
  /** False below 3 weeks of history or 6 done in the last 4: no projection is drawn. */
  projected: Schema.Boolean,
  onPaceFor: Schema.NullOr(Day),
  /** The date if scope keeps growing; "never" when growth ≥ pace. */
  ifGrows: Schema.NullOr(Schema.String),
  /** The open blocker with over a third of what is left behind it. */
  heldUpBy: Schema.NullOr(
    Schema.Struct({ taskId: Schema.String, title: Schema.String, why: Schema.String }),
  ),
  /** 8 weeks, oldest first. */
  closedWeeks: Schema.Array(Schema.Number),
  overdueWeeks: Schema.Array(Schema.Number),
  /** One point per week since the project began: scope and done at that week's end. */
  burnup: Schema.Array(Schema.Struct({ week: Day, scope: Schema.Number, done: Schema.Number })),
})
export type Pace = typeof Pace.Type

/** A short written status: the mark, then what moved, what is next, what is in the way. */
export const ProjectUpdate = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  mark: Mark,
  moved: Schema.String,
  next: Schema.String,
  inTheWay: Schema.String,
  /** "owner" or "bot:eba". */
  by: Schema.String,
  at: Schema.Number,
})
export type ProjectUpdate = typeof ProjectUpdate.Type

/** Open tasks added up, and what blocks them. */
export const Counts = Schema.Struct({
  todo: Schema.Number,
  inProgress: Schema.Number,
  blocked: Schema.Number,
  blockedOnYou: Schema.Number,
  blockedOutside: Schema.Number,
  blockedByTask: Schema.Number,
  overdue: Schema.Number,
  toRoute: Schema.Number,
})
export type Counts = typeof Counts.Type

export const ProjectView = Schema.Struct({
  ...Project.fields,
  health: Health,
  /** Its lead after falling back to the area's. */
  ledBy: Schema.NullOr(Schema.String),
  counts: Counts,
  doneCount: Schema.Number,
  pace: Pace,
  latestUpdate: Schema.NullOr(ProjectUpdate),
  /** The next open task by due date, for the one-line "next:" summary. */
  next: Schema.NullOr(
    Schema.Struct({ taskId: Schema.String, title: Schema.String, due: Schema.NullOr(Day) }),
  ),
})
export type ProjectView = typeof ProjectView.Type

export const AreaView = Schema.Struct({
  ...Area.fields,
  health: Health,
  counts: Counts,
  closedWeeks: Schema.Array(Schema.Number),
})
export type AreaView = typeof AreaView.Type

/**
 * Everything Plan draws, in one answer: every area and project, every
 * milestone of an active project, every open task and those closed in the
 * last 30 days. The UI cuts it into lenses itself. `revision` grows on every
 * change, so a client refetches only when it moved.
 */
export const PlanSnapshot = Schema.Struct({
  revision: Schema.Number,
  today: Day,
  /** IANA zone used for calendar days on this server. */
  timeZone: Schema.optionalKey(Schema.String),
  areas: Schema.Array(AreaView),
  projects: Schema.Array(ProjectView),
  milestones: Schema.Array(Milestone),
  tasks: Schema.Array(TaskView),
  totals: Counts,
  /** Tasks closed per week across everything, 8 weeks, oldest first. */
  closedWeeks: Schema.Array(Schema.Number),
  overdueWeeks: Schema.Array(Schema.Number),
  lastReviewedAt: Schema.NullOr(Schema.Number),
  /** Rates to keep, not tasks: never in counts, pace or the Tasks lens. */
  rhythms: Schema.optionalKey(Schema.Array(RhythmView)),
  /** In the client lens, projects grouped across areas without repeating the project payload. */
  clients: Schema.optionalKey(
    Schema.Array(Schema.Struct({ client: Schema.String, projectIds: Schema.Array(Schema.String) })),
  ),
})
export type PlanSnapshot = typeof PlanSnapshot.Type

/** One row of Now's Slipping list, or of slipping(). */
export const Slip = Schema.Struct({
  /** This mark worsened since the carrying bot last read its brief. */
  new: Schema.optionalKey(Schema.Boolean),
  kind: Schema.Literals(["task", "project", "milestone"]),
  id: Schema.String,
  title: Schema.String,
  mark: Mark,
  reason: Schema.String,
  bot: Schema.NullOr(Schema.String),
  where: Schema.String,
})
export type Slip = typeof Slip.Type

/** What Now draws below the asks, and what needs_me() answers. */
export const NeedsMe = Schema.Struct({
  /** Open asks that hang on a task, with the task. Asks themselves are the Inbox's. */
  asks: Schema.Array(Schema.Struct({ askId: Schema.String, task: TaskView })),
  /** "Me" tasks due today, overdue, or starred this week. */
  onlyYou: Schema.Array(TaskView),
  /** Worst first, at most five. */
  slipping: Schema.Array(Slip),
  /** Open tasks with no area yet: written down, not filed. */
  toFile: Schema.optionalKey(Schema.Array(TaskView)),
  /** His rhythms due today and not yet kept. */
  rhythmsToday: Schema.optionalKey(Schema.Array(RhythmView)),
  /** "54 open · 16 in progress · 12 blocked · 4 to route". */
  rest: Counts,
})
export type NeedsMe = typeof NeedsMe.Type

/** The weekly review: seven short lists. */
export const Review = Schema.Struct({
  weekOf: Day,
  lastReviewedAt: Schema.NullOr(Schema.Number),
  delivered: Schema.Struct({
    closed: Schema.Number,
    byArea: Schema.Array(Schema.Struct({ areaId: Schema.String, closed: Schema.Number })),
    projects: Schema.Array(ProjectView),
    milestones: Schema.Array(Milestone),
  }),
  slipped: Schema.Array(TaskView),
  /** Each rhythm's week, misses first. */
  rhythms: Schema.optionalKey(Schema.Array(RhythmView)),
  stalled: Schema.Array(TaskView),
  toRoute: Schema.Array(TaskView),
  prune: Schema.Array(TaskView),
  updates: Schema.Array(ProjectUpdate),
  nextWeek: Schema.Array(
    Schema.Struct({ day: Day, text: Schema.String, kind: Schema.String, id: Schema.String }),
  ),
})
export type Review = typeof Review.Type

/** What a bot reads when it wakes: my_brief(). */
export const Brief = Schema.Struct({
  bot: Schema.String,
  covers: Schema.Array(Schema.String),
  carrying: Schema.Array(TaskView),
  unblocked: Schema.Array(TaskView),
  blockedOnYou: Schema.Array(TaskView),
  blockedOutside: Schema.Array(TaskView),
  /** Its "me" tasks: what to have ready for Stephan. */
  hisToDo: Schema.Array(TaskView),
  /** The rhythms it carries that are due today and not yet kept. */
  rhythmsDue: Schema.optionalKey(Schema.Array(RhythmView)),
  slipping: Schema.Array(Slip),
  stale: Schema.Array(TaskView),
  /** Projects it leads whose weekly update is due. */
  updatesDue: Schema.Array(Schema.Struct({ projectId: Schema.String, name: Schema.String })),
})
export type Brief = typeof Brief.Type

/** The thresholds the health rule and pruning use. One place, so they stay in step. */
export const planRules = {
  offTrackOverdueDays: 7,
  askWaitDays: 1,
  outsideStallDays: 7,
  quietDays: 14,
  staleDays: 30,
  projectionWeeks: 3,
  projectionDone: 6,
  heldUpShare: 1 / 3,
  slippingRows: 5,
} as const
