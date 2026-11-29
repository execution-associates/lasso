import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Browser } from "@lasso/protocol"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { Switch } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { FormRow, Hint } from "../ui/FormRow.ts"
import { Failed as FailedRead, Skeleton } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, Empty, ErrorLine, State } from "./parts.ts"

/** What the form holds while a browser is added or edited; numbers and lists as typed. */
const Draft = Schema.Struct({
  kind: Schema.Literals(["launch", "remote"]),
  name: Schema.String,
  cdpUrl: Schema.String,
  proxy: Schema.String,
  proxyBypass: Schema.String,
  headless: Schema.Boolean,
  /** One flag a line. */
  extraArgs: Schema.String,
  idleStopMinutes: Schema.String,
  grants: Schema.Array(Schema.String),
  defaultForAgents: Schema.Boolean,
})
type Draft = typeof Draft.Type

const Field = Schema.Literals([
  "name",
  "cdpUrl",
  "proxy",
  "proxyBypass",
  "extraArgs",
  "idleStopMinutes",
])

export const BrowsersSectionMessage = UiSchema.TaggedEnum({
  Ticked: {},
  SucceededList: { browsers: Schema.Array(Browser) },
  FailedList: { reason: Schema.String },
  ClickedAdd: {},
  ClickedEdit: { id: Schema.String },
  ClickedCancel: {},
  PickedKind: { kind: Schema.Literals(["launch", "remote"]) },
  Edited: { field: Field, value: Schema.String },
  ToggledHeadless: {},
  ToggledDefault: {},
  ToggledGrant: { grant: Schema.String },
  Submitted: {},
  SucceededSave: { name: Schema.String },
  Failed: { reason: Schema.String },
  ClickedRun: { id: Schema.String, run: Schema.Literals(["start", "stop"]) },
  SucceededRun: { text: Schema.String },
  ClickedDelete: { id: Schema.String },
  ClickedKeep: {},
  ClickedConfirmDelete: { id: Schema.String, name: Schema.String },
  SucceededDelete: { name: Schema.String },
  ClickedCopy: { id: Schema.String, name: Schema.String },
  Copied: { text: Schema.String },
})
export type BrowsersSectionMessage = typeof BrowsersSectionMessage.Type
const M = BrowsersSectionMessage

const decodeList = Schema.decodeUnknownSync(Schema.Struct({ browsers: Schema.Array(Browser) }))

export const ListBrowsers = Command.make("settings/ListBrowsers", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/browsers")
    if (!answer.ok) return M.FailedList({ reason: answer.reason })
    try {
      return M.SucceededList({ browsers: decodeList(answer.body).browsers })
    } catch {
      return M.FailedList({ reason: "lasso's answer made no sense" })
    }
  }),
)

const bodyOf = (draft: Draft) => ({
  name: draft.name.trim(),
  kind: draft.kind,
  cdpUrl: draft.kind === "remote" ? draft.cdpUrl.trim() || null : null,
  proxy: draft.kind === "launch" ? draft.proxy.trim() || null : null,
  proxyBypass: draft.kind === "launch" ? draft.proxyBypass.trim() || null : null,
  headless: draft.headless,
  extraArgs: draft.extraArgs
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one !== ""),
  idleStopMinutes: Math.max(0, Number(draft.idleStopMinutes) || 0),
  grants: [...draft.grants],
  defaultForAgents: draft.defaultForAgents,
})

export const SaveBrowser = Command.make(
  "settings/SaveBrowser",
  { args: { id: Schema.NullOr(Schema.String), draft: Draft } },
  ({ id, draft }) =>
    Effect.promise(async () => {
      const answer =
        id === null
          ? await request("POST", "/api/browsers", bodyOf(draft))
          : await request("PATCH", `/api/browsers/${encodeURIComponent(id)}`, bodyOf(draft))
      return answer.ok
        ? M.SucceededSave({ name: draft.name.trim() })
        : M.Failed({ reason: answer.reason })
    }),
)

export const RunBrowser = Command.make(
  "settings/RunBrowser",
  {
    args: {
      id: Schema.String,
      name: Schema.String,
      run: Schema.Literals(["start", "stop"]),
    },
  },
  ({ id, name, run }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/browsers/${encodeURIComponent(id)}/${run}`)
      return answer.ok
        ? M.SucceededRun({ text: `${run === "start" ? "Started" : "Stopped"} ${name}` })
        : M.Failed({ reason: answer.reason })
    }),
)

export const DeleteBrowser = Command.make(
  "settings/DeleteBrowser",
  { args: { id: Schema.String, name: Schema.String } },
  ({ id, name }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", `/api/browsers/${encodeURIComponent(id)}`)
      return answer.ok ? M.SucceededDelete({ name }) : M.Failed({ reason: answer.reason })
    }),
)

/** The admin's own CDP address, straight to the clipboard: it is a credential, never shown. */
export const CopyAddress = Command.make(
  "settings/CopyBrowserAddress",
  { args: { id: Schema.String, name: Schema.String } },
  ({ id, name }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/browsers/${encodeURIComponent(id)}/address`)
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      const url = (answer.body as { url?: unknown }).url
      if (typeof url !== "string") return M.Failed({ reason: "lasso gave no address" })
      try {
        await navigator.clipboard.writeText(url)
        return M.Copied({ text: `Copied ${name}'s address` })
      } catch {
        return M.Failed({ reason: "The browser refused the clipboard" })
      }
    }),
)

