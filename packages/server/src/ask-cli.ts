import { presentName } from "@throne/protocol/former-name"
// `throne ask` (also run as `throne-ask`) and `throne ask wait` (also run as
// `throne-ask-wait`): an agent's or a bot's way to ask the person through
// throne's Inbox from any harness that can run a command, and to wait for the
// answer. The asker is this terminal ($HC_TERMINAL_ID, which herdr-core sets);
// throne is $THRONE_URL, else this machine's (127.0.0.1:8390).
//
// The routes are agent-asks-http.ts's: an ask is a form to
// `POST /api/agent-asks/mine` with `X-Throne-Terminal`, the waits hold up to
// 50 seconds and answer one line per settled ask, and each line printed is
// acknowledged, so a wait that is stopped and started loses nothing.

export const askUsage = `Asks the person something through throne's Inbox, from any agent or bot in one
of throne's terminals, on any harness that can run a command. The asker is
this terminal ($HC_TERMINAL_ID, which herdr-core sets); throne is $THRONE_URL,
else this machine's.

  throne-ask "<question>" [--why <context>] [--option <label>]...
            [--option-url "<label>=<link>"]...
            [--blocking] [--quiet] [--no-other] [--key <dedupe key>] [--expires <minutes>]
      files the ask and prints it (ask_id, delivery). Give the options you
      would pick first to last; --no-other takes away "in their own words".
      --option-url is an option that opens a link as it answers: sms:, tel:,
      mailto: or https: (wa.me is https), up to 4096 characters, e.g.
      --option-url "Send to Curtis=sms:+15551234567&body=Running%2010%20late"
      --blocking only when you cannot go on at all without the answer.
  throne-ask get <ask_id>         the ask as it stands: state, choice, text
  throne-ask withdraw <ask_id>    takes it back: it leaves the Inbox
  throne-ask list [--state <state>]

There is nothing to wait on: once the person answers, throne types one line
into this terminal, "[throne inbox] <ask_id> answered <choice> <text>" (choice
"-" for their own words), or "<ask_id> dismissed" / "expired". Where the
answer says delivery: pull, wait with: throne-ask-wait <ask_id>
Never put a secret in an ask.
`

export const askWaitUsage = `Waits for the person's answer to an agent's ask (throne's ask_user): it prints
one line per settled ask and nothing while it waits. Throne holds each request
up to 50 seconds; this asks again, and rides out a throne restart.

Throne also types the same line into the asking agent's own terminal
("[throne inbox] <line>"), so an agent in a throne terminal needs no wait at
all. Throne records which asks have reached their agent, by either way: each
line is handed over once, and starting this again never loses or repeats one.

  throne-ask-wait <ask_id>
      one line once that ask is settled, then exits:
      <ask_id> answered <choice> <text>   (choice is "-" for their own words)
      <ask_id> dismissed | expired | withdrawn
  throne-ask-wait --mine
      keeps running: one line as each of this agent's asks is settled,
      starting with any settled before and not yet delivered.
      (--new is accepted and changes nothing: what was delivered is not
      printed again, and what was not is never skipped.)

The asking agent is $HC_TERMINAL_ID; throne is $THRONE_URL, else this machine's.
`

type Env = Record<string, string | undefined>

/** Throne's address: $THRONE_URL, else this machine's, without a trailing slash. */
export const askBase = (env: Env = process.env): string =>
  (env.THRONE_URL || "http://127.0.0.1:8390").replace(/\/$/, "")

/** A failure the command reports on stderr and exits with. */
class Stop extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message)
  }
}

/** Writes and waits until it is out, so an exit right after loses nothing. */
const write = (stream: NodeJS.WriteStream, text: string) =>
  new Promise<void>((done) => {
    if (text === "") done()
    else stream.write(text, () => done())
  })

/** A required value, as the scripts' `${2:?…}` reads it: missing or empty is a usage error. */
const needed = (value: string | undefined, why: string): string => {
  if (value === undefined || value === "") throw new Stop(why, 2)
  return value
}

/** The flags an ask takes, each to its form field: name, and whether it takes a value. */
const askFlags: Record<string, { field: string; value?: string; why?: string }> = {
  "--why": { field: "why", why: "--why needs its text" },
  "--option": { field: "option", why: "--option needs a label" },
  "--option-url": { field: "option_url", why: "--option-url needs <label>=<link>" },
  "--key": { field: "dedupe_key", why: "--key needs a key" },
  "--expires": { field: "expires_in_minutes", why: "--expires needs minutes" },
  "--blocking": { field: "blocking", value: "1" },
  "--quiet": { field: "quiet", value: "1" },
  "--no-other": { field: "allow_other", value: "0" },
}

/** The form a new ask sends, in the order its arguments came: the question first. */
export function askForm(question: string, args: ReadonlyArray<string>): URLSearchParams {
  const form = new URLSearchParams({ question })
  for (let at = 0; at < args.length; at++) {
    const flag = askFlags[args[at]!]
    if (!flag) {
      throw new Stop(
        `throne-ask: unknown argument ${args[at]} (the question is one quoted argument; throne-ask --help)`,
        2,
      )
    }
    if (flag.value !== undefined) form.append(flag.field, flag.value)
    else form.append(flag.field, needed(args[++at], `throne-ask: ${flag.why}`))
  }
  return form
}

