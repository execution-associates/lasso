import { CloudflarePanel } from "./CloudflarePanel.ts"
import type { Html } from "@effect/ui/html"
import { machineOf, ownAgents, isTerminal } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { href, type SettingsSection, settingsRoute } from "../routes.ts"
import { Bar } from "../ui.ts"
import { cx } from "../ui/cx.ts"
import { PanelStack } from "../ui/Panel.ts"
import { AlertsSection } from "./AlertsSection.ts"
import { ClaudeUpdatesPanel } from "./ClaudeUpdatesPanel.ts"
import { Appearance } from "./Appearance.ts"
import { BrowsersSection } from "./BrowsersSection.ts"
import { MachinesSection } from "./MachinesSection.ts"
import { ModelsSection } from "./ModelsSection.ts"
import { NotificationsSection } from "./NotificationsSection.ts"
import { TestNotificationsPanel } from "./TestNotificationsPanel.ts"
import { KeysButton } from "../shell/Rail.ts"
import { AgentsSection } from "./AgentsSection.ts"
import { CalendarPanel } from "./CalendarPanel.ts"
import { NetworkSecretsPanel } from "./NetworkSecretsPanel.ts"
import { AgentSecretsPanel } from "./AgentSecretsPanel.ts"
import { MoveToDuetPanel } from "./MoveToDuetPanel.ts"
import { ServerPanel } from "./ServerPanel.ts"
import { GatewaySection } from "../gateway/GatewaySection.ts"

const sections: ReadonlyArray<{ readonly id: SettingsSection; readonly label: string }> = [
  { id: "appearance", label: "Appearance" },
  { id: "models", label: "Models" },
  { id: "agents", label: "Agents" },
  { id: "machines", label: "Machines" },
  { id: "browsers", label: "Browsers" },
  { id: "gateway", label: "MCP gateway" },
  { id: "notifications", label: "Notifications" },
  { id: "calendar", label: "Calendar" },
  { id: "cloudflare", label: "Cloudflare" },
  { id: "secrets", label: "Secrets" },
  { id: "server", label: "Server" },
]

