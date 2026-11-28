import type { View } from "@effect/ui"
import { Icon } from "../icons.ts"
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
import { Bar, Mark, MoreButton, Seg, Switch } from "../ui.ts"
import { JobForm } from "./JobForm.ts"

const parsed = new Map<string, Markdown.Document>()

/** A bot's reply as light Markdown, parsed once per text. */
export const Rich = (h: Html.H<AppMessage>, text: string) => {
  let document = parsed.get(text)
  if (!document) {
    document = MarkdownParser.parseMarkdown(text)
    parsed.set(text, document)
  }
  return Markdown.view(h, document, {
    views: {
      Link: (h, link, content) => {
        // A sign-in link a bot posts goes through lasso's OAuth callback, not off to the provider.
        const oauth = /\/b\/([a-z0-9-]+)\/oauth\/start\?server=([a-z0-9-]+)/.exec(link.url)
        return oauth
          ? h.button
              .class("button button-small button-primary oauth-button")
              .attr("type", "button")
              .on("click", AppMessage.ClickedSignIn({ bot: oauth[1]!, server: oauth[2]! }))
              .children(content)
          : h.a.attr("href", link.url).attr("target", "_blank").attr("rel", "noreferrer").children(content)
      },
    },
  }).class("prose")
}

export const threadsOf = (model: AppModel, bot: string): ReadonlyArray<Thread> => {
  const last = (thread: Thread) =>
    Math.max(
      Date.parse(thread.created_at),
      ...model.world.messages.filter((m) => m.thread_id === thread.id).map((m) => Date.parse(m.created_at)),
    )
  return model.world.threads
    .filter((thread) => thread.bot === bot && !thread.archived)
    .toSorted((a, b) => last(b) - last(a))
}

/** The thread a bot's chat opens on: the one named, else one with an open ask, else the newest. */
export const openThreadOf = (model: AppModel, bot: string, named: string | null): Thread | undefined => {
  const all = threadsOf(model, bot)
  const asked = openAsks(model.world).find((ask) => ask.bot === bot)
  return (
    all.find((one) => one.id === named) ??
    all.find((one) => one.id === asked?.thread_id) ??
    all[0]
  )
}

const plain = (text: string) =>
  text
    .replace(/\*\*|`|\*/g, "")
    .replace(/^\s*[-\d.]+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()

/** The threads: a sidebar where the main area is wide, a drawer where it is not. */
const ThreadList = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, open: string | null) =>
  h.aside
    .class("threads", model.threadsOpen && "threads-open")
    .attr("aria-label", `${bot.name}'s threads`)
    .children(
      h.div.class("threads-head").children(
        h.h2.class("threads-title").children("Threads"),
        h.button
          .class("button button-small button-quiet")
          .attr("type", "button")
          .on("click", AppMessage.ClickedNewThread({ bot: bot.name }))
          .children("New thread"),
        h.button
          .class("button button-small button-quiet threads-close")
          .attr("type", "button")
          .on("click", AppMessage.ToggledThreads())
          .children("Close"),
      ),
      h.ul.class("threads-list").children(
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
                unread > 0 ? h.span.class("thread-dot").attr("aria-label", `${unread} unread`) : h.span.class("thread-dot-none"),
                h.span.class("thread-title").children(thread.title),
                h.span.class("thread-time").children(ago(model.now, Date.parse(last?.created_at ?? thread.created_at))),
                h.span.class("thread-last").children(
                  asked ? h.span.class("thread-asks").children("Asks you: ") : false,
                  last ? plain(last.text) : "No messages yet",
                ),
              ),
          )
        }),
      ),
    )

const MessageView = (h: Html.H<AppMessage>, bot: Bot, message: Message) =>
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

