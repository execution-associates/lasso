import type { Html } from "@effect/ui/html"
import { agents, isBot, machineOf } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { href, type SettingsSection, settingsRoute } from "../routes.ts"
import { Bar } from "../ui.ts"
import { cx } from "../ui/cx.ts"
import { AccessSection } from "./AccessSection.ts"
import { Appearance } from "./Appearance.ts"
import { MachinesSection } from "./MachinesSection.ts"
import { ModelsSection } from "./ModelsSection.ts"
import { NotificationsSection } from "./NotificationsSection.ts"
import { ProjectsSection } from "./ProjectsSection.ts"

const sections: ReadonlyArray<{
  readonly id: SettingsSection
  readonly label: string
  readonly blurb: string
}> = [
  { id: "appearance", label: "Appearance", blurb: "Themes, texture, backdrop" },
  { id: "models", label: "Models", blurb: "Profiles and providers" },
  { id: "machines", label: "Machines", blurb: "This machine and its sandboxes" },
  { id: "projects", label: "Projects", blurb: "Folders agents start in" },
  { id: "access", label: "Access", blurb: "Lasso's front door" },
  { id: "notifications", label: "Notifications", blurb: "Web Push to your devices" },
]

/** What every section tells the shell, as the shell's own messages. */
const onEmit = {
  Noticed: ({ text }: { readonly text: string }) => AppMessage.Noticed({ text }),
  Changed: ({
    what,
  }: {
    readonly what: "models" | "providers" | "machines" | "projects" | "usage"
  }) => AppMessage.SettingsChanged({ what }),
}

/** What runs on each machine, by its name, this machine's under the core's: agents by title, and `bot <name>`. */
const runsByMachine = (model: AppModel): Record<string, ReadonlyArray<string>> => {
  const world = model.world
  const runs: Record<string, Array<string>> = {}
  const put = (address: string, what: string) => {
    const machine = machineOf(address) ?? world.core
    ;(runs[machine] ??= []).push(what)
  }
  for (const terminal of agents(world)) put(terminal.address, terminal.name ?? terminal.title)
  for (const bot of world.bots) {
    if (!bot.held && bot.terminal !== null) put(bot.terminal, `bot ${bot.name}`)
  }
  return runs
}

/** How many agents work in each project, by its path: live terminals, not a bot's, in its folder. */
const agentsByProject = (model: AppModel): Record<string, number> =>
  Object.fromEntries(
    model.world.projects.map((project) => [
      project.path,
      model.world.terminals.filter(
        (terminal) =>
          terminal.live &&
          !isBot(terminal) &&
          terminal.cwd !== null &&
          (terminal.cwd === project.path || terminal.cwd.startsWith(`${project.path}/`)),
      ).length,
    ]),
  )

const Section = (h: Html.H<AppMessage>, model: AppModel, section: SettingsSection) => {
  const world = model.world
  switch (section) {
    case "appearance":
      return Appearance(h, model)
    case "models":
      return ModelsSection(h, {
        props: {
          providers: world.providers,
          bots: world.bots.map((bot) => ({ name: bot.name, profile: bot.profile ?? null })),
        },
        onEmit,
      })
    case "machines":
      return MachinesSection(h, { props: { core: world.core, runs: runsByMachine(model) }, onEmit })
    case "projects":
      return ProjectsSection(h, {
        props: { projects: world.projects, agents: agentsByProject(model) },
        onEmit,
      })
    case "access":
      return AccessSection(h, { onEmit })
    case "notifications":
      return NotificationsSection(h, { props: { now: model.now }, onEmit })
  }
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

/**
 * Settings: a sub-nav of the sections beside the one open, each a stack of
 * panels. On a phone the sub-nav is a strip of tabs above. Each section but
 * Appearance is a component that reads and writes lasso itself, and tells
 * the shell what to say and what to read again.
 */
export const SettingsView = (h: Html.H<AppMessage>, model: AppModel, section: SettingsSection) =>
  h.div
    .class("view view-page settings ground min-h-full")
    .children(
      Bar(h, { title: "Settings", meta: model.world.core === "" ? [] : [model.world.core] }),
      h.div
        .class(
          "settings-grid grid max-w-page items-start gap-6 px-page pt-4 pb-8 md:grid-form max-md:gap-4 max-md:pt-3",
        )
        .children(SubNav(h, section), h.div.class("min-w-0").children(Section(h, model, section))),
    )
