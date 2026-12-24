import { shareErrors, shareErrorText } from "@throne/protocol"
import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Stream, Schema } from "effect"
import { request } from "../api.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { SettingsSectionEvents } from "./events.ts"
import { ServerPanel } from "./ServerPanel.ts"
import { count, OpenRow, Setting, SettingRows, unread } from "./Setting.ts"
const S = Schema.String,
  strings = Schema.Array(S)
const Accounts = Schema.Array(Schema.Struct({ id: S, label: S, access: Schema.Boolean }))
const Choices = Schema.Array(Schema.Struct({ id: S, name: S }))
const Report = Schema.Struct({
  warnings: strings,
  missing: strings,
  zones: Schema.Array(Schema.Struct({ name: S, missing: strings, mail: Schema.optionalKey(S) })),
})
const Row = Schema.Struct({
  page: S,
  doc: Schema.optionalKey(S),
  id: S,
  slug: S,
  title: Schema.optionalKey(Schema.NullOr(S)),
  path: Schema.optionalKey(S),
  host: S,
  url: S,
  visibility: S,
  people: Schema.Number,
  status: S,
  agentGone: Schema.optionalKey(Schema.Boolean),
  error: Schema.NullOr(S),
  published: Schema.NullOr(Schema.Number),
})
const All = Schema.Array(Row)
export const CloudflareMessage = UiSchema.TaggedEnum({
  Loaded: { all: All, accounts: Accounts, local: Schema.Boolean, hosts: strings },
  Removed: { warnings: strings },
  Found: { choices: Choices },
  Checked: { id: S, report: Report },
  Failed: { error: S },
  Edit: { field: S, value: S },
  Noticed: { text: S },
  Submit: { action: S, id: Schema.optionalKey(S), host: Schema.optionalKey(S) },
})
const M = CloudflareMessage
export const Run = Command.make(
  "cloudflare/account",
  { args: { action: S, id: S, label: S, token: S, host: S, doc: Schema.optionalKey(S) } },
  (args) =>
    Effect.promise(async () => {
      try {
        if (args.action !== "load") {
          const response =
            args.action === "unshare" || args.action === "forget"
              ? await request("POST", "/api/shares", {
                  action: args.action === "unshare" ? "remove" : "forget",
                  ...(args.doc ? { doc: args.doc } : { page: args.label }),
                  id: args.id,
                  slug: args.host,
                })
              : args.action === "setup"
                ? await request("POST", "/api/shares", {
                    action: "setup",
                    config: { account: args.id, host: args.host },
                  })
                : await request("POST", "/api/cloudflare", args)
          if (!response.ok)
            return M.Failed({
              error: response.status === 0 ? shareErrors.offline : shareErrorText(response.reason),
            })
          if (args.action === "remove")
            return M.Removed({
              warnings:
                Schema.decodeUnknownSync(Schema.Struct({ warnings: Schema.optionalKey(strings) }))(
                  response.body,
                ).warnings ?? [],
            })
          if (args.action === "inspect")
            return M.Checked({
              id: args.id,
              report: Schema.decodeUnknownSync(Report)(response.body),
            })
          if (args.action === "find")
            return M.Found({ choices: Schema.decodeUnknownSync(Choices)(response.body) })
        }
        const result = await request("GET", "/api/shares")
        if (!result.ok)
          return M.Failed({
            error: result.status === 0 ? shareErrors.offline : shareErrorText(result.reason),
          })
        const data = Schema.decodeUnknownSync(
          Schema.Struct({
            all: Schema.Array(Schema.Unknown),
            accounts: Accounts,
            local: Schema.Boolean,
            hosts: Schema.Array(Schema.Struct({ host: S })),
          }),
        )(result.body)
        return M.Loaded({
          ...data,
          all: data.all.flatMap((value) => {
            const row = Schema.decodeUnknownOption(Row)(value)
            return row._tag === "Some" ? [row.value] : []
          }),
          hosts: data.hosts.map((h) => h.host),
        })
      } catch {
        return M.Failed({ error: shareErrors.settings })
      }
    }),
)
const empty = { id: "", label: "", token: "", host: "" }
export const CloudflarePanel = Html.component({
  name: "CloudflarePanel",
  restore: false,
  props: Schema.Struct({ open: OpenRow }),
  message: M,
  events: SettingsSectionEvents,
  model: Schema.Struct({
    all: All,
    accounts: Accounts,
    local: Schema.NullOr(Schema.Boolean),
    hosts: strings,
    token: S,
    id: S,
    label: S,
    busy: S,
    error: S,
    choices: Choices,
    warnings: strings,
    reports: Schema.Record(S, Report),
  }),
}).make({
  init: ($) =>
    $.set({
      all: [],
      accounts: [],
      local: null,
      hosts: [],
      id: "",
      label: "",
      token: "",
      error: "",
      busy: "initial",
      choices: [],
      reports: {},
      warnings: [],
    }).run(Run.make({ ...empty, action: "load" })),
  subscriptions: ({ model }) => [
    model.all.some((row) => row.status === "deleting") &&
      Subscription.make("deleting", "4 seconds", (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => M.Submit({ action: "load" })),
        ),
      ),
  ],
  update: {
    Loaded: ($, { all, accounts, local, hosts }) =>
      $.evolve({
        all,
        accounts,
        local,
        hosts,
        busy: "",
        ...($.model.busy === "save" ? { choices: [], token: "", id: "", label: "" } : {}),
      }),
    Removed: ($, { warnings }) =>
      $.evolve({ warnings, busy: "load" }).run(Run.make({ ...empty, action: "load" })),
    Found: ($, { choices }) =>
      $.evolve({
        choices,
        busy: "",
        id: choices[0]?.id ?? "",
        label: choices[0]?.name ?? "",
        error: choices.length ? "" : shareErrors.noAccounts,
      }),
    Checked: ($, { id, report }) =>
      $.evolve({ busy: "", reports: { ...$.model.reports, [id]: report } }),
    Failed: ($, { error }) => $.evolve({ error, busy: "" }),
    Edit: ($, { field, value }) =>
      $.evolve({
        [field]: value,
        ...(field === "token"
          ? { choices: [], id: "", label: "" }
          : field === "id"
            ? { label: $.model.choices.find((a) => a.id === value)?.name ?? "" }
            : {}),
      }),
    // Throne's own Cloudflare token was saved: the Access account may have changed with it.
    Noticed: ($, { text }) =>
      $.run(Run.make({ ...empty, action: "load" })).emit(SettingsSectionEvents.Noticed({ text })),
    Submit: ($, { action, id, host }) => {
      if ($.model.busy) return $.model
      const share =
        action === "unshare" || action === "forget"
          ? $.model.all.find((s) => s.slug === host)
          : undefined
      return $.evolve({ busy: action + (host ?? id ?? ""), error: "" }).run(
        Run.make({
          action,
          id: id ?? $.model.id,
          host: host ?? "",
          label: share ? (share.doc ? "" : share.page) : $.model.label,
          ...(share?.doc ? { doc: share.doc } : {}),
          token: action === "find" || action === "save" ? $.model.token : "",
        }),
      )
    },
  },
  view: (h, m) =>
    SettingRows(
      h,
      Setting(
        h,
        {
          section: "connections",
          row: "cloudflare",
          open: h.props.open,
          summary:
            m.local === null
              ? unread(m.error || null)
              : m.accounts.length === 0
                ? "Not set up"
                : `${count(m.accounts.length, "account")}${m.hosts.length === 0 ? "" : ", sharing ready"}`,
          title: "Cloudflare",
          description: "Accounts for Access and sharing.",
        },
        m.error &&
          h.p.class("text-13 text-bad").attr("role", "alert").children(shareErrorText(m.error)),
        ...m.warnings.map((warning) =>
          h.p.class("text-13 text-bad").attr("role", "alert").children(warning),
        ),
        m.busy === "initial" && h.p.class("text-12 text-muted").children("Checking Cloudflare…"),
        m.local === false &&
          !m.busy &&
          h.p.class("text-13 text-muted").children("Open throne locally to manage accounts."),
        ...m.accounts.map((a) => {
          const report = m.reports[a.id]
          return h.div.class("flex flex-col gap-2 border-b border-line pb-3").children(
            h.div.class("flex flex-wrap items-center gap-2").children(
              h.div
                .class("mr-auto min-w-0")
                .children(
                  h.h3
                    .class("text-13 font-medium text-strong")
                    .children(a.label, a.access ? " · Access" : ""),
                  h.p.class("font-mono text-12 text-muted wrap-anywhere").children(a.id),
                ),
              m.local &&
                Button(h, {
                  label: "Check permissions",
                  ariaLabel: `Check permissions for ${a.label} (${a.id})`,
                  pending: m.busy === "inspect" + a.id,
                })
                  .disabled(!!m.busy)
                  .on("click", M.Submit({ action: "inspect", id: a.id })),
              m.local &&
                !a.access &&
                Button(h, {
                  label: "Remove",
                  ariaLabel: `Remove ${a.label} (${a.id})`,
                  kind: "quiet",
                  pending: m.busy === "remove" + a.id,
                })
                  .disabled(!!m.busy)
                  .on("click", M.Submit({ action: "remove", id: a.id })),
            ),
            report?.warnings.map((text) => h.p.class("text-13 text-muted").children(text)) ?? [],
            report?.missing.map((text) => h.p.class("text-13 text-bad").children(text)) ?? [],
            report?.zones.map((zone) => {
              const host = "share." + zone.name
              return h.div.class("flex flex-wrap items-center gap-3 text-13").children(
                h.div.class("min-w-0 flex-1").children(
                  h.p.class("text-strong").children(host, m.hosts.includes(host) ? " · Ready" : ""),
                  zone.missing.map((text) => h.p.class("text-bad").children(text)),
                  h.p.class("text-12 text-muted").children(zone.mail ?? "Email Sending is ready."),
                ),
                Button(h, {
                  label: m.hosts.includes(host) ? "Update Worker" : "Set up Worker",
                  pending: m.busy === "setup" + host,
                })
                  .disabled(!!m.busy || !!report.missing.length || !!zone.missing.length)
                  .on("click", M.Submit({ action: "setup", id: a.id, host })),
              )
            }) ?? [],
          )
        }),
        m.local &&
          h.form
            .class("flex flex-col gap-3")
            .on("submit", M.Submit({ action: m.choices.length ? "save" : "find" }), {
              preventDefault: true,
            })
            .children(
              h.label.class("flex flex-col gap-1 text-13").children(
                "Add or update a sharing token",
                h.input
                  .class(fieldClass())
                  .disabled(!!m.busy)
                  .attr("type", "password")
                  .attr("autocomplete", "new-password")
                  .attr("placeholder", "API token, op://… or env:NAME")
                  .value(m.token)
                  .on("input", ({ value }) => M.Edit({ field: "token", value })),
              ),
              m.choices.length > 0 &&
                h.div.class("flex flex-wrap gap-2").children(
                  h.select
                    .class(fieldClass())
                    .attr("aria-label", "Account")
                    .disabled(!!m.busy)
                    .value(m.id)
                    .on("change", ({ value }) => M.Edit({ field: "id", value }))
                    .children(
                      m.choices.map((c) =>
                        h.option.attr("value", c.id).children(`${c.name} · ${c.id}`),
                      ),
                    ),
                  h.input
                    .class(fieldClass())
                    .attr("aria-label", "Label")
                    .disabled(!!m.busy)
                    .value(m.label)
                    .on("input", ({ value }) => M.Edit({ field: "label", value })),
                ),
              h.div.children(
                Button(h, {
                  kind: "primary",
                  type: "submit",
                  pending: m.busy === "save" || m.busy === "find",
                  label: m.choices.length ? "Save account" : "Find accounts",
                }).disabled(!!m.busy || !m.token.trim()),
              ),
            ),
        h.div.class("flex flex-col gap-3 border-t border-line pt-3").children(
          h.h3.class("text-13 font-medium text-strong").children("For bots' own Access apps"),
          ServerPanel(h, {
            props: { parts: ["cloudflare"] },
            onEmit: { Noticed: ({ text }) => M.Noticed({ text }), Changed: () => undefined },
          }),
        ),
      ),
      Setting(
        h,
        {
          section: "connections",
          row: "shares",
          open: h.props.open,
          summary:
            m.local === null
              ? unread(m.error || null)
              : m.all.length === 0
                ? "None"
                : `${m.all.length} shared`,
          title: "Shared Pages and Docs",
          actions: [
            Button(h, { kind: "quiet", label: "Refresh", pending: m.busy === "load" })
              .disabled(!!m.busy)
              .on("click", M.Submit({ action: "load" })),
          ],
        },
        m.local !== null &&
          !m.all.length &&
          !m.busy &&
          h.p.class("text-13 text-muted").children("No shared Pages or Docs."),
        ...m.all.map((r) =>
          h.div
            .key(r.slug)
            .class("flex flex-wrap items-center gap-3 border-b border-line pb-3 text-13")
            .children(
              h.div
                .class("min-w-0 flex-1 wrap-anywhere")
                .children(
                  h.h3
                    .class("font-medium text-strong")
                    .children(
                      r.title?.trim() || r.path?.split("/").filter(Boolean).at(-1) || r.url,
                      " · ",
                      r.doc ? "Doc" : r.page,
                    ),
                  h.a
                    .class("text-accent hover:underline")
                    .attr("href", r.url)
                    .attr("target", "_blank")
                    .attr("rel", "noreferrer")
                    .children(r.url),
                  h.p
                    .class("text-12 text-muted")
                    .children(
                      `${r.visibility} · ${r.people} invited · ${r.status} · ${r.published ? "Last published " + new Date(r.published).toLocaleString() : "Never published"}`,
                    ),
                  r.agentGone &&
                    h.p
                      .class("text-warn")
                      .children("The agent is gone. Events are held until it returns."),
                  r.error && h.p.class("text-bad").children(shareErrorText(r.error)),
                  r.status === "deleting" &&
                    h.p
                      .class("text-bad")
                      .children(
                        r.doc
                          ? "Forgetting stops retries. The Doc and guest access may remain at Cloudflare."
                          : "Forgetting stops retries. The Page, files and guest access may remain at Cloudflare.",
                      ),
                ),
              r.status === "deleting" &&
                h.details.children(
                  h.summary.class("cursor-pointer").children("Stop retries…"),
                  Button(h, {
                    kind: "danger",
                    label: "Forget it here",
                    pending: m.busy === "forget" + r.slug,
                  })
                    .disabled(!!m.busy)
                    .on("click", M.Submit({ action: "forget", id: r.id, host: r.slug })),
                ),
              Button(h, {
                kind: "danger",
                label: "Unshare",
                ariaLabel: `Unshare ${r.title || r.url} (${r.doc ? "Doc" : r.page})`,
                pending: m.busy === "unshare" + r.slug,
              })
                .disabled(!!m.busy || r.status === "deleting")
                .on("click", M.Submit({ action: "unshare", id: r.id, host: r.slug })),
            ),
        ),
      ),
    ),
})