/** One request as this terminal: prints throne's answer, and fails when throne refused. */
async function call(
  env: Env,
  method: string,
  path: string,
  form?: URLSearchParams,
  query?: URLSearchParams,
): Promise<number> {
  const terminal = env.HC_TERMINAL_ID
  if (!terminal) {
    throw new Stop(
      "throne-ask: HC_TERMINAL_ID: throne-ask runs in one of throne terminals: no HC_TERMINAL_ID here",
      2,
    )
  }
  const base = askBase(env)
  const search = query && query.size > 0 ? `?${query}` : ""
  let answer: Response
  let text: string
  try {
    answer = await fetch(`${base}${path}${search}`, {
      method,
      headers: {
        "x-throne-terminal": terminal,
        ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(form ? { body: form.toString() } : {}),
      signal: AbortSignal.timeout(30_000),
    })
    text = await answer.text()
  } catch {
    throw new Stop(`throne-ask: throne does not answer at ${base}`, 1)
  }
  await write(process.stdout, `${text}\n`)
  return answer.ok ? 0 : 1
}

/** `throne ask …` / `throne-ask …`: files, reads, withdraws or lists this terminal's asks. */
export async function runAsk(args: ReadonlyArray<string>, env: Env = process.env): Promise<number> {
  try {
    const [first, ...rest] = args
    if (first === undefined || first === "" || first === "-h" || first === "--help") {
      await write(process.stdout, askUsage)
      return 2
    }
    if (first === "get") {
      const id = needed(rest[0], "throne-ask: throne-ask get needs an ask id")
      return await call(env, "GET", `/api/agent-asks/mine/${id}`)
    }
    if (first === "withdraw") {
      const id = needed(rest[0], "throne-ask: throne-ask withdraw needs an ask id")
      return await call(env, "POST", `/api/agent-asks/mine/${id}/withdraw`)
    }
    if (first === "list") {
      const query = new URLSearchParams()
      for (let at = 0; at < rest.length; at += 2) {
        if (rest[at] !== "--state") {
          throw new Stop(`throne-ask list: unknown argument ${rest[at]}`, 2)
        }
        query.append("state", needed(rest[at + 1], "throne-ask: --state needs a state"))
      }
      return await call(env, "GET", "/api/agent-asks/mine", undefined, query)
    }
    return await call(env, "POST", "/api/agent-asks/mine", askForm(first, rest))
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    await write(process.stderr, `${error.message}\n`)
    return error.code
  }
}

/** One wait, as the scripts' curl made it: its status (0 when throne did not answer) and body. */
async function hold(url: string, ms: number): Promise<{ status: number; text: string }> {
  try {
    const answer = await fetch(url, { signal: AbortSignal.timeout(ms) })
    return { status: answer.status, text: await answer.text() }
  } catch {
    return { status: 0, text: "" }
  }
}

/** Tells throne a line was printed: that ask has reached its agent. Tried three times. */
async function ack(base: string, id: string) {
  for (let tries = 0; tries < 3; tries++) {
    try {
      const answer = await fetch(`${base}/api/agent-asks/${encodeURIComponent(id)}/ack`, {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
      })
      await answer.body?.cancel()
      if (answer.status < 500 && answer.status !== 408 && answer.status !== 429) return
    } catch {
      // Tried again.
    }
    await Bun.sleep(1000 * 2 ** tries)
  }
}

/** `throne ask wait …` / `throne-ask-wait …`: prints each settled ask's line once. */
export async function runAskWait(
  args: ReadonlyArray<string>,
  env: Env = process.env,
): Promise<number> {
  const base = askBase(env)
  const first = args[0]
  if (first === undefined || first === "" || first === "-h" || first === "--help") {
    await write(process.stdout, askWaitUsage)
    return 2
  }
  if (first === "--mine") {
    const terminal = env.HC_TERMINAL_ID
    if (!terminal) {
      await write(
        process.stderr,
        "throne-ask-wait: HC_TERMINAL_ID: throne-ask-wait --mine runs in the asking agent own terminal\n",
      )
      return 2
    }
    // Only a throne that does not keep deliveries reads the cursor.
    let after = "0"
    for (;;) {
      const query = new URLSearchParams({ terminal, undelivered: "1", after, timeout: "50" })
      const got = await hold(`${base}/api/agent-asks/wait?${query}`, 70_000)
      if (got.status < 200 || got.status >= 400) {
        await Bun.sleep(3000)
        continue
      }
      const lines = got.text.split("\n")
      for (const line of lines) {
        if (line === "" || line.startsWith("#")) continue
        await write(process.stdout, `${line}\n`)
        await ack(base, line.split(" ")[0]!)
      }
      const cursor = lines.flatMap((line) => /^# cursor (\d+)$/.exec(line)?.[1] ?? []).at(-1)
      if (cursor !== undefined) after = cursor
    }
  }
  const id = first
  for (;;) {
    const got = await hold(`${base}/api/agent-asks/${id}/wait?timeout=50&ack=1`, 70_000)
    if (got.status === 200) {
      const lines = got.text.split("\n").filter((line) => line !== "")
      await write(process.stdout, lines.map((line) => `${line}\n`).join(""))
      await ack(base, id)
      return 0
    }
    if (got.status === 404) {
      await write(process.stdout, `${id} unknown\n`)
      return 1
    }
    if (got.status !== 204) await Bun.sleep(3000)
  }
}

/** The name this program was run by, when it was a link named for one of its commands. */
export type LinkName = "throne-ask" | "throne-ask-wait"

/**
 * The command a link's name stands for. A link to the binary named
 * `throne-ask` runs `throne ask`, and `throne-ask-wait` runs `throne ask wait`;
 * `invoked` is the name the program was started by (process.argv0).
 */
export function linkCommand(invoked: string): LinkName | undefined {
  const name = presentName(invoked.slice(invoked.lastIndexOf("/") + 1))
  return name === "throne-ask" || name === "throne-ask-wait" ? name : undefined
}
