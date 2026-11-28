// Spike: the bot supervisor as one statechart per bot (@typeonce/effect-machine).
// Registry, validation and the launch itself are bots.ts's; this replaces only
// the part that decides when to launch. main.ts picks it with
// LASSO_BOTS_SUPERVISOR=machine, and the old supervisor stays the default.
import { Machine } from "@typeonce/effect-machine"
import { Clock, Duration, Effect, Exit, Option, Schema, Scope } from "effect"
import { BotError, Bots, channelsOf, type Row, specOf } from "./bots.ts"

// How long a resume has to die in for it to mean there was nothing to resume,
// and how long a session has to stay up for its start to count as taken.
const resumeWindow = 20_000
const takenAfter = 60_000
const cooldownOf = (failures: number) => Math.min(2000 * 2 ** failures, 60_000)

/** What one bot's statechart needs done, as plain async functions. */
interface Work {
  /** Launches the bot once: resumed unless `fresh`, or fresh if it never ran. */
  readonly launch: (
    fresh: boolean,
  ) => Promise<{ address: string; resumed: boolean; channels: boolean }>
  readonly running: (address: string) => boolean
  readonly read: (address: string) => Promise<string>
  readonly enter: (address: string) => Promise<void>
  readonly kill: (address: string) => Promise<void>
  readonly settle: number
}

const BotStates = Machine.state({
  states: {
    // Nobody asked for it to run, or it is not kept running.
    Idle: {},
    // Stopped by hand: anything seen running is stopped again.
    Held: { states: { Quiet: {}, Killing: { fields: { address: Schema.String } } } },
    // One try at having the bot up, from its launch until it is seen gone.
    Attempt: {
      fields: {
        failures: Schema.Number,
        fresh: Schema.Boolean,
        supervised: Schema.Boolean,
        // The backoff since this attempt's launch has run out.
        cooled: Schema.Boolean,
      },
      states: {
        Launching: {},
        Up: {
          type: "parallel",
          fields: { address: Schema.String, resumed: Schema.Boolean, channels: Schema.Boolean },
          states: {
            age: {
              states: {
                // Within the resume window. A start by hand looks once, after settling.
                Young: { states: { Settling: {}, Checking: {}, Watching: {} } },
                Grown: {},
              },
            },
            // The development-channel warning waits for Enter and reports no status.
            channel: {
              states: {
                Waiting: { fields: { tries: Schema.Number } },
                Looking: { fields: { tries: Schema.Number } },
                Pressing: {},
                Done: {},
              },
            },
          },
        },
        Down: { fields: { fresh: Schema.Boolean, error: Schema.NullOr(Schema.String) } },
      },
    },
    // Passing through: an attempt can only be started over from outside it.
    Relaunch: {
      fields: { failures: Schema.Number, fresh: Schema.Boolean, supervised: Schema.Boolean },
    },
  },
})

export const BotEvents = Machine.events({
  // A supervisor pass: what the fleet shows, and whether the bot is kept running.
  Observed: { address: Schema.NullOr(Schema.String), wanted: Schema.Boolean },
  // Start by hand, with what the fleet shows right now.
  Start: { address: Schema.NullOr(Schema.String), supervised: Schema.Boolean },
  Hold: {},
})

