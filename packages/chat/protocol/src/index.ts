/**
 * Chat's wire types: every body that crosses the People API (`/v1`), the Bot
 * API (`/bot/v1`) and the channel's tools, as Effect schemas. The server
 * decodes requests with them, the channel derives its tools' JSON Schemas from
 * them, and clients take the response types.
 *
 * Nothing here names who is calling. Identity is the bearer token alone.
 */
import { Option, Result, Schema } from "effect"

// ---- limits ---------------------------------------------------------------

export const Limits = {
  messageText: 16000,
  botText: 64000,
  title: 120,
  name: 64,
  question: 200,
  why: 400,
  optionLabel: 60,
  optionUrl: 4096,
  options: 4,
  other: 4000,
  note: 2000,
  pageMax: 100,
  pageDefault: 50,
  /** An ask's deadline is at most this far out. */
  deadlineMaxMs: 30 * 24 * 60 * 60 * 1000,
  jobName: 64,
  jobMessage: 16000,
  jobCommand: 4000,
  /** A watch's command is killed after this many seconds unless the job says otherwise. */
  watchTimeoutDefault: 120,
  watchTimeoutMax: 900,
  /** What one run of a watch's command may print, in bytes. */
  watchOutput: 64 * 1024,
  jobsPerBot: 50,
  cron: 200,
  previewMax: 50,
  /** Files on one message. */
  attachments: 10,
  fileName: 100,
  /** A webhook's body, in bytes. */
  webhookBody: 64 * 1024,
  /** A reply token stops working this long after the bot took the message. */
  replyTokenMs: 6 * 60 * 60 * 1000,
} as const

const text = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max))

const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))

// ---- shared objects -------------------------------------------------------

export const ThreadKind = Schema.Literals(["main", "thread"])

export const Thread = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  kind: ThreadKind,
  title: Schema.String,
  is_owner: Schema.Boolean,
  archived: Schema.Boolean,
  created_at: Schema.String,
})
export type Thread = typeof Thread.Type

export const MessageRole = Schema.Literals(["person", "bot"])
export const MessageState = Schema.Literals(["queued", "delivered", "failed"])

/** A file on a message. Its `type` is what the server found in the bytes, never what was claimed. */
export const Attachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  size: Schema.Number,
  /** `image` only for PNG, JPEG, GIF and WebP bytes; everything else is a `file`. */
  kind: Schema.Literals(["image", "file"]),
})
export type Attachment = typeof Attachment.Type

export const Message = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  /** The message's position in its thread's history: pass as `before`/`after`. */
  cursor: Schema.String,
  role: MessageRole,
  text: Schema.String,
  /** False on a bot's interim note; true otherwise. */
  done: Schema.Boolean,
  created_at: Schema.String,
  /** A person's own message only. */
  state: Schema.optionalKey(MessageState),
  client_id: Schema.optionalKey(Schema.String),
  /** A bot's message only: the person's message it answers. */
  in_reply_to: Schema.optionalKey(Schema.String),
  /** A bot's message only: the ask whose resolution note this is. */
  ask_id: Schema.optionalKey(Schema.String),
  /** A bot's message only: the job whose run it reports. */
  job_id: Schema.optionalKey(Schema.String),
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
})
export type Message = typeof Message.Type

export const AskOption = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/u)),
  label: text(Limits.optionLabel),
  /**
   * A link pressing the option opens as it answers: sms:, tel:, mailto: or
   * https: (wa.me is https). The server refuses any other scheme.
   */
  url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(Limits.optionUrl))),
})
export type AskOption = typeof AskOption.Type

export const AskState = Schema.Literals(["open", "answered", "withdrawn", "dropped", "expired"])

/** What a bot may file an ask under. `money` and `people` asks notify the person. */
export const BotAskCategory = Schema.Literals(["money", "people", "other"])
/** `permission` is Chat's own: a tool-use approval relayed to the bot's owner. */
export const AskCategory = Schema.Literals(["money", "people", "other", "permission"])

