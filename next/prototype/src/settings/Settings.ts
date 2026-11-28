import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { agents, isBot, machineOf } from "../domain/fleet.ts"
import { type KindDef, notifyKinds } from "../domain/notify.ts"
import { AppMessage, type Chain } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { botRoute, href, type SettingsSection, settingsRoute } from "../routes.ts"
import { Bar, Mark, type MarkKind, Switch } from "../ui.ts"
import { Tag } from "../ui/Badge.ts"
import { Button } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Intro, Panel, PanelStack } from "../ui/Panel.ts"
import { List } from "../ui/Row.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { Appearance } from "./Appearance.ts"

const sections: ReadonlyArray<{
  readonly id: SettingsSection
  readonly label: string
  readonly blurb: string
}> = [
  { id: "appearance", label: "Appearance", blurb: "Themes, texture, backdrop" },
  { id: "models", label: "Models", blurb: "Profiles and providers" },
  { id: "machines", label: "Machines", blurb: "titan and its sandboxes" },
  { id: "projects", label: "Projects", blurb: "Folders agents start in" },
  { id: "access", label: "Access", blurb: "Lasso's front door" },
  { id: "notifications", label: "Notifications", blurb: "Web Push to your devices" },
]

const chains: ReadonlyArray<{ readonly id: Chain; readonly label: string; readonly hint: string }> =
  [
    { id: "session", label: "Session", hint: "The agent's own turns" },
    { id: "subagent", label: "Subagents", hint: "Task and Explore agents" },
    { id: "fast", label: "Fast", hint: "Titles, summaries, small errands" },
  ]

