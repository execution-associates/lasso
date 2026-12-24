import { Schema as S } from "effect"
import { Mark, TaskStatus, ProjectState, planRules } from "../../protocol/src/plan.ts"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { gatewayContext } from "./gateway/http.ts"
import { plus } from "./plan-capture.ts"
import { needsMe, planOwner } from "./plan-derive.ts"
import type { Gateway } from "./gateway/catalog.ts"
import { readReminders } from "./plan-reminders.ts"
import type { PlanStore } from "./plan.ts"
const opt = S.optionalKey,
  str = opt(S.String),
  nullable = opt(S.NullOr(S.String)),
  strings = opt(S.Array(S.String)),
  flag = opt(S.Union([S.Boolean, S.Literals(["1", "0", "true", "false"])]))
const rhythmFields = { area: nullable, owner: nullable }
const rhythmInput = S.Struct({
  ...rhythmFields,
  id: str,
  name: str,
  every: str,
  paused: opt(S.Boolean),
  archived: opt(S.Boolean),
})
export type RhythmInput = typeof rhythmInput.Type
const taskFields = {
  where: str,
  areaId: nullable,
  projectId: nullable,
  milestoneId: nullable,
  notes: str,
  status: opt(TaskStatus),
  due: nullable,
  starred: opt(S.Boolean),
  me: opt(S.Boolean),
  owner: nullable,
  repeat: nullable,
  agent: nullable,
  after: opt(S.Union([S.String, S.Array(S.String)])),
  outside: opt(S.NullOr(S.Struct({ who: S.String, nudgeOn: nullable }))),
}
const taskInput = S.Struct({ ...taskFields, note: str, id: str, title: str, text: str })
export type TaskInput = typeof taskInput.Type
const filters = S.Struct({
  text: str,
  where: str,
  owner: str,
  status: opt(TaskStatus),
  blocked: opt(S.Literals(["you", "outside", "task", "any"])),
  due: opt(S.Literals(["overdue", "today", "week", "none"])),
  stale: flag,
  me: flag,
})
export type TaskFilter = typeof filters.Type
const areaFields = {
  private: opt(S.Boolean),
  seenBy: strings,
  aliases: strings,
  lead: nullable,
  repos: strings,
  position: opt(S.Number),
  archived: opt(S.Boolean),
}
const projectFields = {
  client: nullable,
  target: nullable,
  lead: nullable,
  repos: strings,
  state: opt(ProjectState),
  note: str,
}
const milestone = { due: nullable, position: opt(S.Number) }
const actor = () => {
  const caller = gatewayContext.getStore()
  return caller?.principal ?? (caller?.client === "Duet" ? "Duet" : "owner")
}
export function planActions(
  plan: PlanStore,
  repoOf: (address: string) => string | undefined = () => undefined,
  gateway?: Pick<Gateway, "callTool">,
  /** The person's whole Inbox, agents' and bots' asks (the inbox tool's entries). */
  inbox?: () => Promise<ReadonlyArray<unknown>>,
): readonly ThroneAction[] {
  return [
    action({
      name: "import_reminders",
      method: "POST",
      path: "plan/import-reminders",
      strict: true,
      description:
        "Import open Apple Reminders except the Reminders list. Leaves Apple unchanged. Pass undo with a runId within seven days to remove untouched imports. Owner only.",
      input: S.Struct({ undo: str }),
      run: async ({ undo }) => {
        const who = actor()
        if (!planOwner(who)) throw new ActionError("Only the owner can import reminders", 403)
        if (undo !== undefined) return plan.undoReminders(undo, who)
        if (!gateway) throw new ActionError("Reminders gateway unavailable", 503)
        return plan.importReminders(await readReminders(gateway, gatewayContext.getStore()), who)
      },
    }),
    action({
      name: "plan",
      method: "GET",
      path: "plan",
      description:
        "See areas, projects, milestones and tasks with health and blockers. Limit at to a name or id, or by client to client projects.",
      input: S.Struct({ at: str, by: opt(S.Literals(["area", "client"])) }),
      run: async ({ at, by }) => (await plan.read(at, by, actor())).snapshot,
    }),
    action({
      name: "needs_me",
      method: "GET",
      path: "plan/needs-me",
      description:
        "What needs my attention? inbox: everything in the Throne Inbox, every open ask from agents and bots (answer with inbox_answer, dismiss with inbox_drop); then my tasks and rhythms today, tasks to file, and the five worst slips. asks are the plan's tasks blocked on me.",
      run: async () => {
        const who = actor()
        const mine = needsMe(await plan.read(undefined, undefined, who))
        if (!inbox || !planOwner(who)) return mine
        // The plan answers even when the asks cannot be read.
        const items = await inbox().catch(() => undefined)
        return items ? { inbox: { count: items.length, items }, ...mine } : mine
      },
    }),
    action({
      name: "slipping",
      method: "GET",
      path: "plan/slipping",
      description:
        "List the worst five late or stalled tasks, milestones and projects, with reasons and responsible bots.",
      input: S.Struct({ window: opt(S.Literals(["today", "week"])) }),
      run: async ({ window }) => {
        const { slips, views, snapshot } = await plan.read(undefined, undefined, actor())
        const end = window === "week" ? plus(snapshot.today, 6) : snapshot.today
        return slips
          .filter(
            (s) =>
              !window ||
              s.kind !== "task" ||
              !views.some((t) => t.id === s.id && t.due && t.due > end),
          )
          .slice(0, planRules.slippingRows)
      },
    }),
    action({
      name: "get_bot_day",
      method: "GET",
      path: "plan/bots/:name/today",
      description:
        "Read the tasks a bot added, started and closed today and the asks it opened, optionally in one project, plus its rhythms due today.",
      input: S.Struct({ name: S.String, projectId: str }),
      run: ({ name, projectId }) => {
        const who = actor()
        if (!planOwner(who) && who !== `bot:${name}`)
          throw new ActionError("You can read only your own bot day.", 403)
        return plan.botDay(name, projectId, who)
      },
    }),
    action({
      name: "my_brief",
      method: "GET",
      path: "plan/brief",
      description:
        "Read your tasks, rhythms due today, waits and slips. Marks newly unblocked tasks and worse slips as seen. Consider asking only for slips marked new. Only the owner can name a bot.",
      input: S.Struct({ bot: str }),
      run: ({ bot }) => {
        const who = actor()
        if (who.startsWith("bot:") && bot === undefined) bot = who.slice(4)
        if (!bot?.trim()) throw new ActionError("Name the bot for this brief")
        if (!planOwner(who) && who !== `bot:${bot}`)
          throw new ActionError("Read only your own brief", 403)
        return plan.brief(bot)
      },
    }),
    action({
      name: "list_rhythms",
      method: "GET",
      path: "plan/rhythms",
      description:
        "See recurring rhythms, streaks and progress, optionally by area name, alias or id.",
      input: S.Struct({ area: str }),
      run: ({ area }) => plan.listRhythms(area, actor()),
    }),
    action({
      name: "add_rhythm",
      method: "POST",
      path: "plan/rhythms",
      strict: true,
      description:
        "Track a habit where missed days do not pile up. Use daily, every day, 3/week, 3 times a week, every Fri, Mon Wed Fri or weekdays. Give an area by name, alias or id, or omit it for no area. Owner defaults to its area lead.",
      input: S.Struct({ name: S.String, every: S.String, ...rhythmFields }),
      run: (input) => plan.rhythm(input, actor()),
    }),
    action({
      name: "update_rhythm",
      method: "PATCH",
      path: "plan/rhythms/:id",
      strict: true,
      description:
        "Change a rhythm by id. Pause or archive it, change its cadence with every, or clear area or owner with null.",
      input: S.Struct({ ...rhythmInput.fields, id: S.String }),
      run: (input) => plan.rhythm(input, actor()),
    }),
    action({
      name: "log_hit",
      method: "POST",
      path: "plan/rhythms/:rhythm/hits",
      strict: true,
      description:
        '“Did my Duolingo” → log_hit({rhythm:"duolingo"}). Use a name or id. Defaults to today, or give YYYY-MM-DD. One hit per day. Set undo to take it back. Returns the updated streak. Bots can log only their own rhythms.',
      input: S.Struct({ rhythm: S.String, day: str, note: str, undo: opt(S.Boolean) }),
      run: (input) => plan.logHit(input, actor()),
    }),
    action({
      name: "add_task",
      method: "POST",
      path: "plan/tasks",
      strict: true,
      description:
        "Capture a task, e.g. “Book venue #meetup fri ! @me after deposit”. ! stars, @bot assigns, @me needs you in person. Explicit fields override text. Without a sure match it stays in No area.",
      input: S.Struct({ text: S.String, ...taskFields }),
      run: (input) => {
        const who = actor()
        return plan.task(input, who, who.startsWith("agent:") ? repoOf(who.slice(6)) : undefined)
      },
    }),
    action({
      name: "update_task",
      method: "PATCH",
      path: "plan/tasks/:id",
      strict: true,
      description:
        "Append a dated line with note. Change a task by id or words from its open title. Move with where, wait with after or outside, clear outside or due with null. Repeat every Friday, every N days/weeks/months or monthly on the 1st.",
      input: S.Struct({ id: S.String, title: str, note: str, ...taskFields }),
      run: (input) => plan.task(input, actor()),
    }),
    action({
      name: "update_tasks",
      method: "PATCH",
      path: "plan/tasks",
      strict: true,
      description:
        "Edit tasks together by id. Use keep to defer pruning for 30 days, or status cancelled to prune.",
      input: S.Struct({ ids: S.Array(S.String), title: str, ...taskFields, keep: opt(S.Boolean) }),
      run: ({ ids, ...patch }) => plan.bulk(ids, patch, actor()),
    }),
    action({
      name: "review",
      method: "GET",
      path: "plan/review",
      description:
        "Review this week's delivery, slips, stalled waits, routing, pruning, written updates and upcoming dates.",
      run: () => plan.review(actor()),
    }),
    action({
      name: "mark_reviewed",
      method: "POST",
      path: "plan/review",
      description: "Mark the weekly review read through now.",
      run: () => {
        if (!planOwner(actor()))
          throw new ActionError("Only the owner can mark the review read", 403)
        return plan.markReviewed()
      },
    }),
    action({
      name: "post_update",
      method: "POST",
      path: "plan/projects/:id/updates",
      strict: true,
      description:
        "Write a project update as owner or lead. Provide moved, next and inTheWay, or text with lines labelled Moved:, Next:, In the way:. Unlabelled text stays in moved. Mark defaults to project health.",
      input: S.Struct({
        id: S.String,
        mark: opt(Mark),
        moved: str,
        next: str,
        inTheWay: str,
        text: str,
      }),
      run: ({ id, ...input }) => plan.postUpdate(id, input, actor()),
    }),
    action({
      name: "list_updates",
      method: "GET",
      path: "plan/projects/:id/updates",
      description: "List written project updates, latest first.",
      input: S.Struct({ id: S.String }),
      run: ({ id }) => plan.updates(id, actor()),
    }),
    action({
      name: "get_task",
      method: "GET",
      path: "plan/tasks/:id",
      description:
        "Read one task by id or words in its open title, with history and the tasks it blocks.",
      input: S.Struct({ id: S.String }),
      run: ({ id }) => plan.get(id, actor()),
    }),
    action({
      name: "list_tasks",
      method: "GET",
      path: "plan/tasks",
      description:
        "Search titles and notes with text. Find open tasks by area, project, bot, blocker, due day, stale or needing you in person. Set status to include only that status, including done or cancelled.",
      input: filters,
      run: (input) => plan.list(input, actor()),
    }),
    action({
      name: "add_area",
      method: "POST",
      path: "plan/areas",
      description:
        "Create an area. Set lead to you or a bot name, private to restrict access and seenBy to list bots with access.",
      input: S.Struct({ ...areaFields, name: S.String }),
      run: (i) => plan.area(i, actor()),
    }),
    action({
      name: "update_area",
      method: "PATCH",
      path: "plan/areas/:id",
      description:
        "Rename an area, change lead (you or a bot), private, seenBy, aliases or repositories, or archive it.",
      input: S.Struct({ ...areaFields, id: S.String, name: str }),
      run: (i) => plan.area(i, actor()),
    }),
    action({
      name: "add_project",
      method: "POST",
      path: "plan/projects",
      description:
        "Create a deliverable. Supply area by name or alias, or areaId by id. Client, target day, lead and repositories are optional.",
      input: S.Struct({ ...projectFields, name: S.String, areaId: str, area: str }),
      run: ({ area, areaId, ...fields }) => {
        if (area !== undefined && areaId !== undefined)
          throw new ActionError("Give either area or areaId")
        return plan.project({ ...fields, areaId: areaId ?? area ?? "" }, actor())
      },
    }),
    action({
      name: "update_project",
      method: "PATCH",
      path: "plan/projects/:id",
      description: "Change a project or mark it delivered, cancelled or active.",
      input: S.Struct({ ...projectFields, name: str, id: S.String }),
      run: (i) => plan.project(i, actor()),
    }),
    action({
      name: "add_milestone",
      method: "POST",
      path: "plan/milestones",
      description: "Add a dated checkpoint. Supply project by name or words, or projectId by id.",
      input: S.Struct({ ...milestone, name: S.String, projectId: str, project: str }),
      run: ({ project, projectId, ...fields }) => {
        if (project !== undefined && projectId !== undefined)
          throw new ActionError("Give either project or projectId")
        return plan.milestone({ ...fields, projectId: projectId ?? project ?? "" }, actor())
      },
    }),
    action({
      name: "update_milestone",
      method: "PATCH",
      path: "plan/milestones/:id",
      description: "Rename, reschedule, reorder or remove an empty milestone.",
      input: S.Struct({ ...milestone, id: S.String, name: str, remove: opt(S.Boolean) }),
      run: (i) => plan.milestone(i, actor()),
    }),
  ]
}
