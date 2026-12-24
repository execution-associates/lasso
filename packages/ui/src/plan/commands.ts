// The app's Plan requests, as commands: the snapshot, what Now draws, and a
// change to one task. Each answers with an AppMessage.
import { Command } from "@effect/ui"
import { Effect, Schema } from "effect"
import { AppMessage } from "../messages.ts"
import {
  getNeedsMe,
  getPlan,
  logHit,
  RhythmChange,
  sendToDuet,
  updateRhythm,
  TaskChange,
  updateTask,
  updateTasks,
} from "./client.ts"

export const LoadPlan = Command.make("plan/LoadPlan", {}, () =>
  Effect.promise(async () => {
    const got = await getPlan()
    return got.ok
      ? AppMessage.LoadedPlan({ plan: got.value })
      : AppMessage.FailedPlan({ status: got.status, reason: got.reason })
  }),
)

export const LoadNeedsMe = Command.make("plan/LoadNeedsMe", {}, () =>
  Effect.promise(async () => {
    const got = await getNeedsMe()
    return got.ok
      ? AppMessage.LoadedNeedsMe({ needsMe: got.value })
      : AppMessage.FailedPlan({ status: got.status, reason: got.reason })
  }),
)

export const PatchTask = Command.make(
  "plan/PatchTask",
  { args: { id: Schema.String, change: TaskChange } },
  ({ id, change }) =>
    Effect.promise(async () => {
      const got = await updateTask(id, change)
      return got.ok
        ? AppMessage.WrotePlan({ said: got.value.said })
        : AppMessage.FailedPlanWrite({ reason: got.reason })
    }),
)

/** Today's hit on a rhythm, or taken back. */
export const LogHit = Command.make(
  "plan/LogHit",
  { args: { id: Schema.String, undo: Schema.Boolean, day: Schema.optionalKey(Schema.String) } },
  ({ id, undo, day }) =>
    Effect.promise(async () => {
      const got = await logHit(id, {
        ...(undo ? { undo } : {}),
        ...(day === undefined ? {} : { day }),
      })
      return got.ok
        ? AppMessage.LoggedHit({
            id,
            undo,
            said: day === undefined ? got.value.said : "",
            ...(day === undefined ? {} : { day }),
          })
        : AppMessage.FailedPlanWrite({ reason: got.reason })
    }),
)

/** A rhythm paused, counted again or archived from its menu. */
export const ChangeRhythm = Command.make(
  "plan/ChangeRhythm",
  { args: { id: Schema.String, change: RhythmChange } },
  ({ id, change }) =>
    Effect.promise(async () => {
      const got = await updateRhythm(id, change)
      return got.ok
        ? AppMessage.WrotePlan({ said: got.value.said })
        : AppMessage.FailedPlanWrite({ reason: got.reason })
    }),
)

/** How long a pressed ring shows its check before the row leaves and throne is told. */
export const settleMs = 1000

/** The moment a done row stays, struck through, before it leaves. */
export const SettleTask = Command.make(
  "plan/SettleTask",
  { args: { id: Schema.String } },
  ({ id }) => Effect.sleep(`${settleMs} millis`).pipe(Effect.as(AppMessage.SettledTask({ id }))),
)

const Restore = Schema.Array(Schema.Struct({ id: Schema.String, change: TaskChange }))

/**
 * One change to one task or to several (update_tasks), with each task's way
 * back for the notice's Undo. `words` say it when throne says nothing.
 */
export const PatchTasks = Command.make(
  "plan/PatchTasks",
  {
    args: {
      ids: Schema.Array(Schema.String),
      change: TaskChange,
      restore: Restore,
      words: Schema.String,
    },
  },
  ({ ids, change, restore, words }) =>
    Effect.promise(async () => {
      const got =
        ids.length === 1 ? await updateTask(ids[0]!, change) : await updateTasks(ids, change)
      return got.ok
        ? AppMessage.WroteTasks({ said: got.value.said || words, restore })
        : AppMessage.FailedPlanWrite({ reason: got.reason })
    }),
)

/** A message about a task to Duet (send_to_duet, from throne); the sample Plan sends nothing. */
export const SendToDuet = Command.make(
  "plan/SendToDuet",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(async () => {
      const got = await sendToDuet(text)
      return got.ok
        ? AppMessage.SentTaskMessage({ said: got.value.said })
        : AppMessage.FailedTaskMessage({ reason: got.reason })
    }),
)
