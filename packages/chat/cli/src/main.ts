#!/usr/bin/env bun
/**
 * `chat`: the admin CLI. It connects to lasso's database (chat's tables live
 * there): the Postgres server at `LASSO_DATABASE_URL`, else the one
 * `/etc/lasso.env` names, as lasso does. Whoever can reach the database,
 * which only lasso's user can, is the administrator; there is no admin route
 * to guard.
 * A running lasso sees every change on its next request.
 *
 * A token is printed once, on stdout, when it is made. Nothing else ever
 * shows one.
 */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ApiError, connectDb, type Db, Store } from "@lasso/chat-server"

/** Lasso's state folder: the same default lasso uses. */
const STATE = (() => {
  if (process.env.LASSO_STATE_DIR) return process.env.LASSO_STATE_DIR
  const state = join(homedir(), ".lasso", "state")
  // An install whose state is still in ~/.lasso/next (store.ts in lasso's server).
  const earlier = join(homedir(), ".lasso", "next")
  // What lasso keeps there, whichever database it is on (store.ts in lasso's server).
  const holds = (d: string) =>
    ["lasso.db", "pg", "bot-keys", "attachments", "alert-secrets.key"].some((name) =>
      existsSync(join(d, name)),
    )
  return !holds(state) && holds(earlier) ? earlier : state
})()

/** Lasso's database: `LASSO_DATABASE_URL`, else the line in /etc/lasso.env. */
const databaseUrl = (): string | undefined => {
  const given = process.env.LASSO_DATABASE_URL?.trim()
  if (given) return given
  try {
    const line = readFileSync("/etc/lasso.env", "utf8")
      .split("\n")
      .findLast((one) => one.startsWith("LASSO_DATABASE_URL="))
    return (
      line
        ?.slice("LASSO_DATABASE_URL=".length)
        .trim()
        .replace(/^"(.*)"$/, "$1") || undefined
    )
  } catch {
    return undefined
  }
}

const USAGE = `usage: chat <command>

  person add <name>                     add a person; prints their id
  person disable|enable <person>        stop or restore a person's access
  bot add <name>                        add a bot; prints its token ONCE
  bot token <name>                      replace a bot's token; prints the new one ONCE
  bot relay <name> on|off               relay the bot's tool-use approvals to its owner's inbox
  bot rm <name>                         delete a bot and everything that was its
  grant <person> <bot> [--owner]        let a person talk to a bot (--owner: they are its owner)
  revoke <person> <bot>                 take a bot away from a person
  device add <person> [label]           pair a device; prints its token ONCE
  device revoke <device-id>             sign a device out
  job list [<bot>]                      a bot's jobs, or every bot's
  job add <bot> <name> --cron "<five fields>" --tz <IANA zone> --message "<prompt>" [--disabled]
          [--command "<shell line>" [--timeout <seconds>]]
                                        add a scheduled prompt, or with --command a watch: a
                                        command the bot's channel runs; the zone is required
  job rm <bot> <job>                    delete a job, by name or id
  job run <bot> <job>                   fire a job now (the bot's channel must be connected)
  admin-token                           make or replace the Admin API's token; prints it ONCE
                                        (lasso serves no Admin API: it calls chat in-process)
  list                                  people, bots, grants and devices (never tokens)

<person> is a person's id, or their name when it is unique.
The database is lasso's: the Postgres server at $LASSO_DATABASE_URL, else the one /etc/lasso.env
names (its password in ~/.pgpass). Attachments are in $LASSO_CHAT_DATA (default: lasso's state
folder, $LASSO_STATE_DIR or ~/.lasso/state).`