const tokens = (n: number | undefined) =>
  n === undefined ? "" : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1024)}K`

const muted = (h: Html.H<AppMessage>, text: string, extra?: string) =>
  h.span.class("text-12 text-muted", extra ?? false).children(text)
const mono = (h: Html.H<AppMessage>, text: string) =>
  h.span.class("font-mono text-12 text-strong").children(text)

/** A status: its mark, then its words, on one line. */
const State = (
  h: Html.H<AppMessage>,
  kind: MarkKind | null,
  ...text: View.Children<AppMessage, never>
) =>
  h.span
    .class("state inline-flex items-center gap-2 whitespace-nowrap")
    .children(kind === null ? false : Mark(h, kind), ...text)

/** An add-a-thing form: one form row, the field and its button beside each other. */
const AddForm = (
  h: Html.H<AppMessage>,
  options: {
    readonly label: string
    readonly id: string
    readonly submit: AppMessage
    readonly field: View.Input<AppMessage, never>
    readonly button: string
    readonly ok: boolean
    readonly hint?: string
  },
) =>
  h.form
    .class("inline-form border-t border-line pt-3")
    .on("submit", options.submit, { preventDefault: true })
    .children(
      Form(
        h,
        FormRow(
          h,
          { label: options.label, for: options.id },
          h.div
            .class("inline-form-row flex w-full max-w-field min-w-0 items-center gap-2")
            .children(
              options.field,
              Button(h, { label: options.button, type: "submit" }).disabled(!options.ok),
            ),
          options.hint ? Hint(h, options.hint) : false,
        ),
      ),
    )

/** The sample a Test names: a new agent's first prompt. */
const namingSample =
  "The file viewer still follows a process-wide host. Make it per tab, like the terminal, and drop the global if nothing needs it."

/**
 * Naming: the model lasso asks for its own small errands (a new agent's
 * title from its prompt, a terminal's from its command and folder), then the
 * CLI chain, as today's lasso does with its llm setting and auto-title toggles.
 */
const Naming = (h: Html.H<AppMessage>, model: AppModel, known: ReadonlyArray<string>) => {
  const naming = model.world.naming
  const test = naming.test
  return Panel(
    h,
    {
      title: "Naming",
      description: "Lasso's own errands: the titles of new agents and terminals.",
    },
    Form(
      h,
      FormRow(
        h,
        { label: "Ask first", for: "naming-model" },
        h.select
          .id("naming-model")
          .class(fieldClass("naming-field max-w-field"))
          .on("change", ({ value }) => AppMessage.PickedNamingModel({ model: value }))
          .children(
            h.option
              .attr("value", "")
              .selected(naming.model === "")
              .children("No model: the CLIs only"),
            known.map((id) =>
              h.option
                .key(id)
                .attr("value", id)
                .selected(naming.model === id)
                .children(id),
            ),
          ),
      ),
      FormRow(
        h,
        { label: "Then", for: "naming-fallback" },
        h.select
          .id("naming-fallback")
          .class(fieldClass("naming-field max-w-field"))
          .on("change", ({ value }) =>
            AppMessage.PickedNamingFallback({ fallback: value === "none" ? "none" : "clis" }),
          )
          .children(
            h.option
              .attr("value", "clis")
              .selected(naming.fallback === "clis")
              .children("claude -p, then codex, opencode, omp, pi"),
            h.option
              .attr("value", "none")
              .selected(naming.fallback === "none")
              .children("Nothing: leave the default name"),
          ),
      ),
      FormRow(
        h,
        { label: "Name" },
        h.div
          .class("naming-what flex flex-col gap-2 py-1")
          .children(
            Switch(h, {
              on: naming.agents,
              label: "New agents, from their prompt",
              message: AppMessage.ToggledNaming({ what: "agents" }),
            }),
            Switch(h, {
              on: naming.terminals,
              label: "Terminals, from their command and folder",
              message: AppMessage.ToggledNaming({ what: "terminals" }),
            }),
          ),
      ),
      FormRow(
        h,
        { label: "Test", hook: "naming-test" },
        Button(h, { label: test?.running ? "Naming…" : "Name a sample" })
          .disabled(test?.running === true)
          .on("click", AppMessage.ClickedTestNaming()),
        h.span
          .class("naming-result flex min-w-0 flex-wrap items-baseline gap-x-2")
          .attr("role", "status")
          .children(
            test === null
              ? h.span
                  .class("text-12 text-muted")
                  .attr("title", namingSample)
                  .children("Names a sample prompt and shows how long it took.")
              : test.running
                ? muted(h, `Asking ${test.by}…`)
                : test.by === ""
                  ? muted(h, "Nothing to ask: agents keep their default names.")
                  : [
                      h.span.class("naming-title text-13 text-strong").children(`"${test.title}"`),
                      muted(
                        h,
                        ` ${test.by} · ${test.ms < 1000 ? `${test.ms} ms` : `${(test.ms / 1000).toFixed(1)} s`}`,
                        "font-mono",
                      ),
                    ],
          ),
      ),
    ),
  )
}

const Models = (h: Html.H<AppMessage>, model: AppModel) => {
  const settings = model.world.models
  const known = model.world.providers.flatMap((provider) =>
    provider.models.map((one) => `${provider.name}/${one.id}`),
  )
  return PanelStack(
    h,
    Panel(
      h,
      {
        title: "Profiles",
        description: "Each chain is asked in order: the next model serves when one cannot.",
      },
      h.div.class("profiles flex flex-col gap-3").children(
        Object.entries(settings.profiles).map(([name, profile]) => {
          const active = settings.active === name
          const users = model.world.bots.filter((bot) => (bot.profile ?? settings.active) === name)
          return h.article
            .key(name)
            .class(
              "profile flex flex-col gap-3 border p-3",
              active ? "profile-on border-outline" : "border-faint",
            )
            .children(
              h.header
                .class("profile-head flex min-h-row flex-wrap items-center gap-x-3 gap-y-1")
                .children(
                  h.h3
                    .class("profile-name font-mono text-13 font-medium text-strong")
                    .children(name),
                  active
                    ? Tag(h, "Default", { hook: "tag tag-on", tone: "accent" })
                    : Button(h, { kind: "link", label: "Make default" }).on(
                        "click",
                        AppMessage.MadeDefault({ profile: name }),
                      ),
                  muted(
                    h,
                    users.length === 0
                      ? "No bots"
                      : `Used by ${users.map((bot) => bot.name).join(", ")}`,
                    "profile-users ml-auto",
                  ),
                ),
              h.div.class("chains grid grid-cols-3 gap-4 @max-narrow/panel:grid-cols-1").children(
                chains.map((chain) => {
                  const list = profile[chain.id]
                  return h.div
                    .key(chain.id)
                    .class("chain flex min-w-0 flex-col gap-2")
                    .children(
                      h.div
                        .class(
                          "chain-head flex flex-wrap items-baseline gap-x-2 border-b border-line pb-1",
                        )
                        .children(
                          h.span
                            .class("chain-label text-12 font-medium text-strong")
                            .children(chain.label),
                          muted(h, chain.hint, "chain-hint"),
                        ),
                      h.ol.class("chain-list flex flex-col divide-y divide-line").children(
                        list.map((id, index) =>
                          h.li
                            .key(`${id}-${index}`)
                            .class(
                              "chain-item group/chain relative flex min-h-row flex-wrap items-center gap-x-2",
                            )
                            .children(
                              h.span
                                .class("chain-n w-4 flex-none font-mono text-11 text-muted")
                                .children(String(index + 1)),
                              h.span
                                .class(
                                  "chain-model mono min-w-0 flex-1 truncate-1 font-mono text-12 text-strong",
                                )
                                .attr("title", id)
                                .children(id),
                              h.span
                                .class(
                                  "chain-tools absolute right-0 top-px flex items-center gap-1 bg-plate opacity-0",
                                  "group-hover/chain:opacity-100 group-focus-within/chain:opacity-100",
                                  "pointer-coarse:static pointer-coarse:opacity-100 max-md:static max-md:opacity-100",
                                )
                                .children(
                                  Button(h, {
                                    kind: "quiet",
                                    label: "Up",
                                    hook: "icon-button",
                                    ariaLabel: `Move ${id} up`,
                                  })
                                    .disabled(index === 0)
                                    .on(
                                      "click",
                                      AppMessage.MovedModel({
                                        profile: name,
                                        chain: chain.id,
                                        index,
                                        by: -1,
                                      }),
                                    ),
                                  Button(h, {
                                    kind: "quiet",
                                    label: "Down",
                                    hook: "icon-button",
                                    ariaLabel: `Move ${id} down`,
                                  })
                                    .disabled(index === list.length - 1)
                                    .on(
                                      "click",
                                      AppMessage.MovedModel({
                                        profile: name,
                                        chain: chain.id,
                                        index,
                                        by: 1,
                                      }),
                                    ),
                                  Button(h, {
                                    kind: "quiet",
                                    label: "Remove",
                                    hook: "icon-button",
                                    ariaLabel: `Remove ${id}`,
                                  })
                                    .disabled(list.length === 1)
                                    .on(
                                      "click",
                                      AppMessage.RemovedModel({
                                        profile: name,
                                        chain: chain.id,
                                        index,
                                      }),
                                    ),
                                ),
                            ),
                        ),
                      ),
                      h.select
                        .class(fieldClass("field-add text-12"))
                        .attr("aria-label", `Add a model to ${name} ${chain.label}`)
                        .on("change", ({ value }) =>
                          value === ""
                            ? undefined
                            : AppMessage.AddedModel({
                                profile: name,
                                chain: chain.id,
                                model: value,
                              }),
                        )
                        .children(
                          h.option.attr("value", "").selected(true).children("Add a fallback…"),
                          known
                            .filter((id) => !list.includes(id))
                            .map((id) => h.option.attr("value", id).selected(false).children(id)),
                        ),
                    )
                }),
              ),
            )
        }),
      ),
    ),
    Naming(h, model, known),
    Panel(
      h,
      {
        title: "Providers",
        description: h.span.class("font-mono").children(`Gateway ${settings.gateway.url}`),
        label: "Providers",
      },
      h.div.class("providers flex flex-col divide-y divide-line").children(
        model.world.providers.map((provider) =>
          h.article
            .key(provider.name)
            .class("provider flex flex-col gap-3 py-4 first:pt-0 last:pb-0")
            .children(
              h.header
                .class("provider-head flex flex-wrap items-center gap-2")
                .children(
                  h.h3
                    .class("provider-name font-mono text-13 font-medium text-strong")
                    .children(provider.name),
                  Tag(h, provider.api === "anthropic" ? "Anthropic API" : "OpenAI chat"),
                ),
              Form(
                h,
                FormRow(
                  h,
                  { label: "Base URL" },
                  h.span
                    .class("min-w-0 truncate-1 font-mono text-12")
                    .attr("title", provider.baseUrl)
                    .children(provider.baseUrl),
                ),
                FormRow(
                  h,
                  { label: "Key" },
                  h.span.class("min-w-0 truncate-1 font-mono text-12").children(provider.key),
                ),
              ),
              Table(h, {
                label: `${provider.name} models`,
                columns: [
                  { label: "Model" },
                  { label: "Context", num: true },
                  { label: "Output", num: true },
                  { label: "Reasoning" },
                ],
                rows: provider.models.map((one) => ({
                  key: one.id,
                  cells: [
                    h.span.class("font-mono text-12").children(one.id),
                    tokens(one.contextWindow),
                    tokens(one.maxOutputTokens),
                    one.reasoning
                      ? one.reasoningEfforts && one.reasoningEfforts.length > 0
                        ? one.reasoningEfforts.join(", ")
                        : "Yes"
                      : h.span.class("text-muted").children("No"),
                  ],
                })),
              }),
            ),
        ),
      ),
    ),
  )
}

const Machines = (h: Html.H<AppMessage>, model: AppModel) => {
  const world = model.world
  const on = (machine: string | null) => {
    const running = agents(world).filter((t) => machineOf(t.address) === machine)
    const bots = world.bots.filter(
      (bot) => !bot.held && bot.terminal !== null && machineOf(bot.terminal) === machine,
    )
    return [...running.map((t) => t.name ?? t.address), ...bots.map((bot) => `bot ${bot.name}`)]
  }
  const rows = [
    {
      name: "titan",
      state: "connected",
      kind: "This machine",
      target: "Ubuntu 26.04 · 40 vCPU · 251 GB",
      runs: on(null),
      removable: false,
    },
    ...world.machines.map((machine) => ({
      name: machine.name,
      state: machine.state,
      kind: machine.via ? "isb sandbox" : "ssh",
      target: machine.target,
      runs: on(machine.name),
      removable: true,
    })),
  ]
  const draft = draftOf(model, "sandbox")
  return PanelStack(
    h,
    Panel(
      h,
      { title: "Machines" },
      Table(h, {
        hook: "machines",
        rowHeader: true,
        columns: [
          { label: "Name" },
          { label: "State" },
          { label: "Kind" },
          { label: "Runs", wrap: true },
          { label: "Actions", hidden: true },
        ],
        rows: rows.map((row) => ({
          key: row.name,
          cells: [
            h.div
              .class("flex flex-col")
              .children(
                h.span.class("font-mono text-13 text-strong").children(row.name),
                h.span
                  .class("trunc block max-w-trunc truncate-1 font-mono text-12 text-muted")
                  .attr("title", row.target)
                  .children(row.target),
              ),
            h.span
              .attr("data-state", row.state)
              .children(
                State(
                  h,
                  row.state === "connected"
                    ? "running"
                    : row.state === "connecting"
                      ? "working"
                      : "error",
                  row.state === "connected"
                    ? "Connected"
                    : row.state === "connecting"
                      ? "Connecting…"
                      : row.state,
                ),
              ),
            row.kind,
            h.span
              .class("runs")
              .children(
                row.runs.length === 0
                  ? h.span.class("text-muted").children("Nothing")
                  : row.runs.join(", "),
              ),
            row.removable && row.runs.length === 0
              ? Button(h, { kind: "link", label: "Remove" }).on(
                  "click",
                  AppMessage.ClickedRemoveMachine({ name: row.name }),
                )
              : false,
          ],
        })),
      }),
      AddForm(h, {
        label: "Add a sandbox",
        id: "sandbox-name",
        submit: AppMessage.ClickedAddSandbox(),
        field: h.input
          .id("sandbox-name")
          .class(fieldClass("mono flex-1 font-mono"))
          .attr("placeholder", "lasso-scratch")
          .attr("spellcheck", "false")
          .value(draft)
          .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: "sandbox", value })),
        button: "Add sandbox",
        ok: /^[a-z][a-z0-9-]{1,30}$/.test(draft.trim()),
        hint: "An isb container with only its own folder mounted. Agents and bots can then be started on it.",
      }),
    ),
  )
}

/**
 * Lasso's front door, and nothing per bot: the Cloudflare connection, the
 * public hostname and the bot path, the admins, how long a client stays
 * signed in, and the Access applications lasso keeps, one per bot.
 */
const Access = (h: Html.H<AppMessage>, model: AppModel) => {
  const access = model.world.access
  const draft = draftOf(model, "admin")
  const pending = model.pending?.kind === "admin" ? model.pending.value : null
  return PanelStack(
    h,
    Panel(
      h,
      { title: "Cloudflare" },
      Form(
        h,
        FormRow(h, { label: "Team domain" }, mono(h, access.team)),
        FormRow(h, { label: "Account" }, access.account),
        FormRow(
          h,
          { label: "API token" },
          h.span
            .class("inline-status flex flex-wrap items-center gap-x-3 gap-y-1")
            .children(
              State(
                h,
                access.connected ? "running" : "error",
                access.connected ? "connected · can manage Access apps" : "not connected",
              ),
              Button(h, { kind: "secondary", label: "Reconnect" }).on(
                "click",
                AppMessage.ReconnectedCloudflare(),
              ),
            ),
        ),
        FormRow(h, { label: "Public hostname" }, mono(h, access.hostname)),
        FormRow(
          h,
          { label: "Bot path" },
          h.span.children(
            mono(h, "/b/<bot>/"),
            h.span.class("text-muted").children(" · each bot behind its own Access app"),
          ),
        ),
      ),
    ),
    Panel(
      h,
      {
        title: "Admins",
        description:
          "Admins reach everything. Everyone else is a bot's client, set in that bot's Setup.",
      },
      List(
        h,
        { hook: "plain-list", divided: true, label: "Admins" },
        ...access.admins.map((email) =>
          h.li
            .key(email)
            .class(
              "plain-row flex min-h-row flex-wrap items-center gap-x-3 gap-y-1 py-1 first:pt-0",
            )
            .children(
              mono(h, email),
              Tag(h, "admin"),
              pending === email
                ? h.span
                    .class("inline-confirm ml-auto flex flex-wrap items-center gap-2 text-13")
                    .children(
                      `Remove ${email} as an admin?`,
                      Button(h, { kind: "primary", label: "Remove" }).on(
                        "click",
                        AppMessage.ConfirmedRemove(),
                      ),
                      Button(h, { kind: "quiet", label: "Cancel" }).on(
                        "click",
                        AppMessage.CancelledRemove(),
                      ),
                    )
                : access.admins.length <= 1
                  ? muted(h, "The last admin cannot be removed", "ml-auto")
                  : h.span
                      .class("ml-auto")
                      .children(
                        Button(h, { kind: "link", label: "Remove" }).on(
                          "click",
                          AppMessage.AskedRemove({ kind: "admin", bot: "", value: email }),
                        ),
                      ),
            ),
        ),
      ),
      AddForm(h, {
        label: "Add an admin",
        id: "admin-email",
        submit: AppMessage.AddedAdmin(),
        field: h.input
          .id("admin-email")
          .class(fieldClass("flex-1"))
          .attr("type", "email")
          .attr("placeholder", "name@knowsuchagency.com")
          .value(draft)
          .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: "admin", value })),
        button: "Add admin",
        ok: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(draft.trim()),
      }),
    ),
    Panel(
      h,
      { title: "Client sessions" },
      Form(
        h,
        FormRow(
          h,
          { label: "Stay signed in for" },
          h.select
            .class(fieldClass("field-inline max-w-field"))
            .attr("aria-label", "Client session length")
            .on("change", ({ value }) => AppMessage.PickedSessionHours({ hours: Number(value) }))
            .children(
              [
                [24, "1 day"],
                [168, "7 days"],
                [720, "30 days"],
              ].map(([hours, label]) =>
                h.option
                  .attr("value", String(hours))
                  .selected(access.sessionHours === hours)
                  .children(String(label)),
              ),
            ),
        ),
      ),
    ),
    Panel(
      h,
      {
        title: "Access applications",
        description: "Lasso creates one per bot and keeps it in step. Read-only.",
      },
      Table(h, {
        rowHeader: true,
        columns: [
          { label: "Bot" },
          { label: "Application" },
          { label: "Path" },
          { label: "Clients", num: true },
          { label: "Status" },
        ],
        rows: model.world.bots.map((bot) => {
          const drifted = model.world.drifted[bot.name] === true
          return {
            key: bot.name,
            cells: [
              h.a
                .class("text-strong hover:text-accent")
                .attr("href", href(botRoute(bot.name, "setup")))
                .children(bot.name),
              Trunc(h, `lasso · ${bot.name}`, "font-mono text-12"),
              Trunc(h, `${access.hostname}/b/${bot.name}/`, "font-mono text-12"),
              String((model.world.people[bot.name] ?? []).length),
              drifted
                ? h.span
                    .class("state inline-flex items-center gap-2 whitespace-nowrap text-bad")
                    .children(
                      "drifted",
                      Button(h, { kind: "link", label: "Fix" }).on(
                        "click",
                        AppMessage.FixedAccessApp({ bot: bot.name }),
                      ),
                    )
                : State(h, "running", "in step"),
            ],
          }
        }),
      }),
    ),
  )
}

/** Web Push: this lasso's key, and the admin's devices. */
const addedOn = (at: number) =>
  new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })

/** What a kind looks like when it arrives: the app, the title, the body. */
const Preview = (h: Html.H<AppMessage>, kind: KindDef) =>
  h.div
    .class(
      "notif-preview flex max-w-field items-start gap-2 border border-faint bg-surface-deep px-3 py-2",
    )
    .attr("aria-label", `Looks like: ${kind.preview.title}. ${kind.preview.body}`)
    .children(
      h.span
        .class(
          "notif-app grid size-6 flex-none place-items-center bg-accent font-display text-12 font-bold text-surface",
        )
        .attr("aria-hidden", "true")
        .children("L"),
      h.span
        .class("notif-text flex min-w-0 flex-col")
        .attr("aria-hidden", "true")
        .children(
          h.span
            .class("notif-title truncate-1 text-12 font-semibold text-strong")
            .children(kind.preview.title),
          h.span.class("notif-body text-12 text-ink").children(kind.preview.body),
        ),
    )

type Device = AppModel["world"]["push"]["devices"][number]

/** "Stephan's iPhone · Safari": the device, then the browser on a line of its own. */
const deviceName = (device: Device) => device.name.split(" · ")[0] ?? device.name
const deviceBrowser = (device: Device) => device.name.split(" · ").slice(1).join(" · ")
const deviceMeta = (device: Device) => `${deviceBrowser(device)} · added ${addedOn(device.added)}`

/** A kind's switch for one device: the switch's track, its own label for a screen reader. */
const KindSwitch = (h: Html.H<AppMessage>, device: Device, kind: KindDef) =>
  h.label.class("switch switch-bare relative inline-flex flex-none cursor-pointer").children(
    h.input
      .attr("type", "checkbox")
      .attr("role", "switch")
      .class("check-box switch-input peer absolute size-control opacity-0")
      .attr("aria-label", `${kind.label} on ${device.name}`)
      .checked(device.kinds[kind.id] === true)
      .on("change", AppMessage.ToggledPushKind({ device: device.id, kind: kind.id })),
    h.span.class("switch-track").attr("aria-hidden", "true"),
  )

const DeviceActions = (h: Html.H<AppMessage>, device: Device, center: boolean) =>
  h.span
    .class("device-actions flex gap-3", center && "justify-center")
    .children(
      Button(h, { kind: "link", label: "Send a test" }).on(
        "click",
        AppMessage.SentTestPush({ id: device.id }),
      ),
      Button(h, { kind: "link", label: "Remove" }).on(
        "click",
        AppMessage.RemovedDevice({ id: device.id }),
      ),
    )

const KindText = (h: Html.H<AppMessage>, kind: KindDef) =>
  h.span
    .class("flex min-w-0 flex-col")
    .children(
      h.span.class("notif-kind-label text-14 font-medium text-strong").children(kind.label),
      muted(h, kind.blurb),
    )

/**
 * Notifications are kinds by devices: each browser registered for Web Push
 * picks which kinds interrupt it. A table while the panel has room (rows are
 * kinds, columns devices); in a narrow panel, one section per device.
 */
const Notifications = (h: Html.H<AppMessage>, model: AppModel) => {
  const push = model.world.push
  const devices = push.devices
  const here = devices.some((one) => one.here)
  const head = "font-mono text-11 font-normal tracking-label text-muted"
  return PanelStack(
    h,
    Panel(
      h,
      {
        title: "Notifications",
        description: "What interrupts each device. Now shows everything either way.",
        actions: here
          ? []
          : [
              Button(h, { kind: "primary", label: "Turn on for this browser" }).on(
                "click",
                AppMessage.TurnedOnPush(),
              ),
            ],
      },
      devices.length === 0
        ? h.p
            .class("empty text-13 text-muted")
            .children(
              "No devices yet. Turn it on here, or open lasso on a phone and allow notifications.",
            )
        : h.div
            .class("notif-grid-wrap table-wrap max-w-full overflow-x-auto @max-dialog/panel:hidden")
            .children(
              h.table.class("table notif-grid w-full table-fixed border-collapse text-13").children(
                h.thead.children(
                  h.tr.class("border-b border-line").children(
                    h.th
                      .attr("scope", "col")
                      .class(head, "pb-2 pr-3 text-left align-bottom")
                      .children("Kind"),
                    devices.map((device) =>
                      h.th
                        .key(device.id)
                        .attr("scope", "col")
                        .class("notif-device w-device px-3 pb-2 align-bottom font-normal last:pr-0")
                        .attr("title", device.name)
                        .children(
                          h.div
                            .class("flex min-w-0 flex-col items-center gap-1")
                            .children(
                              h.span
                                .class(
                                  "notif-device-name w-full truncate-1 text-13 font-medium text-strong",
                                )
                                .children(deviceName(device)),
                              h.span
                                .class("notif-device-meta w-full truncate-1 text-12 text-muted")
                                .children(deviceMeta(device)),
                              DeviceActions(h, device, true),
                            ),
                        ),
                    ),
                  ),
                ),
                h.tbody.class("divide-y divide-line").children(
                  notifyKinds.map((kind) =>
                    h.tr.key(kind.id).children(
                      h.th
                        .attr("scope", "row")
                        .class("notif-kind py-3 pr-3 text-left align-top font-normal")
                        .children(
                          h.div
                            .class("flex flex-col gap-2")
                            .children(KindText(h, kind), Preview(h, kind)),
                        ),
                      devices.map((device) =>
                        h.td
                          .key(device.id)
                          .class("notif-cell px-3 py-3 text-center align-top last:pr-0")
                          .children(KindSwitch(h, device, kind)),
                      ),
                    ),
                  ),
                ),
              ),
            ),
      // In a narrow panel: a section per device.
      h.div.class("notif-phone hidden flex-col gap-6 @max-dialog/panel:flex").children(
        devices.map((device) =>
          h.section
            .key(device.id)
            .class("notif-phone-device flex min-w-0 flex-col gap-2")
            .attr("aria-label", device.name)
            .children(
              h.div
                .class("notif-phone-head flex min-w-0 flex-col gap-1")
                .children(
                  h.h3
                    .class("notif-device-name truncate-1 text-14 font-medium text-strong")
                    .children(deviceName(device)),
                  h.span
                    .class("notif-device-meta truncate-1 text-12 text-muted")
                    .children(deviceMeta(device)),
                  DeviceActions(h, device, false),
                ),
              h.ul
                .class("plain-list flex flex-col divide-y divide-line border-t border-line")
                .children(
                  notifyKinds.map((kind) =>
                    h.li
                      .key(kind.id)
                      .class("notif-phone-kind flex flex-col gap-2 py-3")
                      .children(
                        h.div
                          .class("notif-phone-label flex items-center gap-3")
                          .children(
                            h.span.class("min-w-0 flex-1").children(KindText(h, kind)),
                            KindSwitch(h, device, kind),
                          ),
                        Preview(h, kind),
                      ),
                  ),
                ),
            ),
        ),
      ),
      h.div
        .class("border-t border-line pt-3")
        .children(
          Form(
            h,
            FormRow(
              h,
              { label: "Push key" },
              State(
                h,
                push.key ? "running" : "error",
                push.key ? "this lasso's key is set; it never changes" : "missing",
              ),
            ),
          ),
        ),
      Intro(h, "A client's device gets push only for their bot, and is not listed here."),
    ),
  )
}

const Projects = (h: Html.H<AppMessage>, model: AppModel) => {
  const name = draftOf(model, "project")
  return PanelStack(
    h,
    Panel(
      h,
      { title: "Projects", description: "The folders Now's launcher offers." },
      Table(h, {
        rowHeader: true,
        columns: [
          { label: "Name" },
          { label: "Folder" },
          { label: "Agents", num: true },
          { label: "Actions", hidden: true },
        ],
        rows: model.world.projects.map((project) => {
          const count = model.world.terminals.filter(
            (t) => t.live && !isBot(t) && (t.labels["lasso.project"] ?? "~") === project.name,
          ).length
          return {
            key: project.path,
            cells: [
              project.name,
              Trunc(h, project.path, "font-mono text-12"),
              String(count),
              Button(h, { kind: "link", label: "Remove" }).on(
                "click",
                AppMessage.ClickedRemoveProject({ path: project.path }),
              ),
            ],
          }
        }),
      }),
      AddForm(h, {
        label: "Add a folder",
        id: "project-path",
        submit: AppMessage.ClickedAddProject(),
        field: h.input
          .id("project-path")
          .class(fieldClass("mono flex-1 font-mono"))
          .attr("placeholder", "/home/stephan/projects/monicron")
          .attr("spellcheck", "false")
          .value(name)
          .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: "project", value })),
        button: "Add project",
        ok: name.trim().startsWith("/"),
      }),
    ),
  )
}

/** The sub-nav: a plate of its own beside the panels; on a phone, a strip that scrolls sideways. */
const SubNav = (h: Html.H<AppMessage>, section: SettingsSection) =>
  h.nav
    .class(
      "subnav flex min-w-0 flex-col gap-px border border-line bg-plate p-1",
      "md:sticky max-md:flex-row max-md:overflow-x-auto",
    )
    .attr("aria-label", "Settings sections")
    // Sticky under the view's header, 16px below it.
    .style({ top: "calc(var(--bar) + 16px)" })
    .children(
      sections.map((one) => {
        const on = one.id === section
        return h.a
          .key(one.id)
          .class(
            cx(
              "subnav-item flex flex-none flex-col gap-px px-3 py-2 no-underline",
              on ? "subnav-item-on bg-here" : "hover:bg-hover",
            ),
          )
          .attr("href", href(settingsRoute(one.id)))
          .attr("aria-current", on ? "page" : undefined)
          .children(
            h.span
              .class("subnav-label text-13 text-strong whitespace-nowrap", on && "font-medium")
              .children(one.label),
            h.span.class("subnav-blurb text-12 text-muted max-md:hidden").children(one.blurb),
          )
      }),
    )

/** Settings: a sub-nav of the admin sections, each section a stack of panels. */
export const SettingsView = (h: Html.H<AppMessage>, model: AppModel, section: SettingsSection) =>
  h.div
    .class("view view-page settings ground min-h-full")
    .children(
      Bar(h, { title: "Settings", meta: ["titan", "lasso 7.42.0-next"] }),
      h.div
        .class(
          "settings-grid grid max-w-page items-start gap-6 px-page pt-4 pb-8 md:grid-form max-md:gap-4 max-md:pt-3",
        )
        .children(
          SubNav(h, section),
          section === "appearance"
            ? Appearance(h, model)
            : section === "models"
              ? Models(h, model)
              : section === "machines"
                ? Machines(h, model)
                : section === "access"
                  ? Access(h, model)
                  : section === "notifications"
                    ? Notifications(h, model)
                    : Projects(h, model),
        ),
    )
