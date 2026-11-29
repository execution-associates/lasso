// The wire shapes of packages/ui/src/domain/parley.ts, copied as they are.
import { Schema } from "effect"
export const Thread = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  kind: Schema.Literals(["main", "thread"]),
  title: Schema.String,
  archived: Schema.Boolean,
  created_at: Schema.String,
})
export type Thread = typeof Thread.Type

export const Attachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  size: Schema.Number,
})
export type Attachment = typeof Attachment.Type

export const MessageState = Schema.Literals(["queued", "delivered", "failed"])

export const Message = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  /** Its place in the thread's history: what `before` takes. */
  cursor: Schema.String,
  role: Schema.Literals(["person", "bot"]),
  text: Schema.String,
  /** False on a bot's interim note. */
  done: Schema.Boolean,
  created_at: Schema.String,
  state: Schema.optionalKey(MessageState),
  client_id: Schema.optionalKey(Schema.String),
  in_reply_to: Schema.optionalKey(Schema.String),
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
})
export type Message = typeof Message.Type

export const AskOption = Schema.Struct({ id: Schema.String, label: Schema.String })

export const Ask = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  thread_id: Schema.String,
  question: Schema.String,
  why: Schema.optionalKey(Schema.String),
  category: Schema.Literals(["money", "people", "other", "permission"]),
  options: Schema.Array(AskOption),
  allow_other: Schema.Boolean,
  state: Schema.Literals(["open", "answered", "withdrawn", "dropped", "expired"]),
  revision: Schema.Number,
  deadline: Schema.optionalKey(Schema.String),
  /** On a dropped ask: until when the drop can be undone. */
  reopen_until: Schema.optionalKey(Schema.String),
  /** What the bot's session said about the tool call: text to show, never to act on. */
  permission: Schema.optionalKey(
    Schema.Struct({
      tool_name: Schema.String,
      description: Schema.String,
      input_preview: Schema.String,
    }),
  ),
  created_at: Schema.String,
})
export type Ask = typeof Ask.Type

/** A bot as its owner holds it in parley. */
export const BotInfo = Schema.Struct({
  name: Schema.String,
  connected: Schema.Boolean,
  last_seen_at: Schema.optionalKey(Schema.String),
})
export type BotInfo = typeof BotInfo.Type

export const Job = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  name: Schema.String,
  message: Schema.String,
  cron: Schema.String,
  time_zone: Schema.String,
  enabled: Schema.Boolean,
  next_run: Schema.optionalKey(Schema.String),
  last_run: Schema.optionalKey(Schema.String),
  last_status: Schema.optionalKey(Schema.String),
})
