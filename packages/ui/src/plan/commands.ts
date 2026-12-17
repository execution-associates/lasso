// The app's Plan requests, as commands: the snapshot, what Now draws, and a
// change to one task. Each answers with an AppMessage.
import { Command } from "@effect/ui"
import { Effect, Schema } from "effect"
import { AppMessage } from "../messages.ts"
import { getNeedsMe, getPlan, logHit, TaskChange, updateTask } from "./client.ts"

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
  { args: { id: Schema.String, undo: Schema.Boolean } },
  ({ id, undo }) =>
    Effect.promise(async () => {
      const got = await logHit(id, undo ? { undo } : {})
      return got.ok
        ? AppMessage.LoggedHit({ id, undo, said: got.value.said })
        : AppMessage.FailedPlanWrite({ reason: got.reason })
    }),
)
