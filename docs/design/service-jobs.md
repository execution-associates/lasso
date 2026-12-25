# Service jobs

Status: steps 1 and 2 are built, with a card and a Restart button in the UI.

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

## Where code runs

Agents are trusted. The npm packages they install are not. So:

| A job or service  | Runs in                                              |
| ----------------- | ---------------------------------------------------- |
| With npm packages | workerd, without the shell or files                  |
| Without them      | Plain Bun as throne's user, with the shell and files |

The packages decide, so nobody picks a sandbox. Adding the first package to a service
moves it into workerd, and is refused when its files use what workerd lacks.

[workerd](https://github.com/cloudflare/workerd) is the runtime behind Cloudflare
Workers. It is one binary for Linux and macOS, so throne needs no container system.
Until jobs can run in it, a job that names or imports an npm package is refused. No
live job imports one.

A spike ran a Hono service with zod and a SQLite Durable Object in workerd
1.20261223.1 on Linux:

| Tried                                                                   | Result                                                                                    |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Fetch or open a socket to another loopback port, as throne's own API is | Refused                                                                                   |
| Fetch a public site that was not declared                               | Refused                                                                                   |
| Read `/etc/passwd`, run a command, list environment variables           | Not there                                                                                 |
| Call a declared service with a key added outside the code               | Worked, and the code never held the key                                                   |
| Kill the process, start it again, read the rows                         | All there                                                                                 |
| Use more than a 128 MB limit                                            | The isolate restarted and the service went on; the process reached about 350 MB first     |
| Loop forever                                                            | **The whole service hung.** workerd has no CPU limit, so the health check has to catch it |
| Start                                                                   | 0.3 to 0.6 seconds, about 110 MB of memory                                                |

**workerd's authors say it is not a hardened sandbox.** It keeps a bad package from
the shell, the files and the secrets in ordinary use, but not from an attacker with an
exploit for workerd or V8. That is accepted here. Throne pins its version and updates it.

Its on-disk storage is marked experimental in its config schema, though its README
lists Durable Objects as supported. Throne therefore copies a service's data
before it moves to a new workerd version.

This rule covers what throne installs. An agent can still run `bun install` in a shell.

## Definition

`create_job` and `update_job` take `service`. Files and packages are sent with it.

```json
{
  "name": "notes-api",
  "files": { "main.ts": "import { Hono } from \"hono\" ...", "routes/notes.ts": "..." },
  "dependencies": { "hono": "^4" },
  "service": {
    "port": "auto",
    "health": { "http": "/healthz" },
    "objects": ["Notes"],
    "outbound": {
      "GITHUB": {
        "url": "https://api.github.com",
        "headers": { "authorization": "Bearer {{GITHUB_TOKEN}}" }
      }
    }
  }
}
```

- `main.ts` exports a default with `fetch`, as a Hono app is, which throne serves on
  `port`. In plain Bun it may instead be any program that keeps running, with no port:
  one that listens to a stream, say.

These are for plain Bun:

- Its secrets (`settings.secrets`) and `env` are environment variables. It may read files,
  run commands and reach any host.
- It keeps its data in the folder `STATE_DIR` names, `<state>/services/<job>/`, which
  outlives revisions and restarts.
- Throne serves `fetch` on loopback. A program that opens a port itself has to do the
  same; one found listening more widely is stopped, and its log says why.

These are for workerd:

- `objects` names its Durable Object classes, each with its own SQLite database, bound
  under the class's name. Data is in `<state>/services/<job>/`. It outlives revisions
  and restarts, and is deleted only with the job.
- `outbound` lists every server it may reach, each a binding
  (`env.GITHUB.fetch(...)`). Everything else is refused. A `{{NAME}}` in a header is a
  secret that throne fills in outside the service.
- `settings.secrets` still gives a secret to the code itself, when a header will not do.
  Any package in the service can then read it.
- `memory_mb` is 128 by default.

These are for both:

- `env` holds plain values. An `op://` or `env:` value is refused.
- `port` is `auto` or a number, always on loopback. An `auto` port is chosen once and
  kept. Two services may not have the same one.
- `health` is `{http: path}`, by default `/healthz` with a port. Without a port, a live
  process is enough. It is checked every 10 seconds with
  a 5 second timeout.
- `restart` is `always` (the default), `on_failure` or `never`.
- A service takes no triggers, retries or timeout.
- In plain Bun, `main.ts` may also be written with the jobs' SDK, `job({ run })`. Its
  `run` keeps going, with `secrets`, `hooks`, `decide`, `bot` and `settings.input` as in a
  job. Nothing is replayed: `step` only runs its function and `sleep` only waits.

Programs in other languages, and programs already on disk, are not services in this
version. They would bring unsandboxed packages with them.

## Files and packages

These apply to every job, not only services. `build.ts` does the work, as it does now.

| Today                                                                | Proposed                                                                                                                       |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A job is one file, `main.ts`                                         | `files`: paths inside the job's folder and their text, 2 MB in all. `code` stays as the short way to give `main.ts`            |
| Each save resolves packages afresh, so any edit can upgrade one      | A save starts from the last revision's `bun.lock`. Only packages that were added, changed or named in `packages.update` move   |
| `dependencies` is sent whole to change one                           | `packages: {set: {"hono": "^4"}, remove: ["zod"], update: ["hono"]}`                                                           |
| A save checks syntax and installs                                    | It also bundles the program without running it, which finds imports that do not resolve. Types are not checked                 |
| A failed build is the live revision, and runs fail until it is fixed | A failed build is answered with its error and never goes live                                                                  |
| Built folders stay                                                   | The live revision and the two before it are kept, and any with a run going. Others are built again from their lock when needed |

Every install follows three rules: no package runs an install script
(`trustedDependencies: []`), no version less than 3 days old is chosen
(`minimumReleaseAge`), and exact versions are locked. Packages come from npm only. One
that needs native code or the shell does not work in workerd.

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

- **The answer says how it went.** Saving a service waits up to 30 seconds and
  answers its state, port, installed packages, and the end of its log when it is not
  healthy. An agent need not poll.
- **A bad update undoes itself.** The new revision is built while the old one runs.
  Then the old one stops and the new one starts, a gap of a few seconds. If it is not
  healthy within 30 seconds, the last healthy revision is started again, and the
  answer says so. The database is not put back: a schema change must suit both.
- **Two agents do not overwrite each other.** `update_job` takes the `revision` it
  was written against and is refused when that is no longer the newest.
- **A skill, `throne:jobs`,** ships in the mod with a worked job, a worked Hono
  service with a database and what to do about common failures.

Permissions stay as they are for jobs: the person and agents may do all of this, a
bot may not. A job's card names who made it, and a service's lists what it may reach.

## Supervision

- `enabled` is the wanted state: on starts it, off stops it.
- Only the holder of the runner lease runs services, so a dev server on the same
  database never starts a second copy.
- Each start is a row in `job_runs` with `trigger_kind` `service`. Its log is the
  run's: masked, the latest 1 MB, kept 30 days after it ends.
- The first restart comes after 1 second, doubled each time up to 60. A minute of
  good health resets it.
- Each service is a process of its own, so one that hangs holds up no other.
- Three failed health checks in a row restart it. Checks count from its first
  pass, or 30 seconds after its start.
- Five failures in ten minutes make it `failing`. That sends one alert through the
  job's alert rules, and throne keeps trying every 60 seconds.
- A stop is SIGTERM to its process group, then SIGKILL after 10 seconds.
- `restart_service` stops it and starts it again. A changed secret takes effect at
  the next start.
- A missing secret fails the start by name.
- workerd is downloaded once, when the first service is made, and checked against a
  pinned hash. Every service shares that one copy (about 150 MB on Linux). An upgrade
  removes the old one once no service runs on it.
- A built service is one bundled file. Its `node_modules` is deleted after the build, so
  a service keeps only its last three bundles (about 200 KB each in the spike) and its
  data on disk.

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
health). The definition lives in the job's spec, with its revisions. Services' own
databases are files in throne's state folder and need to be in its backups.

