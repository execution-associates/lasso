// Times as the UI says them. Every function takes `now`, so a view stays a
// function of its model and the elapsed counters tick with it.

const pad = (n: number) => String(n).padStart(2, "0")

/** How long something has run: `42s`, `4m 12s`, `1h 05m`. */
export const elapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours}h ${pad(minutes)}m`
  if (minutes > 0) return `${minutes}m ${pad(seconds)}s`
  return `${seconds}s`
}

/** How long ago, in the fewest words: `now`, `12m`, `3h`, `2d`. */
export const ago = (now: number, at: number): string => {
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/** The same, as a sentence ends: `12 minutes ago`. */
export const agoLong = (now: number, at: number): string => {
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? "yesterday" : `${days} days ago`
}

/** A time of day, `08:30`, in the browser's zone. */
export const clock = (at: number): string => {
  const date = new Date(at)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

/** When a job runs next, as a person reads it: `Today 16:00`, `Monday 08:30`. */
export const when = (now: number, at: number): string => {
  const date = new Date(at)
  const today = new Date(now)
  const sameDay = date.toDateString() === today.toDateString()
  const tomorrow = new Date(now + 86400000).toDateString() === date.toDateString()
  const day = sameDay
    ? "Today"
    : tomorrow
      ? "Tomorrow"
      : (days[date.getDay()] ?? date.toDateString())
  return `${day} ${clock(at)}`
}

const weekdayNames: Record<string, string> = {
  "0": "Sundays",
  "1": "Mondays",
  "2": "Tuesdays",
  "3": "Wednesdays",
  "4": "Thursdays",
  "5": "Fridays",
  "6": "Saturdays",
}

/**
 * A cron expression in words where it is a common one; else as written.
 * Extends packages/ui/src/domain/schedule.ts's `describeCron` with single weekdays.
 */
export const describeCron = (cron: string): string => {
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) return cron
  const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string]
  if (day !== "*" || month !== "*") return cron
  const plain = /^\d{1,2}$/
  if (weekday === "*" && hour === "*") {
    if (minute === "*") return "Every minute"
    const step = /^\*\/(\d{1,2})$/.exec(minute)
    if (step) return `Every ${step[1]} minutes`
  }
  if (weekday === "*" && minute === "0") {
    if (hour === "*") return "Every hour"
    const step = /^\*\/(\d{1,2})$/.exec(hour)
    if (step) return `Every ${step[1]} hours`
  }
  if (plain.test(minute) && plain.test(hour)) {
    const at = `${pad(Number(hour))}:${pad(Number(minute))}`
    if (weekday === "*") return `Every day at ${at}`
    if (weekday === "1-5") return `Every weekday at ${at}`
    const named = weekdayNames[weekday]
    if (named) return `${named} at ${at}`
  }
  return cron
}

/**
 * The cron a plain-English schedule means, for the few phrasings the form
 * offers: `every weekday at 8:30`, `every 15 minutes`, `fridays at 16:00`.
 */
export const cronOfWords = (text: string): string | null => {
  const words = text.trim().toLowerCase()
  if (/^(\S+\s+){4}\S+$/.test(words) && /^[\d*/,\- ]+$/.test(words)) return words
  const every = /^every (\d{1,2}) (minutes?|hours?)$/.exec(words)
  if (every) {
    const n = Number(every[1])
    return every[2]!.startsWith("minute") ? `*/${n} * * * *` : `0 */${n} * * *`
  }
  if (words === "every hour" || words === "hourly") return "0 * * * *"
  const at =
    /^(every day|daily|every weekday|weekdays|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays)( at)? (\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(
      words,
    )
  if (!at) return null
  let hour = Number(at[3])
  const minute = Number(at[4] ?? "0")
  if (at[5] === "pm" && hour < 12) hour += 12
  if (at[5] === "am" && hour === 12) hour = 0
  if (hour > 23 || minute > 59) return null
  const which = at[1]!
  const weekday =
    which === "every day" || which === "daily"
      ? "*"
      : which === "every weekday" || which === "weekdays"
        ? "1-5"
        : String(
            [
              "sundays",
              "mondays",
              "tuesdays",
              "wednesdays",
              "thursdays",
              "fridays",
              "saturdays",
            ].indexOf(which),
          )
  return `${minute} ${hour} * * ${weekday}`
}

/** The next time a simple cron fires after `now`, or null for one this cannot read. */
export const nextFire = (cron: string, now: number): number | null => {
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) return null
  const [minute, hour, , , weekday] = fields as [string, string, string, string, string]
  const step = /^\*\/(\d+)$/
  const start = new Date(now)
  start.setSeconds(0, 0)
  for (let i = 1; i <= 60 * 24 * 8; i += 1) {
    const at = new Date(start.getTime() + i * 60000)
    const okMinute =
      minute === "*" ||
      (step.test(minute) && at.getMinutes() % Number(step.exec(minute)![1]) === 0) ||
      Number(minute) === at.getMinutes()
    const okHour =
      hour === "*" ||
      (step.test(hour) && at.getHours() % Number(step.exec(hour)![1]) === 0) ||
      Number(hour) === at.getHours()
    const day = at.getDay()
    const okDay =
      weekday === "*" || (weekday === "1-5" ? day >= 1 && day <= 5 : Number(weekday) === day)
    if (okMinute && okHour && okDay) return at.getTime()
  }
  return null
}
