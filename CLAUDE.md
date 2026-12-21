# CLAUDE.md

Lasso: a Bun server (`packages/server`), an Effect UI built into its binary (`packages/ui`), chat (`packages/chat`, in the server's process), the wire types they share (`packages/protocol`), a Go relay beside each bot (`relay`), a Claude Code mod (`mod`), a Tauri desktop app that opens a lasso server (`desktop`), and a Capacitor iPhone app that does the same, shipped through TestFlight (`mobile`). README.md says what lasso is and how to install it; docs/development.md describes every piece and how to run it.

## Working here

- Installs, checks, tests and builds run in this checkout's isb sandbox through the mise tasks (`mise run check`, `mise run test`, `mise run build`), never on the host. The server runs on the host, where herdr-core's socket is.
- Each checkout has its own sandbox (`LASSO_SANDBOX`, from `scripts/lib/sandbox.sh`). A bare isb command is `scripts/isb.sh exec dev -- …`. A new checkout needs `mise run install` once.
- After a change that affects the UI, start `mise run dev` in the background (no need to ask) and give the person its URL, so they can see it.
- The UI's tests are vitest (`cd packages/ui && bun run test`). `bun test` there runs them without their DOM and fails.
- `mise run verify` is check and test together, each job at once (`scripts/verify-jobs.sh` lists them). A pass on a checkout with nothing uncommitted stamps that tree, and `scripts/deploy.sh` then builds it without running its typechecks and tests again.
- `tsc` here is ts-rust (`typescript` in `package.json` is `@tsc-rs/typescript`, pinned), a Rust port of the TypeScript 7 compiler: the code is checked by TypeScript 7's rules.
- `mise run check` must pass before a commit lands: tsc for each package, `packages/ui/scripts/classes.ts` (no arbitrary Tailwind values outside its documented exceptions), oxlint with no errors, oxfmt, gofmt and go vet, and cargo fmt and clippy for the desktop app.
- Agent status (working, idle, blocked) comes only from herdr-core. Lasso never infers it from a screen.
- Lasso hands its bundled mod to Claude Code on agent creation, fork and resume and on bot starts and restarts. An enabled `lasso` plugin takes precedence unless `LASSO_DEV_MOD_DIR` selects a checkout. See `docs/development.md` for remote machines.
- A bot is Claude Code, or omp (its `harness`), with one instructions file, CLAUDE.md.
- Notifications go out only for what is in the Inbox (`PushGate`, push.ts).

## Testing policy

- End-to-end first. For new behavior and regressions, start with the user's action in the real app and assert the observable result. Extend an existing journey in `packages/server/e2e` before adding a separate case. Drive the built UI through Chrome or use a real HTTP/MCP client for API behavior. Check the other end: the receiving terminal, another editor, or a fresh process.
- Use the production Effect layers, real Postgres, herdr-core, relay and sockets in isolation. Substitute only external dependencies such as a paid model. Do not script the response from another part of Lasso or inject UI state to make a journey pass.
- Add a focused test only for a boundary the journey cannot cover well: algorithms, parsing, authorization matrices, failure injection, races or timing. Preserve those cases. When moving a workflow up, remove the redundant simulation once its observable behavior is covered.
- There is one suite: `mise run test`. `mise run verify` adds checks to the same suite; CI, wrap and unstamped deploys use the same gate. `scripts/verify-jobs.sh` is the only job list. Never introduce a separate required test command or a reduced release checklist.

## Deploying

`scripts/deploy.sh` (`mise run deploy:script`) typechecks and tests in the sandbox unless `mise run verify` already passed on this tree, builds there, then deploys with Alchemy on the host (`infra/alchemy.run.ts`, settings in `~/.config/lasso/deploy.env`): the binaries and mod into `~/.local/share/lasso`, `/etc/lasso.env`, and the units, each restarted only when what it runs changed, so `lasso-tap.service` and the model gateway's `lasso-llm.service` stay up through an ordinary deploy. It holds this host's deploy lock throughout, so a second deploy waits for the first. `mise run plan` shows what a deploy would change. Check it with `systemctl show lasso -p ActiveEnterTimestamp` and `curl -s http://127.0.0.1:$LASSO_PORT/healthz` (`LASSO_PORT` is in `/etc/lasso.env`), which answers `ok`. Its state is `~/.lasso/state`. Its database is the Postgres server `LASSO_DATABASE_URL` names in `/etc/lasso.env` (the password in `~/.pgpass`), and DBOS (durable job firings, watch runs, the updates' schedule, `durable.ts`) keeps its tables there in the schema `dbos`. On titan that server is the isb database `lasso-db` (127.0.0.1:5432), declared in the Alchemy stack (`infra/`).

## Releasing

A `v<version>` tag whose version equals `package.json`'s publishes a GitHub Release (`.github/workflows/release.yml`). Each platform gets an archive with lasso (one program), lasso-ask and lasso-ask-wait (links to it) and the mod, and `install.sh` installs the newest. Notes come from `docs/releases/<tag>.md` when that file exists, else GitHub generates them. The same release carries the desktop app (`desktop/`): its Windows and Linux builds come from the workflow, its Mac build, signed and notarized, from minime through `desktop/scripts/publish-mac.sh`, which the wrap skill runs. The `wrap` skill (`.claude/skills/wrap`) runs a release. Committing or merging to `main` pushes it, so verify on the branch with main merged in first.

## Security

- Never bind 0.0.0.0. The listeners are loopback: local (trusted), Access (every request needs a verified Cloudflare Access assertion, but `POST /hooks/jobs/trg_…`, a job's webhook, which Cloudflare Access bypasses and its own hashed key admits: `jobHookPath`, listener-entry.ts), and bots (a bot's own token).
- The file and terminal routes act as the running user on any machine herdr-core reaches. They sit behind `/api`'s door and stay there.
- Lasso's settings live in its database (Settings › Server, `server-settings.ts`); only where a process listens and which state it opens stay in its environment (`/etc/lasso.env`), except the Access listener's port, which is a setting a dev server never opens (`access-listener.ts`). The Access settings change only on the local listener: never through Access, never a tool there.
- A secret is a reference (`op://…`, `env:NAME`), or one typed into Settings, kept in the database's `secrets` table (`secrets.ts`). Only the code that uses a secret reads it; it is never put in another table, written to a log, or returned by an API. The exception is Settings › Secrets (`agent-secrets.ts`), the secrets agents, bots and jobs use: a kept value or an `op://` reference, never `env:`, sealed in the database, each read logged with its reader; or served from a linked vault (`secret-links.ts`, Settings › Secrets › Linked vaults), kept in step with it both ways, what was read sealed in the `secrets` table too, and its logins read with `read_login`. Everything that reaches lasso's MCP and API is trusted (its own agents and bots on any machine, the person, claude.ai), so any of them may read one: `/api/secrets/values` on the local listener for `lasso secret`, and `read_secret`. What guards a value is where it ends up: `read_secret` answers `⟨secret NAME⟩` unless asked to reveal, and the tap replaces every value with `⟨secret NAME⟩` in what a session sends its model unless that session unmasked it (`unmask_secret`). Never let anything untrusted reach lasso's MCP or API: it could read every secret.
