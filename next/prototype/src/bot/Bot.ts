import type { View } from "@effect/ui"
import { Markdown, MarkdownParser, type Html } from "@effect/ui/html"
import type { Bot } from "../protocol.ts"
import { botState, openAsks, unreadOf, whereOf } from "../domain/fleet.ts"
import type { Message, Thread } from "../domain/parley.ts"
import { ago, agoLong, clock, describeCron, nextFire, when } from "../domain/time.ts"
import { Screen } from "../agent/Screen.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { AskCard } from "../now/Cards.ts"
import { botRoute, botsRoute, type BotTab, href, threadRoute } from "../routes.ts"
import { Bar, Mark, MoreButton, Switch } from "../ui.ts"
import { Badge, Tag } from "../ui/Badge.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { codeClass, codeTextClass } from "../ui/Card.ts"
import { cx } from "../ui/cx.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { foldClass, unfoldClass } from "../ui/HeaderBar.ts"
import { Intro, Panel, PanelStack } from "../ui/Panel.ts"
import { List, Row } from "../ui/Row.ts"
import { Segmented } from "../ui/Segmented.ts"
import { SwitchBare } from "../ui/Switch.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { JobForm } from "./JobForm.ts"

/** The ⋯ that carries the folded toggles: shown only below the header's fold width. */
const unfoldMore = `more-fold ${unfoldClass}`

const parsed = new Map<string, Markdown.Document>()

/** A bot's reply as light Markdown, parsed once per text. Blocks 8px apart, lists marked, code on a fill. */
export const Rich = (h: Html.H<AppMessage>, text: string) => {
  let document = parsed.get(text)
  if (!document) {
    document = MarkdownParser.parseMarkdown(text)
    parsed.set(text, document)
  }
  return Markdown.view(h, document, {
    views: {
      Strong: (h, _strong, content) =>
        h.strong.class("font-semibold text-strong").children(content),
      Emphasis: (h, _emphasis, content) => h.em.class("text-strong").children(content),
      InlineCode: (h, { value }) =>
        h.code.class("border border-line bg-fill px-1 font-mono text-12").children(value),
      List: (h, list, items) =>
        list.isOrdered
          ? h.ol.class("flex list-decimal flex-col gap-1 pl-6 marker:text-muted").children(items)
          : h.ul.class("flex list-disc flex-col gap-1 pl-6 marker:text-muted").children(items),
      Link: (h, link, content) => {
        // A sign-in link a bot posts goes through lasso's OAuth callback, not off to the provider.
        const oauth = /\/b\/([a-z0-9-]+)\/oauth\/start\?server=([a-z0-9-]+)/.exec(link.url)
        return oauth
          ? h.button
              .class("button button-small button-primary oauth-button", buttonClass("primary"))
              .attr("type", "button")
              .on("click", AppMessage.ClickedSignIn({ bot: oauth[1]!, server: oauth[2]! }))
              .children(content)
          : h.a
              .class(
                "underline decoration-faint underline-offset-4 hover:text-accent hover:decoration-current",
              )
              .attr("href", link.url)
              .attr("target", "_blank")
              .attr("rel", "noreferrer")
              .children(content)
      },
    },
  }).class("prose flex flex-col items-start gap-2")
}

export const threadsOf = (model: AppModel, bot: string): ReadonlyArray<Thread> => {
  const last = (thread: Thread) =>
    Math.max(
      Date.parse(thread.created_at),
      ...model.world.messages
        .filter((m) => m.thread_id === thread.id)
        .map((m) => Date.parse(m.created_at)),
    )
  return model.world.threads
    .filter((thread) => thread.bot === bot && !thread.archived)
    .toSorted((a, b) => last(b) - last(a))
}

/** The thread a bot's chat opens on: the one named, else one with an open ask, else the newest. */
export const openThreadOf = (
  model: AppModel,
  bot: string,
  named: string | null,
): Thread | undefined => {
  const all = threadsOf(model, bot)
  const asked = openAsks(model.world).find((ask) => ask.bot === bot)
  return (
    all.find((one) => one.id === named) ?? all.find((one) => one.id === asked?.thread_id) ?? all[0]
  )
}