/** The conversation: messages, the bot's open ask inline, the composer at the foot. */
const Conversation = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, thread: Thread) => {
  const messages = model.world.messages.filter((m) => m.thread_id === thread.id)
  const asks = openAsks(model.world).filter((ask) => ask.thread_id === thread.id)
  const key = `thread:${thread.id}`
  const draft = draftOf(model, key)
  const typing = model.typing[thread.id] === true
  return h.section.class("chat-main").attr("aria-label", thread.title).children(
    h.div.class("chat-head").children(h.h2.class("chat-title").attr("title", thread.title).children(thread.title)),
    h.div.class("msgs-scroll").children(
      h.ol.class("msgs").attr("aria-live", "polite").children(
        messages.length === 0
          ? h.li.class("empty").children(`Write to ${bot.name} below.`)
          : messages.map((message) => MessageView(h, bot, message)),
        asks.map((ask) => h.li.key(ask.id).class("msg msg-ask").children(AskCard(h, model, ask, false))),
        typing
          ? h.li.class("msg msg-typing").attr("role", "status").children(
              h.span.class("typing-dots").attr("aria-hidden", "true").children(h.span, h.span, h.span),
              `${bot.name} is writing`,
            )
          : false,
      ),
    ),
    h.form
      .class("compose")
      .on("submit", AppMessage.SentThread({ thread: thread.id }), { preventDefault: true })
      .children(
        h.div.class("compose-box").children(
          h.textarea
            .class("compose-field")
            .attr("rows", String(Math.min(8, Math.max(1, draft.split("\n").length))))
            .attr("aria-label", `Message ${bot.name}`)
            .attr("placeholder", bot.terminal === null ? `${bot.name} is stopped; start it to write` : `Message ${bot.name} · Enter sends, Shift+Enter new line`)
            .value(draft)
            .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value }))
            .on(
              "keydown",
              ({ key: pressed, shift }) =>
                pressed === "Enter" && !shift ? AppMessage.SentThread({ thread: thread.id }) : undefined,
              { preventDefault: true },
            ),
          h.button
            .class("button button-small compose-send", draft.trim() !== "" && bot.terminal !== null && "button-primary")
            .attr("type", "submit")
            .disabled(draft.trim() === "" || bot.terminal === null)
            .children("Send"),
        ),
      ),
  )
}

/** A bot's chat: the open thread filling the area, its threads beside it or in a drawer. */
const Chat = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, named: string | null) => {
  const open = openThreadOf(model, bot.name, named)
  return h.div.class("work chat").children(
    open !== undefined
      ? Conversation(h, model, bot, open)
      : h.div.class("chat-main").children(h.p.class("empty chat-empty").children("No threads yet. Start one from Threads.")),
    ThreadList(h, model, bot, open?.id ?? null),
    model.threadsOpen && h.div.class("threads-scrim").on("click", AppMessage.ToggledThreads()),
  )
}

