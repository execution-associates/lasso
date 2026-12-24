import { Schema as S } from "effect"
import { ActionError } from "./actions.ts"
import type { Gateway } from "./gateway/catalog.ts"
import { object } from "./gateway/protocol.ts"
import { owner, type Caller } from "./gateway/registry.ts"

const Lists = S.Struct({ lists: S.Array(S.Struct({ id: S.String, name: S.String })) })
const Reminder = S.Struct({
  id: S.String,
  title: S.String,
  notes: S.optionalKey(S.NullOr(S.String)),
  due: S.optionalKey(S.NullOr(S.String)),
  all_day: S.optionalKey(S.Boolean),
  flagged: S.optionalKey(S.Boolean),
  priority: S.optionalKey(S.String),
  completed: S.Boolean,
})
const Page = S.Struct({ reminders: S.Array(Reminder), total: S.optionalKey(S.Number) })
export type ReminderRow = typeof Reminder.Type & { list: string }

// Finish reading all lists before starting a database transaction. A failed
// read or a truncated result must never look like a successful import.
export async function readReminders(gateway: Pick<Gateway, "callTool">, caller: Caller = owner) {
  async function read(tool: "list_lists" | "list_reminders", args: Record<string, unknown>) {
    const reply = object(
      await gateway
        .callTool(caller, "apple-reminders", tool, { arguments: args })
        .catch((error: unknown) => {
          // No connector named apple-reminders: say so, not "unknown gateway server".
          if (error instanceof ActionError && error.status === 404)
            throw new ActionError(
              "Apple Reminders is not connected to throne's gateway (apple-reminders). Nothing imported.",
              503,
            )
          throw error
        }),
    )
    if (reply.isError) throw new ActionError("Could not read Apple Reminders.", 502)
    if (reply.structuredContent) return reply.structuredContent
    const text = Array.isArray(reply.content) && object(reply.content[0]).text
    if (typeof text !== "string") throw new ActionError("Missing Reminders data.", 502)
    return JSON.parse(text) as unknown
  }
  const { lists } = S.decodeUnknownSync(Lists)(await read("list_lists", {}))
  const result: ReminderRow[] = []
  for (const list of lists) {
    if (list.name.trim().toLowerCase() === "reminders") continue
    const page = S.decodeUnknownSync(Page)(
      await read("list_reminders", { list: list.id, status: "open", limit: 1000 }),
    )
    if ((page.total ?? 0) > page.reminders.length)
      throw new ActionError(`Reminders returned only part of ${list.name}. Nothing imported.`, 502)
    for (const r of page.reminders) if (!r.completed) result.push({ ...r, list: list.name.trim() })
  }
  return result
}