const attempt = (failures: number, fresh: boolean, supervised: boolean) => ({
  failures,
  fresh,
  supervised,
  cooled: false,
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const botMachine = (work: Work) =>
  Machine.make({
    id: "Bot",
    root: BotStates,
    events: BotEvents,
    effects: {
      launch: (fresh: boolean) =>
        Effect.tryPromise({ try: () => work.launch(fresh), catch: (error) => error }),
      look: (address: string) => Effect.promise(() => work.read(address).catch(() => "")),
      press: (address: string) => Effect.promise(() => work.enter(address).catch(() => undefined)),
      kill: (address: string) => Effect.promise(() => work.kill(address).catch(() => undefined)),
      check: (address: string) => Effect.sync(() => work.running(address)),
    },
    timers: {
      cooldown: (failures: number) => Duration.millis(cooldownOf(failures)),
      settle: Duration.millis(work.settle),
      resumeWindow: Duration.millis(resumeWindow),
      taken: Duration.millis(takenAfter),
      poll: Duration.seconds(1),
    },
  }).handle({
    initial: { target: "Idle" },
    on: { Hold: { target: "Held" } },
    states: {
      Idle: {
        on: {
          Observed: {
            target: "Attempt",
            guard: ({ event }) => event.wanted && event.address === null,
            data: () => attempt(0, false, true),
          },
          Start: { target: "Attempt", data: ({ event }) => attempt(0, false, event.supervised) },
        },
      },
      Held: {
        initial: { target: "Held.Quiet" },
        on: {
          Start: { target: "Attempt", data: ({ event }) => attempt(0, false, event.supervised) },
        },
        states: {
          Quiet: {
            on: {
              // A launch that was already on its way when the bot was stopped.
              Observed: {
                target: "Held.Killing",
                guard: ({ event }) => event.address !== null,
                data: ({ event }) => ({ address: event.address ?? "" }),
              },
            },
          },
          Killing: {
            invoke: {
              src: "kill",
              input: ({ state }) => state.address,
              onDone: { target: "Held.Quiet" },
            },
          },
        },
      },
      Attempt: {
        initial: { target: "Attempt.Launching" },
        invoke: {
          src: "cooldown",
          input: ({ state }) => state.failures,
          onDone: { update: { Attempt: ({ state }) => ({ ...state, cooled: true }) } },
        },
        states: {
          Launching: {
            invoke: {
              src: "launch",
              input: ({ ancestors }) => ancestors.Attempt.fresh,
              onDone: { target: "Attempt.Up", data: ({ output }) => output },
              onFailure: {
                target: "Attempt.Down",
                data: ({ error }) => ({ fresh: false, error: message(error) }),
              },
            },
          },
          Up: {
            // Up long enough: the next failure starts the backoff over.
            invoke: {
              src: "taken",
              onDone: {
                update: { Attempt: ({ ancestors }) => ({ ...ancestors.Attempt, failures: 0 }) },
              },
            },
            on: {
              // A start by hand finds it already running, unless the fleet says otherwise.
              Start: {
                target: "Attempt",
                reenter: true,
                guard: ({ event }) => event.address === null,
                data: ({ event }) => attempt(0, false, event.supervised),
              },
              Observed: {
                target: "Attempt.Down",
                guard: ({ event }) => event.address === null,
                data: { fresh: false, error: null },
              },
            },
            states: {
              age: {
                initial: { target: "Attempt.Up.age.Young" },
                states: {
                  Young: {
                    initial: { target: "Attempt.Up.age.Young.Settling" },
                    invoke: { src: "resumeWindow", onDone: { target: "Attempt.Up.age.Grown" } },
                    on: {
                      // A resume that dies at once had no conversation to resume.
                      Observed: {
                        target: "Attempt.Down",
                        guard: ({ event }) => event.address === null,
                        data: ({ ancestors }) => ({
                          fresh: ancestors["Attempt.Up"].resumed,
                          error: null,
                        }),
                      },
                    },
                    states: {
                      Settling: {
                        invoke: {
                          src: "settle",
                          onDone: { target: "Attempt.Up.age.Young.Checking" },
                        },
                      },
                      Checking: {
                        invoke: {
                          src: "check",
                          input: ({ ancestors }) => ancestors["Attempt.Up"].address,
                          onDone: {
                            branches: [
                              { target: "Attempt.Up.age.Young.Watching" },
                              { target: "Attempt.Down" },
                            ],
                            resolve: ({ output, ancestors, select }) =>
                              output
                                ? select.target("Attempt.Up.age.Young.Watching")
                                : select.target("Attempt.Down", {
                                    data: { fresh: ancestors["Attempt.Up"].resumed, error: null },
                                  }),
                          },
                        },
                      },
                      Watching: {},
                    },
                  },
                  Grown: {},
                },
              },
              channel: {
                initial: { target: "Attempt.Up.channel.Waiting", data: { tries: 0 } },
                states: {
                  Waiting: {
                    always: {
                      target: "Attempt.Up.channel.Done",
                      guard: ({ ancestors }) => !ancestors["Attempt.Up"].channels,
                    },
                    invoke: {
                      src: "poll",
                      onDone: {
                        target: "Attempt.Up.channel.Looking",
                        data: ({ state }) => ({ tries: state.tries }),
                      },
                    },
                  },
                  Looking: {
                    invoke: {
                      src: "look",
                      input: ({ ancestors }) => ancestors["Attempt.Up"].address,
                      onDone: {
                        branches: [
                          { target: "Attempt.Up.channel.Pressing" },
                          { target: "Attempt.Up.channel.Done" },
                          { target: "Attempt.Up.channel.Waiting" },
                        ],
                        resolve: ({ output, state, select }) =>
                          output.includes("I am using this for local development")
                            ? select.target("Attempt.Up.channel.Pressing")
                            : output.includes("Channels (experimental)") || state.tries >= 19
                              ? select.target("Attempt.Up.channel.Done")
                              : select.target("Attempt.Up.channel.Waiting", {
                                  data: { tries: state.tries + 1 },
                                }),
                      },
                    },
                  },
                  Pressing: {
                    invoke: {
                      src: "press",
                      input: ({ ancestors }) => ancestors["Attempt.Up"].address,
                      onDone: { target: "Attempt.Up.channel.Done" },
                    },
                  },
                  Done: {},
                },
              },
            },
          },
          Down: {
            // A kept bot comes back once its backoff has run out. A bot nobody keeps
            // running gets one fresh try, at once, and is then left.
            always: {
              target: "Relaunch",
              guard: ({ ancestors, state }) =>
                ancestors.Attempt.supervised ? ancestors.Attempt.cooled : state.fresh,
              data: ({ ancestors, state }) =>
                ancestors.Attempt.supervised
                  ? {
                      failures: ancestors.Attempt.failures + 1,
                      fresh: state.fresh,
                      supervised: true,
                    }
                  : { failures: 0, fresh: true, supervised: false },
            },
            on: {
              Start: {
                target: "Attempt",
                reenter: true,
                data: ({ event }) => attempt(0, false, event.supervised),
              },
              Observed: { target: "Idle", guard: ({ event }) => !event.wanted },
            },
          },
        },
      },
      Relaunch: {
        always: {
          target: "Attempt",
          data: ({ state }) => attempt(state.failures, state.fresh, state.supervised),
        },
      },
    },
  })

const startBot = (work: Work) => Machine.start(botMachine(work))
type Ref = Effect.Success<ReturnType<typeof startBot>>
type Snapshot = Effect.Success<Ref["state"]>

/**
 * A clock on the supervisor's `now`. Sleeps end on a real timer, and also on
 * the next pass once `now` has moved past them, so a test's clock drives the
 * machines' timers the way it drove the old supervisor's comparisons.
 */
class PassClock {
  private readonly sleeping = new Set<{ due: number; wake: () => void }>()
  constructor(private readonly now: () => number) {}

  readonly clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => this.now(),
    currentTimeMillis: Effect.sync(() => this.now()),
    currentTimeNanosUnsafe: () => BigInt(this.now()) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(this.now()) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(this.now()) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(this.now()) * 1_000_000n),
    sleep: (duration) =>
      Effect.callback<void>((resume) => {
        const ms = Duration.toMillis(duration)
        const entry = {
          due: this.now() + ms,
          wake: () => {
            this.sleeping.delete(entry)
            clearTimeout(timer)
            resume(Effect.void)
          },
        }
        const timer = setTimeout(entry.wake, ms)
        ;(timer as { unref?: () => void }).unref?.()
        this.sleeping.add(entry)
        return Effect.sync(() => {
          this.sleeping.delete(entry)
          clearTimeout(timer)
        })
      }),
  }

  /** Ends every sleep that `now` has passed. */
  pass(): void {
    const now = this.now()
    for (const entry of this.sleeping) if (entry.due <= now) entry.wake()
  }
}

