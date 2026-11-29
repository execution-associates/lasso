// Turns the bot migration's dated crons back into one-offs:
// `bun scripts/one-off-jobs.ts [--apply]`. The migration had no once_at, so
// each future one-off became a cron naming its date (`0 9 30 11 *`), which
// would fire again a year on. A job whose cron names one minute, hour, day
// and month (any weekday) gets once_at = its first fire after it was made,
// and its cron cleared; its message and command are not touched. A webhook
// job is left alone (the migration gave each a disabled `0 0 1 1 *` because a
// cron was required), and so is a disabled one. A dated cron whose time has
// passed is only reported: a one-off cannot be set in the past. Without
// --apply it changes nothing. LASSO_NEXT_URL names this lasso (default
// http://127.0.0.1:8390).
import { datedCronAt } from "../packages/chat/server/src/cron.ts"

const apply = process.argv.includes("--apply")
const next = process.env.LASSO_NEXT_URL ?? "http://127.0.0.1:8390"

interface Job {
  id: string
  name: string
  cron: string
  once_at?: string
  time_zone: string
  enabled: boolean
  webhook: boolean
  created_at: string
}

const get = async <T>(path: string): Promise<T> => {
  const answer = await fetch(`${next}${path}`)
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`)
  return (await answer.json()) as T
}

const { bots } = await get<{ bots: { name: string }[] }>("/api/chat/bots")
const now = Date.now()
for (const bot of bots) {
  const { jobs } = await get<{ jobs: Job[] }>(`/api/chat/bots/${encodeURIComponent(bot.name)}/jobs`)
  for (const job of jobs) {
    if (job.once_at !== undefined) continue
    const at = datedCronAt(job.cron, job.time_zone, Date.parse(job.created_at) - 1)
    if (at === undefined) continue
    const line = `${bot.name} ${job.name} '${job.cron}' ${job.time_zone}`
    if (job.webhook || !job.enabled) {
      console.log(`left    ${line}: ${job.webhook ? "a webhook job" : "disabled"}`)
      continue
    }
    const once_at = new Date(at).toISOString()
    if (at <= now) {
      console.log(`passed  ${line}: was due ${once_at}; left as it is`)
      continue
    }
    if (!apply) {
      console.log(`would   ${line} -> once_at ${once_at}`)
      continue
    }
    const answer = await fetch(`${next}/api/chat/jobs/${encodeURIComponent(job.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ once_at }),
    })
    const body = (await answer.json()) as { job?: Job; error?: { message?: string } }
    console.log(
      answer.ok
        ? `once    ${line} -> once_at ${body.job?.once_at}`
        : `FAILED  ${line}: ${body.error?.message ?? answer.status}`,
    )
  }
}