/** What every section tells the shell, as the shell's own messages. */
const onEmit = {
  Noticed: ({ text }: { readonly text: string }) => AppMessage.Noticed({ text }),
  Changed: ({
    what,
  }: {
    readonly what: "models" | "providers" | "machines" | "projects" | "usage" | "calendar"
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
  for (const terminal of ownAgents(world)) put(terminal.address, terminal.name ?? terminal.title)
  for (const bot of world.bots) {
    if (!bot.held && bot.terminal !== null) put(bot.terminal, `bot ${bot.name}`)
  }
  return runs
}

const Section = (h: Html.H<AppMessage>, model: AppModel, section: SettingsSection) => {
  const world = model.world
  switch (section) {
    case "appearance":
      return Appearance(h, model)
    case "models":
      return ModelsSection(h, {
        props: {
          providers: world.providers,
          providersLoaded: world.providersLoaded === true,
          now: model.now,
        },
        onEmit,
      })
    case "agents":
      return AgentsSection(h, { props: { core: world.core, machines: world.machines }, onEmit })
    case "machines":
      return MachinesSection(h, { props: { core: world.core, runs: runsByMachine(model) }, onEmit })
    case "gateway":
      return GatewaySection(h, {
        props: {
          principals: [
            ...world.bots.map((b) => ({ id: `bot:${b.name}`, label: b.name })),
            ...ownAgents(world)
              .filter((t) => !isTerminal(t))
              .map((t) => ({
                id: `agent:${t.address}`,
                label: `${t.name ?? t.title} (${t.address})`,
              })),
          ],
        },
      })
    case "browsers":
      return BrowsersSection(h, {
        props: { bots: world.bots.map((bot) => bot.name) },
        onEmit,
      })
    // Alerts is Notifications' old name: its links are redirected (App.ts), and land here meanwhile.
    case "alerts":
    case "notifications":
      // A test through every path first, then the devices, bot alerts and their
      // channels, then the daily Claude Code updates that restart bots on purpose.
      return PanelStack(
        h,
        TestNotificationsPanel(h, { props: {}, onEmit }),
        NotificationsSection(h, { props: { now: model.now }, onEmit }),
        AlertsSection(h, { props: {}, onEmit }),
        ClaudeUpdatesPanel(h, { props: {}, onEmit }),
      )
    case "calendar":
      return CalendarPanel(h, { props: { now: model.now }, onEmit })
    case "cloudflare":
      return CloudflarePanel(h, { props: {} })
    case "secrets":
      // Network secrets first: the agent never holds the key. Secrets for
      // agents hand the value over, for what a proxy cannot reach.
      return PanelStack(
        h,
        NetworkSecretsPanel(h, { props: {}, onEmit }),
        AgentSecretsPanel(h, { props: {}, onEmit }),
      )
    case "server":
      // Until Plan and the Library leave lasso: their export for Duet, after the server's own.
      return PanelStack(
        h,
        ServerPanel(h, { props: {}, onEmit }),
        MoveToDuetPanel(h, { props: {}, onEmit }),
      )
  }
}

/**
 * The sections as tabs under the header, as a bot's settings has them: each
 * a link to its own route, the open one underlined, the strip a tablist the
 * arrow keys walk (←/→, Home, End), focus staying on the open tab. On a
 * phone the strip scrolls sideways rather than wrapping.
 */
export const SettingsTabs = <M>(
  h: Html.H<M>,
  section: SettingsSection,
  go: (section: SettingsSection) => M,
) => {
  const open = section === "alerts" ? "notifications" : section
  const at = Math.max(
    0,
    sections.findIndex((one) => one.id === open),
  )
  const step = (key: string): M | undefined => {
    const to =
      key === "ArrowRight"
        ? (at + 1) % sections.length
        : key === "ArrowLeft"
          ? (at - 1 + sections.length) % sections.length
          : key === "Home"
            ? 0
            : key === "End"
              ? sections.length - 1
              : undefined
    return to === undefined ? undefined : go(sections[to]!.id)
  }
  return h.nav
    .class("settings-tabs flex flex-none gap-1 overflow-x-auto border-b border-line px-page")
    .attr("aria-label", "Settings sections")
    .children(
      h.div
        .class("flex gap-1")
        .attr("role", "tablist")
        .attr("aria-label", "Settings sections")
        .children(
          sections.map((one) => {
            const on = one.id === open
            return h.a
              .key(one.id)
              .class(
                cx(
                  "settings-tab -mb-px flex-none border-b-2 px-3 py-2 text-13 whitespace-nowrap no-underline",
                  on
                    ? "settings-tab-on border-accent font-medium text-strong"
                    : "border-transparent text-muted hover:text-strong",
                ),
              )
              .attr("role", "tab")
              .attr("aria-selected", on ? "true" : "false")
              .attr("tabindex", on ? "0" : "-1")
              .attr("href", href(settingsRoute(one.id)))
              .on("click", go(one.id), { preventDefault: true })
              .on("keydown", ({ key }) => step(key), { preventDefault: true })
              .children(one.label)
          }),
        ),
    )
}

/**
 * Settings: the sections as tabs under the header, the open one below them
 * at the page's width, a stack of panels. Each section but Appearance is a
 * component that reads and writes lasso itself, and tells the shell what to
 * say and what to read again. The keyboard shortcuts are at the header's end.
 */
export const SettingsView = (h: Html.H<AppMessage>, model: AppModel, section: SettingsSection) =>
  h.div.class("view view-page settings ground min-h-full").children(
    Bar(h, {
      title: "Settings",
      meta: model.world.core === "" ? [] : [model.world.core],
      controls: [KeysButton(h, model)],
    }),
    SettingsTabs(h, section, (to) => AppMessage.ClickedGo({ route: settingsRoute(to) })),
    h.div
      .class(
        "settings-body min-w-0 px-page pt-4 pb-8 max-md:pt-3",
        // The theme editor, with its preview and agent beside the fields, takes the page's width.
        section === "appearance" && model.editingTheme !== null ? "" : "max-w-page",
      )
      .children(Section(h, model, section)),
  )