// Lets fibers resumed by the clock reach their machines' mailboxes.
const yieldTurns = async () => {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
}

export class MachineBots extends Bots {
  private readonly clocks = new PassClock(this.now)
  private readonly scope = Scope.makeUnsafe()
  private readonly machines = new Map<string, Ref>()
  private passing = false

  private exec<A, E>(effect: Effect.Effect<A, E, Scope.Scope>): Promise<A> {
    return Effect.runPromise(
      effect.pipe(
        Effect.provideService(Scope.Scope, this.scope),
        Effect.provideService(Clock.Clock, this.clocks.clock),
      ),
    )
  }

  private machineOf(name: string): Promise<Ref> {
    const existing = this.machines.get(name)
    if (existing) return Promise.resolve(existing)
    const machine = startBot({
      launch: async (fresh) => {
        const row = this.row(name)
        const running = this.addressOf(name)
        if (running) return { address: running, resumed: false, channels: false }
        const resumed = row.started === 1 && !fresh
        const address = await this.run(row, resumed)
        if (!address) throw new Error("herdr-core gave the bot no terminal")
        return { address, resumed, channels: channelsOf(specOf(row)).length > 0 }
      },
      running: (address) =>
        this.core.fleet().terminals.some((one) => one.live && one.address === address),
      read: (address) => this.core.read(address),
      enter: (address) => this.core.keys(address, ["enter"]),
      kill: (address) => this.core.kill(address),
      settle: this.settle,
    })
    return this.exec(machine).then((ref) => {
      this.machines.set(name, this.machines.get(name) ?? ref)
      return this.machines.get(name) as Ref
    })
  }