/** The bot's scheduled prompts and watches. */
const Jobs = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const jobs = model.world.jobs.filter((job) => job.bot === bot.name)
  return h.div.class("jobs").children(
    h.div.class("list-head").children(
      h.h2.class("list-title").children("Jobs", h.span.class("list-count").children(String(jobs.length))),
    ),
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
                  h.td.class("cell-wrap").children(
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
                  h.td.class("cell-wrap").children(
                    h.div.class("job-result", failed && "text-error").children(
                      job.last_status ?? "Never run",
                      failed &&
                        h.button
                          .class("link-button job-retry")
                          .attr("type", "button")
                          .disabled(bot.terminal === null)
                          .on("click", AppMessage.ClickedRunJob({ id: job.id }))
                          .children("Retry"),
                    ),
                    job.last_run ? h.div.class("muted small").children(agoLong(model.now, Date.parse(job.last_run))) : false,
                  ),
                  h.td.class("cell-action").children(
                    h.button
                      .class("button button-small button-quiet job-run")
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
  const pending = model.pending?.kind === "person" && model.pending.bot === bot.name ? model.pending.value : null
  return h.section.class("setup-section").attr("aria-label", "People").children(
    h.div.class("section-head").children(
      h.h2.class("section-label").children("People"),
      drifted
        ? h.span.class("state small text-error").children(
            "Access app drifted",
            h.button.class("link-button").attr("type", "button").on("click", AppMessage.FixedAccessApp({ bot: bot.name })).children("Fix"),
          )
        : h.span.class("state small").children(Mark(h, "running"), "Access app in step"),
    ),
    h.ul.class("plain-list").children(
      h.li.class("plain-row").children(h.span.children("you"), h.span.class("tag").children("admin"), h.span.class("muted small").children("everything")),
      people.map((person) =>
        h.li.key(person.email).class("plain-row").children(
          h.span.class("mono").children(person.email),
          h.span.class("tag").children("client"),
          pending === person.email
            ? h.span.class("inline-confirm").children(
                `Remove ${person.email}? They lose ${bot.name} at once.`,
                h.button.class("button button-small button-primary").attr("type", "button").on("click", AppMessage.ConfirmedRemove()).children("Remove"),
                h.button.class("button button-small button-quiet").attr("type", "button").on("click", AppMessage.CancelledRemove()).children("Cancel"),
              )
            : h.span.class("plain-end").children(
                h.span.class("muted small").children(`invited ${agoLong(model.now, person.invited)}`),
                h.button
                  .class("link-button")
                  .attr("type", "button")
                  .on("click", AppMessage.AskedRemove({ kind: "person", bot: bot.name, value: person.email }))
                  .children("Remove"),
              ),
        ),
      ),
    ),
    people.length === 0 ? h.p.class("hint").children(`Only you use ${bot.name}. Invite someone to give them its chat, and nothing else.`) : false,
    h.form
      .class("inline-form")
      .on("submit", AppMessage.InvitedPerson({ bot: bot.name }), { preventDefault: true })
      .children(
        h.label.class("field-label").attr("for", `invite-${bot.name}`).children("Invite by email"),
        h.div.class("inline-form-row").children(
          h.input
            .id(`invite-${bot.name}`)
            .class("field")
            .attr("type", "email")
            .attr("placeholder", "name@example.com")
            .value(draft)
            .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value })),
          h.button.class("button").attr("type", "submit").disabled(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(draft.trim())).children("Invite"),
        ),
      ),
    invited !== undefined &&
      h.div.class("invite-link").attr("role", "status").children(
        h.p.children(`Send ${invited} this link. They sign in with this email, and see only ${bot.name}.`),
        h.div.class("invite-link-row").children(
          h.code.class("code-text").children(link),
          h.button.class("button button-small").attr("type", "button").on("click", AppMessage.CopiedLink({ url: link })).children("Copy"),
        ),
      ),
  )
}

const authWords = { "signed-in": "signed in", "needs-sign-in": "needs sign-in", none: "no sign-in" } as const

/** The bot's own MCP servers, as its .mcp.json has them. The bot edits that file itself. */
const McpServers = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const servers = model.world.mcp[bot.name] ?? []
  const editing = model.mcpEditing[bot.name] === true
  const json = JSON.stringify(
    {
      mcpServers: Object.fromEntries(
        servers.map((server) => [
          server.name,
          server.kind === "http" ? { type: "http", url: server.target } : { command: server.target.split(" ")[0], args: server.target.split(" ").slice(1) },
        ]),
      ),
    },
    null,
    2,
  )
  return h.section.class("setup-section").attr("aria-label", "MCP servers").children(
    h.div.class("section-head").children(
      h.h2.class("section-label").children("MCP servers"),
      h.span.class("section-actions").children(
        h.button.class("link-button").attr("type", "button").on("click", AppMessage.AskedBotToChange({ bot: bot.name })).children("Ask the bot to change it"),
        h.button
          .class("link-button")
          .attr("type", "button")
          .attr("aria-expanded", editing ? "true" : "false")
          .on("click", AppMessage.ToggledMcpJson({ bot: bot.name }))
          .children("Edit .mcp.json"),
      ),
    ),
    h.p.class("section-intro").children(`${bot.name} adds and changes these itself; lasso runs their sign-in.`),
    h.ul.class("plain-list").children(
      servers.map((server) =>
        h.li.key(server.name).class("plain-row mcp-row").children(
          h.span.class("mono mcp-name").children(server.name),
          h.span.class("tag").children(server.kind),
          h.span.class("mono small muted mcp-target").attr("title", server.target).children(server.target),
          h.span.class("plain-end").children(
            server.auth === "needs-sign-in"
              ? h.button
                  .class("button button-small button-primary")
                  .attr("type", "button")
                  .on("click", AppMessage.ClickedSignIn({ bot: bot.name, server: server.name }))
                  .children("Sign in")
              : h.span.class("small", server.auth === "signed-in" ? "muted" : "muted").children(authWords[server.auth]),
            h.span.class("small muted").children(server.addedBy === "bot" ? "added by the bot" : "added by you"),
          ),
        ),
      ),
    ),
    editing &&
      h.div.class("mcp-json").children(
        h.textarea.class("field mono mcp-json-field").attr("rows", String(Math.min(18, json.split("\n").length + 1))).attr("aria-label", `${bot.name}'s .mcp.json`).value(json),
        h.div.class("form-actions").children(
          h.button.class("button button-small button-primary").attr("type", "button").on("click", AppMessage.SavedMcpJson({ bot: bot.name })).children("Save"),
          h.button.class("button button-small button-quiet").attr("type", "button").on("click", AppMessage.ToggledMcpJson({ bot: bot.name })).children("Cancel"),
        ),
      ),
  )
}

