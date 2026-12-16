# Lasso share Worker

`mise run build:share` produces `dist/worker.mjs` with the shell embedded and `dist/manifest.json` with the initial SQLite migration and binding requirements. Supply the `SHARES` namespace, `FILES` R2 bucket, `MAIL` Email Sending binding, `FROM` sender (`share@<sending subdomain>`), `HOSTS` JSON map of dedicated hostnames to slugs (otherwise use `/<slug>/`), and `ACCOUNT_KEY` secret (32 random bytes encoded as lowercase hex). Apply migration `v1` once. `mise run test` runs local workerd, a mail sink, a fake link and sandbox Chrome.

## Control plane

Use HTTPS. Set `X-Lasso-Time` to Unix milliseconds `X-Lasso-SHA256` to the lowercase hex body digest, and `X-Lasso-Signature` to the lowercase hex HMAC-SHA256 of five newline-separated strings, with no trailing newline. They are the uppercase method, URL host (including non-default port), pathname, timestamp and lowercase hex SHA-256 of the exact body (empty for GET). Derive 32-byte keys with HKDF-SHA256 from the decoded key, UTF-8 salt `lasso-share-v1` and UTF-8 info `admin` for requests, `link`, `session`, `asset` or `viewer` for the respective capabilities. Omit query strings. Use a fresh timestamp on retries. The object rejects repeats and skew over 60 seconds.

POST JSON under `/_lasso/api/<slug>/` except for raw blob bytes. Slugs match `[a-z0-9-]{1,63}`.

| Path                | Body and result                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `access`            | Replace `{base, owner, title, visibility, people}`. Use an absolute HTTPS base ending in `/`, `private`, `people` or `public`, and a map of lowercase emails to `view` or `edit`. Viewers can emit events and write their own state. Editors and public anonymous visitors can also write shared state. |
| `manifest`          | `{files:[{path,size,sha256}],events?}` with relative paths, `index.html`, lowercase hashes and Phase 1 event rules. Returns `{version,missing}`. One staged version per share.                                                                                                                          |
| `blob/<sha256>`     | Raw bytes of a missing file.                                                                                                                                                                                                                                                                            |
| `publish`           | `{version}` checks completeness and switches frames. Repeating the live version succeeds.                                                                                                                                                                                                               |
| `invite`            | `{email}` once per listed address until removal or global signout.                                                                                                                                                                                                                                      |
| `signout`, `delete` | `{}` invalidates sessions and links. Delete also clears access, versions, state and pending events. Delete removes the share’s `<slug>/<sha256>` R2 objects.                                                                                                                                            |

## Sockets

Lasso opens signed `GET /_lasso/link/<slug>` over WSS. One link per share. JSON messages use a `type` field.

- `event` carries `seq,who,anonymous,name,data,at` and optional `count`. Persist before sending cumulative `ack` with `seq`. Deduplicate by share and sequence. Reconnect replays up to 1,000 unacknowledged events. `presence` reports `viewers` and cumulative `dropped`. Treat anonymous events as held by default.
- `send_page` with `data` fans out as `message`. Send `state` with `id,scope:"shared",op,key` and `value` for set, `prefix` for keys, `rev` for set/delete. `state.result` returns `id,ok` and the result or error. Stale writes return `current`.
- `state.change` carries `scope,key,rev,source,by` and `value` unless deleted. Reconnect sends all shared entries including tombstones. Both peers advance the page counter to the highest observed revision and increment for local writes. Compare per key by revision, with `lasso` winning ties over `edge`. Send locally authored changes on reconnect. Never reissue an incoming change as a new write.

Guests GET the base and `_shell.js`, POST `{email}` to `_auth/request`, and GET `_auth?t=…` to exchange a one-use link. The shell opens `_ws` and receives `hello` with a version capability for `_p/<token>/index.html`. Public documents use an extra `d` capability for private storage. A cookie-free public socket gets an ephemeral device identity. Page assets work without cookies, so treat capability URLs as bearer credentials and keep request URLs out of logs.
