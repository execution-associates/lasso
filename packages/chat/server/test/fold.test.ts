/** The schema step that leaves one conversation per person and bot. */
import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { migrate, SCHEMA_VERSION, Store } from "../src/index.ts"

let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test("side threads fold into the person's conversation with each bot, and nothing is lost", () => {
  dir = mkdtempSync(join(tmpdir(), "chat-fold-"))
  const db = new Database(join(dir, "chat.db"), { create: true, strict: true })
  db.exec("PRAGMA foreign_keys = ON")
  migrate(db, SCHEMA_VERSION - 1)
  db.exec(`
    INSERT INTO chat_people (id, name, created_at) VALUES ('u_1', 'Ann', '2026-01-01');
    INSERT INTO chat_bots (id, name, created_at) VALUES ('b_1', 'jess', '2026-01-01'), ('b_2', 'other', '2026-01-01');
    INSERT INTO chat_grants (person_id, bot_id, owner, created_at)
      VALUES ('u_1', 'b_1', 1, '2026-01-01'), ('u_1', 'b_2', 1, '2026-01-01');

    -- jess: the main thread, a titled side thread, an untitled one, and an ask's discussion.
    -- other: a side thread and no main thread.
    INSERT INTO chat_threads (id, person_id, bot_id, kind, title, created_at) VALUES
      ('t_main', 'u_1', 'b_1', 'main', '', '2026-01-01'),
      ('t_taxes', 'u_1', 'b_1', 'thread', 'Taxes', '2026-01-02'),
      ('t_blank', 'u_1', 'b_1', 'thread', '  ', '2026-01-03'),
      ('t_ask', 'u_1', 'b_1', 'thread', 'Send the reply?', '2026-01-04'),
      ('t_other', 'u_1', 'b_2', 'thread', 'Trips', '2026-01-05');

    -- Interleaved by seq, with client_ids that would collide once in one conversation.
    INSERT INTO chat_messages (id, thread_id, role, text, state, client_id, created_at) VALUES
      ('m_1', 't_main', 'person', 'main one', 'delivered', 'c1', '2026-01-01'),
      ('m_2', 't_taxes', 'person', 'taxes one', 'delivered', 'c1', '2026-01-02'),
      ('m_3', 't_blank', 'person', 'blank one', 'queued', 'c1', '2026-01-03'),
      ('m_4', 't_main', 'person', 'main two', 'delivered', 'c2', '2026-01-03');
    INSERT INTO chat_messages (id, thread_id, role, text, ask_id, created_at) VALUES
      ('m_5', 't_ask', 'bot', 'Send the reply?', 'ask_disc', '2026-01-04'),
      ('m_6', 't_taxes', 'bot', 'taxes reply', NULL, '2026-01-04'),
      ('m_7', 't_other', 'person', 'trip one', NULL, '2026-01-05');

    -- An open ask filed on a side thread, and one whose discussion is a side thread.
    INSERT INTO chat_asks (id, person_id, bot_id, thread_id, question, options, allow_other, dedupe_key, state, created_at, updated_at, discussion_thread_id) VALUES
      ('ask_side', 'u_1', 'b_1', 't_taxes', 'File them?', '[]', 1, 'file', 'open', '2026-01-02', '2026-01-02', NULL),
      ('ask_disc', 'u_1', 'b_1', 't_main', 'Send the reply?', '[]', 1, 'send', 'open', '2026-01-04', '2026-01-04', 't_ask');

    -- A queued delivery of the untitled thread's message, a job run's key and a file on side threads.
    INSERT INTO chat_bot_events (bot_id, kind, person_id, thread_id, message_id, body, state, created_at)
      VALUES ('b_1', 'message', 'u_1', 't_blank', 'm_3', 'blank one', 'queued', '2026-01-03');
    INSERT INTO chat_event_tokens (token_hash, event_id, bot_id, person_id, thread_id, job_id, opened_at)
      VALUES ('hash_1', 1, 'b_1', 'u_1', 't_taxes', NULL, 0);
    INSERT INTO chat_attachments (id, person_id, role, bot_id, thread_id, message_id, name, type, kind, size, created_ms, created_at)
      VALUES ('att_1', 'u_1', 'person', 'b_1', 't_taxes', 'm_2', 'w2.pdf', 'application/pdf', 'file', 3, 0, '2026-01-02');
    INSERT INTO chat_notifications (person_id, bot_id, kind, ref, payload, state, not_before, updated_ms, created_at)
      VALUES ('u_1', 'b_1', 'message', 't_taxes', '{}', 'pending', 0, 0, '2026-01-04');

    -- Stream events in the old shape, and one that still reads.
    INSERT INTO chat_events (person_id, bot_id, type, data, created_at) VALUES
      ('u_1', 'b_1', 'thread', '{}', '2026-01-02'),
      ('u_1', 'b_1', 'message', '{}', '2026-01-02'),
      ('u_1', 'b_1', 'bot_presence', '{}', '2026-01-02');
  `)
  const count = (sql: string) => (db.query(sql).get() as { n: number }).n
  const messagesBefore = count("SELECT COUNT(*) AS n FROM chat_messages")

  migrate(db)

  // Every message is still there, in one conversation per bot.
  expect(count("SELECT COUNT(*) AS n FROM chat_messages")).toBe(messagesBefore)
  expect(
    db.query("SELECT person_id, bot_id, kind, title FROM chat_threads ORDER BY bot_id").all(),
  ).toEqual([
    { person_id: "u_1", bot_id: "b_1", kind: "main", title: "" },
    { person_id: "u_1", bot_id: "b_2", kind: "main", title: "" },
  ])
  const otherMain = (
    db.query("SELECT id FROM chat_threads WHERE bot_id = 'b_2'").get() as { id: string }
  ).id
  expect(
    db.query("SELECT id, thread_id, client_id, moved_from FROM chat_messages ORDER BY seq").all(),
  ).toEqual([
    { id: "m_1", thread_id: "t_main", client_id: "c1", moved_from: null },
    { id: "m_2", thread_id: "t_main", client_id: null, moved_from: "Taxes" },
    { id: "m_3", thread_id: "t_main", client_id: null, moved_from: "Untitled" },
    { id: "m_4", thread_id: "t_main", client_id: "c2", moved_from: null },
    { id: "m_5", thread_id: "t_main", client_id: null, moved_from: "Send the reply?" },
    { id: "m_6", thread_id: "t_main", client_id: null, moved_from: "Taxes" },
    { id: "m_7", thread_id: otherMain, client_id: null, moved_from: "Trips" },
  ])
  expect(
    db.query("SELECT id, thread_id, state, discussion_thread_id FROM chat_asks ORDER BY id").all(),
  ).toEqual([
    { id: "ask_disc", thread_id: "t_main", state: "open", discussion_thread_id: null },
    { id: "ask_side", thread_id: "t_main", state: "open", discussion_thread_id: null },
  ])
  expect(db.query("SELECT thread_id, state FROM chat_bot_events").all()).toEqual([
    { thread_id: "t_main", state: "queued" },
  ])
  expect(db.query("SELECT thread_id FROM chat_event_tokens").all()).toEqual([
    { thread_id: "t_main" },
  ])
  expect(db.query("SELECT thread_id, message_id FROM chat_attachments").all()).toEqual([
    { thread_id: "t_main", message_id: "m_2" },
  ])
  expect(db.query("SELECT ref FROM chat_notifications").all()).toEqual([{ ref: "t_main" }])
  expect(db.query("SELECT type FROM chat_events").all()).toEqual([{ type: "bot_presence" }])
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([])
  expect(count("SELECT COUNT(*) AS n FROM sqlite_temp_master")).toBe(0)

  // As the person reads it.
  const store = new Store(db, { dataDir: join(dir, "chat-data") })
  const jess = store.listMessages("u_1", "jess", {})
  expect(jess.bot).toBe("jess")
  expect(jess.messages.map((m) => [m.id, m.bot, m.moved_from])).toEqual([
    ["m_1", "jess", undefined],
    ["m_2", "jess", "Taxes"],
    ["m_3", "jess", "Untitled"],
    ["m_4", "jess", undefined],
    ["m_5", "jess", "Send the reply?"],
    ["m_6", "jess", "Taxes"],
  ])
  expect(jess.messages[1]?.attachments?.map((a) => a.id)).toEqual(["att_1"])
  expect(store.listMessages("u_1", "other", {}).messages.map((m) => [m.id, m.moved_from])).toEqual([
    ["m_7", "Trips"],
  ])
  // The open asks are still waiting in the inbox.
  expect(
    store
      .listAsks("u_1", "open")
      .map((a) => [a.id, a.state])
      .toSorted(),
  ).toEqual([
    ["ask_disc", "open"],
    ["ask_side", "open"],
  ])
  db.close()
})
