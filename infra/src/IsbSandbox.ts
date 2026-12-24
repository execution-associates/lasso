// Lasso.IsbSandbox: a checkout's isb sandbox (isb.yaml), where its installs,
// checks, tests and builds run, made ready for them (ready.ts). Run on the
// host, by isb, as the user: a sandbox that exists (named from the checkout's
// path, as every checkout's always is) is reused as it is.
import { isResolved } from "alchemy/Diff"
import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { Failed, isb, sandboxName } from "./checkout.ts"
import type { Providers } from "./providers.ts"
import { ready } from "./ready.ts"

export interface IsbSandboxProps {
  /** The checkout's absolute, physical path: what the sandbox mounts and is labelled with. */
  readonly checkout: string
  /** Its name, from the path (sandboxName in checkout.ts). */
  readonly name: string
}

export interface IsbSandboxAttributes {
  readonly name: string
  /** The URL of the sandbox's Postgres, as the tests take it (THRONE_TEST_DATABASE_URL). */
  readonly postgres: string
}

export type IsbSandbox = Resource<
  "Lasso.IsbSandbox",
  IsbSandboxProps,
  IsbSandboxAttributes,
  never,
  Providers
>
export const IsbSandbox = Resource<IsbSandbox>("Lasso.IsbSandbox")

export class SandboxError extends Data.TaggedError("SandboxError")<{ readonly message: string }> {}

/** Makes the sandbox, or starts the one there, and readies it; its Postgres's URL. */
export const ensureSandbox = async (props: IsbSandboxProps): Promise<string> => {
  if (props.name !== sandboxName(props.checkout))
    throw new Error(
      `${props.checkout}'s sandbox is ${sandboxName(props.checkout)}, not ${props.name}`,
    )
  return ready(props.checkout)
}

const attempt = <A>(what: string, body: () => Promise<A>) =>
  Effect.tryPromise({
    try: body,
    catch: (error) =>
      new SandboxError({
        message: `${what}: ${error instanceof Error ? error.message : String(error)}`,
      }),
  })

export const IsbSandboxProvider = () =>
  Provider.succeed(
    IsbSandbox,
    IsbSandbox.Provider.of({
      // Every run: whether the sandbox is there, running and ready is isb's to
      // say, and readying one that is changes nothing.
      diff: ({ news }) =>
        Effect.sync(() => (isResolved(news) ? ({ action: "update" } as const) : undefined)),
      read: ({ output }) => Effect.succeed(output),
      reconcile: ({ news }) =>
        Effect.map(
          attempt(`isb sandbox ${news.name}`, () => ensureSandbox(news)),
          (postgres) => ({ name: news.name, postgres }),
        ),
      // Removing it removes the sandbox, by its exact name.
      delete: ({ olds }) =>
        attempt(`removing isb sandbox ${olds.name}`, async () => {
          const code = await isb(["rm", "-f", olds.name], { cwd: olds.checkout, stdin: "ignore" })
          if (code !== 0) throw new Failed(["isb", "rm", "-f", olds.name], code)
        }),
      list: () => Effect.succeed([]),
    }),
  )