  private addressOf(name: string): string | null {
    const row = this.row(name)
    return this.terminalOf(name, row.machine, this.core.fleet())?.address ?? null
  }

  // Launching and killing are the only states a caller waits out.
  private async settled(ref: Ref): Promise<Snapshot> {
    const runtime = await this.exec(
      Machine.waitFor(
        ref,
        ({ state }) =>
          !BotStates.matches(state, "Attempt.Launching") &&
          !BotStates.matches(state, "Held.Killing"),
      ),
    )
    return runtime.state
  }

  override async remove(name: string): Promise<void> {
    await this.stop(name)
    this.db.query("DELETE FROM bots WHERE name = $name").run({ name })
    const ref = this.machines.get(name)
    this.machines.delete(name)
    if (ref) await this.exec(ref.stop)
  }

  override async start(name: string): Promise<string | null> {
    const row = this.row(name)
    this.db.query("UPDATE bots SET held = 0 WHERE name = $name").run({ name })
    const ref = await this.machineOf(name)
    await this.exec(
      ref.send(BotEvents.Start({ address: this.addressOf(name), supervised: row.autostart === 1 })),
    )
    const snapshot = await this.settled(ref)
    const up = Option.getOrNull(BotStates.get(snapshot, "Attempt.Up"))
    if (up) return up.address
    const error = Option.getOrNull(BotStates.get(snapshot, "Attempt.Down"))?.error
    if (error) throw new BotError(error, 502)
    return null
  }

  override async stop(name: string): Promise<void> {
    const row = this.row(name)
    this.db.query("UPDATE bots SET held = 1 WHERE name = $name").run({ name })
    const ref = await this.machineOf(name)
    await this.exec(ref.send(BotEvents.Hold()))
    const terminal = this.terminalOf(name, row.machine, this.core.fleet())
    if (terminal) await this.core.kill(terminal.address)
  }

  /** One supervisor pass: tell every bot's machine what the fleet shows. */
  override async tick(): Promise<void> {
    if (this.passing || !this.core.connected()) return
    this.passing = true
    try {
      this.clocks.pass()
      await yieldTurns()
      const fleet = this.core.fleet()
      const rows = this.db.query<Row, []>("SELECT * FROM bots").all()
      for (const row of rows) {
        const ref = await this.machineOf(row.name)
        const address = this.terminalOf(row.name, row.machine, fleet)?.address ?? null
        const wanted = row.autostart === 1 && row.held === 0
        await this.exec(ref.send(BotEvents.Observed({ address, wanted })))
        await this.settled(ref)
      }
    } finally {
      this.passing = false
    }
  }

  /** Stops every machine; their timers and running work go with them. */
  close(): Promise<void> {
    return Effect.runPromise(Scope.close(this.scope, Exit.void))
  }
}