/** The bot's skills: folders in the bot, read-only here. */
const Skills = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const skills = model.world.skills[bot.name] ?? []
  return h.section.class("setup-section").attr("aria-label", "Skills").children(
    h.div.class("section-head").children(h.h2.class("section-label").children("Skills")),
    skills.length === 0
      ? h.p.class("empty").children("No skills in its folder.")
      : h.ul.class("plain-list").children(
          skills.map((skill) =>
            h.li.key(skill.name).class("plain-row skill-row").children(
              h.span.class("mono skill-name").children(skill.name),
              h.span.class("skill-desc").children(skill.description),
            ),
          ),
        ),
  )
}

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
      .class("env-form")
      .attr("aria-label", f.original === "" ? "Add a variable" : `Edit ${f.original}`)
      .on("submit", AppMessage.SavedEnvForm(), { preventDefault: true })
      .on("keydown", ({ key }) => (key === "Escape" ? AppMessage.CancelledEnvForm() : undefined))
      .children(
        h.div.class("env-form-row").children(
          h.div.class("env-form-field").children(
            h.label.class("field-label").attr("for", `env-name-${bot.name}`).children("Name"),
            h.input
              .id(`env-name-${bot.name}`)
              .class("field mono")
              .attr("autocomplete", "off")
              .attr("spellcheck", "false")
              .attr("placeholder", "GITHUB_TOKEN")
              .attr("aria-invalid", f.problem !== null ? "true" : undefined)
              .value(f.name)
              .on("input", ({ value }) => AppMessage.UpdatedEnvForm({ field: "name", value })),
          ),
          h.div.class("env-form-field env-form-value").children(
            h.label.class("field-label").attr("for", `env-value-${bot.name}`).children("Value"),
            h.div.class("env-secret-box").children(
              h.input
                .id(`env-value-${bot.name}`)
                .class("field mono")
                .attr("type", f.show ? "text" : "password")
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .value(f.value)
                .on("input", ({ value }) => AppMessage.UpdatedEnvForm({ field: "value", value })),
              h.button
                .class("button button-small button-quiet")
                .attr("type", "button")
                .attr("aria-pressed", f.show ? "true" : "false")
                .on("click", AppMessage.ToggledEnvShow())
                .children(f.show ? "Hide" : "Show"),
            ),
          ),
        ),
        h.div.class("env-form-row env-form-foot").children(
          h.label.class("check").children(
            h.input
              .attr("type", "checkbox")
              .class("check-box")
              .checked(f.secret)
              .on("change", AppMessage.ToggledEnvSecret()),
            h.span.children("Secret"),
          ),
          f.problem !== null ? h.p.class("env-problem").attr("role", "alert").children(f.problem) : h.span.class("bar-spacer"),
          h.button
            .class("button button-small button-quiet")
            .attr("type", "button")
            .on("click", AppMessage.CancelledEnvForm())
            .children("Cancel"),
          h.button
            .class("button button-small button-primary")
            .attr("type", "submit")
            .disabled(f.name.trim() === "")
            .children(f.original === "" ? "Add" : "Save"),
        ),
      )
  return h.section.class("setup-section").attr("aria-label", "Environment").children(
    h.div.class("section-head").children(
      h.h2.class("section-label").children("Environment"),
      form === null || form.original !== ""
        ? h.button
            .class("button button-small")
            .attr("type", "button")
            .on("click", AppMessage.OpenedEnvForm({ bot: bot.name, key: "" }))
            .children("Add variable")
        : false,
    ),
    h.p.class("section-intro").children(
      "Stored with fnox in the bot's folder",
      h.span.class("sep").attr("aria-hidden", "true").children("·"),
      `provider: ${store.provider}`,
    ),
    form !== null && form.original === "" ? Form(form) : false,
    entries.length === 0
      ? h.p.class("empty").children("No variables yet.")
      : h.ul.class("env-list").children(
          entries.map(([key, value]) => {
            if (form !== null && form.original === key) return h.li.key(key).children(Form(form))
            const until = model.revealed[`${bot.name}.${key}`] ?? 0
            const shown = until > model.now
            const secret = store.secret[key] === true
            return h.li.key(key).class("env-row").children(
              h.span.class("env-name mono").children(key),
              h.span.class("env-value mono", shown && "env-shown").children(shown ? value : "••••••"),
              h.span.class("tag", secret && "tag-secret").children(secret ? "secret" : "plain"),
              h.span.class("env-actions").children(
                h.button
                  .class("link-button")
                  .attr("type", "button")
                  .attr("aria-label", `${shown ? "Hide" : "Reveal"} ${key}`)
                  .attr("title", shown ? undefined : "Shows the value for ten seconds")
                  .on("click", AppMessage.ToggledReveal({ key: `${bot.name}.${key}` }))
                  .children(shown ? `Hide (${Math.ceil((until - model.now) / 1000)}s)` : "Reveal"),
                h.button
                  .class("link-button")
                  .attr("type", "button")
                  .attr("aria-label", `Edit ${key}`)
                  .on("click", AppMessage.OpenedEnvForm({ bot: bot.name, key }))
                  .children("Edit"),
                h.button
                  .class("link-button")
                  .attr("type", "button")
                  .attr("aria-label", `Remove ${key}`)
                  .on("click", AppMessage.RemovedEnv({ bot: bot.name, key }))
                  .children("Remove"),
              ),
            )
          }),
        ),
    h.p.class("env-note").children(
      "Changes apply when the bot restarts. ",
      bot.terminal !== null && !bot.held
        ? h.button
            .class("link-button")
            .attr("type", "button")
            .on("click", AppMessage.ClickedRestartBot({ name: bot.name }))
            .children("Restart now")
        : false,
    ),
  )
}