const plain = (text: string) =>
  text
    .replace(/\*\*|`|\*/g, "")
    .replace(/^\s*[-\d.]+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()

/** The 36px band over the conversation and over the threads: a title, and 28px buttons. */
const bandClass = "flex h-menu-item flex-none items-center gap-2 border-b border-line"

/**
 * The threads: a sidebar from 1200px, a drawer below it. Each thread is a
 * two-line row: its title, the last message (or the ask) under it, the time
 * and an unread count at the right; a thread that asks you carries the mark.
 */
const ThreadList = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, open: string | null) =>
  h.aside
    .class(
      "threads min-h-0 w-rail max-w-full flex-col border-l border-line bg-plate-deep",
      model.threadsOpen
        ? "threads-open absolute inset-y-0 right-0 z-20 flex shadow-float"
        : "hidden",
      "lg:static lg:z-auto lg:flex lg:flex-none lg:shadow-none",
    )
    .attr("aria-label", `${bot.name}'s threads`)
    .children(
      h.div
        .class("threads-head", bandClass, "pl-3 pr-2")
        .children(
          h.h2
            .class("threads-title min-w-0 flex-1 truncate-1 text-13 font-medium text-ink")
            .children("Threads"),
          Button(h, { kind: "quiet", label: "New thread" }).on(
            "click",
            AppMessage.ClickedNewThread({ bot: bot.name }),
          ),
          Button(h, { kind: "quiet", label: "Close", hook: "threads-close lg:hidden" }).on(
            "click",
            AppMessage.ToggledThreads(),
          ),
        ),
      List(
        h,
        { divided: true, hook: "threads-list min-h-0 flex-1 overflow-y-auto" },
        ...threadsOf(model, bot.name).map((thread) => {
          const messages = model.world.messages.filter((m) => m.thread_id === thread.id)
          const last = messages.at(-1)
          const unread = model.world.unread[thread.id] ?? 0
          const asked = openAsks(model.world).some((ask) => ask.thread_id === thread.id)
          const on = thread.id === open
          return Row(h, {
            key: thread.id,
            href: href(threadRoute(bot.name, thread.id)),
            inset: "page",
            here: on,
            hook: cx("thread", on && "thread-on", unread > 0 && "thread-unread"),
            ...(asked ? { mark: Mark(h, "needs-you") } : {}),
            title: thread.title,
            titleText: thread.title,
            titleTone: on || unread > 0 ? "strong" : "ink",
            second: h.span
              .class("thread-last")
              .children(
                asked ? h.span.class("thread-asks text-accent").children("Asks you: ") : false,
                last ? plain(last.text) : "No messages yet",
              ),
            secondTone: "muted",
            meta: h.span
              .class("thread-time flex items-center gap-2")
              .children(
                ago(model.now, Date.parse(last?.created_at ?? thread.created_at)),
                unread > 0
                  ? h.span.children(
                      Badge(h, String(unread), "accent", "thread-dot"),
                      h.span.class("visually-hidden").children(" unread"),
                    )
                  : false,
              ),
          })
        }),
      ),
    )

const MessageView = (h: Html.H<AppMessage>, bot: Bot, message: Message) => {
  const mine = message.role === "person"
  return h.li
    .key(message.id)
    .class(
      "msg",
      `msg-${message.role}`,
      "flex max-w-prose min-w-0 flex-col gap-1",
      mine && "self-end border border-line bg-fill p-3",
    )
    .children(
      h.div.class("msg-meta flex items-baseline gap-2", mine && "justify-end").children(
        h.span
          .class("msg-who text-12 font-medium", mine ? "text-muted" : "text-strong")
          .children(mine ? "You" : bot.name),
        h.span
          .class("msg-time font-mono text-11 text-muted")
          .attr("title", message.created_at)
          .children(clock(Date.parse(message.created_at))),
      ),
      h.div
        .class("msg-body min-w-0 text-14 text-ink")
        .children(
          mine ? h.p.class("whitespace-pre-wrap").children(message.text) : Rich(h, message.text),
        ),
    )
}

/** The conversation: messages 16px from the sides, the bot's open ask inline, the composer at the foot. */
const Conversation = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, thread: Thread) => {
  const messages = model.world.messages.filter((m) => m.thread_id === thread.id)
  const asks = openAsks(model.world).filter((ask) => ask.thread_id === thread.id)
  const key = `thread:${thread.id}`
  const draft = draftOf(model, key)
  const typing = model.typing[thread.id] === true
  const ready = draft.trim() !== "" && bot.terminal !== null
  return h.section
    .class("chat-main flex min-h-0 min-w-0 flex-1 flex-col")
    .attr("aria-label", thread.title)
    .children(
      h.div
        .class("chat-head", bandClass, "px-4")
        .children(
          h.h2
            .class("chat-title truncate-1 text-13 font-medium text-ink")
            .attr("title", thread.title)
            .children(thread.title),
        ),
      h.div.class("msgs-scroll flex min-h-0 flex-1 flex-col-reverse overflow-y-auto").children(
        h.ol
          .class("msgs flex w-full flex-col gap-4 p-4")
          .attr("aria-live", "polite")
          .children(
            messages.length === 0
              ? h.li.class("empty text-13 text-muted").children(`Write to ${bot.name} below.`)
              : messages.map((message) => MessageView(h, bot, message)),
            asks.map((ask) =>
              h.li
                .key(ask.id)
                .class("msg msg-ask flex max-w-dialog flex-col")
                .children(AskCard(h, model, ask, false)),
            ),
            typing
              ? h.li
                  .class("msg msg-typing flex items-center gap-2 text-13 text-muted")
                  .attr("role", "status")
                  .children(
                    h.span
                      .class("typing-dots inline-flex gap-1")
                      .attr("aria-hidden", "true")
                      .children(
                        h.span.class("size-1 animate-pulse bg-working"),
                        h.span.class("size-1 animate-pulse bg-working"),
                        h.span.class("size-1 animate-pulse bg-working"),
                      ),
                    `${bot.name} is writing`,
                  )
              : false,
          ),
      ),
      h.form
        .class("compose flex-none px-4 pb-3")
        .on("submit", AppMessage.SentThread({ thread: thread.id }), { preventDefault: true })
        .children(
          h.div
            .class(
              "compose-box flex items-end gap-2 rounded-input border border-input bg-fill p-1 pl-3 focus-within:border-accent",
            )
            .children(
              h.textarea
                .class(
                  "compose-field min-h-child min-w-0 flex-1 resize-none bg-transparent py-1 text-14 text-strong placeholder:text-muted focus:outline-none",
                )
                .attr("rows", String(Math.min(8, Math.max(1, draft.split("\n").length))))
                .attr("aria-label", `Message ${bot.name}`)
                .attr(
                  "placeholder",
                  bot.terminal === null
                    ? `${bot.name} is stopped; start it to write`
                    : `Message ${bot.name} · Enter sends, Shift+Enter new line`,
                )
                .value(draft)
                .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value }))
                .on(
                  "keydown",
                  ({ key: pressed, shift }) =>
                    pressed === "Enter" && !shift
                      ? AppMessage.SentThread({ thread: thread.id })
                      : undefined,
                  { preventDefault: true },
                ),
              Button(h, {
                kind: ready ? "primary" : "secondary",
                type: "submit",
                label: "Send",
                hook: "compose-send",
              }).disabled(!ready),
            ),
        ),
    )
}

