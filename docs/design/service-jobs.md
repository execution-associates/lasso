# Service jobs

Status: proposed. Nothing here is built.

A service job is a long-running program that is not an agent, such as an MCP
server, which throne starts, watches, restarts and shows beside its other jobs.

## What throne has already

| Piece                                             | Does                                                                                            | Lacks for a service                                                                   |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `schedule_command` with `monitor` (`commands.ts`) | Runs a shell line, restarts it 5 seconds after any exit, kills its process group if throne dies | Name, secrets, environment, health, backoff, a place in the UI; keeps 16 KB of output |
| Jobs (`jobs/`)                                    | Names, revisions, secrets, masked logs, run history, alerts, UI and tools                       | A run is a DBOS workflow that ends, and is replayed after a restart                   |
| Gateway stdio servers (`gateway/stdio.ts`)        | Starts an MCP server on the first call, with secrets, and again after it exits                  | Only MCP over stdio; no log, no health                                                |
| Bots (`bots.ts`)                                  | Keep sessions running                                                                           | Built around herdr terminals and Claude Code                                          |

So a service is a kind of job, run by a small supervisor that uses the process
wrapper `supervise` from `commands.ts`. It does not go through DBOS.

## Definition

`create_job` and `update_job` take `service`. The program comes from one of two places.

**Code kept in throne.** Files and packages are sent with the job, and throne
installs and runs them. This is the usual way.

```json
{
  "name": "notes-api",
  "files": { "main.ts": "import { Hono } from \"hono\" ...", "routes/notes.ts": "..." },
  "dependencies": { "hono": "^4" },
  "service": { "port": "auto", "health": { "http": "/healthz" } },
  "settings": { "secrets": ["NOTES_KEY"] }
}
```

**A program already on disk.** `command` and an absolute `cwd`; throne installs nothing.

```json
{
  "name": "hetzner",
  "service": {
    "command": "node cli.js --http --port $PORT",
    "cwd": "/srv/hetzner-mcp",
    "port": 8931,
    "health": { "http": "/healthz" }
  },
  "settings": { "secrets": ["HETZNER_READ_TOKEN"] }
}
```

- With `files`, the command is `bun main.ts` unless `command` says otherwise, such
  as `node server.js`. The packages are in the same `node_modules` either way. Node
  must be on throne's `PATH`; Bun is always there, as throne's own binary.
- A service needs no SDK. Throne gives it its secrets, `env`, `PORT` and
  `HOST=127.0.0.1` as environment variables.
- `port` is `auto` or a number. An `auto` port is chosen once and kept. Two services
  may not have the same one. A service whose port is open beyond loopback is
  stopped, and its log says why (Bun listens on every interface unless told not to).
- `env` holds plain values. An `op://` or `env:` value is refused, as for a
  stdio server; secrets are named in `settings.secrets`.
- `health` is `{http: path}`, `{tcp: true}`, or absent, when a live process is
  enough. It is checked every 10 seconds with a 5 second timeout.
- `restart` is `always` (the default), `on_failure` or `never`.
- A service takes no triggers, input, retries or timeout.

## Files and packages

These apply to every job, not only services. `build.ts` does the work, as it does now.

| Today                                                                | Proposed                                                                                                                       |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A job is one file, `main.ts`                                         | `files`: paths inside the job's folder and their text, 2 MB in all. `code` stays as the short way to give `main.ts`            |
| Each save resolves packages afresh, so any edit can upgrade one      | A save starts from the last revision's `bun.lock`. Only packages that were added, changed or named in `packages.update` move   |
| `dependencies` is sent whole to change one                           | `packages: {set: {"hono": "^4"}, remove: ["zod"], update: ["hono"]}`                                                           |
| A save checks syntax and installs                                    | It also bundles the program without running it, which finds imports that do not resolve. Types are not checked                 |
| A failed build is the live revision, and runs fail until it is fixed | A failed build is kept with its error and never goes live                                                                      |
| Built folders stay                                                   | The live revision and the two before it are kept, and any with a run going. Others are built again from their lock when needed |

Packages come from npm, or from anywhere else `bun install` takes a version. Bun
runs install scripts only for packages on its trusted list, and throne adds none.
Python and other languages use `command`; `uv run` installs a script's own packages.

## For agents

An agent should be able to write, ship, check and fix a job or service with
throne's MCP tools alone, and learn from each answer whether it worked.

| To                     | Call                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Create                 | `create_job`                                                                                                               |
| Change a few lines     | `update_job` with `edits: [{file, old, new}]`; each `old` must occur exactly once                                          |
| Change packages        | `update_job` with `packages`                                                                                               |
| Try without going live | `create_job` or `update_job` with `check: true`: builds, answers what would change, saves nothing                          |
| Look                   | `list_jobs`, without scripts, so it stays short; `get_job` for one job's files, packages and state                         |
| Read the log           | `read_run_log`, which also takes a job's name for its latest run, and `tail` for the last lines                            |
| Start, stop            | `update_job` with `enabled`                                                                                                |
| Restart                | `restart_service` (new)                                                                                                    |
| Undo                   | `list_job_revisions` (new), then `restore_job_revision` (new), which makes an old revision the newest with the lock it had |

