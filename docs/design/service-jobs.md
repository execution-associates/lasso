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

`create_job` and `update_job` take `service` in place of `code`:

```json
{
  "name": "hetzner",
  "service": {
    "command": "node /srv/hetzner-mcp/cli.js --http --port 8931",
    "cwd": "/srv/hetzner-mcp",
    "env": { "HETZNER_MCP_MODE": "read-only" },
    "port": 8931,
    "health": { "http": "/healthz" },
    "restart": "always"
  },
  "settings": { "secrets": ["HETZNER_READ_TOKEN"] }
}
```

- `env` holds plain values. An `op://` or `env:` value is refused, as for a
  stdio server; secrets are named in `settings.secrets`.
- `port` is the loopback port it listens on. Two services may not name the same one.
- `health` is `{http: path}`, `{tcp: true}`, or absent, when a live process is
  enough. It is checked every 10 seconds with a 5 second timeout.
- `restart` is `always` (the default), `on_failure` or `never`.
- A service takes no triggers, input, retries or timeout.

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
- A new revision, or `restart_service`, stops it and starts it again. A changed
  secret takes effect at the next start.
- A missing secret fails the start by name.

**A throne restart restarts every service.** Services are throne's children, so a
deploy takes them down for a few seconds. The other choice is a systemd user unit
for each service, started and read by throne. Those outlive a deploy, but need a
second implementation for macOS and another way to pass secrets and collect logs.

## Where it shows

- Tools: `list_jobs` and `get_job` answer `service: {state, since, restarts,
  last_exit, health}`, its state one of `starting`, `healthy`, `unhealthy`,
  `backing_off`, `failing`, `stopped`. `read_run_log` has its log. `restart_service`
  is the one new tool. `run_job` on a service is refused and names it.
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

1. The supervisor, its table and tools, with an end-to-end journey: create, crash,
   restart, hang, secret masking, throne restart, stop.
2. The UI.
3. The gateway's `service` transport.
4. The Hetzner server, as a commit of its own.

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