/** A bot's chat: the open thread filling the area, its threads beside it or in a drawer. */
const Chat = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, named: string | null) => {
  const open = openThreadOf(model, bot.name, named)
  return h.div
    .class("work chat relative flex min-h-0 flex-1 bg-plate")
    .children(
      open !== undefined
        ? Conversation(h, model, bot, open)
        : h.div
            .class("chat-main flex min-w-0 flex-1 flex-col")
            .children(
              h.p
                .class("empty chat-empty px-4 py-6 text-13 text-muted")
                .children("No threads yet. Start one from Threads."),
            ),
      ThreadList(h, model, bot, open?.id ?? null),
      model.threadsOpen &&
        h.div
          .class("threads-scrim absolute inset-0 z-10 bg-surface-deep opacity-50 lg:hidden")
          .on("click", AppMessage.ToggledThreads()),
    )
}

/**
 * The bot's scheduled prompts and watches: a table in a panel, four columns
 * so it never squashes. Under the job's name, what it says and when it runs
 * (the schedule, its cron, the next run). Below 560px of panel the Last
 * result column gives way to a line under those, so a phone reads each job
 * as a row: switch, job, Run now.
 */
const Jobs = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const jobs = model.world.jobs.filter((job) => job.bot === bot.name)
  const stopped = bot.terminal === null
  const sep = () => h.span.class("sep mx-2").attr("aria-hidden", "true").children("·")
  const rows = jobs.map((job) => {
    const next = job.enabled && !stopped ? nextFire(job.cron, model.now) : null
    const failed = job.last_status?.startsWith("failed") ?? false
    const nextText =
      next === null ? (job.enabled ? "Bot stopped" : "Off") : `next ${when(model.now, next)}`
    const result = () =>
      h.div.class("job-result flex flex-wrap items-center gap-2", failed && "text-bad").children(
        job.last_status ?? "Never run",
        failed &&
          Button(h, { label: "Retry", hook: "job-retry" })
            .disabled(stopped)
            .on("click", AppMessage.ClickedRunJob({ id: job.id })),
      )
    const ran = () =>
      job.last_run
        ? h.span.class("text-12 text-muted").children(agoLong(model.now, Date.parse(job.last_run)))
        : false
    return {
      key: job.id,
      hook: cx(!job.enabled && "row-off"),
      muted: !job.enabled,
      cells: [
        SwitchBare(h, {
          on: job.enabled,
          label: `${job.name} on`,
          message: AppMessage.ToggledJob({ id: job.id }),
        }),
        h.div.class("flex min-w-0 flex-col gap-1").children(
          h.div
            .class(
              "job-name flex items-center gap-2 font-medium",
              job.enabled ? "text-strong" : "text-muted",
            )
            .children(job.name, job.command ? Tag(h, "Watch") : false),
          h.div
            .class("job-message max-w-prose text-12 text-muted")
            .children(job.command ? h.span.class("font-mono").children(job.command) : job.message),
          h.div
            .class("job-when text-12 text-ink")
            .children(
              describeCron(job.cron),
              sep(),
              h.span.class("font-mono whitespace-nowrap text-muted").children(job.cron),
              sep(),
              h.span.class(next === null && "text-muted").children(nextText),
            ),
          // The Last result column, where the panel is too narrow for it.
          h.div
            .class("hidden flex-col gap-1 text-12 @max-narrow/panel:flex")
            .children(result(), ran()),
        ),
        h.div.class("flex flex-col gap-1").children(result(), ran()),
        Button(h, {
          label: job.last_status === "running" ? "Running…" : "Run now",
          hook: "job-run",
        })
          .disabled(stopped || job.last_status === "running")
          .on("click", AppMessage.ClickedRunJob({ id: job.id })),
      ],
    }
  })
  return PanelStack(
    h,
    Panel(
      h,
      {
        title: h.span
          .class("flex items-center gap-2")
          .children("Jobs", Badge(h, String(jobs.length), "neutral", "list-count")),
        label: "Jobs",
        hook: "jobs",
      },
      jobs.length === 0
        ? h.p.class("empty text-13 text-muted").children("No jobs yet.")
        : Table(h, {
            hook: "jobs-table",
            label: `${bot.name}'s jobs`,
            columns: [
              { label: "On", hidden: true },
              { label: "Job", wrap: true },
              { label: "Last result", narrow: false },
              { label: "Run", hidden: true, num: true },
            ],
            rows,
          }),
    ),
    JobForm(h, {
      key: `jobform-${bot.name}`,
      props: { now: model.now },
      onEmit: {
        Added: ({ name, cron, message, command }) =>
          AppMessage.AddedJob({ bot: bot.name, name, cron, message, command }),
      },
    }),
  )
}

