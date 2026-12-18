# Lasso share Worker

`mise run build:share` produces `dist/worker.mjs` with the shell embedded and `dist/manifest.json` with the initial SQLite migration and binding requirements. Supply the `SHARES` namespace, `FILES` R2 bucket, `MAIL` Email Sending binding, `INSTALL_ID` plain text (eight hexadecimal characters), `HOSTS` JSON map of hostnames to `{slug,from}` (null slug for shared hosts, null sender until Email Sending is ready), and `ACCOUNT_KEY` secret (32 random bytes encoded as lowercase hex). The Worker and bucket use `lasso-share-<INSTALL_ID>`. Apply migration `v1` once. `mise run test` runs local workerd, a mail sink, a fake link and sandbox Chrome.

## Control plane

Use HTTPS. Set `X-Lasso-Time` to Unix milliseconds, `X-Lasso-SHA256` to the lowercase hex body digest, and `X-Lasso-Signature` to the lowercase hex HMAC-SHA256 of five newline-separated strings, with no trailing newline. They are the uppercase method, URL host (including non-default port), pathname, timestamp and lowercase hex SHA-256 of the exact body (empty for GET). Derive 32-byte keys with HKDF-SHA256 from the decoded key, UTF-8 salt `lasso-share-v1` and UTF-8 info `admin` for requests, `link`, `session`, `device`, `returning`, `asset` or `viewer` for the respective capabilities. Omit query strings. Use a fresh timestamp on retries. The object rejects repeats and skew over 60 seconds at arrival. A slow body still has to match its signed digest.

POST JSON under `/_lasso/api/<slug>/` except for raw blob bytes. Slugs match `[a-z0-9-]{1,63}`.

| Path                | Body and result                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `access`            | Replace `{base, owner, title, visibility, people, anonymousWrite?}`. Use an absolute HTTPS base ending in `/`, `private`, `people` or `public`, and a map of lowercase emails to `view` or `edit`. Viewers can emit events and write their own state. Editors can write shared state. Public `anonymousWrite` permits everyone to write, including signed viewers. Titles and owner names are limited to 200 and 120 characters. |
| `manifest`          | `{files:[{path,size,sha256}],events?}` with relative paths, `index.html`, lowercase hashes and Phase 1 event rules. Returns `{version,missing}`. One staged version per share, up to 500 files, 25 MiB per file, 100 MiB total.                                                                                                                                                                                                  |
| `blob/<sha256>`     | Raw bytes of a missing file.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `publish`           | `{version}` checks completeness and switches frames. Repeating the live version succeeds. Cleanup retains blobs referenced by the live, previous and staged manifests.                                                                                                                                                                                                                                                           |
| `invite`            | `{email}` once per listed address until removal or global signout. An explicit resend includes a `resend` UUID, reused on retries.                                                                                                                                                                                                                                                                                               |
| `signout`, `delete` | `{}` invalidates sessions and links. Delete also clears access, versions, state and pending events. Delete removes the share’s `<slug>/<sha256>` R2 objects.                                                                                                                                                                                                                                                                     |

## Sockets

Lasso opens signed `GET /_lasso/link/<slug>` over WSS. One link per share. JSON messages use a `type` field.

- `event` carries `seq,who,anonymous,name,data,at` and optional `count`. Persist before sending cumulative `ack` with `seq`. Deduplicate by share and sequence. Reconnect replays up to 750 signed and 250 anonymous unacknowledged events. `presence` reports `viewers` and cumulative `dropped`. Treat anonymous events as held by default.
- `send_page` with `data` fans out as `message`. Send `state` with `id,scope:"shared",op,key` and `value` for set, `prefix` for keys, `rev` for set/delete. `state.result` returns `id,ok` and the result or error. Stale writes return `current`.
- `state.change` carries `scope,key,rev,source,by` and `value` unless deleted. Reconnect sends all shared entries including tombstones. Both peers advance the page counter to the highest observed revision and increment for local writes. Compare per key by revision, with `lasso` winning ties over `edge`. Send locally authored changes on reconnect. Never reissue an incoming change as a new write. Send `state.ack` with `key,rev` after persisting an edge delete. The edge drops lasso deletes immediately and its own on acknowledgement. Lasso removes its tombstones on acknowledgement. A `state.reject` with `key,rev` suppresses replay of that rejected revision. A shell receiving `load:true` fetches the value with `get` and uses it only if the revision matches. The link gets email attribution. Shells get opaque per-share viewer IDs.

Guests GET the base and `_shell.js`, POST `{email}` to `_auth/request`, and GET `_auth?t=…` to confirm a one-use link. Same-origin POST to that URL exchanges it. The shell opens `_ws` and receives `hello` with a version capability for `_p/<token>/index.html`. Public documents use an extra `d` capability for private storage. A cookie-free public socket gets an ephemeral identity and cannot persist `mine`. A public Page visit renews the same device’s 30-day cookie when fewer than 15 days remain. A 180-day returning-browser cookie reserves sign-in requests for that address on this share and grants no access. HEAD works on shell and asset routes. Malformed and multiple byte ranges return the full response. Unsatisfiable single ranges return 416. Page assets work without cookies, so treat capability URLs as bearer credentials and keep request URLs out of logs.

