import { Markdown, MarkdownParser, type Html } from "@effect/ui/html"
import type { Bot } from "../protocol.ts"
import { botState, openAsks, unreadOf, whereOf } from "../domain/fleet.ts"
import type { Message, Thread } from "../domain/parley.ts"
import { ago, agoLong, clock, describeCron, nextFire, when } from "../domain/time.ts"
import { Screen } from "../agent/Screen.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { AskCard } from "../now/Cards.ts"
import { botRoute, botsRoute, type BotTab, href, settingsRoute, threadRoute } from "../routes.ts"
import { Label, Mark, Switch, Tabs, ViewHead } from "../ui.ts"
import { JobForm } from "./JobForm.ts"

const parsed = new Map<string, Markdown.Document>()

/** A bot's reply as light Markdown, parsed once per text. */
const Rich = (h: Html.H<AppMessage>, text: string) => {
  let document = parsed.get(text)
  if (!document) {
    document = MarkdownParser.parseMarkdown(text)
    parsed.set(text, document)
  }
  return Markdown.view(h, document, {
    views: {
      Link: (h, link, content) =>
        h.a.attr("href", link.url).attr("target", "_blank").attr("rel", "noreferrer").children(content),
    },
  }).class("prose")
}

const stateWords = {
  running: "Running",
  stopped: "Stopped",
  "needs-you": "Needs you",
  starting: "Starting",
} as const

const threadsOf = (model: AppModel, bot: string): ReadonlyArray<Thread> => {
  const last = (thread: Thread) =>
    Math.max(
      Date.parse(thread.created_at),
      ...model.world.messages.filter((m) => m.thread_id === thread.id).map((m) => Date.parse(m.created_at)),
    )
  return model.world.threads
    .filter((thread) => thread.bot === bot && !thread.archived)
    .toSorted((a, b) => last(b) - last(a))
}

const plain = (text: string) =>
  text
    .replace(/\*\*|`|\*/g, "")
    .replace(/^\s*[-\d.]+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()

/** The thread list: title, last message, when, and a dot while unread. */
const ThreadList = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, open: string | null) =>
  h.div.class("thread-list").children(
    h.div.class("thread-list-head").children(
      Label(h, "Threads"),
      h.button
        .class("text-button")
        .attr("type", "button")
        .on("click", AppMessage.ClickedNewThread({ bot: bot.name }))
        .children("New thread"),
    ),
    h.ul.class("threads").children(
      threadsOf(model, bot.name).map((thread) => {
        const messages = model.world.messages.filter((m) => m.thread_id === thread.id)
        const last = messages.at(-1)
        const unread = model.world.unread[thread.id] ?? 0
        const asked = openAsks(model.world).some((ask) => ask.thread_id === thread.id)
        return h.li.key(thread.id).children(
          h.a
            .class("thread", thread.id === open && "thread-on", unread > 0 && "thread-unread")
            .attr("href", href(threadRoute(bot.name, thread.id)))
            .attr("aria-current", thread.id === open ? "page" : undefined)
            .children(
              h.span.class("thread-title").children(thread.title),
              h.span.class("thread-time").children(ago(model.now, Date.parse(last?.created_at ?? thread.created_at))),
              h.span.class("thread-last").children(
                asked ? h.span.class("thread-asks").children("Asks you · ") : false,
                last ? plain(last.text) : "No messages yet",
              ),
              unread > 0
                ? h.span.class("thread-dot").attr("aria-label", `${unread} unread`)
                : false,
            ),
        )
      }),
    ),
  )

const MessageView = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, message: Message) =>
  h.li
    .key(message.id)
    .class("msg", `msg-${message.role}`)
    .children(
      h.div.class("msg-meta").children(
        h.span.class("msg-who").children(message.role === "bot" ? bot.name : "You"),
        h.span.class("msg-time").attr("title", message.created_at).children(clock(Date.parse(message.created_at))),
      ),
      message.role === "bot"
        ? h.div.class("msg-body").children(Rich(h, message.text))
        : h.div.class("msg-body").children(h.p.children(message.text)),
    )

/** One thread as a conversation, its open ask inline, and the composer at the foot. */
const ThreadPane = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, thread: Thread) => {
  const messages = model.world.messages.filter((m) => m.thread_id === thread.id)
  const asks = openAsks(model.world).filter((ask) => ask.thread_id === thread.id)
  const key = `thread:${thread.id}`
  const draft = draftOf(model, key)
  const typing = model.typing[thread.id] === true
  return h.section.class("thread-pane").attr("aria-label", thread.title).children(
    h.header.class("thread-head").children(
      model.narrow
        ? h.a.class("back").attr("href", href(botRoute(bot.name))).children(`${bot.name}'s threads`)
        : false,
      h.h2.class("thread-name").children(thread.title),
      h.span.class("thread-since").children(`Started ${agoLong(model.now, Date.parse(thread.created_at))}`),
    ),
    h.ol.class("msgs").attr("aria-live", "polite").children(
      messages.length === 0
        ? h.li.class("empty").children("Write the first message below.")
        : messages.map((message) => MessageView(h, model, bot, message)),
      asks.map((ask) => h.li.key(ask.id).class("msg msg-ask").children(AskCard(h, model, ask, false))),
      typing
        ? h.li.class("msg msg-typing").attr("role", "status").children(
            h.span.class("typing-dots").attr("aria-hidden", "true").children(h.span, h.span, h.span),
            `${bot.name} is writing…`,
          )
        : false,
    ),
    h.form
      .class("thread-compose")
      .on("submit", AppMessage.SentThread({ thread: thread.id }), { preventDefault: true })
      .children(
        h.textarea
          .class("field thread-field")
          .attr("rows", "2")
          .attr("aria-label", `Message ${bot.name}`)
          .attr("placeholder", `Message ${bot.name}…`)
          .value(draft)
          .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value }))
          .on(
            "keydown",
            ({ key: pressed, shift }) =>
              pressed === "Enter" && !shift ? AppMessage.SentThread({ thread: thread.id }) : undefined,
            { preventDefault: true },
          ),
        h.div.class("thread-compose-foot").children(
          h.span.class("hint").children("Enter sends, Shift Enter adds a line"),
          h.button
            .class("button button-primary button-small")
            .attr("type", "submit")
            .disabled(draft.trim() === "" || bot.terminal === null)
            .children("Send"),
        ),
      ),
  )
}