/**
 * What Claude Code said about the tool call it wants approved. Every field is
 * the bot session's text: show it, never act on it.
 */
export const AskPermission = Schema.Struct({
  tool_name: Schema.String,
  description: Schema.String,
  input_preview: Schema.String,
})

export const AskAnswer = Schema.Struct({
  choice: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  other: Schema.optionalKey(Schema.String),
  at: Schema.String,
})

export const Ask = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  thread_id: Schema.String,
  question: Schema.String,
  why: Schema.optionalKey(Schema.String),
  category: AskCategory,
  options: Schema.Array(AskOption),
  allow_other: Schema.Boolean,
  state: AskState,
  revision: Schema.Number,
  /** When the ask expires unanswered. */
  deadline: Schema.optionalKey(Schema.String),
  /** On a dropped ask: until when `reopen` undoes the drop. Absent once the bot was told. */
  reopen_until: Schema.optionalKey(Schema.String),
  /** On a `permission` ask only. */
  permission: Schema.optionalKey(AskPermission),
  answer: Schema.optionalKey(AskAnswer),
  resolved_at: Schema.optionalKey(Schema.String),
  resolution: Schema.optionalKey(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
  closed_at: Schema.optionalKey(Schema.String),
  /** The ask's own thread, once someone opened it (`POST asks/:ask/thread`). */
  discussion_thread_id: Schema.optionalKey(Schema.String),
})
export type Ask = typeof Ask.Type

export const ErrorBody = Schema.Struct({
  error: Schema.Struct({ code: Schema.String, message: Schema.String }),
})
export type ErrorBody = typeof ErrorBody.Type

// ---- People API (/v1) -----------------------------------------------------

export const CreateThreadRequest = Schema.Struct({
  bot: text(Limits.name),
  title: Schema.optionalKey(text(Limits.title)),
})

export const UpdateThreadRequest = Schema.Struct({
  /** A new title; `""` clears it. */
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(Limits.title))),
  archived: Schema.optionalKey(Schema.Boolean),
})

export const SendMessageRequest = Schema.Struct({
  /** May be empty only when the message has attachments. */
  text: Schema.String.check(Schema.isMaxLength(Limits.messageText)),
  /** Makes a send idempotent within the thread. */
  client_id: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,64}$/u))),
  /** Ids from `POST /v1/attachments`, the sender's own and not yet on a message. */
  attachments: Schema.optionalKey(Schema.Array(Id).check(Schema.isMaxLength(Limits.attachments))),
})

export const AnswerAskRequest = Schema.Struct({
  choice: Schema.optionalKey(Id),
  other: Schema.optionalKey(text(Limits.other)),
})

const Clock = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/u))

/** A daily window, on the person's own clock, in which nothing is pushed. */
export const QuietHours = Schema.Struct({ start: Clock, end: Clock })
export type QuietHours = typeof QuietHours.Type

export const PersonSettings = Schema.Struct({
  /** An IANA zone such as `America/Los_Angeles`. */
  time_zone: Schema.optionalKey(Schema.String),
  quiet_hours: Schema.optionalKey(QuietHours),
})
export type PersonSettings = typeof PersonSettings.Type

/** `null` clears a setting; an absent key leaves it. */
export const UpdateSettingsRequest = Schema.Struct({
  time_zone: Schema.optionalKey(Schema.NullOr(text(64))),
  quiet_hours: Schema.optionalKey(Schema.NullOr(QuietHours)),
})

/** A bot as one person holds it. */
export const BotInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  is_owner: Schema.Boolean,
  /** Whether the bot's channel polled within the last minute. */
  connected: Schema.Boolean,
  last_seen_at: Schema.optionalKey(Schema.String),
  /** The owner's view only: whether tool-use approvals are relayed to them. */
  permission_relay: Schema.optionalKey(Schema.Boolean),
})
export type BotInfo = typeof BotInfo.Type