/** A row of a setup list: 8px top and bottom inside the panel's padding, its end at the right. */
const plainRow = "plain-row flex min-h-row-2 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-13"
const plainEnd = "plain-end ml-auto flex flex-wrap items-center justify-end gap-3"

/**
 * Who may use the bot. The admin is implicit; clients reach only this bot's
 * chat, asks and attachments at /b/<bot>/, behind its own Access app, which
 * lasso keeps in step with this list.
 */
const People = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const people = model.world.people[bot.name] ?? []
  const host = model.world.access.hostname
  const link = `https://${host}/b/${bot.name}/`
  const key = `invite:${bot.name}`
  const draft = draftOf(model, key)
  const invited = model.invited[bot.name]
  const drifted = model.world.drifted[bot.name] === true
  const pending =
    model.pending?.kind === "person" && model.pending.bot === bot.name ? model.pending.value : null
  return Panel(
    h,
    {
      title: "People",
      actions: [
        drifted
          ? h.span
              .class("state flex items-center gap-2 text-12 text-bad")
              .children(
                "Access app drifted",
                Button(h, { kind: "link", label: "Fix" }).on(
                  "click",
                  AppMessage.FixedAccessApp({ bot: bot.name }),
                ),
              )
          : h.span
              .class("state flex items-center gap-2 text-12 text-muted")
              .children(Mark(h, "running"), "Access app in step"),
      ],
    },
    List(
      h,
      { divided: true, hook: "plain-list" },
      h.li
        .key("you")
        .class(plainRow)
        .children(
          h.span.class("text-strong").children("you"),
          Tag(h, "admin"),
          h.span.class(plainEnd, "text-12 text-muted").children("everything"),
        ),
      ...people.map((person) =>
        h.li
          .key(person.email)
          .class(plainRow)
          .children(
            h.span.class("min-w-0 font-mono text-strong break-all").children(person.email),
            Tag(h, "client"),
            pending === person.email
              ? h.span
                  .class("inline-confirm", plainEnd)
                  .children(
                    h.span
                      .class("text-13 text-ink")
                      .children(`Remove ${person.email}? They lose ${bot.name} at once.`),
                    Button(h, { kind: "primary", label: "Remove" }).on(
                      "click",
                      AppMessage.ConfirmedRemove(),
                    ),
                    Button(h, { kind: "quiet", label: "Cancel" }).on(
                      "click",
                      AppMessage.CancelledRemove(),
                    ),
                  )
              : h.span
                  .class(plainEnd)
                  .children(
                    h.span
                      .class("text-12 text-muted")
                      .children(`invited ${agoLong(model.now, person.invited)}`),
                    Button(h, { kind: "link", label: "Remove" }).on(
                      "click",
                      AppMessage.AskedRemove({
                        kind: "person",
                        bot: bot.name,
                        value: person.email,
                      }),
                    ),
                  ),
          ),
      ),
    ),
    people.length === 0
      ? h.p
          .class("hint text-12 text-muted")
          .children(
            `Only you use ${bot.name}. Invite someone to give them its chat, and nothing else.`,
          )
      : false,
    h.form
      // `inline-form` is also Tailwind's inline-size utility (480px): max-w-full keeps it inside the panel.
      .class("inline-form max-w-full border-t border-line pt-3")
      .on("submit", AppMessage.InvitedPerson({ bot: bot.name }), { preventDefault: true })
      .children(
        Form(
          h,
          FormRow(
            h,
            { label: "Invite by email", for: `invite-${bot.name}` },
            h.div.class("inline-form-row flex min-w-0 max-w-field flex-1 gap-2").children(
              h.input
                .id(`invite-${bot.name}`)
                .class(fieldClass("flex-1"))
                .attr("type", "email")
                .attr("placeholder", "name@example.com")
                .value(draft)
                .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value })),
              Button(h, { type: "submit", label: "Invite" }).disabled(
                !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(draft.trim()),
              ),
            ),
          ),
        ),
      ),
    invited !== undefined &&
      h.div
        .class("invite-link flex flex-col gap-2 border border-line bg-plate-deep p-3")
        .attr("role", "status")
        .children(
          h.p
            .class("text-13 text-ink")
            .children(
              `Send ${invited} this link. They sign in with this email, and see only ${bot.name}.`,
            ),
          h.div
            .class("invite-link-row flex min-w-0 items-center gap-2")
            .children(
              h.div.class(codeClass, "flex-1").children(h.code.class(codeTextClass).children(link)),
              Button(h, { label: "Copy" }).on("click", AppMessage.CopiedLink({ url: link })),
            ),
        ),
  )
}

