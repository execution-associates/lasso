import type { Chat } from "./chat.ts"
import type { PlanStore } from "./plan.ts"
import { planScheduleSettings } from "./server-settings.ts"

// DBOS can replay a step after a crash between delivery and checkpoint.
// Chat deduplicates by the stable firing id within each conversation.
export async function sendBriefs(
  plan: PlanStore,
  chat: Pick<Chat, "admin" | "store">,
  at: number,
  updates: boolean,
) {
  const settings = await planScheduleSettings(plan.db)
  if (!settings.enabled) return
  const time = updates ? settings.friday : settings.weekday
  const scheduled = new Intl.DateTimeFormat("en-GB", {
    timeZone: settings.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at)
  if (scheduled !== time) return
  const bots = await plan.pendingBriefs()
  if (!bots.length) return
  const admin = await chat.admin()
  const text = updates
    ? "Plan · Call my_brief(), work your list and write this week's due updates with post_update."
    : "Plan · Call my_brief() and work your list. Only newly worse slips are marked new."
  const results = await Promise.allSettled(
    bots.map((bot) =>
      chat.store.sendMessage(
        admin,
        bot,
        text,
        `plan-brief-${updates ? "updates" : "weekday"}-${at}`,
      ),
    ),
  )
  const failed = results.find((r) => r.status === "rejected")
  if (failed) throw failed.reason
}