export const MeResponse = Schema.Struct({
  person: Schema.Struct({ id: Schema.String, name: Schema.String }),
  device: Schema.Struct({ id: Schema.String, label: Schema.String }),
  bots: Schema.Array(BotInfo),
  settings: PersonSettings,
})
export type MeResponse = typeof MeResponse.Type
export const BotsResponse = Schema.Struct({ bots: Schema.Array(BotInfo) })
export const BotResponse = Schema.Struct({ bot: BotInfo })
export const UpdateBotRequest = Schema.Struct({
  permission_relay: Schema.optionalKey(Schema.Boolean),
})

// ---- jobs -----------------------------------------------------------------

export const Job = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  name: Schema.String,
  message: Schema.String,
  /** Five cron fields; "" for a one-off. */
  cron: Schema.String,
  /** A one-off's instant (UTC ISO 8601): it fires once then, instead of on a cron. */
  once_at: Schema.optionalKey(Schema.String),
  /** A one-off whose time has come: it fired (or was missed) and never fires again. */
  done: Schema.optionalKey(Schema.Boolean),
  time_zone: Schema.String,
  enabled: Schema.Boolean,
  next_run: Schema.optionalKey(Schema.String),
  last_run: Schema.optionalKey(Schema.String),
  /**
   * What became of the last firing. A prompt job: `queued`, `dropped_offline`
   * or `missed`. A watch: `silent`, `output`, `failed`, `timed_out`, `lost`
   * (its channel never reported) or `dropped_offline`.
   */
  last_status: Schema.optionalKey(Schema.String),
  /** A watch only: the shell line the bot's channel runs in the bot's folder. */
  command: Schema.optionalKey(Schema.String),
  timeout_seconds: Schema.optionalKey(Schema.Number),
  /** A watch only: its last run's exit code and how long it took. */
  last_exit: Schema.optionalKey(Schema.Number),
  last_ms: Schema.optionalKey(Schema.Number),
  /** A watch only: a run is queued for the channel or under way. */
  running: Schema.optionalKey(Schema.Boolean),
  /** Whether `POST /hooks/jobs/<id>` is on. The key itself is never read back. */
  webhook: Schema.Boolean,
  /**
   * Lasso 8's address it also answers, `/hooks/bots/<bot>/<job>`,
   * for a job moved from there with its key, so its callers change nothing.
   */
  legacy_path: Schema.optionalKey(Schema.String),
  created_by: Schema.Literals(["owner", "bot"]),
  created_at: Schema.String,
  updated_at: Schema.String,
})
export type Job = typeof Job.Type

const jobFields = {
  name: text(Limits.jobName).annotate({ description: "A short name, unique among your jobs." }),
  message: Schema.String.check(Schema.isMaxLength(Limits.jobMessage)).annotate({
    description:
      "The prompt you are handed each time the job fires. Required unless the job has a command; with one, it is the context shown above the command's output.",
  }),
  command: Schema.String.check(Schema.isMaxLength(Limits.jobCommand)).annotate({
    description:
      'Makes the job a watch: a shell line run on the schedule in your folder (sh -c, a minimal environment, no stdin). You are handed its output only when it prints something or fails; a quiet run delivers nothing. On an update, "" removes it.',
  }),
  timeout_seconds: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: Limits.watchTimeoutMax }),
  ).annotate({
    description: "A watch only: seconds before its command is killed (default 120, at most 900).",
  }),
  cron: Schema.String.check(Schema.isMaxLength(Limits.cron)).annotate({
    description:
      "A repeating schedule, five fields: minute hour day-of-month month day-of-week, e.g. `30 8 * * 1-5` for 8:30 on weekdays. A job has a cron or a once_at, never both; on an update, setting one clears the other.",
  }),
  once_at: Schema.String.check(Schema.isMaxLength(64)).annotate({
    description:
      'A one-off instead of a cron: the job fires once at this time, then stays as a record (done) and never fires again. A wall-clock date and time read in time_zone, e.g. `2026-12-03T09:00`, or ISO 8601 with an offset (`2026-12-03T09:00:00-08:00`). It must be in the future. On an update, "" removes it (give a cron then).',
  }),
  // No minimum length: an empty zone is answered like a missing one, by name.
  time_zone: Schema.String.check(Schema.isMaxLength(64)).annotate({
    description:
      "The IANA zone the schedule's clock is read in, e.g. America/Los_Angeles. Required: there is no default.",
  }),
  enabled: Schema.Boolean.annotate({ description: "false pauses the schedule (default true)." }),
}

