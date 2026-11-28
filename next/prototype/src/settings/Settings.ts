import type { Html } from "@effect/ui/html"
import { agents, isBot, machineOf } from "../domain/fleet.ts"
import { AppMessage, type Chain } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { botRoute, href, type SettingsSection, settingsRoute } from "../routes.ts"
import { Mark, ViewHead } from "../ui.ts"

const sections: ReadonlyArray<{ readonly id: SettingsSection; readonly label: string; readonly blurb: string }> = [
  { id: "models", label: "Models", blurb: "Profiles and providers" },
  { id: "machines", label: "Machines", blurb: "titan and its sandboxes" },
  { id: "access", label: "Access", blurb: "Gate upstreams and grants" },
  { id: "projects", label: "Projects", blurb: "Folders agents start in" },
]

const chains: ReadonlyArray<{ readonly id: Chain; readonly label: string; readonly hint: string }> = [
  { id: "session", label: "Session", hint: "The agent's own turns" },
  { id: "subagent", label: "Subagents", hint: "Task and Explore agents" },
  { id: "fast", label: "Fast", hint: "Titles, summaries, small errands" },
]

const tokens = (n: number | undefined) =>
  n === undefined ? "" : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1024)}K`

const Models = (h: Html.H<AppMessage>, model: AppModel) => {
  const settings = model.world.models
  const known = model.world.providers.flatMap((provider) =>
    provider.models.map((one) => `${provider.name}/${one.id}`),
  )
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("label section-label").children("Profiles"),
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
                    .class("text-button")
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
                    h.span.class("label").children(chain.label),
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
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("label section-label").children("Providers"),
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
      h.div.class("section-head").children(h.h2.class("label section-label").children("Machines")),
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
                h.td.class("runs").children(row.runs.length === 0 ? h.span.class("muted").children("Nothing") : row.runs.join(", ")),
                h.td.class("cell-action").children(
                  row.removable && row.runs.length === 0
                    ? h.button
                        .class("text-button")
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

const Access = (h: Html.H<AppMessage>, model: AppModel) => {
  const world = model.world
  const bots = world.bots
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("label section-label").children("Upstreams"),
        h.span.class("muted small").children("MCP servers Gate holds, and what each serves."),
      ),
      h.div.class("table-wrap").children(
        h.table.class("table").children(
          h.thead.children(
            h.tr.children(
              h.th.attr("scope", "col").children("Upstream"),
              h.th.attr("scope", "col").children("State"),
              h.th.attr("scope", "col").children("Reached by"),
              h.th.attr("scope", "col").class("num").children("Tools"),
              h.th.attr("scope", "col").class("num").children("Skills"),
            ),
          ),
          h.tbody.children(
            world.upstreams.map((upstream) =>
              h.tr.key(upstream.name).children(
                h.th.attr("scope", "row").class("mono").children(upstream.name),
                h.td.children(
                  h.span.class("state").children(
                    Mark(h, upstream.status === "running" ? "running" : upstream.status === "error" ? "error" : "quiet"),
                    upstream.status === "running" ? "Running" : upstream.status === "error" ? "Down" : "Idle",
                  ),
                  upstream.status === "error" ? h.div.class("small text-error").children(upstream.detail) : false,
                ),
                h.td.class("mono small reach").children(
                  upstream.spec.kind === "http" ? upstream.spec.url : [upstream.spec.command, ...(upstream.spec.args ?? [])].join(" "),
                ),
                h.td.class("num").children(String(upstream.tools.length)),
                h.td.class("num").children(String(upstream.skills.length)),
              ),
            ),
          ),
        ),
      ),
    ),
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("label section-label").children("Grants"),
        h.span.class("muted small").children("Click a cell to grant or take back an upstream. Skills are set on the bot's Setup."),
      ),
      h.div.class("table-wrap").children(
        h.table.class("table matrix").children(
          h.thead.children(
            h.tr.children(
              h.th.attr("scope", "col").children("Bot"),
              world.upstreams.map((upstream) => h.th.key(upstream.name).attr("scope", "col").class("matrix-col mono").children(upstream.name)),
            ),
          ),
          h.tbody.children(
            bots.map((bot) =>
              h.tr.key(bot.name).children(
                h.th.attr("scope", "row").children(h.a.attr("href", href(botRoute(bot.name, "setup"))).children(bot.name)),
                world.upstreams.map((upstream) => {
                  const grant = world.grants.find((g) => g.agent === bot.name && g.upstream === upstream.name)
                  const text =
                    grant === undefined
                      ? "—"
                      : grant.skills.mode === "all"
                        ? "All"
                        : grant.skills.mode === "none"
                          ? "Tools"
                          : `${grant.skills.names.length}/${upstream.skills.length}`
                  return h.td.key(upstream.name).class("matrix-cell").children(
                    h.button
                      .class("cell", grant !== undefined && "cell-on")
                      .attr("type", "button")
                      .attr("aria-pressed", grant !== undefined ? "true" : "false")
                      .attr("aria-label", `${bot.name} on ${upstream.name}: ${grant === undefined ? "not granted" : text}`)
                      .on("click", AppMessage.ToggledGrant({ bot: bot.name, upstream: upstream.name }))
                      .children(text),
                  )
                }),
              ),
            ),
          ),
        ),
      ),
    ),
    h.section.class("setup-section").children(
      h.div.class("section-head").children(h.h2.class("label section-label").children("Skills catalog")),
      h.div.class("catalog").children(
        world.upstreams.map((upstream) =>
          h.div.key(upstream.name).class("catalog-group").children(
            h.h3.class("catalog-name mono").children(upstream.name),
            h.ul.class("catalog-list").children(
              upstream.skills.map((skill) => {
                const holders = world.grants.filter(
                  (g) =>
                    g.upstream === upstream.name &&
                    (g.skills.mode === "all" || (g.skills.mode === "named" && g.skills.names.includes(skill.name))),
                )
                return h.li.key(skill.name).class("catalog-item").children(
                  h.span.class("mono catalog-skill").children(skill.name),
                  h.span.class("catalog-desc").children(skill.description ?? ""),
                  h.span.class("catalog-holders muted small").children(
                    holders.length === 0 ? "No bot" : holders.map((g) => g.agent).join(", "),
                  ),
                )
              }),
            ),
          ),
        ),
      ),
    ),
  )
}

const Projects = (h: Html.H<AppMessage>, model: AppModel) => {
  const name = draftOf(model, "project")
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div.class("section-head").children(
        h.h2.class("label section-label").children("Projects"),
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
                    .class("text-button")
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
  h.div.class("view settings").children(
    ViewHead(h, { title: "Settings", meta: ["titan", "lasso 7.42.0-next"] }),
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
        h.p.class("subnav-note").children("Prototype with sample data. Nothing here reaches titan."),
      ),
      section === "models"
        ? Models(h, model)
        : section === "machines"
          ? Machines(h, model)
          : section === "access"
            ? Access(h, model)
            : Projects(h, model),
    ),
  )
