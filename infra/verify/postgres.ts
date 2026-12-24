// A throwaway Postgres 17 in the sandbox, for the tests that run on a Postgres
// server (THRONE_TEST_DATABASE_URL). Runs inside the sandbox, never on the host:
// installs Postgres there once (the PGDG apt repository), makes a cluster in
// ~/pgtest that trusts every local connection and listens on 127.0.0.1:5433
// only, and starts it unless it runs. `bun infra/verify/postgres.ts` prints
// the URL the tests take. As root (a claude.ai cloud session, which is its own
// sandbox) the cluster is the postgres user's, since Postgres refuses root.
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"

const bin = "/usr/lib/postgresql/17/bin"
const port = 5433

const sh = (argv: Array<string>) => {
  const ran = Bun.spawnSync(argv, { stdin: "ignore", stdout: "ignore", stderr: "inherit" })
  if (ran.exitCode !== 0) throw new Error(`${argv.join(" ")} failed (exit ${ran.exitCode})`)
}

const root = process.getuid?.() === 0
const sudo = root ? [] : ["sudo", "-n"]
const asOwner = root ? ["runuser", "-u", "postgres", "--"] : []

/** Installs, makes and starts the sandbox's Postgres as needed; its URL. */
export const ensurePostgres = (): string => {
  const data = join(root ? "/var/lib/postgresql" : (process.env.HOME ?? ""), "pgtest")
  if (!existsSync(`${bin}/postgres`)) {
    sh([...sudo, "apt-get", "update", "-qq"])
    sh([...sudo, "apt-get", "install", "-y", "-q", "postgresql-common"])
    sh([...sudo, "/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh", "-y"])
    sh([...sudo, "apt-get", "install", "-y", "-q", "postgresql-17"])
  }
  const version = join(data, "PG_VERSION")
  if (!existsSync(version) || statSync(version).size === 0)
    sh([...asOwner, `${bin}/initdb`, "-D", data, "-U", "dev", "--auth=trust", "-E", "UTF8"])
  const status = Bun.spawnSync([...asOwner, `${bin}/pg_ctl`, "-D", data, "status"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  if (status.exitCode !== 0)
    // Fast and unsafe on a crash (fsync off): it holds nothing but test databases.
    sh([
      ...asOwner,
      `${bin}/pg_ctl`,
      "-D",
      data,
      "-l",
      `${data}/log`,
      "-w",
      "-o",
      `-k ${data} -c listen_addresses=127.0.0.1 -p ${port} -c max_connections=400 -c fsync=off`,
      "start",
    ])
  return `postgresql://dev@127.0.0.1:${port}/postgres`
}

if (import.meta.main) console.log(ensurePostgres())