/**
 * `time_zone` is optional on the wire only so that leaving it out is answered
 * with its own error; a job is never made without one.
 */
export const CreateJobRequest = Schema.Struct({
  name: jobFields.name,
  message: Schema.optionalKey(jobFields.message),
  cron: Schema.optionalKey(jobFields.cron),
  once_at: Schema.optionalKey(jobFields.once_at),
  time_zone: Schema.optionalKey(jobFields.time_zone),
  enabled: Schema.optionalKey(jobFields.enabled),
  command: Schema.optionalKey(jobFields.command),
  timeout_seconds: Schema.optionalKey(jobFields.timeout_seconds),
})
export type CreateJobRequest = typeof CreateJobRequest.Type

export const UpdateJobRequest = Schema.Struct({
  name: Schema.optionalKey(jobFields.name),
  message: Schema.optionalKey(jobFields.message),
  cron: Schema.optionalKey(jobFields.cron),
  once_at: Schema.optionalKey(jobFields.once_at),
  time_zone: Schema.optionalKey(jobFields.time_zone),
  enabled: Schema.optionalKey(jobFields.enabled),
  command: Schema.optionalKey(jobFields.command),
  timeout_seconds: Schema.optionalKey(jobFields.timeout_seconds),
})
export type UpdateJobRequest = typeof UpdateJobRequest.Type

/**
 * A webhook moved from lasso 8: its address there
 * (`/hooks/bots/<bot>/<job>`) and the key its callers send, kept here as its
 * hash only. The job then answers that address and that key.
 */
export const ImportWebhookRequest = Schema.Struct({
  path: Schema.String.check(
    Schema.isPattern(/^\/hooks\/bots\/[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,64}$/u),
  ).annotate({ description: "Its address on lasso 8: /hooks/bots/<bot>/<job>." }),
  key: Schema.String.check(Schema.isMinLength(16), Schema.isMaxLength(256)).annotate({
    description: "The key its callers send (?key= or a bearer token).",
  }),
})
export type ImportWebhookRequest = typeof ImportWebhookRequest.Type

export const PreviewRequest = Schema.Struct({
  cron: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(Limits.cron))),
  /** A one-off to check instead of a cron: its one time, or why it is refused. */
  once_at: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  time_zone: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  count: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Limits.previewMax })),
  ),
})
export const PreviewResponse = Schema.Struct({
  time_zone: Schema.String,
  /** The next fire times, as instants. */
  times: Schema.Array(Schema.String),
})
export const JobsResponse = Schema.Struct({ jobs: Schema.Array(Job) })
export const JobResponse = Schema.Struct({ job: Job })
/** `event_id` for a prompt job; `run_id` for a watch, whose command the channel now runs. */
export const RunJobResponse = Schema.Struct({
  job: Job,
  event_id: Schema.optionalKey(Schema.Number),
  run_id: Schema.optionalKey(Schema.String),
})
/** The webhook's key is in this one response and nowhere afterwards. */
export const WebhookResponse = Schema.Struct({
  job: Job,
  path: Schema.String,
  key: Schema.String,
})

// ---- attachments and push -------------------------------------------------

export const AttachmentResponse = Schema.Struct({ attachment: Attachment })

