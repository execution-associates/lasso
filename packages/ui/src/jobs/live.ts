// The rail's view of Jobs: the runs going or waiting, and how many failed in
// the last day. Read every few seconds while the page is in view (App.ts).
import { Command, Component } from "@effect/ui"
import { Effect } from "effect"
import { AppMessage } from "../messages.ts"
import { listRuns } from "./client.ts"

export const LoadJobRuns = Command.make("jobs/LoadJobRuns", {}, () =>
  Effect.promise(async () => {
    const [live, failed] = await Promise.all([
      listRuns({ live: true }),
      listRuns({ status: "failed", since: Date.now() - 86400_000, limit: 100 }),
    ])
    // A throne without jobs (an older one) answers 404: the rail stays as it was.
    return live.ok
      ? AppMessage.LoadedJobRuns({
          live: live.value.runs,
          failed: failed.ok ? failed.value.runs.length : 0,
        })
      : Component.noop
  }),
)
