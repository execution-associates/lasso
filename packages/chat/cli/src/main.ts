#!/usr/bin/env bun
/**
 * `chat`: the admin CLI. It opens the SQLite file directly (`LASSO_CHAT_DB`,
 * default lasso's own `lasso.db`, where chat's tables live), so whoever
 * can run it against that file is the administrator; there is no admin route
 * to guard. A running lasso sees every change on its next request.
 *
 * A token is printed once, on stdout, when it is made. Nothing else ever
 * shows one.
 */
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { ApiError, openDatabase, Store } from "@lasso/chat-server"

/** Lasso's database, where chat's tables are: the same default lasso uses. */
const DEFAULT_DB = (() => {
  if (process.env.LASSO_STATE_DIR) return join(process.env.LASSO_STATE_DIR, "lasso.db")
  const db = join(homedir(), ".lasso", "state", "lasso.db")
  // An install whose state is still in ~/.lasso/next (store.ts in lasso's server).
  const earlier = join(homedir(), ".lasso", "next", "lasso.db")
  return !existsSync(db) && existsSync(earlier) ? earlier : db
})()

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
The database is $LASSO_CHAT_DB (default: lasso's, $LASSO_STATE_DIR/lasso.db, ~/.lasso/state/lasso.db);
attachments are in $LASSO_CHAT_DATA (default: the database's folder, as lasso keeps them).`

function main(argv: string[]): number {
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
  const path = process.env.LASSO_CHAT_DB ?? DEFAULT_DB
  const db = openDatabase(path)
  const store = new Store(db, { dataDir: process.env.LASSO_CHAT_DATA ?? dirname(path) })
  try {
    switch (`${a} ${ONE_WORD.has(a) ? "" : (b ?? "")}`.trim()) {
      case "person add": {
        const p = store.addPerson(need(c))
        console.log(`person ${p.id} ${p.name}`)
        return 0
      }
      case "person disable":
      case "person enable":
        store.setPersonDisabled(need(c), b === "disable")
        console.log(`person ${c} ${b}d`)
        return 0
      case "bot add": {
        const bot = store.addBot(need(c))
        console.log(`bot ${bot.id} ${bot.name}`)
        console.log(`LASSO_CHAT_TOKEN=${bot.token}`)
        console.error("This token is shown once. Put it in the bot's environment.")
        return 0
      }
      case "bot token": {
        const { token } = store.rotateBotToken(need(c))
        console.log(`LASSO_CHAT_TOKEN=${token}`)
        console.error("This token is shown once. The bot's old token no longer works.")
        return 0
      }
      case "bot relay": {
        if (d !== "on" && d !== "off") throw new UsageError()
        store.setPermissionRelay(need(c), d === "on")
        console.log(`bot ${c} permission relay ${d}`)
        if (d === "on") {
          console.error(
            "Whoever answers in the owner's inbox now approves this bot's tool use. It takes effect when the bot's channel next starts.",
          )
        }
        return 0
      }
      case "bot rm":
        store.deleteBot(need(c))
        console.log(`bot ${c} deleted`)
        return 0
      case "job list": {
        const bots = c ? [store.botByName(c)] : store.overview().bots
        console.log(
          JSON.stringify(
            bots.flatMap((bot) => store.jobs.list(bot.id)),
            null,
            2,
          ),
        )
        return 0
      }
      case "job add": {
        const bot = store.botByName(need(c))
        const tz = values["--tz"]
        const message = values["--message"]
        const command = values["--command"]
        const timeout = values["--timeout"]
        if (timeout !== undefined && !/^\d{1,3}$/.test(timeout)) throw new UsageError()
        const job = store.jobs.create(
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
        store.jobs.delete(store.botByName(need(c)).id, need(d))
        console.log(`job ${d} deleted`)
        return 0
      case "job run": {
        const run = store.jobs.runNow(store.botByName(need(c)).id, need(d))
        console.log(`job ${run.job.name} fired`)
        return 0
      }
      case "admin-token": {
        console.log(`LASSO_CHAT_ADMIN_TOKEN=${store.setAdminToken()}`)
        console.error(
          "This token is shown once. Any earlier admin token no longer works. Whoever holds it administers Chat through the Admin API.",
        )
        return 0
      }
      case "grant":
        store.grant(need(b), need(c), flags.has("--owner"))
        console.log(`granted ${c} to ${b}${flags.has("--owner") ? " as owner" : ""}`)
        return 0
      case "revoke":
        store.revokeGrant(need(b), need(c))
        console.log(`revoked ${c} from ${b}`)
        return 0
      case "device add": {
        const dev = store.addDevice(need(c), d)
        console.log(`device ${dev.id} person ${dev.person_id}`)
        console.log(`LASSO_CHAT_DEVICE_TOKEN=${dev.token}`)
        console.error("This token is shown once. Give it to that person's client.")
        return 0
      }
      case "device revoke":
        store.revokeDevice(need(c))
        console.log(`device ${c} revoked`)
        return 0
      case "list":
        console.log(JSON.stringify(store.overview(), null, 2))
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
    db.close()
  }
}

class UsageError extends Error {}

const VALUE_FLAGS = new Set(["--cron", "--tz", "--message", "--command", "--timeout"])
const ONE_WORD = new Set(["grant", "revoke", "list", "admin-token"])

process.exit(main(process.argv.slice(2)))