export const PushSubscribeRequest = Schema.Struct({
  transport: Schema.optionalKey(Schema.Literals(["webpush"])),
  endpoint: text(2000),
  keys: Schema.Struct({ p256dh: text(200), auth: text(100) }),
})
export const PushKeyResponse = Schema.Struct({ public_key: Schema.String })

/** What a push carries. It names things; the client fetches the rest. */
export const PushPayload = Schema.Struct({
  type: Schema.Literals(["ask", "message"]),
  bot: Schema.String,
  title: Schema.String,
  body: Schema.String,
  thread_id: Schema.String,
  ask_id: Schema.optionalKey(Schema.String),
  category: Schema.optionalKey(AskCategory),
  message_id: Schema.optionalKey(Schema.String),
  /** How many replies this one notification stands for. */
  count: Schema.optionalKey(Schema.Number),
})
export type PushPayload = typeof PushPayload.Type

export const ThreadsResponse = Schema.Struct({ threads: Schema.Array(Thread) })
export const ThreadResponse = Schema.Struct({ thread: Thread })
export const MessagesResponse = Schema.Struct({
  thread_id: Schema.String,
  messages: Schema.Array(Message),
  older_cursor: Schema.NullOr(Schema.String),
  events_cursor: Schema.String,
})
export type MessagesResponse = typeof MessagesResponse.Type
export const SendMessageResponse = Schema.Struct({
  message: Message,
  replayed: Schema.Boolean,
})
export const AsksResponse = Schema.Struct({ asks: Schema.Array(Ask) })
export const AskResponse = Schema.Struct({ ask: Ask })

/** The SSE event names of `GET /v1/stream` and the shape of each `data`. */
export const StreamEvents = {
  hello: Schema.Struct({ events_cursor: Schema.String }),
  message: Message,
  message_state: Schema.Struct({
    thread_id: Schema.String,
    message_id: Schema.String,
    state: MessageState,
    reason: Schema.optionalKey(Schema.String),
  }),
  ask: Schema.Struct({ ask: Ask }),
  /** A bot's channel connected, or has been away for a minute. */
  bot_presence: Schema.Struct({
    bot: Schema.String,
    bot_id: Schema.String,
    connected: Schema.Boolean,
    last_seen_at: Schema.optionalKey(Schema.String),
  }),
  thread: Schema.Struct({ thread: Thread }),
  attachment_removed: Schema.Struct({
    attachment_id: Schema.String,
    thread_id: Schema.optionalKey(Schema.String),
    message_id: Schema.optionalKey(Schema.String),
  }),
  closed: Schema.Struct({
    reason: Schema.Literals(["access_revoked", "reconnect"]),
  }),
} as const

// ---- Bot API (/bot/v1) and the channel's tools ----------------------------

/**
 * One delivery to a bot. `content` is the body of the `<channel>` tag and
 * `meta` its attributes; the server fills both from its own records at claim
 * time, and the channel passes them on untouched.
 */
export const BotEvent = Schema.Struct({
  id: Schema.Number,
  content: Schema.String,
  meta: Schema.Record(Schema.String, Schema.String),
  /** The message's files: the channel saves each in the bot's folder before it notifies. */
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
  /**
   * Set on a relayed approval's verdict. The channel then sends Claude Code
   * `notifications/claude/channel/permission` and shows the bot nothing.
   */
  permission: Schema.optionalKey(
    Schema.Struct({ request_id: Schema.String, behavior: Schema.Literals(["allow", "deny"]) }),
  ),
})
export type BotEvent = typeof BotEvent.Type

/**
 * A watch's command for the channel to run. It is an instruction to the
 * channel, never shown to the session; the channel answers with a WatchReport.
 */
export const WatchRun = Schema.Struct({
  run_id: Schema.String,
  job_id: Schema.String,
  job: Schema.String,
  bot: Schema.String,
  command: Schema.String,
  timeout_seconds: Schema.Number,
})
export type WatchRun = typeof WatchRun.Type

