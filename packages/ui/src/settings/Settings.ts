import type { Html } from "@effect/ui/html"
import { machineOf, ownAgents, isTerminal } from "../domain/fleet.ts"
import { GatewaySection } from "../gateway/GatewaySection.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { type AppRoute, href, type SettingsSection, settingsRoute } from "../routes.ts"
import { KeysButton } from "../shell/Rail.ts"
import { Bar } from "../ui.ts"
import { AgentSecretsPanel } from "./AgentSecretsPanel.ts"
import { AgentsSection } from "./AgentsSection.ts"
import { AlertsSection } from "./AlertsSection.ts"
import { Appearance, ThemeBench, Themes } from "./Appearance.ts"
import { CalendarPanel } from "./CalendarPanel.ts"
import { CloudflarePanel } from "./CloudflarePanel.ts"
import { LinkedVaultsPanel } from "./LinkedVaultsPanel.ts"
import { MachinesSection } from "./MachinesSection.ts"
import { DecisionModelsPanel } from "./DecisionModelsPanel.ts"
import { ModelsSection } from "./ModelsSection.ts"
import { LogPanel, LogRow } from "./LogPanel.ts"
import { MoveToDuetPanel } from "./MoveToDuetPanel.ts"
import { NotificationsSection } from "./NotificationsSection.ts"
import { sectionLabel, type SettingsRow, settingsRowOf } from "./rows.ts"
import { ServerPanel } from "./ServerPanel.ts"
import { SettingList } from "./Setting.ts"
import { SettingsFind } from "./SettingsFind.ts"
import { ConnectionPages, SettingsNav } from "./SettingsNav.ts"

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

const Section = (
  h: Html.H<AppMessage>,
  model: AppModel,
  section: SettingsSection,
  open: string | null,
) => {
  const world = model.world
  switch (section) {
    case "appearance":
      return Appearance(h, model, open)
    case "agents":
      return AgentsSection(h, {
        props: { open, core: world.core, machines: world.machines, providers: world.providers },
        onEmit,
      })
    case "models":
      return SettingList(
        h,
        ModelsSection(h, {
          props: {
            open,
            providers: world.providers,
            providersLoaded: world.providersLoaded === true,
            now: model.now,
          },
          onEmit,
        }),
        DecisionModelsPanel(h, { props: { open }, onEmit }),
      )
    case "notifications":
      return SettingList(
        h,
        NotificationsSection(h, { props: { open, now: model.now }, onEmit }),
        AlertsSection(h, { props: { open }, onEmit }),
        ServerPanel(h, { props: { open, parts: ["plan", "typing", "notifications"] }, onEmit }),
      )
    case "connections":
      return SettingList(
        h,
        ConnectionPages(h, { props: {} }),
        LinkedVaultsPanel(h, { props: { open }, onEmit }),
        CalendarPanel(h, { props: { open, now: model.now }, onEmit }),
        CloudflarePanel(h, { props: { open }, onEmit }),
      )
    case "server":
      return SettingList(
        h,
        MachinesSection(h, {
          props: { open, core: world.core, runs: runsByMachine(model) },
          onEmit,
        }),
        ServerPanel(h, {
          props: { open, parts: ["remote", "admins", "process", "access"] },
          onEmit,
        }),
        LogRow(h, { props: {} }),
        MoveToDuetPanel(h, { props: { open }, onEmit }),
      )
  }
}

/** What a row with a page of its own shows there. */
const Page = (h: Html.H<AppMessage>, model: AppModel, row: SettingsRow) => {
  const world = model.world
  switch (row.id) {
    case "themes":
      return Themes(h, model)
    case "log":
      return LogPanel(h, { props: { bots: world.bots.map((b) => b.name) }, onEmit })
    case "gateway":
      return GatewaySection(h, {
        onEmit: { OpenedImage: ({ src }) => AppMessage.OpenedChatImage({ src }) },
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
    default:
      return AgentSecretsPanel(h, { props: {}, onEmit })
  }
}

const Back = (h: Html.H<AppMessage>, to: AppRoute, label: string, phoneOnly: boolean) =>
  h.a
    .class(
      "settings-back mb-3 inline-flex items-center gap-1 text-13 text-muted no-underline hover:text-strong",
      phoneOnly && "md:hidden",
    )
    .attr("href", href(to))
    .children(h.span.class("chevron-back").attr("aria-hidden", "true"), label)

/**
 * Settings: six sections down the side, the open one's settings as rows, each
 * saying what it is set to and opening in place (Setting.ts); a search over all
 * of them in the header. On a phone the sections are a list of their own. Each
 * setting but Appearance's is a component that reads and writes throne itself,
 * and tells the shell what to say and what to read again.
 */
export const SettingsView = (
  h: Html.H<AppMessage>,
  model: AppModel,
  section: SettingsSection | null,
  row: string | null,
) => {
  const at = section ?? "appearance"
  const page = row === null ? undefined : settingsRowOf(at, row)
  // Only where themes are: the editor outlives leaving Settings, and must not stand in for its other rows.
  const bench =
    section === "appearance" && (row === null || row === "themes") ? ThemeBench(h, model) : null
  return h.div.class("view view-page settings ground min-h-full").children(
    Bar(h, {
      title: "Settings",
      meta: model.world.core === "" ? [] : [model.world.core],
      controls: [
        SettingsFind(h, {
          props: {},
          onEmit: {
            Went: ({ section, row }) =>
              AppMessage.ClickedGo({ route: settingsRoute(section, row) }),
          },
        }),
        KeysButton(h, model),
      ],
    }),
    // The theme editor, with its preview and agent beside the fields, takes the page's width.
    bench !== null
      ? h.div.class("settings-body min-w-0 px-page pt-4 pb-8 max-md:pt-3").children(bench)
      : h.div
          .class(
            "settings-body grid grid-settings gap-6 px-page pt-4 pb-8 max-md:block max-md:pt-3",
          )
          .children(
            SettingsNav(h, { props: { section } }),
            h.div
              .class("settings-section min-w-0 max-w-page", section === null && "max-md:hidden")
              .children(
                page?.page === true
                  ? [
                      Back(h, settingsRoute(at), sectionLabel(at), false),
                      h.div.key(page.id).children(Page(h, model, page)),
                    ]
                  : [
                      Back(h, settingsRoute(), "Settings", true),
                      h.h2.class("mb-3 text-16 font-medium text-strong").children(sectionLabel(at)),
                      h.div.key(at).children(Section(h, model, at, row)),
                    ],
              ),
          ),
  )
}