const authWords = {
  "signed-in": "signed in",
  "needs-sign-in": "needs sign-in",
  none: "no sign-in",
} as const

/** The bot's own MCP servers, as its .mcp.json has them. The bot edits that file itself. */
const McpServers = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const servers = model.world.mcp[bot.name] ?? []
  const editing = model.mcpEditing[bot.name] === true
  const json = JSON.stringify(
    {
      mcpServers: Object.fromEntries(
        servers.map((server) => [
          server.name,
          server.kind === "http"
            ? { type: "http", url: server.target }
            : { command: server.target.split(" ")[0], args: server.target.split(" ").slice(1) },
        ]),
      ),
    },
    null,
    2,
  )
  return Panel(
    h,
    {
      title: "MCP servers",
      actions: [
        Button(h, { kind: "link", label: "Ask the bot to change it" }).on(
          "click",
          AppMessage.AskedBotToChange({ bot: bot.name }),
        ),
        Button(h, { kind: "link", label: "Edit .mcp.json" })
          .attr("aria-expanded", editing ? "true" : "false")
          .on("click", AppMessage.ToggledMcpJson({ bot: bot.name })),
      ],
    },
    Intro(h, `${bot.name} adds and changes these itself; lasso runs their sign-in.`),
    List(
      h,
      { divided: true, hook: "plain-list" },
      ...servers.map((server) =>
        h.li
          .key(server.name)
          .class(plainRow, "mcp-row")
          .children(
            h.span.class("mcp-name font-mono text-strong").children(server.name),
            Tag(h, server.kind),
            Trunc(h, server.target, "mcp-target font-mono text-12 text-muted"),
            h.span
              .class(plainEnd)
              .children(
                server.auth === "needs-sign-in"
                  ? Button(h, { kind: "primary", label: "Sign in" }).on(
                      "click",
                      AppMessage.ClickedSignIn({ bot: bot.name, server: server.name }),
                    )
                  : h.span.class("text-12 text-muted").children(authWords[server.auth]),
                h.span
                  .class("text-12 text-muted")
                  .children(server.addedBy === "bot" ? "added by the bot" : "added by you"),
              ),
          ),
      ),
    ),
    editing &&
      h.div.class("mcp-json flex flex-col gap-2").children(
        h.textarea
          .class(areaClass("mcp-json-field font-mono text-12"))
          .attr("rows", String(Math.min(18, json.split("\n").length + 1)))
          .attr("aria-label", `${bot.name}'s .mcp.json`)
          .value(json),
        h.div
          .class("form-actions flex gap-2")
          .children(
            Button(h, { kind: "primary", label: "Save" }).on(
              "click",
              AppMessage.SavedMcpJson({ bot: bot.name }),
            ),
            Button(h, { kind: "quiet", label: "Cancel" }).on(
              "click",
              AppMessage.ToggledMcpJson({ bot: bot.name }),
            ),
          ),
      ),
  )
}

/** The bot's skills: folders in the bot, read-only here. A name column like a form's labels, then what it does. */
const Skills = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const skills = model.world.skills[bot.name] ?? []
  return Panel(
    h,
    { title: "Skills" },
    skills.length === 0
      ? h.p.class("empty text-13 text-muted").children("No skills in its folder.")
      : List(
          h,
          { divided: true, hook: "plain-list" },
          ...skills.map((skill) =>
            h.li
              .key(skill.name)
              .class(
                "plain-row skill-row grid grid-form gap-x-4 gap-y-1 py-2 text-13 @max-narrow/panel:grid-cols-1",
              )
              .children(
                h.span
                  .class("skill-name truncate-1 font-mono text-strong")
                  .attr("title", skill.name)
                  .children(skill.name),
                h.span.class("skill-desc text-muted").children(skill.description),
              ),
          ),
        ),
  )
}