export const WatchReport = Schema.Struct({
  run_id: Id,
  /** The command's exit status; 124 when it was killed for running too long. */
  exit_code: Schema.Int,
  timed_out: Schema.Boolean,
  /** stdout and stderr as they came, cut at the cap. */
  output: Schema.String.check(Schema.isMaxLength(Limits.watchOutput + 1024)),
  ms: Schema.Number,
})
export type WatchReport = typeof WatchReport.Type

export const ClaimResponse = Schema.Struct({
  event: Schema.NullOr(BotEvent),
  watch_run: Schema.optionalKey(WatchRun),
})
export type ClaimResponse = typeof ClaimResponse.Type

export const AckRequest = Schema.Struct({
  ids: Schema.Array(Schema.Int).check(Schema.isMaxLength(100)),
})

const replyFields = {
  thread_id: Id.annotate({ description: "The tag's thread_id." }),
  reply_token: Id.annotate({
    description: "The tag's reply_token: the key to answer that one message.",
  }),
  text: text(Limits.botText).annotate({
    description: "What the person reads.",
  }),
  done: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "false for an interim note while you keep working; true (the default) is your answer and closes the reply_token.",
  }),
}

/** What the server takes: the files are ids the channel uploaded. */
export const ReplyRequest = Schema.Struct({
  ...replyFields,
  attachment_ids: Schema.optionalKey(
    Schema.Array(Id).check(Schema.isMaxLength(Limits.attachments)),
  ),
})
export type ReplyRequest = typeof ReplyRequest.Type

/** What the bot passes: the files are paths, which the channel reads and uploads. */
export const ReplyToolInput = Schema.Struct({
  ...replyFields,
  attachments: Schema.optionalKey(
    Schema.Array(text(300)).check(Schema.isMaxLength(Limits.attachments)),
  ).annotate({
    description:
      'Files to send with the message: paths inside .lasso-chat/outbox/ in your folder (put the file there first), e.g. ["report.pdf"].',
  }),
})
export type ReplyToolInput = typeof ReplyToolInput.Type

export const AskRequest = Schema.Struct({
  to: Schema.optionalKey(Id).annotate({
    description: "A person_id. Omit it to ask your owner. Anyone else needs reply_token.",
  }),
  thread_id: Schema.optionalKey(Id).annotate({
    description:
      "A thread_id of that person's, from a tag: the ask's card shows in that thread, and ask_resolve's note goes there. Omit it for their main thread.",
  }),
  reply_token: Schema.optionalKey(Id).annotate({
    description:
      "The open reply_token of a message from the person named in `to`, when that person is not your owner.",
  }),
  question: text(Limits.question).annotate({
    description: "One line, the decision you need.",
  }),
  why: Schema.optionalKey(text(Limits.why)).annotate({
    description: "What the answer unblocks.",
  }),
  category: Schema.optionalKey(BotAskCategory).annotate({
    description:
      "What the decision touches: `money` (spending, paying, prices), `people` (something sent or said to another person), or `other` (the default). money and people asks notify the person's phone.",
  }),
  deadline: Schema.optionalKey(text(40)).annotate({
    description:
      "When the answer stops being useful: an ISO 8601 time with an offset, e.g. 2026-11-18T17:00:00-08:00, at most 30 days out. Past it the ask closes and you get ask_expired.",
  }),
  options: Schema.optionalKey(
    Schema.Array(AskOption).check(Schema.isMaxLength(Limits.options)),
  ).annotate({
    description:
      "Up to four choices, each {id, label, url?}. With url (sms:, tel:, mailto: or https:, e.g. sms:+15551234567&body=On%20my%20way), pressing the option opens that link and answers the ask with it: a tap-to-send text, a call, a mail, a page.",
  }),
  allow_other: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Whether the person may answer in their own words (default true).",
  }),
  dedupe_key: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u)),
  ).annotate({
    description:
      "Your own name for this question. Asking again with the key of an open ask updates that ask instead of adding one.",
  }),
})
export type AskRequest = typeof AskRequest.Type