/** Where the bot runs: on titan as you, or in its own isb sandbox; a host bot can move into one. */
const RunsOn = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const sandbox = bot.machine ?? `lasso-bot-${bot.name}`
  if (bot.sandbox) {
    return h.div.class("runs-on").children(
      h.span.children("its own sandbox ", h.span.class("mono").children(sandbox)),
      h.span.class("runs-on-why").children(
        "An isb sandbox that holds only its folder. Its network and its secrets go through isb, never your home or your keys.",
      ),
    )
  }
  return h.div.class("runs-on").children(
    h.span.children(h.span.class("mono").children("titan"), " (host)"),
    h.span.class("runs-on-why").children("Runs as you on titan: it can read your files and reach your network."),
    model.moving === bot.name
      ? h.div.class("runs-on-confirm").attr("role", "group").attr("aria-label", "Move into a sandbox").children(
          h.span.children(
            `Restart ${bot.name} in a new isb sandbox, `,
            h.span.class("mono").children(sandbox),
            ", with its folder?",
          ),
          h.button
            .class("button button-small button-primary")
            .attr("type", "button")
            .on("click", AppMessage.ConfirmedMove({ bot: bot.name }))
            .children("Move and restart"),
          h.button
            .class("button button-small button-quiet")
            .attr("type", "button")
            .on("click", AppMessage.CancelledMove())
            .children("Cancel"),
        )
      : h.button
          .class("link-button runs-on-move")
          .attr("type", "button")
          .on("click", AppMessage.AskedMove({ bot: bot.name }))
          .children("Move into a sandbox"),
  )
}