const fieldLabel = "field-label text-12 text-muted"

/**
 * The bot's env, as its fnox store holds it, whatever provider that is.
 * Values show masked; Reveal shows one for ten seconds. Add, Edit and
 * Remove write straight into the store, and apply at the next restart.
 */
const Environment = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const store = model.world.fnox[bot.name] ?? { provider: "age", secret: {} }
  const form = model.envForm?.bot === bot.name ? model.envForm : null
  const entries = Object.entries(bot.env)
  const Form = (f: NonNullable<typeof form>) =>
    h.form
      .key(`form-${f.original}`)
      .class("env-form flex flex-col gap-3 border border-faint bg-plate-deep p-3")
      .attr("aria-label", f.original === "" ? "Add a variable" : `Edit ${f.original}`)
      .on("submit", AppMessage.SavedEnvForm(), { preventDefault: true })
      .on("keydown", ({ key }) => (key === "Escape" ? AppMessage.CancelledEnvForm() : undefined))
      .children(
        h.div.class("env-form-row grid grid-cols-2 gap-3 @max-narrow/panel:grid-cols-1").children(
          h.div.class("env-form-field flex min-w-0 flex-col gap-1").children(
            h.label.class(fieldLabel).attr("for", `env-name-${bot.name}`).children("Name"),
            h.input
              .id(`env-name-${bot.name}`)
              .class(fieldClass("font-mono"))
              .attr("autocomplete", "off")
              .attr("spellcheck", "false")
              .attr("placeholder", "GITHUB_TOKEN")
              .attr("aria-invalid", f.problem !== null ? "true" : undefined)
              .value(f.name)
              .on("input", ({ value }) => AppMessage.UpdatedEnvForm({ field: "name", value })),
          ),
          h.div.class("env-form-field env-form-value flex min-w-0 flex-col gap-1").children(
            h.label.class(fieldLabel).attr("for", `env-value-${bot.name}`).children("Value"),
            h.div.class("env-secret-box flex gap-2").children(
              h.input
                .id(`env-value-${bot.name}`)
                .class(fieldClass("flex-1 font-mono"))
                .attr("type", f.show ? "text" : "password")
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .value(f.value)
                .on("input", ({ value }) => AppMessage.UpdatedEnvForm({ field: "value", value })),
              Button(h, { kind: "quiet", label: f.show ? "Hide" : "Show", pressed: f.show }).on(
                "click",
                AppMessage.ToggledEnvShow(),
              ),
            ),
          ),
        ),
        h.div
          .class("env-form-row env-form-foot flex flex-wrap items-center gap-2")
          .children(
            h.div
              .class("mr-auto")
              .children(
                Switch(h, {
                  on: f.secret,
                  label: "Secret",
                  message: AppMessage.ToggledEnvSecret(),
                }),
              ),
            f.problem !== null
              ? h.p.class("env-problem text-12 text-bad").attr("role", "alert").children(f.problem)
              : false,
            Button(h, { kind: "quiet", label: "Cancel" }).on(
              "click",
              AppMessage.CancelledEnvForm(),
            ),
            Button(h, {
              kind: "primary",
              type: "submit",
              label: f.original === "" ? "Add" : "Save",
            }).disabled(f.name.trim() === ""),
          ),
      )
  return Panel(
    h,
    {
      title: "Environment",
      actions:
        form === null || form.original !== ""
          ? [
              Button(h, { label: "Add variable" }).on(
                "click",
                AppMessage.OpenedEnvForm({ bot: bot.name, key: "" }),
              ),
            ]
          : [],
    },
    Intro(
      h,
      "Stored with fnox in the bot's folder",
      h.span.class("sep mx-2").attr("aria-hidden", "true").children("·"),
      `provider: ${store.provider}`,
    ),
    form !== null && form.original === "" ? Form(form) : false,
    entries.length === 0
      ? h.p.class("empty text-13 text-muted").children("No variables yet.")
      : List(
          h,
          { divided: true, hook: "env-list" },
          ...entries.map(([key, value]) => {
            if (form !== null && form.original === key)
              return h.li.key(key).class("py-2").children(Form(form))
            const until = model.revealed[`${bot.name}.${key}`] ?? 0
            const shown = until > model.now
            const secret = store.secret[key] === true
            return h.li
              .key(key)
              .class("env-row flex min-h-row-2 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-13")
              .children(
                h.span
                  .class(
                    "env-name w-label truncate-1 font-mono text-strong @max-narrow/panel:w-auto",
                  )
                  .attr("title", key)
                  .children(key),
                h.span
                  .class(
                    "env-value flex-1 font-mono",
                    shown
                      ? "env-shown min-w-0 text-strong break-all"
                      : "whitespace-nowrap text-muted",
                  )
                  .children(shown ? value : "••••••"),
                // The tag and the actions wrap as one, at the right.
                h.span.class("ml-auto flex flex-none items-center gap-3").children(
                  Tag(
                    h,
                    secret ? "secret" : "plain",
                    secret ? { hook: "tag tag-secret", tone: "accent" } : {},
                  ),
                  h.span.class("env-actions flex items-center gap-3").children(
                    Button(h, {
                      kind: "link",
                      label: shown ? `Hide (${Math.ceil((until - model.now) / 1000)}s)` : "Reveal",
                      ariaLabel: `${shown ? "Hide" : "Reveal"} ${key}`,
                    })
                      .attr("title", shown ? undefined : "Shows the value for ten seconds")
                      .on("click", AppMessage.ToggledReveal({ key: `${bot.name}.${key}` })),
                    Button(h, { kind: "link", label: "Edit", ariaLabel: `Edit ${key}` }).on(
                      "click",
                      AppMessage.OpenedEnvForm({ bot: bot.name, key }),
                    ),
                    Button(h, { kind: "link", label: "Remove", ariaLabel: `Remove ${key}` }).on(
                      "click",
                      AppMessage.RemovedEnv({ bot: bot.name, key }),
                    ),
                  ),
                ),
              )
          }),
        ),
    h.p
      .class("env-note flex flex-wrap items-center gap-2 text-12 text-muted")
      .children(
        "Changes apply when the bot restarts.",
        bot.terminal !== null && !bot.held
          ? Button(h, { kind: "link", label: "Restart now" }).on(
              "click",
              AppMessage.ClickedRestartBot({ name: bot.name }),
            )
          : false,
      ),
  )
}