export const AskWithdrawRequest = Schema.Struct({
  ask_id: Schema.optionalKey(Id).annotate({
    description: "The ask to withdraw.",
  }),
  dedupe_key: Schema.optionalKey(Id).annotate({
    description: "Or: every open ask of yours with this key.",
  }),
  to: Schema.optionalKey(Id).annotate({
    description: "With dedupe_key: only that person's ask.",
  }),
})
export type AskWithdrawRequest = typeof AskWithdrawRequest.Type

export const AskResolveRequest = Schema.Struct({
  ask_id: Id.annotate({ description: "The ask you have finished with." }),
  note: text(Limits.note).annotate({
    description:
      "What happened, for the person to read. It is posted as your message in their thread.",
  }),
})
export type AskResolveRequest = typeof AskResolveRequest.Type

export const ThreadReadRequest = Schema.Struct({
  thread_id: Id.annotate({ description: "The tag's thread_id." }),
  reply_token: Id.annotate({
    description: "The open reply_token of a message in that thread.",
  }),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Limits.pageMax })),
  ).annotate({ description: "How many messages, newest last (default 50)." }),
  before: Schema.optionalKey(Id).annotate({
    description: "A message's cursor: read the page before it.",
  }),
})
export type ThreadReadRequest = typeof ThreadReadRequest.Type

// The bot's own jobs. A bot never names itself: its token does.

export const JobListRequest = Schema.Struct({})
export const JobCreateRequest = CreateJobRequest
const JobRef = Id.annotate({ description: "The job's id (j_…) or its name." })
export const JobUpdateRequest = Schema.Struct({
  job: JobRef,
  name: Schema.optionalKey(jobFields.name),
  message: Schema.optionalKey(jobFields.message),
  cron: Schema.optionalKey(jobFields.cron),
  once_at: Schema.optionalKey(jobFields.once_at),
  time_zone: Schema.optionalKey(jobFields.time_zone),
  enabled: Schema.optionalKey(jobFields.enabled),
  command: Schema.optionalKey(jobFields.command),
  timeout_seconds: Schema.optionalKey(jobFields.timeout_seconds),
})
export type JobUpdateRequest = typeof JobUpdateRequest.Type
export const JobDeleteRequest = Schema.Struct({ job: JobRef })

/**
 * Claude Code's `notifications/claude/channel/permission_request`, as the
 * channel hands it on. `request_id` is five letters a-z without `l`.
 */
export const PermissionRequest = Schema.Struct({
  request_id: Schema.String.check(Schema.isPattern(/^[a-km-z]{5}$/u)),
  tool_name: Schema.String,
  description: Schema.String,
  input_preview: Schema.String,
})
export type PermissionRequest = typeof PermissionRequest.Type
export const PermissionRequestResponse = Schema.Struct({ ask_id: Schema.String })

/** What the channel reads at start, before it declares its capabilities. */
export const BotConfig = Schema.Struct({
  bot: Schema.String,
  permission_relay: Schema.Boolean,
})
export type BotConfig = typeof BotConfig.Type

export const ReplyResponse = Schema.Struct({ message: Message })
export const AskCreatedResponse = Schema.Struct({
  ask_id: Schema.String,
  state: Schema.Literals(["created", "updated"]),
  to: Schema.Struct({ person_id: Schema.String, name: Schema.String }),
})
export const AskWithdrawResponse = Schema.Struct({ withdrawn: Schema.Number })
export const AskResolveResponse = Schema.Struct({ ask: Ask })
export const ThreadReadResponse = Schema.Struct({
  thread_id: Schema.String,
  messages: Schema.Array(Message),
  older_cursor: Schema.NullOr(Schema.String),
})

