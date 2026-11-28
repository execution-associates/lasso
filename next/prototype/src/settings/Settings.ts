import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { agents, isBot, machineOf } from "../domain/fleet.ts"
import { agoLong } from "../domain/time.ts"
import { type KindDef, notifyKinds } from "../domain/notify.ts"
import { AppMessage, type Chain } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { botRoute, href, type SettingsSection, settingsRoute } from "../routes.ts"
import { Bar, Mark, Switch } from "../ui.ts"
import { Appearance } from "./Appearance.ts"

const sections: ReadonlyArray<{ readonly id: SettingsSection; readonly label: string; readonly blurb: string }> = [
  { id: "appearance", label: "Appearance", blurb: "Themes, texture, backdrop" },
  { id: "models", label: "Models", blurb: "Profiles and providers" },
  { id: "machines", label: "Machines", blurb: "titan and its sandboxes" },
  { id: "projects", label: "Projects", blurb: "Folders agents start in" },
  { id: "access", label: "Access", blurb: "Lasso's front door" },
  { id: "notifications", label: "Notifications", blurb: "Web Push to your devices" },
]

const chains: ReadonlyArray<{ readonly id: Chain; readonly label: string; readonly hint: string }> = [
  { id: "session", label: "Session", hint: "The agent's own turns" },
  { id: "subagent", label: "Subagents", hint: "Task and Explore agents" },
  { id: "fast", label: "Fast", hint: "Titles, summaries, small errands" },
]