const Threads = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, thread: string | null) => {
  const all = threadsOf(model, bot.name)
  // On a wide screen a thread is always open; on a narrow one the list comes first.
  const open = all.find((one) => one.id === thread) ?? (model.narrow ? undefined : all[0])
  return h.div.class("inbox", open !== undefined && "inbox-open").children(
    (!model.narrow || open === undefined) && ThreadList(h, model, bot, open?.id ?? null),
    open !== undefined
      ? ThreadPane(h, model, bot, open)
      : !model.narrow && h.div.class("thread-pane").children(h.p.class("empty").children("No threads yet.")),
  )
}

/** The bot's scheduled prompts and watches. */
const Jobs = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const jobs = model.world.jobs.filter((job) => job.bot === bot.name)
  return h.div.class("jobs").children(
    jobs.length === 0
      ? h.p.class("empty").children("No jobs yet.")
      : h.div.class("table-wrap").children(
          h.table.class("table jobs-table").children(
            h.thead.children(
              h.tr.children(
                h.th.attr("scope", "col").children(h.span.class("visually-hidden").children("On")),
                h.th.attr("scope", "col").children("Job"),
                h.th.attr("scope", "col").children("When"),
                h.th.attr("scope", "col").children("Next run"),
                h.th.attr("scope", "col").children("Last result"),
                h.th.attr("scope", "col").children(h.span.class("visually-hidden").children("Run")),
              ),
            ),
            h.tbody.children(
              jobs.map((job) => {
                const next = job.enabled && bot.terminal !== null ? nextFire(job.cron, model.now) : null
                const failed = job.last_status?.startsWith("failed") ?? false
                return h.tr.key(job.id).class(!job.enabled && "row-off").children(
                  h.td.children(
                    h.label.class("switch switch-bare").children(
                      h.input
                        .attr("type", "checkbox")
                        .attr("role", "switch")
                        .attr("aria-label", `${job.name} on`)
                        .class("switch-input")
                        .checked(job.enabled)
                        .on("change", AppMessage.ToggledJob({ id: job.id })),
                      h.span.class("switch-track").attr("aria-hidden", "true"),
                    ),
                  ),
                  h.td.children(
                    h.div.class("job-name").children(job.name, job.command ? h.span.class("tag").children("Watch") : false),
                    h.div.class("job-message").children(job.command ? h.span.class("mono").children(job.command) : job.message),
                  ),
                  h.td.children(
                    h.div.children(describeCron(job.cron)),
                    h.div.class("mono muted small").children(job.cron),
                  ),
                  h.td.class("nowrap").children(
                    next === null ? h.span.class("muted").children(job.enabled ? "Bot stopped" : "Off") : when(model.now, next),
                  ),
                  h.td.children(
                    h.div.class(failed && "text-error").children(job.last_status ?? "Never run"),
                    job.last_run ? h.div.class("muted small").children(agoLong(model.now, Date.parse(job.last_run))) : false,
                  ),
                  h.td.class("cell-action").children(
                    h.button
                      .class("button button-small")
                      .attr("type", "button")
                      .disabled(bot.terminal === null || job.last_status === "running")
                      .on("click", AppMessage.ClickedRunJob({ id: job.id }))
                      .children(job.last_status === "running" ? "Running…" : "Run now"),
                  ),
                )
              }),
            ),
          ),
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

/** A secret reference with its last part hidden: `op://titan/jessica-gmail/••••`. */
const masked = (value: string): string => {
  const scheme = /^(op:\/\/|fnox:|env:)/.exec(value)?.[1]
  if (!scheme) return "••••••••"
  const rest = value.slice(scheme.length)
  const cut = rest.lastIndexOf("/")
  return cut > 0 ? `${scheme}${rest.slice(0, cut + 1)}••••` : `${scheme}••••`
}

/** Which Gate upstreams the bot may use, and which of their skills. */
const AccessList = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) =>
  h.div.class("access").children(
    model.world.upstreams.map((upstream) => {
      const grant = model.world.grants.find((g) => g.agent === bot.name && g.upstream === upstream.name)
      const allowed = (skill: string) =>
        grant !== undefined &&
        (grant.skills.mode === "all" || (grant.skills.mode === "named" && grant.skills.names.includes(skill)))
      const count = upstream.skills.filter((skill) => allowed(skill.name)).length
      return h.fieldset.key(upstream.name).class("upstream", grant === undefined && "upstream-off").children(
        h.legend.class("upstream-head").children(
          h.label.class("check").children(
            h.input
              .attr("type", "checkbox")
              .class("check-box")
              .checked(grant !== undefined)
              .on("change", AppMessage.ToggledGrant({ bot: bot.name, upstream: upstream.name })),
            h.span.class("upstream-name").children(upstream.name),
          ),
          h.span.class("upstream-state").attr("data-status", upstream.status).children(
            upstream.status === "error" ? "Down" : upstream.status === "idle" ? "Idle" : "Running",
          ),
          h.span.class("upstream-count").children(
            grant === undefined ? "Not granted" : `${count} of ${upstream.skills.length} skills`,
          ),
        ),
        upstream.status === "error" ? h.p.class("upstream-detail").children(upstream.detail) : false,
        h.ul.class("skills").children(
          upstream.skills.map((skill) =>
            h.li.key(skill.name).children(
              h.label.class("check skill").children(
                h.input
                  .attr("type", "checkbox")
                  .class("check-box")
                  .disabled(grant === undefined)
                  .checked(allowed(skill.name))
                  .on("change", AppMessage.ToggledSkill({ bot: bot.name, upstream: upstream.name, skill: skill.name })),
                h.span.class("skill-text").children(
                  h.span.class("skill-name mono").children(skill.name),
                  h.span.class("skill-desc").children(skill.description ?? ""),
                ),
              ),
            ),
          ),
        ),
      )
    }),
  )

const Setup = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const profiles = Object.keys(model.world.models.profiles)
  const row = (term: string, value: Html.Element<AppMessage, never, any, any, any> | string) =>
    h.div.class("dl-row").children(h.dt.children(term), h.dd.children(value))
  return h.div.class("setup").children(
    h.section.class("setup-section").children(
      h.h2.class("label section-label").children("Where it runs"),
      h.dl.class("dl").children(
        row("Folder", h.span.class("mono").children(bot.folder)),
        row(
          "Machine",
          bot.sandbox
            ? h.span.children(h.span.class("mono").children(bot.machine ?? `lasso-bot-${bot.name}`), h.span.class("muted").children(" · its own isb sandbox, holding only its folder"))
            : h.span.children(h.span.class("mono").children("titan"), h.span.class("muted").children(" · this machine")),
        ),
        row(
          "Model profile",
          h.select
            .class("field field-inline")
            .attr("aria-label", "Model profile")
            .on("change", ({ value }) => AppMessage.PickedBotProfile({ name: bot.name, profile: value }))
            .children(
              h.option.attr("value", "").selected(bot.profile === null || bot.profile === undefined).children("Follow lasso's default"),
              profiles.map((name) => h.option.attr("value", name).selected(bot.profile === name).children(name)),
              h.option.attr("value", "none").selected(bot.profile === "none").children("No fallbacks"),
            ),
        ),
        row("Channels", h.span.class("mono").children([bot.channel, ...(bot.channels ?? [])].filter((c) => c !== null).join(", "))),
        bot.forwards.length > 0 ? row("Forwards", h.span.class("mono").children(bot.forwards.map((port) => `127.0.0.1:${port}`).join(", "))) : false,
        bot.shellHosts.length > 0 ? row("Shell may reach", h.span.class("mono").children(bot.shellHosts.join(", "))) : false,
      ),
      h.div.class("switches").children(
        Switch(h, {
          on: bot.ownMcpOnly,
          label: "Own MCP servers only",
          hint: "Load only the servers in its folder's .mcp.json, not every connector you have.",
          message: AppMessage.ToggledOwnMcp({ name: bot.name }),
        }),
        Switch(h, {
          on: bot.shellSandbox,
          label: "Sandbox its shell",
          hint: "Shell commands run in Claude Code's sandbox, reaching only the hosts above.",
          message: AppMessage.ToggledShellSandbox({ name: bot.name }),
        }),
        Switch(h, {
          on: bot.autostart,
          label: "Keep it running",
          hint: "Lasso starts it with titan and brings it back when it stops.",
          message: AppMessage.ToggledAutostart({ name: bot.name }),
        }),
      ),
    ),
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("label section-label").children("Access"),
        h.a.class("text-button").attr("href", href(settingsRoute("access"))).children("All grants ↗"),
      ),
      h.p.class("section-intro").children("Which Gate upstreams this bot reaches, and which of their skills it may load."),
      AccessList(h, model, bot),
    ),
    h.section.class("setup-section").children(
      h.h2.class("label section-label").children("Environment"),
      h.p.class("section-intro").children("Values are references, read at each launch: op:// from 1Password, fnox: from the bot's folder, env: from lasso's environment."),
      h.div.class("table-wrap").children(
        h.table.class("table env").children(
          h.tbody.children(
            Object.entries(bot.env).map(([key, value]) => {
              const shown = model.revealed[`${bot.name}.${key}`] === true
              return h.tr.key(key).children(
                h.th.attr("scope", "row").class("mono").children(key),
                h.td.class("mono env-value").children(shown ? value : masked(value)),
                h.td.class("cell-action").children(
                  h.button
                    .class("text-button")
                    .attr("type", "button")
                    .attr("aria-label", `${shown ? "Hide" : "Show"} ${key}`)
                    .on("click", AppMessage.ToggledReveal({ key: `${bot.name}.${key}` }))
                    .children(shown ? "Hide" : "Show"),
                ),
              )
            }),
          ),
        ),
      ),
    ),
  )
}