const BrowsersSectionProps = Schema.Struct({
  /** The bots a browser may be granted to. */
  bots: Schema.Array(Schema.String),
})

const BrowsersSectionModel = Schema.Struct({
  browsers: Schema.NullOr(Schema.Array(Browser)),
  error: Schema.NullOr(Schema.String),
  /** The form: "new", or the id of the browser being edited; null when closed. */
  editing: Schema.NullOr(Schema.String),
  draft: Draft,
  busy: Schema.Boolean,
  confirming: Schema.NullOr(Schema.String),
})

const blank: Draft = {
  kind: "launch",
  name: "",
  cdpUrl: "",
  proxy: "",
  proxyBypass: "",
  headless: true,
  extraArgs: "",
  idleStopMinutes: "30",
  grants: [],
  defaultForAgents: false,
}

const draftOf = (browser: Browser): Draft => ({
  kind: browser.kind,
  name: browser.name,
  cdpUrl: browser.cdpUrl ?? "",
  proxy: browser.proxy ?? "",
  proxyBypass: browser.proxyBypass ?? "",
  headless: browser.headless,
  extraArgs: browser.extraArgs.join("\n"),
  idleStopMinutes: String(browser.idleStopMinutes),
  grants: [...browser.grants],
  defaultForAgents: browser.defaultForAgents,
})

/** Who a browser is given to, in words. */
export const grantsText = (browser: Browser): string => {
  const who = browser.grants.map((one) => (one === "agents" ? "new agents" : one))
  const named = who.length === 0 ? "nobody yet" : who.join(", ")
  return browser.defaultForAgents ? `${named} · default for agents` : named
}

/**
 * Settings › Browsers: the Chromiums lasso keeps for agents and bots, each
 * launched by lasso (optionally through a proxy) or a remote one reached by
 * its DevTools address; who may use each, start and stop, and the admin's own
 * address copied, never shown. Read again every five seconds.
 */