const tokens = (n: number | undefined) =>
  n === undefined ? "" : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1024)}K`

/** The sample a Test names: a new agent's first prompt. */
const namingSample = "The file viewer still follows a process-wide host. Make it per tab, like the terminal, and drop the global if nothing needs it."

/**
 * Naming: the model lasso asks for its own small errands (a new agent's
 * title from its prompt, a terminal's from its command and folder), then the
 * CLI chain, as today's lasso does with its llm setting and auto-title toggles.
 */
const Naming = (h: Html.H<AppMessage>, model: AppModel, known: ReadonlyArray<string>) => {
  const naming = model.world.naming
  const test = naming.test
  return h.section.class("setup-section").attr("aria-label", "Naming").children(
    h.div.class("section-head").children(
      h.h2.class("section-label").children("Naming"),
      h.span.class("muted small").children("Lasso's own errands: the titles of new agents and terminals."),
    ),
    h.dl.class("dl").children(
      h.div.class("dl-row").children(
        h.dt.children(h.label.attr("for", "naming-model").children("Ask first")),
        h.dd.children(
          h.select
            .id("naming-model")
            .class("field naming-field")
            .on("change", ({ value }) => AppMessage.PickedNamingModel({ model: value }))
            .children(
              h.option.attr("value", "").selected(naming.model === "").children("No model: the CLIs only"),
              known.map((id) => h.option.key(id).attr("value", id).selected(naming.model === id).children(id)),
            ),
        ),
      ),
      h.div.class("dl-row").children(
        h.dt.children(h.label.attr("for", "naming-fallback").children("Then")),
        h.dd.children(
          h.select
            .id("naming-fallback")
            .class("field naming-field")
            .on("change", ({ value }) => AppMessage.PickedNamingFallback({ fallback: value === "none" ? "none" : "clis" }))
            .children(
              h.option.attr("value", "clis").selected(naming.fallback === "clis").children("claude -p, then codex, opencode, omp, pi"),
              h.option.attr("value", "none").selected(naming.fallback === "none").children("Nothing: leave the default name"),
            ),
        ),
      ),
      h.div.class("dl-row").children(
        h.dt.children("Name"),
        h.dd.class("naming-what").children(
          Switch(h, { on: naming.agents, label: "New agents, from their prompt", message: AppMessage.ToggledNaming({ what: "agents" }) }),
          Switch(h, { on: naming.terminals, label: "Terminals, from their command and folder", message: AppMessage.ToggledNaming({ what: "terminals" }) }),
        ),
      ),
      h.div.class("dl-row").children(
        h.dt.children("Test"),
        h.dd.class("naming-test").children(
          h.button
            .class("button button-small")
            .attr("type", "button")
            .disabled(test?.running === true)
            .on("click", AppMessage.ClickedTestNaming())
            .children(test?.running ? "Naming…" : "Name a sample"),
          h.span.class("naming-result").attr("role", "status").children(
            test === null
              ? h.span.class("muted small").attr("title", namingSample).children("Names a sample prompt and shows how long it took.")
              : test.running
                ? h.span.class("muted small").children(`Asking ${test.by}…`)
                : test.by === ""
                  ? h.span.class("muted small").children("Nothing to ask: agents keep their default names.")
                  : [
                      h.span.class("naming-title").children(`"${test.title}"`),
                      h.span.class("muted small mono").children(` ${test.by} · ${test.ms < 1000 ? `${test.ms} ms` : `${(test.ms / 1000).toFixed(1)} s`}`),
                    ],
          ),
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
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("section-label").children("Profiles"),
        h.span.class("muted small").children("Each chain is asked in order: the next model serves when one cannot."),
      ),
      h.div.class("profiles").children(
        Object.entries(settings.profiles).map(([name, profile]) => {
          const active = settings.active === name
          return h.article.key(name).class("profile", active && "profile-on").children(
            h.header.class("profile-head").children(
              h.h3.class("profile-name").children(name),
              active
                ? h.span.class("tag tag-on").children("Default")
                : h.button
                    .class("link-button")
                    .attr("type", "button")
                    .on("click", AppMessage.MadeDefault({ profile: name }))
                    .children("Make default"),
              
              h.span.class("profile-users muted small").children(
                (() => {
                  const users = model.world.bots.filter((bot) => (bot.profile ?? settings.active) === name)
                  return users.length === 0 ? "No bots" : `Used by ${users.map((bot) => bot.name).join(", ")}`
                })(),
              ),
            ),
            h.div.class("chains").children(
              chains.map((chain) => {
                const list = profile[chain.id]
                return h.div.key(chain.id).class("chain").children(
                  h.div.class("chain-head").children(
                    h.span.class("chain-label").children(chain.label),
                    h.span.class("chain-hint").children(chain.hint),
                  ),
                  h.ol.class("chain-list").children(
                    list.map((id, index) =>
                      h.li.key(`${id}-${index}`).class("chain-item").children(
                        h.span.class("chain-n").children(String(index + 1)),
                        h.span.class("chain-model mono").children(id),
                        h.span.class("chain-tools").children(
                          h.button
                            .class("icon-button")
                            .attr("type", "button")
                            .attr("aria-label", `Move ${id} up`)
                            .disabled(index === 0)
                            .on("click", AppMessage.MovedModel({ profile: name, chain: chain.id, index, by: -1 }))
                            .children("Up"),
                          h.button
                            .class("icon-button")
                            .attr("type", "button")
                            .attr("aria-label", `Move ${id} down`)
                            .disabled(index === list.length - 1)
                            .on("click", AppMessage.MovedModel({ profile: name, chain: chain.id, index, by: 1 }))
                            .children("Down"),
                          h.button
                            .class("icon-button")
                            .attr("type", "button")
                            .attr("aria-label", `Remove ${id}`)
                            .disabled(list.length === 1)
                            .on("click", AppMessage.RemovedModel({ profile: name, chain: chain.id, index }))
                            .children("Remove"),
                        ),
                      ),
                    ),
                  ),
                  h.select
                    .class("field field-add")
                    .attr("aria-label", `Add a model to ${name} ${chain.label}`)
                    .on("change", ({ value }) =>
                      value === "" ? undefined : AppMessage.AddedModel({ profile: name, chain: chain.id, model: value }),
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
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("section-label").children("Providers"),
        h.span.class("muted small mono").children(`Gateway ${settings.gateway.url}`),
      ),
      model.world.providers.map((provider) =>
        h.article.key(provider.name).class("provider").children(
          h.header.class("provider-head").children(
            h.h3.class("provider-name").children(provider.name),
            h.span.class("tag").children(provider.api === "anthropic" ? "Anthropic API" : "OpenAI chat"),
          ),
          h.dl.class("dl dl-tight").children(
            h.div.class("dl-row").children(h.dt.children("Base URL"), h.dd.class("mono").children(provider.baseUrl)),
            h.div.class("dl-row").children(h.dt.children("Key"), h.dd.class("mono").children(provider.key)),
          ),
          h.div.class("table-wrap").children(
            h.table.class("table").children(
              h.thead.children(
                h.tr.children(
                  h.th.attr("scope", "col").children("Model"),
                  h.th.attr("scope", "col").class("num").children("Context"),
                  h.th.attr("scope", "col").class("num").children("Output"),
                  h.th.attr("scope", "col").children("Reasoning"),
                ),
              ),
              h.tbody.children(
                provider.models.map((one) =>
                  h.tr.key(one.id).children(
                    h.td.class("mono").children(one.id),
                    h.td.class("num").children(tokens(one.contextWindow)),
                    h.td.class("num").children(tokens(one.maxOutputTokens)),
                    h.td.children(
                      one.reasoning
                        ? one.reasoningEfforts && one.reasoningEfforts.length > 0
                          ? one.reasoningEfforts.join(", ")
                          : "Yes"
                        : h.span.class("muted").children("No"),
                    ),
                  ),
                ),
              ),
            ),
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
    const bots = world.bots.filter((bot) => !bot.held && bot.terminal !== null && machineOf(bot.terminal) === machine)
    return [
      ...running.map((t) => t.name ?? t.address),
      ...bots.map((bot) => `bot ${bot.name}`),
    ]
  }
  const rows = [
    { name: "titan", state: "connected", kind: "This machine", target: "Ubuntu 26.04 · 40 vCPU · 251 GB", runs: on(null), removable: false },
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
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(h.h2.class("section-label").children("Machines")),
      h.div.class("table-wrap").children(
        h.table.class("table machines").children(
          h.thead.children(
            h.tr.children(
              h.th.attr("scope", "col").children("Name"),
              h.th.attr("scope", "col").children("State"),
              h.th.attr("scope", "col").children("Kind"),
              h.th.attr("scope", "col").children("Runs"),
              h.th.attr("scope", "col").children(h.span.class("visually-hidden").children("Actions")),
            ),
          ),
          h.tbody.children(
            rows.map((row) =>
              h.tr.key(row.name).children(
                h.th.attr("scope", "row").children(h.div.class("mono").children(row.name), h.div.class("muted small mono").children(row.target)),
                h.td.children(
                  h.span.class("state").attr("data-state", row.state).children(
                    Mark(h, row.state === "connected" ? "running" : row.state === "connecting" ? "working" : "error"),
                    row.state === "connected" ? "Connected" : row.state === "connecting" ? "Connecting…" : row.state,
                  ),
                ),
                h.td.children(row.kind),
                h.td.class("runs cell-wrap").children(row.runs.length === 0 ? h.span.class("muted").children("Nothing") : row.runs.join(", ")),
                h.td.class("cell-action").children(
                  row.removable && row.runs.length === 0
                    ? h.button
                        .class("link-button")
                        .attr("type", "button")
                        .on("click", AppMessage.ClickedRemoveMachine({ name: row.name }))
                        .children("Remove")
                    : false,
                ),
              ),
            ),
          ),
        ),
      ),
      h.form
        .class("inline-form")
        .on("submit", AppMessage.ClickedAddSandbox(), { preventDefault: true })
        .children(
          h.label.class("field-label").attr("for", "sandbox-name").children("Add a sandbox"),
          h.div.class("inline-form-row").children(
            h.input
              .id("sandbox-name")
              .class("field mono")
              .attr("placeholder", "lasso-scratch")
              .attr("spellcheck", "false")
              .value(draft)
              .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: "sandbox", value })),
            h.button
              .class("button")
              .attr("type", "submit")
              .disabled(!/^[a-z][a-z0-9-]{1,30}$/.test(draft.trim()))
              .children("Add sandbox"),
          ),
          h.p.class("hint").children("An isb container with only its own folder mounted. Agents and bots can then be started on it."),
        ),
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
  const row = (term: string, value: View.Input<AppMessage>) => h.div.class("dl-row").children(h.dt.children(term), h.dd.children(value))
  const draft = draftOf(model, "admin")
  const pending = model.pending?.kind === "admin" ? model.pending.value : null
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(h.h2.class("section-label").children("Cloudflare")),
      h.dl.class("dl").children(
        row("Team domain", h.span.class("mono").children(access.team)),
        row("Account", access.account),
        row(
          "API token",
          h.span.class("inline-status").children(
            h.span.class("state").children(Mark(h, access.connected ? "running" : "error"), access.connected ? "connected · can manage Access apps" : "not connected"),
            h.button.class("button button-small button-quiet").attr("type", "button").on("click", AppMessage.ReconnectedCloudflare()).children("Reconnect"),
          ),
        ),
        row("Public hostname", h.span.class("mono").children(access.hostname)),
        row("Bot path", h.span.children(h.span.class("mono").children("/b/<bot>/"), h.span.class("muted").children(" · each bot behind its own Access app"))),
      ),
    ),
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("section-label").children("Admins"),
        h.span.class("muted small").children("Admins reach everything. Everyone else is a bot's client, set in that bot's Setup."),
      ),
      h.ul.class("plain-list").children(
        access.admins.map((email) =>
          h.li.key(email).class("plain-row").children(
            h.span.class("mono").children(email),
            h.span.class("tag").children("admin"),
            pending === email
              ? h.span.class("inline-confirm").children(
                  `Remove ${email} as an admin?`,
                  h.button.class("button button-small button-primary").attr("type", "button").on("click", AppMessage.ConfirmedRemove()).children("Remove"),
                  h.button.class("button button-small button-quiet").attr("type", "button").on("click", AppMessage.CancelledRemove()).children("Cancel"),
                )
              : access.admins.length <= 1
                ? h.span.class("muted small").children("The last admin cannot be removed")
                : h.button
                    .class("link-button")
                    .attr("type", "button")
                    .on("click", AppMessage.AskedRemove({ kind: "admin", bot: "", value: email }))
                    .children("Remove"),
          ),
        ),
      ),
      h.form
        .class("inline-form")
        .on("submit", AppMessage.AddedAdmin(), { preventDefault: true })
        .children(
          h.label.class("field-label").attr("for", "admin-email").children("Add an admin"),
          h.div.class("inline-form-row").children(
            h.input
              .id("admin-email")
              .class("field")
              .attr("type", "email")
              .attr("placeholder", "name@knowsuchagency.com")
              .value(draft)
              .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: "admin", value })),
            h.button.class("button").attr("type", "submit").disabled(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(draft.trim())).children("Add admin"),
          ),
        ),
    ),
    h.section.class("setup-section").children(
      h.div.class("section-head").children(h.h2.class("section-label").children("Client sessions")),
      h.dl.class("dl").children(
        row(
          "Stay signed in for",
          h.select
            .class("field field-inline")
            .attr("aria-label", "Client session length")
            .on("change", ({ value }) => AppMessage.PickedSessionHours({ hours: Number(value) }))
            .children(
              [
                [24, "1 day"],
                [168, "7 days"],
                [720, "30 days"],
              ].map(([hours, label]) =>
                h.option.attr("value", String(hours)).selected(access.sessionHours === hours).children(String(label)),
              ),
            ),
        ),
      ),
    ),
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("section-label").children("Access applications"),
        h.span.class("muted small").children("Lasso creates one per bot and keeps it in step. Read-only."),
      ),
      h.div.class("table-wrap").children(
        h.table.class("table").children(
          h.thead.children(
            h.tr.children(
              h.th.attr("scope", "col").children("Bot"),
              h.th.attr("scope", "col").children("Application"),
              h.th.attr("scope", "col").children("Path"),
              h.th.attr("scope", "col").class("num").children("Clients"),
              h.th.attr("scope", "col").children("Status"),
            ),
          ),
          h.tbody.children(
            model.world.bots.map((bot) => {
              const drifted = model.world.drifted[bot.name] === true
              return h.tr.key(bot.name).children(
                h.th.attr("scope", "row").children(h.a.attr("href", href(botRoute(bot.name, "setup"))).children(bot.name)),
                h.td.class("mono small").attr("title", `lasso · ${bot.name}`).children(h.span.class("trunc").children(`lasso · ${bot.name}`)),
                h.td.class("mono small").attr("title", `${access.hostname}/b/${bot.name}/`).children(h.span.class("trunc").children(`${access.hostname}/b/${bot.name}/`)),
                h.td.class("num").children(String((model.world.people[bot.name] ?? []).length)),
                h.td.children(
                  drifted
                    ? h.span.class("state text-error").children(
                        "drifted",
                        h.button.class("link-button").attr("type", "button").on("click", AppMessage.FixedAccessApp({ bot: bot.name })).children("Fix"),
                      )
                    : h.span.class("state").children(Mark(h, "running"), "in step"),
                ),
              )
            }),
          ),
        ),
      ),
    ),
  )
}

/** Web Push: this lasso's key, and the admin's devices. */
const addedOn = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })

/** What a kind looks like when it arrives: the app, the title, the body. */
const Preview = (h: Html.H<AppMessage>, kind: KindDef) =>
  h.div.class("notif-preview").attr("aria-label", `Looks like: ${kind.preview.title}. ${kind.preview.body}`).children(
    h.span.class("notif-app").attr("aria-hidden", "true").children("L"),
    h.span.class("notif-text").attr("aria-hidden", "true").children(
      h.span.class("notif-title").children(kind.preview.title),
      h.span.class("notif-body").children(kind.preview.body),
    ),
  )

type Device = AppModel["world"]["push"]["devices"][number]

/** "Stephan's iPhone · Safari": the device, then the browser on a line of its own. */
const deviceName = (device: Device) => device.name.split(" · ")[0] ?? device.name
const deviceBrowser = (device: Device) => device.name.split(" · ").slice(1).join(" · ")

const KindSwitch = (h: Html.H<AppMessage>, device: Device, kind: KindDef) =>
  h.input
    .attr("type", "checkbox")
    .attr("role", "switch")
    .class("check-box")
    .attr("aria-label", `${kind.label} on ${device.name}`)
    .checked(device.kinds[kind.id] === true)
    .on("change", AppMessage.ToggledPushKind({ device: device.id, kind: kind.id }))

const DeviceActions = (h: Html.H<AppMessage>, device: Device) =>
  h.span.class("device-actions").children(
    h.button.class("link-button").attr("type", "button").on("click", AppMessage.SentTestPush({ id: device.id })).children("Send a test"),
    h.button.class("link-button").attr("type", "button").on("click", AppMessage.RemovedDevice({ id: device.id })).children("Remove"),
  )

/**
 * Notifications are kinds by devices: each browser registered for Web Push
 * picks which kinds interrupt it. A table at desktop widths (rows are kinds,
 * columns devices); on a phone, one section per device.
 */
const Notifications = (h: Html.H<AppMessage>, model: AppModel) => {
  const push = model.world.push
  const devices = push.devices
  const here = devices.some((one) => one.here)
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("section-label").children("Notifications"),
        h.span.class("muted small").children("What interrupts each device. Now shows everything either way."),
        h.span.class("bar-spacer"),
        !here &&
          h.button.class("button button-small button-primary").attr("type", "button").on("click", AppMessage.TurnedOnPush()).children("Turn on for this browser"),
      ),
      devices.length === 0
        ? h.p.class("empty").children("No devices yet. Turn it on here, or open lasso on a phone and allow notifications.")
        : h.div.class("notif-grid-wrap table-wrap").children(
            h.table.class("table notif-grid").children(
              h.thead.children(
                h.tr.children(
                  h.th.attr("scope", "col").children("Kind"),
                  devices.map((device) =>
                    h.th.key(device.id).attr("scope", "col").class("notif-device").attr("title", device.name).children(
                      h.span.class("notif-device-name").children(deviceName(device)),
                      h.span.class("notif-device-meta").children(`${deviceBrowser(device)} · added ${addedOn(device.added)}`),
                      DeviceActions(h, device),
                    ),
                  ),
                ),
              ),
              h.tbody.children(
                notifyKinds.map((kind) =>
                  h.tr.key(kind.id).children(
                    h.th.attr("scope", "row").class("notif-kind").children(
                      h.span.class("notif-kind-label").children(kind.label),
                      h.span.class("muted small").children(kind.blurb),
                      Preview(h, kind),
                    ),
                    devices.map((device) => h.td.key(device.id).class("notif-cell").children(KindSwitch(h, device, kind))),
                  ),
                ),
              ),
            ),
          ),
      // On a phone: a section per device.
      h.div.class("notif-phone").children(
        devices.map((device) =>
          h.section.key(device.id).class("notif-phone-device").attr("aria-label", device.name).children(
            h.div.class("notif-phone-head").children(
              h.h3.class("notif-device-name").children(deviceName(device)),
              h.span.class("notif-device-meta").children(`${deviceBrowser(device)} · added ${addedOn(device.added)}`),
              DeviceActions(h, device),
            ),
            h.ul.class("plain-list").children(
              notifyKinds.map((kind) =>
                h.li.key(kind.id).class("notif-phone-kind").children(
                  h.label.class("notif-phone-label").children(
                    h.span.class("notif-kind-label").children(kind.label),
                    h.span.class("muted small").children(kind.blurb),
                    KindSwitch(h, device, kind),
                  ),
                  Preview(h, kind),
                ),
              ),
            ),
          ),
        ),
      ),
      h.dl.class("dl").children(
        h.div.class("dl-row").children(
          h.dt.children("Push key"),
          h.dd.children(h.span.class("state").children(Mark(h, push.key ? "running" : "error"), push.key ? "this lasso's key is set; it never changes" : "missing")),
        ),
      ),
      h.p.class("section-intro").children("A client's device gets push only for their bot, and is not listed here."),
    ),
  )
}

const Projects = (h: Html.H<AppMessage>, model: AppModel) => {
  const name = draftOf(model, "project")
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("section-label").children("Projects"),
        h.span.class("muted small").children("The folders Now's launcher offers."),
      ),
      h.div.class("table-wrap").children(
        h.table.class("table").children(
          h.thead.children(
            h.tr.children(
              h.th.attr("scope", "col").children("Name"),
              h.th.attr("scope", "col").children("Folder"),
              h.th.attr("scope", "col").class("num").children("Agents"),
              h.th.attr("scope", "col").children(h.span.class("visually-hidden").children("Actions")),
            ),
          ),
          h.tbody.children(
            model.world.projects.map((project) => {
              const count = model.world.terminals.filter(
                (t) => t.live && !isBot(t) && (t.labels["lasso.project"] ?? "~") === project.name,
              ).length
              return h.tr.key(project.path).children(
                h.th.attr("scope", "row").children(project.name),
                h.td.class("mono small").children(project.path),
                h.td.class("num").children(String(count)),
                h.td.class("cell-action").children(
                  h.button
                    .class("link-button")
                    .attr("type", "button")
                    .on("click", AppMessage.ClickedRemoveProject({ path: project.path }))
                    .children("Remove"),
                ),
              )
            }),
          ),
        ),
      ),
      h.form
        .class("inline-form")
        .on("submit", AppMessage.ClickedAddProject(), { preventDefault: true })
        .children(
          h.label.class("field-label").attr("for", "project-path").children("Add a folder"),
          h.div.class("inline-form-row").children(
            h.input
              .id("project-path")
              .class("field mono")
              .attr("placeholder", "/home/stephan/projects/monicron")
              .attr("spellcheck", "false")
              .value(name)
              .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: "project", value })),
            h.button
              .class("button")
              .attr("type", "submit")
              .disabled(!name.trim().startsWith("/"))
              .children("Add project"),
          ),
        ),
    ),
  )
}

/** Settings: a sub-nav of the admin sections, each a dense table with hairline rules. */
export const SettingsView = (h: Html.H<AppMessage>, model: AppModel, section: SettingsSection) =>
  h.div.class("view view-page settings").children(
    Bar(h, { title: "Settings", meta: ["titan", "lasso 7.42.0-next"] }),
    h.div.class("settings-grid").children(
      h.nav.class("subnav").attr("aria-label", "Settings sections").children(
        sections.map((one) =>
          h.a
            .key(one.id)
            .class("subnav-item", one.id === section && "subnav-item-on")
            .attr("href", href(settingsRoute(one.id)))
            .attr("aria-current", one.id === section ? "page" : undefined)
            .children(h.span.class("subnav-label").children(one.label), h.span.class("subnav-blurb").children(one.blurb)),
        ),
      ),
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