async function main(argv: string[]): Promise<number> {
  // These take the next argument; every other flag stands alone.
  const flags = new Set<string>()
  const values: Record<string, string> = {}
  const args: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (VALUE_FLAGS.has(arg)) {
      const value = argv[++i]
      if (value === undefined) {
        console.error(USAGE)
        return 2
      }
      values[arg] = value
    } else if (arg.startsWith("--")) flags.add(arg)
    else args.push(arg)
  }
  const [a, b, c, d] = args
  if (!a || flags.has("--help")) {
    console.log(USAGE)
    return a ? 0 : 2
  }
  const need = (value: string | undefined): string => {
    if (!value) throw new UsageError()
    return value
  }
  const url = databaseUrl()
  if (!url) {
    console.error("chat: LASSO_DATABASE_URL is not set, and /etc/lasso.env names no database")
    return 1
  }
  let db: Db
  try {
    db = await connectDb(url, 1)
  } catch (err) {
    console.error(`chat: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
  const store = new Store(db, {
    dataDir: process.env.LASSO_CHAT_DATA || STATE,
  })
  try {
    switch (`${a} ${ONE_WORD.has(a) ? "" : (b ?? "")}`.trim()) {
      case "person add": {
        const p = await store.addPerson(need(c))
        console.log(`person ${p.id} ${p.name}`)
        return 0
      }
      case "person disable":
      case "person enable":
        await store.setPersonDisabled(need(c), b === "disable")
        console.log(`person ${c} ${b}d`)
        return 0
      case "bot add": {
        const bot = await store.addBot(need(c))
        console.log(`bot ${bot.id} ${bot.name}`)
        console.log(`LASSO_CHAT_TOKEN=${bot.token}`)
        console.error("This token is shown once. Put it in the bot's environment.")
        return 0
      }
      case "bot token": {
        const { token } = await store.rotateBotToken(need(c))
        console.log(`LASSO_CHAT_TOKEN=${token}`)
        console.error("This token is shown once. The bot's old token no longer works.")
        return 0
      }
      case "bot relay": {
        if (d !== "on" && d !== "off") throw new UsageError()
        await store.setPermissionRelay(need(c), d === "on")
        console.log(`bot ${c} permission relay ${d}`)
        if (d === "on") {
          console.error(
            "Whoever answers in the owner's inbox now approves this bot's tool use. It takes effect when the bot's channel next starts.",
          )
        }
        return 0
      }
      case "bot rm":
        await store.deleteBot(need(c))
        console.log(`bot ${c} deleted`)
        return 0
      case "job list": {
        const bots = c ? [await store.botByName(c)] : (await store.overview()).bots
        const jobs = []
        for (const bot of bots) jobs.push(...(await store.jobs.list(bot.id)))
        console.log(JSON.stringify(jobs, null, 2))
        return 0
      }
      case "job add": {
        const bot = await store.botByName(need(c))
        const tz = values["--tz"]
        const message = values["--message"]
        const command = values["--command"]
        const timeout = values["--timeout"]
        if (timeout !== undefined && !/^\d{1,3}$/.test(timeout)) throw new UsageError()
        const job = await store.jobs.create(
          bot.id,
          {
            name: need(d),
            cron: need(values["--cron"]),
            // A prompt, a command (a watch), or both: the store refuses a job with neither.
            ...(message === undefined ? {} : { message }),
            ...(command === undefined ? {} : { command }),
            ...(timeout === undefined ? {} : { timeout_seconds: Number(timeout) }),
            // Left out, the store refuses the job: a schedule is never read in UTC by default.
            ...(tz === undefined ? {} : { time_zone: tz }),
            enabled: !flags.has("--disabled"),
          },
          "owner",
        )
        console.log(`job ${job.id} ${job.name} next ${job.next_run ?? "never"}`)
        return 0
      }
      case "job rm":
        await store.jobs.delete((await store.botByName(need(c))).id, need(d))
        console.log(`job ${d} deleted`)
        return 0
      case "job run": {
        const run = await store.jobs.runNow((await store.botByName(need(c))).id, need(d))
        console.log(`job ${run.job.name} fired`)
        return 0
      }
      case "admin-token": {
        console.log(`LASSO_CHAT_ADMIN_TOKEN=${await store.setAdminToken()}`)
        console.error(
          "This token is shown once. Any earlier admin token no longer works. Whoever holds it administers Chat through the Admin API.",
        )
        return 0
      }
      case "grant":
        await store.grant(need(b), need(c), flags.has("--owner"))
        console.log(`granted ${c} to ${b}${flags.has("--owner") ? " as owner" : ""}`)
        return 0
      case "revoke":
        await store.revokeGrant(need(b), need(c))
        console.log(`revoked ${c} from ${b}`)
        return 0
      case "device add": {
        const dev = await store.addDevice(need(c), d)
        console.log(`device ${dev.id} person ${dev.person_id}`)
        console.log(`LASSO_CHAT_DEVICE_TOKEN=${dev.token}`)
        console.error("This token is shown once. Give it to that person's client.")
        return 0
      }
      case "device revoke":
        await store.revokeDevice(need(c))
        console.log(`device ${c} revoked`)
        return 0
      case "list":
        console.log(JSON.stringify(await store.overview(), null, 2))
        return 0
      default:
        throw new UsageError()
    }
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(USAGE)
      return 2
    }
    if (err instanceof ApiError) {
      console.error(`chat: ${err.message}`)
      return 1
    }
    throw err
  } finally {
    await db.close()
  }
}

class UsageError extends Error {}

const VALUE_FLAGS = new Set(["--cron", "--tz", "--message", "--command", "--timeout"])
const ONE_WORD = new Set(["grant", "revoke", "list", "admin-token"])

process.exit(await main(process.argv.slice(2)))