- **The answer says how it went.** Saving a service waits up to 60 seconds and
  answers its state, port, installed packages, and the end of its log when it is not
  healthy. An agent need not poll.
- **A bad update undoes itself.** The new revision is built while the old one runs.
  Then the old one stops and the new one starts, a gap of a few seconds. If it is not
  healthy within 60 seconds, the last healthy revision is started again, and the
  answer says so. Without `health`, staying up for 10 seconds counts.
- **Two agents do not overwrite each other.** `update_job` takes the `revision` it
  was written against and is refused when that is no longer the newest.
- **A skill, `throne:jobs`,** ships in the mod with a worked job, a worked Hono
  service and what to do about common failures.

Permissions stay as they are for jobs: the person and agents may do all of this, a
bot may not. A service runs as throne's user with that user's files and network, and
is not sandboxed. Its card names who made it.

## Supervision

- `enabled` is the wanted state: on starts it, off stops it.
- Only the holder of the runner lease runs services, so a dev server on the same
  database never starts a second copy.
- Each start is a row in `job_runs` with `trigger_kind` `service`. Its log is the
  run's: masked, the latest 1 MB, kept 30 days after it ends.
- The first restart comes after 1 second, doubled each time up to 60. A minute of
  good health resets it.
- Three failed health checks in a row restart it. Checks count from its first
  pass, or 60 seconds after its start.
- Five failures in ten minutes make it `failing`. That sends one alert through the
  job's alert rules, and throne keeps trying every 60 seconds.
- A stop is SIGTERM to its process group, then SIGKILL after 10 seconds.
- `restart_service` stops it and starts it again. A changed secret takes effect at
  the next start.
- A missing secret fails the start by name.

**A throne restart restarts every service.** Services are throne's children, so a
deploy takes them down for a few seconds. The other choice is a systemd user unit
for each service, started and read by throne. Those outlive a deploy, but need a
second implementation for macOS and another way to pass secrets and collect logs.

## Where it shows

- Tools: `list_jobs` and `get_job` answer `service: {state, since, restarts,
  last_exit, health}`, its state one of `starting`, `healthy`, `unhealthy`,
  `backing_off`, `failing`, `stopped`. `run_job` on a service is refused and names
  `restart_service`.
- UI: a card on Jobs with its state and uptime, a Service filter, and a job page
  with its definition, live log, past starts, and Restart and Stop.

## Through the gateway

The gateway accepts HTTPS upstreams only, so it cannot reach a service on
loopback. A gateway server gets a third transport, `service`, that names a service
job; the gateway takes the address from the job's `port`. No other plain HTTP
address is allowed. While the service is down, the server's status says why.

## Storage

One table, `job_services` (job, state, run, process group, failures, next start,
health). The definition lives in the job's spec, with its revisions.

## Order of work

1. Files, locked packages, edits, checks and revisions, for the jobs there are now.
2. The supervisor, its table and tools.
3. The UI and the skill.
4. The gateway's `service` transport.
5. The Hetzner server, as a commit of its own.

The end-to-end journey is an agent's, over MCP alone: create a Hono service from
files, call it, break it with an edit and see it put back, add a package, crash it,
hang it, restart throne, restore a revision, stop it.

# Hetzner, the first service

**It does not need a service job.** The gateway can run it over stdio now, as it
runs `intake` and `ardia`. It makes a small first service because it is read-only
and nothing depends on it.

## Which server

| Server                            | Finding                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `joerndyherrn/hetzner-mcp`        | Best fit. Apache-2.0; read-only by default; Cloud, Storage Boxes and Robot; cost estimate for each resource; HTTP on loopback with `/healthz`. Risks: three commits, one author, not on npm |
| `lazyants/hetzner-mcp-server`     | Active and tested, Cloud only, about 190 tools, no read-only mode or cost report; FSL licence                                                                                               |
| `wbf-solutions/hetzner-cloud-mcp` | Its GitHub repository answers 404. Directories describe a PHP server with SSH access                                                                                                        |
| `hetzner-mcp` on PyPI             | PyPI answers 404 for it                                                                                                                                                                     |

Fork the first at `9e4b6e7`, read all of it, run its tests in a sandbox, and pin
the build. Its read-only mode is enforced in its tools, not in its HTTP client, so
a Read token is the real guard.

## Billing

Neither API has an invoice endpoint. The server can list what exists now and
estimate its monthly cost from current list prices. It cannot see deleted
resources, traffic overage, or older prices. Explaining an actual invoice
needs the invoice's own usage file from the Hetzner account.

## Credentials

- Cloud: an API token with **Read** permission. A token covers one project, so
  each project needs its own.
- Robot: a separate webservice user. Another project's documentation says it has no
  read-only kind, so it could also order and cancel servers.