## Order of work

1. Files, locked packages, install rules, edits, checks and revisions.
2. The supervisor, its table and tools, for services in plain Bun.
3. The UI and the skill.
4. workerd, with locked packages, for services.
5. The gateway's `service` transport, then the Hetzner server as a commit of its own.
6. Jobs with npm packages in workerd.

After that, and with an approval of its own, the triage jobs that loop for five minutes at
a time can become services in plain Bun.

To settle while building: how secrets for `outbound` headers reach workerd without
being written to disk, and whether a Postgres driver works through `outbound`.

The end-to-end journey is an agent's, over MCP alone: create a Hono service from
files, store a row, break it with an edit and see it put back, add a package, crash it,
hang it, restart throne and find the row, restore a revision, stop it. A second service
tries what the spike tried, and must be refused.

# Hetzner, the first service

A small MCP server of our own, in workerd, that reads and writes. It can reach only
`api.hetzner.cloud`, and throne adds the token, so the code never holds it.

- It lists servers, volumes, load balancers, floating and primary IPs, snapshots, backups
  and networks, and estimates their monthly cost.
- It creates, changes and deletes them.
- **Anyone with the server's gateway grant can spend money and delete servers**, bots
  included by default. A delete takes the resource's exact name as well as its id, and is
  refused when they do not match. Anything that costs money answers its monthly price.

The community servers were read first:

| Server                            | Finding                                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `joerndyherrn/hetzner-mcp`        | The closest: Apache-2.0, read-only by default, with a cost report to learn from. It is a Node program with three commits and one author, and not on npm |
| `lazyants/hetzner-mcp-server`     | Active and tested, Cloud only, about 190 tools, no read-only mode or cost report; FSL licence                                                           |
| `wbf-solutions/hetzner-cloud-mcp` | Its GitHub repository answers 404. Directories describe a PHP server with SSH access                                                                    |
| `hetzner-mcp` on PyPI             | PyPI answers 404 for it                                                                                                                                 |

## Billing

Neither API has an invoice endpoint. The server can list what exists now and
estimate its monthly cost from current list prices. It cannot see deleted
resources, traffic overage, or older prices. Explaining an actual invoice
needs the invoice's own usage file from the Hetzner account.

## Credentials

`HCLOUD_TOKEN`, from the 1Password item `titan/global`. It covers one project. Robot
(dedicated servers) is left out.