export const BrowsersSection = Html.component({
  name: "BrowsersSection",
  props: BrowsersSectionProps,
  model: BrowsersSectionModel,
  message: BrowsersSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      browsers: null,
      error: null,
      editing: null,
      draft: blank,
      busy: false,
      confirming: null,
    }).run(ListBrowsers.make()),
  update: {
    Ticked: ($) => $.run(ListBrowsers.make()),
    SucceededList: ($, { browsers }) => $.evolve({ browsers }),
    FailedList: ($, { reason }) => $.evolve({ error: reason }),
    ClickedAdd: ($) => $.evolve({ editing: "new", draft: blank, error: null }),
    ClickedEdit: ($, { id }) => {
      const browser = $.model.browsers?.find((one) => one.id === id)
      return browser ? $.evolve({ editing: id, draft: draftOf(browser), error: null }) : $.model
    },
    ClickedCancel: ($) => $.evolve({ editing: null }),
    PickedKind: ($, { kind }) => $.evolve({ draft: (draft) => ({ ...draft, kind }) }),
    Edited: ($, { field, value }) => $.evolve({ draft: (draft) => ({ ...draft, [field]: value }) }),
    ToggledHeadless: ($) =>
      $.evolve({ draft: (draft) => ({ ...draft, headless: !draft.headless }) }),
    ToggledDefault: ($) =>
      $.evolve({ draft: (draft) => ({ ...draft, defaultForAgents: !draft.defaultForAgents }) }),
    ToggledGrant: ($, { grant }) =>
      $.evolve({
        draft: (draft) => ({
          ...draft,
          grants: draft.grants.includes(grant)
            ? draft.grants.filter((one) => one !== grant)
            : [...draft.grants, grant],
        }),
      }),
    Submitted: ($) => {
      const { draft, editing, busy } = $.model
      if (busy || editing === null) return $.model
      if (draft.name.trim() === "") return $.evolve({ error: "Give the browser a name." })
      if (draft.kind === "remote" && draft.cdpUrl.trim() === "")
        return $.evolve({ error: "A remote browser needs its DevTools address." })
      return $.evolve({ busy: true, error: null }).run(
        SaveBrowser.make({ id: editing === "new" ? null : editing, draft }),
      )
    },
    SucceededSave: ($, { name }) =>
      $.evolve({ busy: false, editing: null })
        .run(ListBrowsers.make())
        .emit(SettingsSectionEvents.Noticed({ text: `Saved ${name}` })),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }).run(ListBrowsers.make()),
    ClickedRun: ($, { id, run }) => {
      const browser = $.model.browsers?.find((one) => one.id === id)
      return browser
        ? $.evolve({ error: null }).run(RunBrowser.make({ id, name: browser.name, run }))
        : $.model
    },
    SucceededRun: ($, { text }) =>
      $.run(ListBrowsers.make()).emit(SettingsSectionEvents.Noticed({ text })),
    ClickedDelete: ($, { id }) => $.evolve({ confirming: id }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmDelete: ($, { id, name }) =>
      $.evolve({ confirming: null, error: null }).run(DeleteBrowser.make({ id, name })),
    SucceededDelete: ($, { name }) =>
      $.run(ListBrowsers.make()).emit(SettingsSectionEvents.Noticed({ text: `Removed ${name}` })),
    ClickedCopy: ($, { id, name }) => $.run(CopyAddress.make({ id, name })),
    Copied: ($, { text }) => $.emit(SettingsSectionEvents.Noticed({ text })),
  },
  subscriptions: () => [
    Subscription.make("refresh", "5 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { draft } = model
    const input = (id: string, field: typeof Field.Type, value: string, placeholder: string) =>
      h.input
        .id(h.id(id))
        .class(fieldClass("font-mono"))
        .attr("autocomplete", "off")
        .attr("spellcheck", "false")
        .attr("placeholder", placeholder)
        .value(value)
        .on("input", ({ value: typed }) => M.Edited({ field, value: typed }))
    const launch = draft.kind === "launch"
    const form =
      model.editing !== null &&
      h.form
        .class("browser-form flex flex-col gap-3 border-t border-line pt-4")
        .attr("aria-label", model.editing === "new" ? "Add a browser" : `Edit ${draft.name}`)
        .on("submit", M.Submitted(), { preventDefault: true })
        .children(
          Segmented(h, {
            label: "Kind",
            items: [
              {
                label: "Launched by lasso",
                on: launch,
                message: M.PickedKind({ kind: "launch" }),
                key: "launch",
              },
              {
                label: "Remote",
                on: !launch,
                message: M.PickedKind({ kind: "remote" }),
                key: "remote",
              },
            ],
          }),
          FormRow(
            h,
            { label: "Name", for: h.id("name") },
            input("name", "name", draft.name, "research"),
          ),
          launch
            ? [
                FormRow(
                  h,
                  { label: "Proxy", for: h.id("proxy") },
                  input("proxy", "proxy", draft.proxy, "socks5://127.0.0.1:1080"),
                  Hint(
                    h,
                    "socks5://, socks4:// or http://host:port. Chromium cannot log in to a proxy: for one that needs a password, run a local forwarder (ssh -D 1080 host) and point this at it.",
                  ),
                ),
                FormRow(
                  h,
                  { label: "Bypass", for: h.id("bypass") },
                  input("bypass", "proxyBypass", draft.proxyBypass, "localhost;*.internal"),
                ),
                FormRow(
                  h,
                  { label: "Headless", key: "headless" },
                  Switch(h, {
                    on: draft.headless,
                    label: "Run without a window",
                    message: M.ToggledHeadless(),
                  }),
                ),
                FormRow(
                  h,
                  { label: "Extra flags", for: h.id("flags") },
                  h.textarea
                    .id(h.id("flags"))
                    .class(areaClass("font-mono"))
                    .attr("rows", "2")
                    .attr("spellcheck", "false")
                    .attr("placeholder", "--lang=en-US")
                    .value(draft.extraArgs)
                    .on("input", ({ value }) => M.Edited({ field: "extraArgs", value })),
                  Hint(h, "One Chromium flag a line."),
                ),
                FormRow(
                  h,
                  { label: "Idle stop", for: h.id("idle") },
                  h.input
                    .id(h.id("idle"))
                    .class(fieldClass("w-label font-mono"))
                    .attr("type", "number")
                    .attr("min", "0")
                    .value(draft.idleStopMinutes)
                    .on("input", ({ value }) => M.Edited({ field: "idleStopMinutes", value })),
                  Hint(h, "Minutes with no client before lasso stops it; 0 keeps it running."),
                ),
              ]
            : FormRow(
                h,
                { label: "DevTools URL", for: h.id("cdp") },
                input("cdp", "cdpUrl", draft.cdpUrl, "http://host:9222"),
                Hint(
                  h,
                  "A Chromium already running with --remote-debugging-port, reachable from here.",
                ),
              ),
          FormRow(
            h,
            { label: "Given to", key: "grants" },
            h.div.class("browser-grants flex flex-wrap gap-x-4 gap-y-2").children(
              ["agents", ...h.props.bots].map((grant) =>
                h.label
                  .key(grant)
                  .class("flex cursor-pointer items-center gap-2 text-13 text-strong")
                  .children(
                    h.input
                      .attr("type", "checkbox")
                      .class("accent-accent")
                      .checked(draft.grants.includes(grant))
                      .on("change", M.ToggledGrant({ grant })),
                    grant === "agents" ? "New agents" : grant,
                  ),
              ),
            ),
          ),
          FormRow(
            h,
            { label: "Default", key: "default" },
            Switch(h, {
              on: draft.defaultForAgents,
              label: "Default for new agents",
              hint: "Every new agent that names no browser gets this one.",
              message: M.ToggledDefault(),
            }),
          ),
          h.div.class("flex flex-wrap gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              pending: model.busy,
              label: model.busy ? "Saving…" : model.editing === "new" ? "Add browser" : "Save",
            }),
            Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedCancel()),
          ),
        )
    const browsers = model.browsers ?? []
    return PanelStack(
      h,
      Panel(
        h,
        {
          title: "Browsers",
          description:
            "Chromiums for agents and bots: launched by lasso with a profile of its own, or a remote one at its DevTools address.",
        },
        model.browsers === null
          ? model.error !== null
            ? FailedRead(h, model.error, M.Ticked())
            : Skeleton(h, { label: "Loading the browsers…", rows: 3 })
          : model.error !== null && ErrorLine(h, model.error),
        model.browsers === null
          ? false
          : browsers.length === 0
            ? Empty(h, "No browsers yet.")
            : Table(h, {
                hook: "browsers",
                label: "Browsers",
                rowHeader: true,
                columns: [
                  { label: "Name" },
                  { label: "State" },
                  { label: "Given to", wrap: true },
                  { label: "Actions", hidden: true },
                ],
                rows: browsers.map((browser) => ({
                  key: browser.id,
                  cells: [
                    h.div
                      .class("flex flex-col")
                      .children(
                        h.span.class("font-mono text-13 text-strong").children(browser.name),
                        Trunc(
                          h,
                          browser.kind === "remote"
                            ? `remote · ${browser.cdpUrl ?? ""}`
                            : `launched${browser.headless ? " · headless" : ""}${browser.proxy ? ` · via ${browser.proxy}` : ""}`,
                          "font-mono text-12 text-muted",
                        ),
                      ),
                    h.div.class("flex flex-col").children(
                      // A remote one is not lasso's to run: it answers at its address, or not.
                      browser.kind === "remote"
                        ? State(
                            h,
                            browser.reachable === true ? "running" : "error",
                            browser.reachable === true ? "Reachable" : "Not answering",
                          )
                        : State(
                            h,
                            browser.error !== null
                              ? "error"
                              : browser.running
                                ? "running"
                                : "quiet",
                            browser.running ? "Running" : "Stopped",
                          ),
                      browser.error !== null &&
                        h.span.class("browser-error text-12 text-bad").children(browser.error),
                    ),
                    h.span.class("text-13").children(grantsText(browser)),
                    model.confirming === browser.id
                      ? Confirm(h, {
                          question: `Remove ${browser.name}?`,
                          yes: "Remove",
                          confirm: M.ClickedConfirmDelete({ id: browser.id, name: browser.name }),
                          no: "Keep",
                          cancel: M.ClickedKeep(),
                        })
                      : h.span.class("flex flex-wrap items-center gap-3").children(
                          browser.kind === "launch" &&
                            Button(h, {
                              kind: "link",
                              label: browser.running ? "Stop" : "Start",
                              ariaLabel: `${browser.running ? "Stop" : "Start"} ${browser.name}`,
                            }).on(
                              "click",
                              M.ClickedRun({
                                id: browser.id,
                                run: browser.running ? "stop" : "start",
                              }),
                            ),
                          Button(h, {
                            kind: "link",
                            label: "Copy address",
                            ariaLabel: `Copy ${browser.name}'s address`,
                          }).on("click", M.ClickedCopy({ id: browser.id, name: browser.name })),
                          Button(h, {
                            kind: "link",
                            label: "Edit",
                            ariaLabel: `Edit ${browser.name}`,
                          }).on("click", M.ClickedEdit({ id: browser.id })),
                          Button(h, {
                            kind: "link",
                            label: "Remove",
                            ariaLabel: `Remove ${browser.name}`,
                          }).on("click", M.ClickedDelete({ id: browser.id })),
                        ),
                  ],
                })),
              }),
        form,
        model.editing === null &&
          h.div.children(Button(h, { label: "Add a browser" }).on("click", M.ClickedAdd())),
      ),
    )
  },
})
