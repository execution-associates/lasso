// Lasso.IsbDatabase: lasso's Postgres as an isb database on the host,
// published on loopback, for a host that runs isb (titan). An isb database
// that exists is adopted as it is, and refused when its settings differ; one
// that does not is created. Its password goes from isb straight into the
// deploying user's ~/.pgpass on the host: it never reaches this process, a
// log or state. A host without isb gives LASSO_DATABASE_URL instead.
import * as Host from "@execution-associates/alchemy-host"
import { isResolved } from "alchemy/Diff"
import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Effect from "effect/Effect"
import type { Providers } from "./providers.ts"

export interface IsbDatabaseProps {
  readonly host: Host.Host
  /** The isb org (`default` is the host's own). */
  readonly org: string
  /** The isb project it is an app of. */
  readonly project: string
  /** The isb database's name. */
  readonly name: string
  /** The Postgres database and user. */
  readonly database: string
  readonly user: string
  /** The loopback port it is published on. */
  readonly port: number
  /** Memory and CPUs, for one this creates. */
  readonly memory: string
  readonly cpus: number
}

export interface IsbDatabaseAttributes {
  /** `postgresql://<user>@127.0.0.1:<port>/<database>`; the password is in ~/.pgpass. */
  readonly url: string
}

export type IsbDatabase = Resource<
  "Lasso.IsbDatabase",
  IsbDatabaseProps,
  IsbDatabaseAttributes,
  never,
  Providers
>
export const IsbDatabase = Resource<IsbDatabase>("Lasso.IsbDatabase")

const RULES: Record<Exclude<keyof IsbDatabaseProps, "host">, RegExp> = {
  org: /^[a-z0-9][a-z0-9-]{0,62}$/,
  project: /^[a-z0-9][a-z0-9-]{0,62}$/,
  name: /^[a-z0-9][a-z0-9-]{0,62}$/,
  database: /^[a-z_][a-z0-9_]{0,62}$/,
  user: /^[a-z_][a-z0-9_]{0,62}$/,
  port: /^[1-9][0-9]{0,4}$/,
  memory: /^[1-9][0-9]{0,5}[mg]$/,
  cpus: /^[1-9][0-9]?$/,
}

const checked = (props: IsbDatabaseProps): IsbDatabaseProps => {
  for (const [key, rule] of Object.entries(RULES))
    if (!rule.test(String(props[key as keyof typeof RULES])))
      throw new Error(
        `database ${key} ${JSON.stringify(props[key as keyof typeof RULES])} is not allowed`,
      )
  if (props.port > 65535) throw new Error(`database port ${props.port} is not a port`)
  return props
}

const urlOf = (props: IsbDatabaseProps) =>
  `postgresql://${props.user}@127.0.0.1:${props.port}/${props.database}`

/** The host's isb as its user, with the user manager's address over ssh. */
const isb = `env XDG_RUNTIME_DIR="/run/user/$(id -u)" "\${ISB_BIN:-$HOME/.local/bin/isb}"`

/**
 * On the host: adopt or create the database, then put its password into
 * ~/.pgpass first (where it wins over a wildcard line), every other line kept.
 */
const ensure = (props: IsbDatabaseProps): string => {
  const q = (value: string | number) => Host.quote(String(value))
  return `set -e
org=${q(props.org)} project=${q(props.project)} name=${q(props.name)}
database=${q(props.database)} user=${q(props.user)} port=${q(props.port)}
if shown=$(${isb} db show "$name" --org "$org" --json 2>/dev/null); then
  printf '%s' "$shown" | jq -e --arg project "$project" --arg database "$database" --arg user "$user" \\
    --arg publish "127.0.0.1:$port:5432" '
      .project == $project and .connection.engine == "postgres" and
      .connection.database == $database and .connection.user == $user and
      (.ports | index($publish) != null)' >/dev/null ||
    { echo "isb database $org/$name exists with other settings than declared; nothing was changed" >&2; exit 3; }
else
  ${isb} db create "$name" --org "$org" --project "$project" --engine postgres \\
    --database "$database" --user "$user" --publish "127.0.0.1:$port" \\
    --memory ${q(props.memory)} --cpus ${q(props.cpus)} >/dev/null
fi
pw=$(${isb} secret get --org "$org" "db.$name.password" 2>/dev/null) && [ -n "$pw" ] ||
  { echo "isb gave no password for $org/$name" >&2; exit 3; }
pw=$(printf '%s' "$pw" | sed -e 's/\\\\/\\\\\\\\/g' -e 's/:/\\\\:/g')
prefix="127.0.0.1:$port:$database:$user:"
umask 077
{ printf '%s%s\\n' "$prefix" "$pw"; [ -f ~/.pgpass ] && awk -v p="$prefix" 'index($0, p) != 1' ~/.pgpass; } >~/.pgpass.alchemy
chmod 600 ~/.pgpass.alchemy && mv ~/.pgpass.alchemy ~/.pgpass`
}

export const IsbDatabaseProvider = () =>
  Provider.succeed(
    IsbDatabase,
    IsbDatabase.Provider.of({
      diff: ({ news, olds, output }) =>
        Effect.sync(() => {
          if (!isResolved(news) || output === undefined || olds === undefined) return undefined
          const { host: _a, ...was } = olds
          const { host: _b, ...now } = news
          return JSON.stringify(was) === JSON.stringify(now) &&
            Host.hostKey(olds.host) === Host.hostKey(news.host)
            ? ({ action: "noop" } as const)
            : ({ action: "update" } as const)
        }),

      // Whether it exists is the host's isb to say, at the next reconcile:
      // that adopts it as it is, or refuses one set up otherwise.
      read: ({ output }) => Effect.succeed(output),

      reconcile: ({ news }) =>
        Effect.map(
          Host.exec(news.host, ensure(checked(news)), {
            what: `isb database ${news.org}/${news.name}`,
          }),
          () => ({ url: urlOf(news) }),
        ),

      // Never drops lasso's database: removing the resource leaves it.
      delete: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  )
