# Lasso share Worker

`mise run build:share` produces `dist/worker.mjs` with the shell embedded and `dist/manifest.json` with the initial SQLite migration and binding requirements. Supply the `SHARES` namespace, `FILES` R2 bucket, `MAIL` Email Sending binding, `INSTALL_ID` plain text (eight hexadecimal characters), `HOSTS` JSON map of hostnames to `{slug,from}` (null slug for shared hosts, null sender until Email Sending is ready), and `ACCOUNT_KEY` secret (32 random bytes encoded as lowercase hex). Apply migration `v1` once. `mise run test` runs local workerd, a mail sink, a fake link and sandbox Chrome.

## Control plane

Use HTTPS. Set `X-Lasso-Time` to Unix milliseconds, `X-Lasso-SHA256` to the lowercase hex body digest, and `X-Lasso-Signature` to the lowercase hex HMAC-SHA256 of five newline-separated strings, with no trailing newline. They are the uppercase method, URL host (including non-default port), pathname, timestamp and lowercase hex SHA-256 of the exact body (empty for GET). Derive 32-byte keys with HKDF-SHA256 from the decoded key, UTF-8 salt `lasso-share-v1` and UTF-8 info `admin` for requests, `link`, `session`, `asset` or `viewer` for the respective capabilities. Omit query strings. Use a fresh timestamp on retries. The object rejects repeats and skew over 60 seconds.

POST JSON under `/_lasso/api/<slug>/` except for raw blob bytes. Slugs match `[a-z0-9-]{1,63}`.

| Path                | Body and result                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `access`            | Replace `{base, owner, title, visibility, people, anonymousWrite?}`. Use an absolute HTTPS base ending in `/`, `private`, `people` or `public`, and a map of lowercase emails to `view` or `edit`. Viewers can emit events and write their own state. Editors can write shared state. Public anonymous visitors need `anonymousWrite: true` to do so. |
| `manifest`          | `{files:[{path,size,sha256}],events?}` with relative paths, `index.html`, lowercase hashes and Phase 1 event rules. Returns `{version,missing}`. One staged version per share, up to 500 files, 25 MiB per file, 100 MiB total.                                                                                                                       |
| `blob/<sha256>`     | Raw bytes of a missing file.                                                                                                                                                                                                                                                                                                                          |
| `publish`           | `{version}` checks completeness and switches frames. Repeating the live version succeeds.                                                                                                                                                                                                                                                             |
| `invite`            | `{email}` once per listed address until removal or global signout. An explicit resend includes a `resend` UUID, reused on retries.                                                                                                                                                                                                                    |
| `signout`, `delete` | `{}` invalidates sessions and links. Delete also clears access, versions, state and pending events. Delete removes the share’s `<slug>/<sha256>` R2 objects.                                                                                                                                                                                          |

## Sockets

Lasso opens signed `GET /_lasso/link/<slug>` over WSS. One link per share. JSON messages use a `type` field.

- `event` carries `seq,who,anonymous,name,data,at` and optional `count`. Persist before sending cumulative `ack` with `seq`. Deduplicate by share and sequence. Reconnect replays up to 750 signed and 250 anonymous unacknowledged events. `presence` reports `viewers` and cumulative `dropped`. Treat anonymous events as held by default.
- `send_page` with `data` fans out as `message`. Send `state` with `id,scope:"shared",op,key` and `value` for set, `prefix` for keys, `rev` for set/delete. `state.result` returns `id,ok` and the result or error. Stale writes return `current`.
- `state.change` carries `scope,key,rev,source,by` and `value` unless deleted. Reconnect sends all shared entries including tombstones. Both peers advance the page counter to the highest observed revision and increment for local writes. Compare per key by revision, with `lasso` winning ties over `edge`. Send locally authored changes on reconnect. Never reissue an incoming change as a new write. Send `state.ack` with `key,rev` after persisting an edge delete. Acknowledged deletes expire after 30 days. The link gets email attribution. Shells get opaque per-share viewer IDs.

Guests GET the base and `_shell.js`, POST `{email}` to `_auth/request`, and GET `_auth?t=…` to confirm a one-use link. Same-origin POST to that URL exchanges it. The shell opens `_ws` and receives `hello` with a version capability for `_p/<token>/index.html`. Public documents use an extra `d` capability for private storage. A cookie-free public socket gets an ephemeral device identity. Page assets work without cookies, so treat capability URLs as bearer credentials and keep request URLs out of logs.

## Limits

State values use up to 256 KiB. Shared state allows 5,000 keys including tombstones and 10 MiB. Each signed viewer gets 500 personal keys and 2 MiB. Each anonymous device gets 100 keys and 256 KiB. Anonymous data expires after 30 days of inactivity. Above 8 MiB or 10,000 anonymous keys, the oldest devices are evicted first. Documents inline up to 256 KiB of local storage.

Each viewer can send 60 events and 300 state operations per rolling minute. Anonymous traffic also has ceilings of 120 events per address, 300 events per share and 1,200 state operations per share per minute. Link requests allow five per address and per email per hour. IPv6 addresses share a /64 bucket.

The guest socket limit is 256 per share and eight per viewer. Close codes are 4000 for replacement, 4001 for sign-in, 4002 for an unpublished share, 4003 for capacity and 4004 to renew public access. A transport interruption reconnects with backoff and keeps the current frame until its capability changes.