/** Where the bot runs: on titan as you, or in its own isb sandbox; a host bot can move into one. */
const RunsOn = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const sandbox = bot.machine ?? `lasso-bot-${bot.name}`
  const why = "runs-on-why text-12 text-muted"
  if (bot.sandbox) {
    return h.div
      .class("runs-on flex min-w-0 flex-1 flex-col gap-1")
      .children(
        h.span.children("its own sandbox ", h.span.class("font-mono").children(sandbox)),
        h.span
          .class(why)
          .children(
            "An isb sandbox that holds only its folder. Its network and its secrets go through isb, never your home or your keys.",
          ),
      )
  }
  return h.div.class("runs-on flex min-w-0 flex-1 flex-col items-start gap-1").children(
    h.span.children(h.span.class("font-mono").children("titan"), " (host)"),
    h.span
      .class(why)
      .children("Runs as you on titan: it can read your files and reach your network."),
    model.moving === bot.name
      ? h.div
          .class("runs-on-confirm mt-1 flex flex-wrap items-center gap-2")
          .attr("role", "group")
          .attr("aria-label", "Move into a sandbox")
          .children(
            h.span
              .class("text-13")
              .children(
                `Restart ${bot.name} in a new isb sandbox, `,
                h.span.class("font-mono").children(sandbox),
                ", with its folder?",
              ),
            Button(h, { kind: "primary", label: "Move and restart" }).on(
              "click",
              AppMessage.ConfirmedMove({ bot: bot.name }),
            ),
            Button(h, { kind: "quiet", label: "Cancel" }).on("click", AppMessage.CancelledMove()),
          )
      : Button(h, { kind: "link", label: "Move into a sandbox", hook: "runs-on-move" }).on(
          "click",
          AppMessage.AskedMove({ bot: bot.name }),
        ),
  )
}

const Setup = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const profiles = Object.keys(model.world.models.profiles)
  const mono = (text: string) => h.span.class("min-w-0 font-mono text-13 break-all").children(text)
  return h.div.class("setup page min-w-0").children(
    PanelStack(
      h,
      Panel(
        h,
        { title: "Where it runs" },
        Form(
          h,
          FormRow(h, { label: "Folder", key: "folder" }, mono(bot.folder)),
          FormRow(h, { label: "Runs on", key: "runs" }, RunsOn(h, model, bot)),
          FormRow(
            h,
            { label: "Model profile", key: "profile" },
            h.select
              .class(fieldClass("max-w-field"))
              .attr("aria-label", "Model profile")
              .on("change", ({ value }) =>
                AppMessage.PickedBotProfile({ name: bot.name, profile: value }),
              )
              .children(
                h.option
                  .attr("value", "")
                  .selected(bot.profile === null || bot.profile === undefined)
                  .children("Follow lasso's default"),
                profiles.map((name) =>
                  h.option
                    .attr("value", name)
                    .selected(bot.profile === name)
                    .children(name),
                ),
                h.option
                  .attr("value", "none")
                  .selected(bot.profile === "none")
                  .children("No fallbacks"),
              ),
          ),
          FormRow(
            h,
            { label: "Channels", key: "channels" },
            mono([bot.channel, ...(bot.channels ?? [])].filter((c) => c !== null).join(", ")),
          ),
          bot.forwards.length > 0
            ? FormRow(
                h,
                { label: "Forwards", key: "forwards" },
                mono(bot.forwards.map((port) => `127.0.0.1:${port}`).join(", ")),
              )
            : false,
        ),
        h.div.class("switches flex flex-col gap-3 border-t border-line pt-3").children(
          Switch(h, {
            on: bot.ownMcpOnly,
            label: "Own MCP servers only",
            hint: "Load only the servers in its folder's .mcp.json, not every connector you have.",
            message: AppMessage.ToggledOwnMcp({ name: bot.name }),
          }),
          Switch(h, {
            on: bot.autostart,
            label: "Keep it running",
            hint: "Lasso starts it with titan and brings it back when it stops.",
            message: AppMessage.ToggledAutostart({ name: bot.name }),
          }),
        ),
      ),
      People(h, model, bot),
      McpServers(h, model, bot),
      Skills(h, model, bot),
      Environment(h, model, bot),
    ),
  )
}

