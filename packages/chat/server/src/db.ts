import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"

/**
 * The schema, as ordered steps. A step is applied once and recorded in
 * `chat_schema_migrations`; a new step is appended, never edited. Every
 * table and index is named `chat_…`, since chat's tables live in lasso's
 * database beside lasso's own.
 */
const migrations: readonly string[] = [
  `
  CREATE TABLE chat_people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE chat_bots (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE chat_bot_tokens (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  );
  CREATE TABLE chat_grants (
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    owner INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (person_id, bot_id)
  );
  CREATE TABLE chat_devices (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_seen_at TEXT,
    revoked_at TEXT
  );
  CREATE TABLE chat_threads (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('main', 'thread')),
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX chat_threads_main ON chat_threads(person_id, bot_id) WHERE kind = 'main';
  CREATE TABLE chat_messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('person', 'bot')),
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 1,
    state TEXT,
    client_id TEXT,
    in_reply_to TEXT,
    reply_token_hash TEXT,
    reply_opened_at INTEGER,
    reply_closed_at INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX chat_messages_thread ON chat_messages(thread_id, seq);
  CREATE UNIQUE INDEX chat_messages_client ON chat_messages(thread_id, client_id) WHERE client_id IS NOT NULL;
  CREATE INDEX chat_messages_reply_token ON chat_messages(reply_token_hash) WHERE reply_token_hash IS NOT NULL;
  CREATE TABLE chat_asks (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    why TEXT,
    options TEXT NOT NULL,
    allow_other INTEGER NOT NULL,
    dedupe_key TEXT,
    state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'withdrawn')),
    revision INTEGER NOT NULL DEFAULT 1,
    answer TEXT,
    resolved_at TEXT,
    resolution TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE UNIQUE INDEX chat_asks_open_key ON chat_asks(person_id, bot_id, dedupe_key)
    WHERE state = 'open' AND dedupe_key IS NOT NULL;
  CREATE INDEX chat_asks_person ON chat_asks(person_id, state);
  CREATE TABLE chat_bot_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('message', 'ask_answered')),
    person_id TEXT NOT NULL,
    device_id TEXT,
    thread_id TEXT NOT NULL,
    message_id TEXT,
    ask_id TEXT,
    body TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued', 'claimed', 'acked', 'dropped')),
    claim_session TEXT,
    claimed_at INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX chat_bot_events_queue ON chat_bot_events(bot_id, state, id);
  CREATE TABLE chat_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL,
    type TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX chat_events_person ON chat_events(person_id, id);
  `,
  // Slice 2: the owner's API, complete asks, jobs, permission relay,
  // attachments and push. `asks` and `bot_events` are rebuilt because their
  // CHECKs list the states and kinds, and SQLite cannot alter a CHECK.
  `
  ALTER TABLE chat_people ADD COLUMN time_zone TEXT;
  ALTER TABLE chat_people ADD COLUMN quiet_start INTEGER;
  ALTER TABLE chat_people ADD COLUMN quiet_end INTEGER;
  ALTER TABLE chat_bots ADD COLUMN permission_relay INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE chat_bots ADD COLUMN channel_seen_at INTEGER;
  ALTER TABLE chat_threads ADD COLUMN archived_at TEXT;
  ALTER TABLE chat_messages ADD COLUMN ask_id TEXT;
  ALTER TABLE chat_messages ADD COLUMN job_id TEXT;

  CREATE TABLE chat_asks_next (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    why TEXT,
    category TEXT NOT NULL DEFAULT 'other'
      CHECK (category IN ('money', 'people', 'other', 'permission')),
    options TEXT NOT NULL,
    allow_other INTEGER NOT NULL,
    dedupe_key TEXT,
    state TEXT NOT NULL
      CHECK (state IN ('open', 'answered', 'withdrawn', 'dropped', 'expired')),
    revision INTEGER NOT NULL DEFAULT 1,
    answer TEXT,
    resolved_at TEXT,
    resolution TEXT,
    -- when an open ask expires, in milliseconds
    deadline_at INTEGER,
    -- on a dropped ask: when the bot is told; NULL once it was (or never will be)
    drop_tell_at INTEGER,
    -- a relayed approval: Claude Code's request id and what it said of the call
    permission_request_id TEXT,
    permission TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
  );
  INSERT INTO chat_asks_next (id, person_id, bot_id, thread_id, question, why, options, allow_other,
      dedupe_key, state, revision, answer, resolved_at, resolution, created_at, updated_at, closed_at)
    SELECT id, person_id, bot_id, thread_id, question, why, options, allow_other,
      dedupe_key, state, revision, answer, resolved_at, resolution, created_at, updated_at, closed_at
    FROM chat_asks;
  DROP TABLE chat_asks;
  ALTER TABLE chat_asks_next RENAME TO chat_asks;
  CREATE UNIQUE INDEX chat_asks_open_key ON chat_asks(person_id, bot_id, dedupe_key)
    WHERE state = 'open' AND dedupe_key IS NOT NULL;
  CREATE UNIQUE INDEX chat_asks_open_permission ON chat_asks(bot_id, permission_request_id)
    WHERE state = 'open' AND permission_request_id IS NOT NULL;
  CREATE INDEX chat_asks_person ON chat_asks(person_id, state);
  CREATE INDEX chat_asks_deadline ON chat_asks(deadline_at) WHERE state = 'open' AND deadline_at IS NOT NULL;
  CREATE INDEX chat_asks_drop_tell ON chat_asks(drop_tell_at) WHERE drop_tell_at IS NOT NULL;

  CREATE TABLE chat_bot_events_next (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN
      ('message', 'ask_answered', 'ask_expired', 'ask_dropped', 'job', 'permission')),
    -- NULL on a job's event: no person sent it
    person_id TEXT,
    device_id TEXT,
    thread_id TEXT,
    message_id TEXT,
    ask_id TEXT,
    job_id TEXT,
    body TEXT NOT NULL,
    -- how many firings a job's undelivered event stands for
    count INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL CHECK (state IN ('queued', 'claimed', 'acked', 'dropped')),
    claim_session TEXT,
    claimed_at INTEGER,
    created_at TEXT NOT NULL
  );
  INSERT INTO chat_bot_events_next (id, bot_id, kind, person_id, device_id, thread_id, message_id,
      ask_id, body, state, claim_session, claimed_at, created_at)
    SELECT id, bot_id, kind, person_id, device_id, thread_id, message_id,
      ask_id, body, state, claim_session, claimed_at, created_at
    FROM chat_bot_events;
  DROP TABLE chat_bot_events;
  ALTER TABLE chat_bot_events_next RENAME TO chat_bot_events;
  CREATE INDEX chat_bot_events_queue ON chat_bot_events(bot_id, state, id);
  CREATE INDEX chat_bot_events_job ON chat_bot_events(job_id, state) WHERE job_id IS NOT NULL;

  -- The key a job's delivery carries: it opens the owner's main thread for
  -- that run's reply, as a message's reply token opens its thread.
  CREATE TABLE chat_event_tokens (
    token_hash TEXT PRIMARY KEY,
    event_id INTEGER NOT NULL,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    job_id TEXT,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE INDEX chat_event_tokens_event ON chat_event_tokens(event_id);

  CREATE TABLE chat_jobs (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    message TEXT NOT NULL,
    cron TEXT NOT NULL,
    -- an IANA zone, always: a schedule has no default clock
    time_zone TEXT NOT NULL CHECK (time_zone <> ''),
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run INTEGER,
    last_run INTEGER,
    last_status TEXT,
    webhook_key_hash TEXT,
    created_by TEXT NOT NULL CHECK (created_by IN ('owner', 'bot')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (bot_id, name)
  );
  CREATE INDEX chat_jobs_due ON chat_jobs(next_run) WHERE enabled = 1 AND next_run IS NOT NULL;

  -- Who runs the loops (schedules, expiry, held pushes): one process at a time.
  CREATE TABLE chat_locks (
    name TEXT PRIMARY KEY,
    holder TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE chat_attachments (
    id TEXT PRIMARY KEY,
    -- whose it is: the uploader, or the person a bot's file is for
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('person', 'bot')),
    bot_id TEXT,
    thread_id TEXT,
    -- NULL until a message takes it
    message_id TEXT,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
    size INTEGER NOT NULL,
    created_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX chat_attachments_message ON chat_attachments(message_id) WHERE message_id IS NOT NULL;
  CREATE INDEX chat_attachments_person ON chat_attachments(person_id);

  CREATE TABLE chat_push_subscriptions (
    device_id TEXT PRIMARY KEY REFERENCES chat_devices(id) ON DELETE CASCADE,
    transport TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- The notifier's outbox. A row held for quiet hours waits for not_before.
  CREATE TABLE chat_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id TEXT NOT NULL REFERENCES chat_people(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('ask', 'message')),
    -- the ask's id, or the thread's for a reply
    ref TEXT NOT NULL,
    payload TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'skipped', 'failed')),
    not_before INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    updated_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX chat_notifications_due ON chat_notifications(state, not_before);

  CREATE TABLE chat_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // Whether a bot's channel was last announced as connected, so that a change
  // is told to the people who hold the bot exactly once.
  `
  ALTER TABLE chat_bots ADD COLUMN presence INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX chat_asks_closed ON chat_asks(closed_at) WHERE state <> 'open';
  `,
  // Watches: a job with a command, which the bot's channel runs. run_* is the
  // one run a watch may have at a time: queued for the channel, or under way.
  `
  ALTER TABLE chat_jobs ADD COLUMN command TEXT;
  ALTER TABLE chat_jobs ADD COLUMN timeout_seconds INTEGER NOT NULL DEFAULT 120;
  ALTER TABLE chat_jobs ADD COLUMN last_exit INTEGER;
  ALTER TABLE chat_jobs ADD COLUMN last_ms INTEGER;
  ALTER TABLE chat_jobs ADD COLUMN fail_streak INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE chat_jobs ADD COLUMN run_id TEXT;
  ALTER TABLE chat_jobs ADD COLUMN run_state TEXT CHECK (run_state IN ('queued', 'running'));
  ALTER TABLE chat_jobs ADD COLUMN run_at INTEGER;
  ALTER TABLE chat_jobs ADD COLUMN run_trigger TEXT;
  CREATE INDEX chat_jobs_run ON chat_jobs(bot_id, run_state) WHERE run_state IS NOT NULL;
  `,
  // An ask's own discussion: a thread made the first time someone opens it,
  // started with the ask, so talking it over leaves the main thread alone.
  `
  ALTER TABLE chat_asks ADD COLUMN discussion_thread_id TEXT;
  `,
  // Who titled a thread: 'person' (a rename), 'ai' (named from its first
  // message) or 'set' (titled when made, before this step); NULL is still
  // provisional, and only a provisional title is ever named by itself.
  `
  ALTER TABLE chat_threads ADD COLUMN title_by TEXT;
  UPDATE chat_threads SET title_by = 'set' WHERE title <> '';
  `,
  // A webhook moved from lasso 8 keeps its address there
  // (`<bot>/<job>` under /hooks/bots/) and its key (as webhook_key_hash).
  `
  ALTER TABLE chat_jobs ADD COLUMN legacy_hook TEXT;
  CREATE UNIQUE INDEX chat_jobs_legacy_hook ON chat_jobs(legacy_hook) WHERE legacy_hook IS NOT NULL;
  `,
  // A one-off: the instant (ms) a job fires once, instead of a cron (then '').
  // Once fired, or missed, its next_run is NULL and it stays as a record.
  `
  ALTER TABLE chat_jobs ADD COLUMN once_at INTEGER;
  `,
  // One conversation per person and bot. Every side thread (one a person
  // opened, or an ask's discussion) is folded into the person's conversation
  // with that bot, made where there was none: its messages keep their seq, so
  // they sit among the others by when they were written, each labelled with
  // the side thread's title in moved_from. Its asks, deliveries, keys and
  // files follow; nothing is deleted but the emptied side threads. Stream
  // events written in the old shape go too: a client reloads what it missed.
  `
  ALTER TABLE chat_messages ADD COLUMN moved_from TEXT;
  INSERT INTO chat_threads (id, person_id, bot_id, kind, title, created_at)
    SELECT 't_' || lower(hex(randomblob(12))), s.person_id, s.bot_id, 'main', '', MIN(s.created_at)
    FROM chat_threads s
    WHERE s.kind = 'thread' AND NOT EXISTS (
      SELECT 1 FROM chat_threads m
      WHERE m.person_id = s.person_id AND m.bot_id = s.bot_id AND m.kind = 'main')
    GROUP BY s.person_id, s.bot_id;
  CREATE TEMP TABLE chat_fold AS
    SELECT s.id AS side, m.id AS main,
      CASE WHEN trim(s.title) <> '' THEN s.title ELSE 'Untitled' END AS title
    FROM chat_threads s
    JOIN chat_threads m ON m.person_id = s.person_id AND m.bot_id = s.bot_id AND m.kind = 'main'
    WHERE s.kind = 'thread';
  UPDATE chat_messages SET
      moved_from = (SELECT title FROM chat_fold WHERE side = chat_messages.thread_id),
      client_id = NULL,
      thread_id = (SELECT main FROM chat_fold WHERE side = chat_messages.thread_id)
    WHERE thread_id IN (SELECT side FROM chat_fold);
  UPDATE chat_asks SET thread_id = (SELECT main FROM chat_fold WHERE side = chat_asks.thread_id)
    WHERE thread_id IN (SELECT side FROM chat_fold);
  UPDATE chat_asks SET discussion_thread_id = NULL WHERE discussion_thread_id IS NOT NULL;
  UPDATE chat_bot_events SET thread_id = (SELECT main FROM chat_fold WHERE side = chat_bot_events.thread_id)
    WHERE thread_id IN (SELECT side FROM chat_fold);
  UPDATE chat_event_tokens SET thread_id = (SELECT main FROM chat_fold WHERE side = chat_event_tokens.thread_id)
    WHERE thread_id IN (SELECT side FROM chat_fold);
  UPDATE chat_attachments SET thread_id = (SELECT main FROM chat_fold WHERE side = chat_attachments.thread_id)
    WHERE thread_id IN (SELECT side FROM chat_fold);
  UPDATE chat_notifications SET ref = (SELECT main FROM chat_fold WHERE side = chat_notifications.ref)
    WHERE kind = 'message' AND ref IN (SELECT side FROM chat_fold);
  DELETE FROM chat_threads WHERE id IN (SELECT side FROM chat_fold);
  DROP TABLE chat_fold;
  DELETE FROM chat_events WHERE type IN ('thread', 'message', 'message_state', 'attachment_removed');
  `,
]

/** Opens the database and brings its schema up to date. Safe on every start. */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path, { create: true, strict: true })
  db.exec("PRAGMA journal_mode = WAL")
  db.exec("PRAGMA foreign_keys = ON")
  db.exec("PRAGMA busy_timeout = 5000")
  migrate(db)
  return db
}

/** How many steps the schema has: the version of a database that is up to date. */
export const SCHEMA_VERSION = migrations.length

/**
 * Applies the steps not yet applied. `upTo` stops early: tests build an older
 * database with it. `prefix` replaces `chat_` in every name: `""` is the
 * schema of a standalone chat database, which only the import reads.
 */
/**
 * Moves a database made while these tables were named `parley_…` to their
 * `chat_…` names, data and applied steps included: each table is renamed (its
 * indexes go with it, and SQLite rewrites the references to it), then each
 * index is made again under its new name. A table already there under its
 * new name is left as it is. Safe to run on every start.
 */
export function renameFormerTables(db: Database): void {
  const former = "parley_"
  const objects = db
    .query<{ type: string; name: string; sql: string | null }, [string]>(
      "SELECT type, name, sql FROM sqlite_master WHERE name LIKE ? || '%' ORDER BY type DESC",
    )
    .all(former)
  if (objects.length === 0) return
  const exists = (name: string) =>
    db
      .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = ?")
      .get(name)?.n === 1
  const move = db.transaction(() => {
    for (const table of objects.filter((one) => one.type === "table")) {
      const next = `chat_${table.name.slice(former.length)}`
      if (!exists(next)) db.exec(`ALTER TABLE "${table.name}" RENAME TO "${next}"`)
    }
    // Indexes keep their old names through a table's rename: make them again.
    const indexes = db
      .query<{ name: string; sql: string | null }, [string]>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name LIKE ? || '%'",
      )
      .all(former)
    for (const index of indexes) {
      if (!index.sql) continue
      const next = `chat_${index.name.slice(former.length)}`
      db.exec(`DROP INDEX "${index.name}"`)
      if (!exists(next)) db.exec(index.sql.replace(index.name, next))
    }
  })
  move.immediate()
}

export function migrate(db: Database, upTo = migrations.length, prefix = "chat_"): void {
  if (prefix === "chat_") renameFormerTables(db)
  const name = (sql: string) => sql.replaceAll("chat_", prefix)
  db.exec(
    name(
      "CREATE TABLE IF NOT EXISTS chat_schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    ),
  )
  const apply = db.transaction(() => {
    const row = db
      .query<{ v: number | null }, []>(name("SELECT MAX(version) AS v FROM chat_schema_migrations"))
      .get()
    const current = row?.v ?? 0
    for (let v = current; v < upTo; v++) {
      db.exec(name(migrations[v] as string))
      db.query(name("INSERT INTO chat_schema_migrations (version, applied_at) VALUES (?, ?)")).run(
        v + 1,
        new Date().toISOString(),
      )
    }
  })
  apply.immediate()
}