const Setup = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const profiles = Object.keys(model.world.models.profiles)
  const row = (term: string, value: View.Input<AppMessage>) =>
    h.div.class("dl-row").children(h.dt.children(term), h.dd.children(value))
  return h.div.class("setup page").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(h.h2.class("section-label").children("Where it runs")),
      h.dl.class("dl").children(
        row("Folder", h.span.class("mono").children(bot.folder)),
        row("Runs on", RunsOn(h, model, bot)),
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
      ),
      h.div.class("switches").children(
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
  )
}

/** A bot's page: who it is and where, its state with Start/Stop/Restart, and four tabs. */
/**
 * A bot's page is its chat. The header is one row: name, what it is and
 * where it runs, a small toggle to its jobs, terminal and setup, and the
 * menu (Restart, Stop). A stopped bot offers Start as its one primary.
 */
export const BotView = (h: Html.H<AppMessage>, model: AppModel, bot: Bot, tab: BotTab, thread: string | null) => {
  const state = botState(model.world, bot)
  const terminal = model.world.terminals.find((one) => one.address === bot.terminal)
  const threads = threadsOf(model, bot.name).length
  const unread = unreadOf(model.world, bot.name)
  const stopped = bot.terminal === null || bot.held
  const starting = bot.status?.state === "starting"
  const work = (body: View.Input<AppMessage>) => h.div.class("work work-scroll").children(body)
  return h.div.class("view view-work view-bot").children(
    Bar(h, {
      title: bot.name,
      meta: [model.world.roles[bot.name] ?? "Bot", whereOf(bot), ...(state === "stopped" ? ["stopped"] : starting ? ["starting"] : [])],
      back: model.narrow ? { href: href(botsRoute), label: "Bots" } : null,
      controls: [
        Seg(h, `${bot.name}`, [
          { href: href(botRoute(bot.name)), label: "Chat", on: tab === "threads" },
          { href: href(botRoute(bot.name, "jobs")), label: "Jobs", on: tab === "jobs" },
          { href: href(botRoute(bot.name, "terminal")), label: "Terminal", on: tab === "terminal" },
          { href: href(botRoute(bot.name, "setup")), label: "Setup", on: tab === "setup" },
        ]),
        tab === "threads" &&
          h.button
            .class("toggle threads-toggle", model.threadsOpen && "toggle-on")
            .attr("type", "button")
            .attr("aria-expanded", model.threadsOpen ? "true" : "false")
            .attr("aria-pressed", model.threadsOpen ? "true" : "false")
            .attr("aria-label", `Threads, ${threads}${unread > 0 ? `, ${unread} unread` : ""}`)
            .on("click", AppMessage.ToggledThreads())
            .children(
              Icon(h, "threads"),
              h.span.class("toggle-label").children("Threads"),
              h.span.class("toggle-count", unread > 0 && "toggle-count-unread").children(String(unread > 0 ? unread : threads)),
            ),
        stopped &&
          h.button
            .class("button button-primary button-small")
            .attr("type", "button")
            .disabled(starting)
            .on("click", AppMessage.ClickedStartBot({ name: bot.name }))
            .children(starting ? "Starting" : "Start"),
        // Two ⋯: the header's own width (a container query) shows the one that
        // carries Chat, Jobs, Terminal and Setup only when the toggle does not fit.
        MoreButton(h, `More for ${bot.name}`, (x, y) => AppMessage.OpenedMenu({ target: `bot:${bot.name}`, x, y }), "more-wide"),
        MoreButton(h, `More for ${bot.name}`, (x, y) => AppMessage.OpenedMenu({ target: `botf:${bot.name}`, x, y }), "more-fold"),
      ],
    }),
    tab === "threads"
      ? Chat(h, model, bot, thread)
      : tab === "terminal"
        ? h.div.class("work").children(
            terminal && !stopped
              ? Screen(h, model, terminal, model.world.details[terminal.address])
              : h.p.class("empty work-empty").children(`${bot.name} is stopped. Start it to see its terminal.`),
          )
        : work(tab === "jobs" ? Jobs(h, model, bot) : Setup(h, model, bot)),
  )
}