/** A bot's page: who it is and where, its state with Start/Stop/Restart, and four tabs. */
export const BotView = (
  h: Html.H<AppMessage>,
  model: AppModel,
  bot: Bot,
  tab: BotTab,
  thread: string | null,
) => {
  const state = botState(model.world, bot)
  const running = bot.terminal !== null && !bot.held
  const terminal = model.world.terminals.find((one) => one.address === bot.terminal)
  const profile = bot.profile ?? model.world.models.active ?? "default"
  const unread = unreadOf(model.world, bot.name)
  const jobs = model.world.jobs.filter((job) => job.bot === bot.name && job.enabled).length
  const narrowThread = model.narrow && tab === "threads" && thread !== null
  return h.div.class("view bot", tab === "threads" && "bot-threads").children(
    !narrowThread &&
      ViewHead(h, {
        title: bot.name,
        meta: [model.world.roles[bot.name] ?? "Bot", whereOf(bot), `profile ${profile}`],
        back: model.narrow ? { href: href(botsRoute), label: "All bots" } : null,
        status: h.p.class("view-status").attr("data-kind", state).children(
          Mark(h, state),
          h.span.children(stateWords[state]),
          bot.status?.state === "starting" ? h.span.class("view-status-time").children("Starting…") : false,
        ),
        actions: running
          ? [
              h.button.class("button").attr("type", "button").on("click", AppMessage.ClickedRestartBot({ name: bot.name })).children("Restart"),
              h.button.class("button").attr("type", "button").on("click", AppMessage.ClickedStopBot({ name: bot.name })).children("Stop"),
            ]
          : [
              h.button
                .class("button button-primary")
                .attr("type", "button")
                .disabled(bot.status?.state === "starting")
                .on("click", AppMessage.ClickedStartBot({ name: bot.name }))
                .children("Start"),
            ],
      }),
    !narrowThread &&
      Tabs(h, "Bot", [
        { href: href(botRoute(bot.name)), label: "Threads", on: tab === "threads", count: unread },
        { href: href(botRoute(bot.name, "jobs")), label: "Jobs", on: tab === "jobs", count: jobs },
        { href: href(botRoute(bot.name, "terminal")), label: "Terminal", on: tab === "terminal" },
        { href: href(botRoute(bot.name, "setup")), label: "Setup", on: tab === "setup" },
      ]),
    h.div.class("view-body").children(
      tab === "threads"
        ? Threads(h, model, bot, thread)
        : tab === "jobs"
          ? Jobs(h, model, bot)
          : tab === "terminal"
            ? terminal
              ? Screen(h, model, terminal, model.world.details[terminal.address])
              : h.p.class("empty").children(`${bot.name} is stopped. Start it to see its terminal.`)
            : Setup(h, model, bot),
    ),
  )
}