Signing in to a mail provider does not create a share session. After requesting a link,
guests can open it from their inbox or paste it into the requesting tab, then choose
Continue. The link works once and expires after seven days.

## Limits

State values use up to 256 KiB. Quotas include UTF-8 key bytes. Shared state allows 5,000 keys including pending deletes and 10 MiB. Each guest may allocate 1,000 shared keys. Anonymous writers together may allocate 1,000. Each signed viewer gets 500 personal keys and 2 MiB. Each anonymous device gets 100 keys and 256 KiB. Anonymous data expires after 30 days of inactivity. Each address gets eight devices and 1 MiB. The total is 8 MiB or 10,000 keys. Eviction starts with the writer’s address, then devices inactive for seven days, otherwise the write fails. Documents inline up to 256 KiB of local storage.

Each viewer can send 60 events, 300 state writes and 900 state reads per rolling minute. Anonymous traffic also has ceilings of 120 events, 600 writes and 1,800 reads per address and 300 events, 2,400 writes and 7,200 reads per share per minute. Link requests allow five per address and per email per hour, with two reserved for returning browsers. The share retains up to 1,024 address buckets. IPv6 addresses share a /64 bucket.

The limit is 256 open guest sockets per share and eight per viewer. Anonymous viewers get up to 192 sockets and 16 per address. At capacity the idlest eligible anonymous connection yields its place. Close codes are 4000 for replacement, 4001 for sign-in, 4002 for an unpublished share, 4003 for capacity and 4004 to renew public access. Capacity and transport interruptions retry with backoff.

## Doc protocol

Set `kind` to `doc` on `access`. The object answers a Doc's `access` with JSON
`{protocol}`, the Doc protocol version (`docShareProtocol` in `@lasso/docs`). Lasso
invites people and reports a Doc share live only after its Worker reports the version built
into lasso. A slug keeps its kind. Docs use the same invitations,
path-scoped HttpOnly cookies and management requests as Pages. They have no file manifest,
Page bridge or event channel. The trusted shell opens `doc` relative to the share base.
The upgrade requires the share origin. A sandboxed Page has an opaque origin. Each editor
tab adds `?origin=<id>` (8 to 64 letters, digits and hyphens), its own name for the room;
without one the socket gets a random origin.

The guest receives JSON `hello` with `level`, `name` and `title`, `status` with `offline`
and `paused`, then a full Yjs update when available. Byte 0 starts a Yjs v1 update and
byte 1 starts an awareness frame. Each `received` (with the edit's `id`) retires one
browser edit in order. The browser retries only its own outstanding frames. Close 4403 ends
access. A refusal is settled after the queue is replayed on the confirmed state, so edits
that built on a refused one are refused too. Each tab with a refused edit gets
`{type:"refused",ids}` naming its received edits that were dropped, then close 4400, and
discards its outstanding frames for a fresh replica; the editor keeps that tab's text to
copy. Every other tab, including the same guest's other tabs, gets close 1013, which
preserves pending edits for retry. Close 1013 also follows a revocation, a full queue,
typing faster than 40 edits a second after a burst of 256 (counted per guest email), and a
lasso snapshot that lacks something guests were already sent.

Guests see another guest's cursor named by email only on a people-only Doc. On a public
Doc every guest cursor carries `Guest <n>`, a number tied to the socket; the signed link
still carries the email.

A guest writes only under Yjs client IDs it introduced, each from that ID's current clock.
The object keeps the client-to-email binding in SQLite, and lasso keeps its own and also
protects the IDs of the owner's open editors. An update wholly known already is a replay
and succeeds as a no-op. Cursor frames are coalesced per socket to the latest one every
40 ms. When a guest socket that sent a cursor closes, the object forwards a null state for
its peer so lasso and the other guests drop it.

On the signed link, `doc` carries the tagged frame as base64 `data`. Lasso starts with
`snapshot:true`. The object stamps `email` and `level` and assigns an `id` to each edit.
Awareness also carries `peer` and `clock`. The object stores a confirmed checkpoint, the
confirmed deltas since it (compacted at 127 deltas or 512 KiB) and an ordered SQLite queue. It pauses editing once the queue reaches 256 edits or 4 MiB, including
the frame that crosses the threshold. One edit at a time awaits `docAck` with `id` and `ok`.
Reconnect reapplies queued updates over lasso’s snapshot. Yjs makes duplicate delivery safe.
A negative acknowledgement discards the refused edit, replays the queue and resyncs peers.
A snapshot that lacks an insertion or deletion of the confirmed state (an owner edit lasso
relayed and then lost in a crash) makes every guest take a fresh replica, so guests who
received it and guests who join later never diverge.