/**
 * A bot's page is its chat. The header is one row: name, what it is and
 * where it runs, the segmented control to its jobs, terminal and setup, the
 * Threads toggle, and the menu (Restart, Stop). Below 520px of header the
 * segmented control folds into the ⋯. A stopped bot offers Start as its one
 * primary.
 */
export const BotView = (
  h: Html.H<AppMessage>,
  model: AppModel,
  bot: Bot,
  tab: BotTab,
  thread: string | null,
) => {
  const state = botState(model.world, bot)
  const terminal = model.world.terminals.find((one) => one.address === bot.terminal)
  const threads = threadsOf(model, bot.name).length
  const unread = unreadOf(model.world, bot.name)
  const stopped = bot.terminal === null || bot.held
  const starting = bot.status?.state === "starting"
  // Jobs and Setup: a ground that scrolls, its panels 16px in from the sides.
  const work = (body: View.Input<AppMessage>) =>
    h.div
      .class("work work-scroll ground min-h-0 flex-1 overflow-auto px-page pt-4 pb-8")
      .children(h.div.class("max-w-page").children(body))
  return h.div.class("view view-work view-bot flex h-full min-h-0 flex-col").children(
    Bar(h, {
      title: bot.name,
      meta: [
        model.world.roles[bot.name] ?? "Bot",
        whereOf(bot),
        ...(state === "stopped" ? ["stopped"] : starting ? ["starting"] : []),
      ],
      back: model.narrow ? { href: href(botsRoute), label: "Bots" } : null,
      controls: [
        Segmented(h, {
          label: bot.name,
          hook: foldClass,
          items: [
            { href: href(botRoute(bot.name)), label: "Chat", on: tab === "threads" },
            { href: href(botRoute(bot.name, "jobs")), label: "Jobs", on: tab === "jobs" },
            {
              href: href(botRoute(bot.name, "terminal")),
              label: "Terminal",
              on: tab === "terminal",
            },
            { href: href(botRoute(bot.name, "setup")), label: "Setup", on: tab === "setup" },
          ],
        }),
        tab === "threads" &&
          Button(h, {
            icon: "threads",
            label: "Threads",
            badge: {
              text: String(unread > 0 ? unread : threads),
              tone: unread > 0 ? "accent" : "neutral",
            },
            pressed: model.threadsOpen,
            hook: "threads-toggle lg:hidden",
            ariaLabel: `Threads, ${threads}${unread > 0 ? `, ${unread} unread` : ""}`,
          })
            .attr("aria-expanded", model.threadsOpen ? "true" : "false")
            .on("click", AppMessage.ToggledThreads()),
        stopped &&
          Button(h, { kind: "primary", label: starting ? "Starting" : "Start" })
            .disabled(starting)
            .on("click", AppMessage.ClickedStartBot({ name: bot.name })),
        // Two ⋯: the header's own width (a container query) shows the one that
        // carries Chat, Jobs, Terminal and Setup only when the toggle does not fit.
        MoreButton(
          h,
          `More for ${bot.name}`,
          (x, y) => AppMessage.OpenedMenu({ target: `bot:${bot.name}`, x, y }),
          `more-wide ${foldClass}`,
        ),
        MoreButton(
          h,
          `More for ${bot.name}`,
          (x, y) => AppMessage.OpenedMenu({ target: `botf:${bot.name}`, x, y }),
          unfoldMore,
        ),
      ],
    }),
    tab === "threads"
      ? Chat(h, model, bot, thread)
      : tab === "terminal"
        ? h.div
            .class("work relative flex min-h-0 flex-1 bg-plate")
            .children(
              terminal && !stopped
                ? Screen(h, model, terminal, model.world.details[terminal.address])
                : h.p
                    .class("empty work-empty px-page py-6 text-13 text-muted")
                    .children(`${bot.name} is stopped. Start it to see its terminal.`),
            )
        : work(tab === "jobs" ? Jobs(h, model, bot) : Setup(h, model, bot)),
  )
}