/** The channel's tools: the Bot API route each one calls and its input. */
export const BotTools = {
  reply: { path: "/bot/v1/reply", input: ReplyToolInput },
  ask: { path: "/bot/v1/ask", input: AskRequest },
  ask_withdraw: { path: "/bot/v1/ask_withdraw", input: AskWithdrawRequest },
  ask_resolve: { path: "/bot/v1/ask_resolve", input: AskResolveRequest },
  thread_read: { path: "/bot/v1/thread_read", input: ThreadReadRequest },
  job_list: { path: "/bot/v1/job_list", input: JobListRequest },
  job_create: { path: "/bot/v1/job_create", input: JobCreateRequest },
  job_update: { path: "/bot/v1/job_update", input: JobUpdateRequest },
  job_delete: { path: "/bot/v1/job_delete", input: JobDeleteRequest },
} as const
export type BotToolName = keyof typeof BotTools

// ---- Admin API (/admin/v1, on its own listener) ---------------------------

export const AdminCreatePerson = Schema.Struct({ name: text(Limits.name) })
export const AdminCreateDevice = Schema.Struct({ label: Schema.optionalKey(text(Limits.name)) })
export const AdminCreateBot = Schema.Struct({ name: text(Limits.name) })
export const AdminUpdateBot = Schema.Struct({ permission_relay: Schema.Boolean })
export const AdminGrant = Schema.Struct({ owner: Schema.optionalKey(Schema.Boolean) })

export const AdminPerson = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  disabled: Schema.Boolean,
  grants: Schema.Array(Schema.Struct({ bot: Schema.String, owner: Schema.Boolean })),
  devices: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String, revoked: Schema.Boolean }),
  ),
})
export const AdminBot = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  permission_relay: Schema.Boolean,
  connected: Schema.Boolean,
  last_seen_at: Schema.optionalKey(Schema.String),
})
export const AdminGrantRow = Schema.Struct({
  person_id: Schema.String,
  person: Schema.String,
  bot: Schema.String,
  owner: Schema.Boolean,
})
/** Everything an administrator reads, and never a token or its hash. */
export const AdminOverview = Schema.Struct({
  people: Schema.Array(AdminPerson),
  bots: Schema.Array(AdminBot),
  grants: Schema.Array(AdminGrantRow),
})
export type AdminOverview = typeof AdminOverview.Type

// ---- helpers --------------------------------------------------------------

/** Decodes untrusted input; `undefined` when it does not fit the schema. */
export function decode<S extends Schema.Top>(schema: S, input: unknown): S["Type"] | undefined {
  // oxlint-disable-next-line typescript/no-explicit-any -- every wire schema here is context-free
  const out = Schema.decodeUnknownOption(schema as any)(input)
  return Option.isSome(out) ? (out.value as S["Type"]) : undefined
}

/**
 * Decodes like `decode`, and on a refusal says which field failed and why, so
 * a bot can fix its call instead of guessing.
 */
export function decodeExplained<S extends Schema.Top>(
  schema: S,
  input: unknown,
):
  | { readonly ok: true; readonly value: S["Type"] }
  | { readonly ok: false; readonly reason: string } {
  // oxlint-disable-next-line typescript/no-explicit-any -- every wire schema here is context-free
  const out = Schema.decodeUnknownResult(schema as any)(input)
  if (Result.isSuccess(out)) return { ok: true, value: out.success as S["Type"] }
  return { ok: false, reason: out.failure.message.slice(0, 600) }
}

/** A tool input's JSON Schema (draft 2020-12), closed to unknown properties. */
export function toolInputSchema(schema: Schema.Top): Record<string, unknown> {
  const doc = Schema.toJsonSchemaDocument(schema).schema as Record<string, unknown>
  // A tool's input is an object, also when it has no fields at all.
  if (doc.type !== "object") return { type: "object", properties: {}, additionalProperties: false }
  return { ...doc, additionalProperties: false }
}
