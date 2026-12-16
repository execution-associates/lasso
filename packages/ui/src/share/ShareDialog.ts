import { Command, UiSchema, Subscription } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { Modal } from "../ui/Modal.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Switch } from "../ui/Switch.ts"

const S = Schema.String,
  B = Schema.Boolean,
  strings = Schema.Array(S)
const draft = {
  account: S,
  host: S,
  visibility: S,
  people: Schema.Record(S, S),
  anonymousWrite: B,
  pushAnonymous: B,
}
const Share = Schema.Struct({
  ...draft,
  id: S,
  url: S,
  revision: Schema.optionalKey(S),
  skipped: Schema.optionalKey(strings),
  status: S,
  error: Schema.NullOr(S),
  held: Schema.Number,
  viewers: strings,
  opened: strings,
})
const Data = Schema.Struct({
  failures: Schema.optionalKey(Schema.Array(Schema.Struct({ page_id: S, reason: S }))),
  accounts: Schema.Array(Schema.Struct({ id: S, label: S, access: B })),
  hosts: Schema.Array(
    Schema.Struct({
      account: S,
      host: S,
      zone: S,
      slug: Schema.NullOr(S),
      sender: Schema.NullOr(S),
    }),
  ),
  shares: Schema.Array(Share),
  local: B,
})
export const ShareMessage = UiSchema.TaggedEnum({
  Open: {},
  Refresh: {},
  Refreshed: { data: Data },
  Close: {},
  Loaded: { data: Data },
  Fail: { error: S },
  Change: { field: S, value: S },
  Toggle: { field: Schema.Literals(["anonymousWrite", "pushAnonymous"]) },
  Save: { action: S, email: Schema.optionalKey(S) },
  Copy: { url: S },
  Copied: {},
})
const M = ShareMessage
export const loadShares = Command.make(
  "share/request",
  {
    args: {
      page: S,
      id: S,
      action: S,
      revision: Schema.optionalKey(Schema.NullOr(S)),
      email: Schema.optionalKey(S),
      config: Schema.Struct(draft),
    },
  },
  (input) =>
    Effect.promise(async () => {
      if (input.action !== "load" && input.action !== "refresh") {
        const result = await request("POST", "/api/shares", input)
        if (!result.ok) return M.Fail({ error: result.reason })
      }
      const answer = await request("GET", "/api/shares?page=" + encodeURIComponent(input.page))
      if (!answer.ok) return M.Fail({ error: answer.reason })
      try {
        return (input.action === "refresh" ? M.Refreshed : M.Loaded)({
          data: Schema.decodeUnknownSync(Data)(answer.body),
        })
      } catch {
        return M.Fail({ error: "Could not read sharing settings." })
      }
    }),
)
const Copy = Command.make("share/copy", { args: { url: S } }, ({ url }) =>
  Effect.promise(async () => {
    try {
      await navigator.clipboard.writeText(url)
      return M.Copied()
    } catch {
      return M.Fail({ error: "Select the link and copy it." })
    }
  }),
)
const blank = {
  host: "",
  account: "",
  people: {},
  visibility: "private",
  anonymousWrite: false,
  pushAnonymous: false,
}
const initialDraft = (data: typeof Data.Type, id: string) => {
  const host = data.hosts.find((h) => !h.slug)
  return (
    data.shares.find((r) => r.id === id) ?? {
      ...blank,
      account: host?.account ?? "",
      host: host?.host ?? "",
    }
  )
}

export const ShareDialog = Html.component({
  name: "ShareDialog",
  props: Schema.Struct({ page: S, id: S, title: S, address: B }),
  message: M,
  restore: false,
  model: Schema.Struct({
    open: B,
    busy: S,
    error: S,
    copied: B,
    email: S,
    role: S,
    subdomain: S,
    data: Schema.NullOr(Data),
    draft: Schema.Struct(draft),
  }),
}).make({
  init: ($) =>
    $.set({
      open: false,
      busy: "load",
      error: "",
      copied: false,
      email: "",
      role: "view",
      subdomain: "",
      data: null,
      draft: blank,
    }).run(loadShares.make({ page: $.props.page, id: $.props.id, action: "load", config: blank })),
  update: {
    Refresh: ($) =>
      $.props.address || $.model.busy
        ? $.model
        : $.run(
            loadShares.make({
              page: $.props.page,
              id: $.props.id,
              action: "refresh",
              config: blank,
            }),
          ),
    Refreshed: ($, { data }) => {
      if ($.model.busy) return $.model
      if (!$.model.open) return $.evolve({ data, error: "" })
      const prior = $.model.data?.shares.find((r) => r.id === $.props.id),
        current = data.shares.find((r) => r.id === $.props.id)
      if (current?.revision !== prior?.revision)
        return $.evolve({
          data,
          draft: initialDraft(data, $.props.id),
          email: "",
          subdomain: "",
          error: "Sharing changed. Review the current settings.",
        })
      return $.evolve({
        data,
        error: current?.error ?? data.failures?.find((r) => r.page_id === $.props.id)?.reason ?? "",
      })
    },
    Open: ($) => {
      const { data, busy } = $.model
      if (busy) return $.evolve({ open: true })
      if (!data)
        return $.evolve({ open: true, busy: "load", error: "" }).run(
          loadShares.make({ page: $.props.page, id: $.props.id, action: "load", config: blank }),
        )
      return $.evolve({
        open: true,
        copied: false,
        subdomain: "",
        email: "",
        draft: initialDraft(data, $.props.id),
        error:
          data.shares.find((r) => r.id === $.props.id)?.error ??
          data.failures?.find((r) => r.page_id === $.props.id)?.reason ??
          "",
      })
    },
    Close: ($) => $.evolve({ open: false }),
    Fail: ($, { error }) => $.evolve({ busy: "", error }),
    Loaded: ($, { data }) => {
      const current = data.shares.find((r) => r.id === $.props.id)
      return $.evolve({
        data,
        busy: "",
        email: "",
        subdomain: "",
        draft: initialDraft(data, $.props.id),
        error: current?.error ?? data.failures?.find((r) => r.page_id === $.props.id)?.reason ?? "",
      })
    },
    Change: ($, { field, value }) => {
      if (field === "email" || field === "role" || field === "subdomain")
        return $.evolve({ [field]: value })
      const d = $.model.draft
      return $.evolve({
        draft: {
          ...d,
          [field]: value,
          ...(field === "host"
            ? { account: $.model.data?.hosts.find((h) => h.host === value)?.account ?? "" }
            : {}),
        },
      })
    },
    Toggle: ($, { field }) =>
      $.evolve({ draft: { ...$.model.draft, [field]: !$.model.draft[field] } }),
    Save: ($, { action, email }) => {
      const { busy, draft, data, role, subdomain } = $.model
      if (busy) return $.model
      const people = { ...draft.people },
        zone = data?.hosts.find((h) => h.host === draft.host)?.zone
      if (action === "invite") {
        if (!$.model.email.trim()) return $.evolve({ error: "Enter an email address." })
        people[$.model.email.trim().toLowerCase()] = role
      }
      if (email && action !== "resend") delete people[email]
      const config = {
        ...draft,
        people,
        host: subdomain.trim() ? subdomain.trim().toLowerCase() + "." + zone : draft.host,
      }
      return $.evolve({ busy: action + (email ?? ""), error: "" }).run(
        loadShares.make({
          page: $.props.page,
          id: $.props.id,
          revision: data?.shares.find((r) => r.id === $.props.id)?.revision ?? null,
          action: action === "invite" ? "save" : action,
          ...(email ? { email } : {}),
          config,
        }),
      )
    },
    Copy: ($, { url }) => $.evolve({ busy: "copy" }).run(Copy.make({ url })),
    Copied: ($) => $.evolve({ copied: true, busy: "" }),
  },
  subscriptions: () => [
    Subscription.make("share-presence", "4 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.Refresh()),
      ),
    ),
  ],
  view: (h, m) => {
    const { draft: d, data } = m,
      current = data?.shares.find((r) => r.id === h.props.id),
      busy = !!m.busy || current?.status === "deleting",
      hosts = data?.hosts.filter((h) => !h.slug) ?? [],
      selected = data?.hosts.find((h) => h.host === d.host)
    const note = (text: string) => h.p.class("text-12 text-muted").children(text)
    const settings = h.a
      .class("text-13 text-accent hover:underline")
      .attr("href", "/settings/cloudflare")
      .children("Settings › Cloudflare")
    const save = (action: string) => M.Save({ action })
    const count = Object.keys(current?.people ?? {}).length
    const audience =
      current?.visibility === "public"
        ? "Public"
        : current?.visibility === "people"
          ? `${count} ${count === 1 ? "person" : "people"}`
          : "Private"
    const state =
      current?.status === "failed"
        ? "Publish failed"
        : current?.status === "deleting"
          ? "Unsharing…"
          : current?.status === "pending"
            ? "Publishing…"
            : "Shared"
    const label = current ? `${state} · ${audience}` : m.error && !data ? "Check sharing" : "Share"
    return h.div.class("contents").children(
      h.button
        .class(
          "grid h-6 flex-none cursor-pointer place-items-center rounded-control border border-transparent px-2 text-12 hover:border-faint hover:text-accent",
          current?.visibility === "public" || current?.status === "failed"
            ? "text-warn"
            : "text-muted",
        )
        .attr("type", "button")
        .attr("aria-label", label)
        .attr("aria-haspopup", "dialog")
        .on("click", M.Open())
        .children(label),
      Modal(h, {
        key: "share-" + h.props.id,
        open: m.open && m.busy !== "load",
        onClose: M.Close(),
        popupClass: "flex max-h-5/6 flex-col gap-4 overflow-y-auto p-panel text-13",
        content: (dialog) => [
          h.div
            .class("flex items-center justify-between gap-3")
            .children(
              dialog
                .title(h.h2.class("truncate-1 text-16 font-medium text-strong"))
                .children("Share " + h.props.title),
              Button(h, { label: "Close", kind: "quiet" }).on("click", M.Close()),
            ),
          m.error && h.p.class("wrap-anywhere text-bad").attr("role", "alert").children(m.error),
          h.props.address
            ? note("Address Pages cannot be shared. Open an HTML file or folder.")
            : !data
              ? busy && note("Loading…")
              : !hosts.length && !current
                ? h.div
                    .class("flex flex-col gap-2")
                    .children(
                      note(
                        data.accounts.length
                          ? "Set up a share host on a Cloudflare account."
                          : "Add a Cloudflare account to share this Page.",
                      ),
                      settings,
                    )
                : h.div.class("flex min-w-0 flex-col gap-4").children(
                    current
                      ? h.div.class("flex flex-col gap-2").children(
                          h.div.class("flex items-center gap-2").children(
                            h.input
                              .class(fieldClass())
                              .attr("aria-label", "Page link")
                              .attr("readonly", "")
                              .value(current.url),
                            Button(h, {
                              label: m.copied ? "Copied" : "Copy link",
                              pending: m.busy === "copy",
                            })
                              .disabled(!!m.busy)
                              .on("click", M.Copy({ url: current.url })),
                          ),
                          current.skipped?.length
                            ? note("Skipped · " + current.skipped.join(", "))
                            : false,
                          note(
                            [
                              current.status === "deleting"
                                ? "Unsharing…"
                                : current.status === "live"
                                  ? "Published"
                                  : current.status === "failed"
                                    ? "Publish failed"
                                    : "Publishing…",
                              current.viewers.length
                                ? "Viewing now · " + current.viewers.join(", ")
                                : "No viewers",
                              current.held ? `${current.held} anonymous events held` : "",
                            ]
                              .filter(Boolean)
                              .join(" · "),
                          ),
                        )
                      : h.div.class("flex flex-col gap-2").children(
                          h.label.class("flex flex-col gap-1").children(
                            "Host",
                            h.select
                              .class(fieldClass())
                              .value(d.host)
                              .on("change", ({ value }) => M.Change({ field: "host", value }))
                              .children(
                                hosts.map((host) =>
                                  h.option
                                    .attr("value", host.host)
                                    .children(
                                      `${data.accounts.find((a) => a.id === host.account)?.label ?? host.account} · ${host.host}`,
                                    ),
                                ),
                              ),
                          ),
                          data.local &&
                            h.div.class("flex items-center gap-2").children(
                              h.input
                                .class(fieldClass())
                                .attr("placeholder", "Optional subdomain")
                                .attr("aria-label", "Dedicated subdomain")
                                .value(m.subdomain)
                                .on("input", ({ value }) =>
                                  M.Change({ field: "subdomain", value }),
                                ),
                              "." + selected?.zone,
                            ),
                          note(
                            data.local
                              ? "Leave blank for the shared host. Check the folder for private files before sharing."
                              : "Only configured hosts are available here. Set up a subdomain from local lasso.",
                          ),
                        ),
                    h.div.class("flex flex-col gap-2").children(
                      h.div
                        .class("flex gap-1")
                        .attr("role", "group")
                        .attr("aria-label", "Visibility")
                        .children(
                          ["Private", "People", "Public"].map((label) => {
                            const button = Button(h, {
                              label,
                              pressed: d.visibility === label.toLowerCase(),
                            }).on(
                              "click",
                              M.Change({ field: "visibility", value: label.toLowerCase() }),
                            )
                            return d.visibility !== "people" && d.visibility === label.toLowerCase()
                              ? dialog.initialFocus(button)
                              : button
                          }),
                        ),
                      note(
                        d.visibility === "private"
                          ? "Only you can open this Page in lasso."
                          : d.visibility === "people"
                            ? "Only invited people can open the link."
                            : "Anyone with the link can view the Page and send events.",
                      ),
                    ),
                    d.visibility !== "private" &&
                      h.div.class("flex flex-col gap-2 border-t border-line pt-3").children(
                        !selected?.sender &&
                          h.div.children(
                            note(
                              "This host can’t send invitations. Enable Email Sending and verify DNS in Cloudflare.",
                            ),
                            settings,
                          ),
                        h.form
                          .class("flex gap-2")
                          .on("submit", save("invite"), { preventDefault: true })
                          .children(
                            (d.visibility === "people" ? dialog.initialFocus(h.input) : h.input)
                              .class(fieldClass())
                              .attr("type", "email")
                              .attr("aria-label", "Email")
                              .attr("placeholder", "Email address")
                              .value(m.email)
                              .on("input", ({ value }) => M.Change({ field: "email", value })),
                            h.select
                              .class(fieldClass("max-w-20"))
                              .attr("aria-label", "Permission")
                              .value(m.role)
                              .on("change", ({ value }) => M.Change({ field: "role", value }))
                              .children(
                                h.option.attr("value", "view").children("View"),
                                h.option.attr("value", "edit").children("Edit"),
                              ),
                            Button(h, {
                              label: "Invite",
                              type: "submit",
                              pending: m.busy === "invite",
                            }).disabled(busy || !selected?.sender),
                          ),
                        Object.entries(d.people).map(([email, role]) =>
                          h.div.class("flex items-center gap-2").children(
                            h.span.class("min-w-0 flex-1 wrap-anywhere").children(email),
                            note(
                              `${role} · ${current?.opened.includes(email) ? "Opened" : "Unopened"}`,
                            ),
                            Button(h, {
                              label: "Send again",
                              kind: "quiet",
                              pending: m.busy === "resend" + email,
                            })
                              .disabled(busy || !selected?.sender)
                              .on("click", M.Save({ action: "resend", email })),
                            Button(h, {
                              label: "Remove",
                              kind: "quiet",
                              pending: m.busy === "save" + email,
                            })
                              .disabled(busy)
                              .on("click", M.Save({ action: "save", email })),
                          ),
                        ),
                      ),
                    d.visibility === "public" &&
                      h.div.class("flex flex-col gap-3 border-t border-line pt-3").children(
                        Switch(h, {
                          label: "Allow anonymous edits",
                          hint: "A stranger can change or delete shared data.",
                          on: d.anonymousWrite,
                          message: M.Toggle({ field: "anonymousWrite" }),
                        }),
                        Switch(h, {
                          label: "Send anonymous events to the agent",
                          hint: "A stranger can put text directly into the agent’s session.",
                          on: d.pushAnonymous,
                          message: M.Toggle({ field: "pushAnonymous" }),
                        }),
                      ),
                    h.div
                      .class("flex flex-wrap justify-end gap-2 border-t border-line pt-3")
                      .children(
                        current &&
                          Button(h, {
                            kind: "danger",
                            label: "Unshare",
                            pending: m.busy === "remove",
                          })
                            .disabled(busy)
                            .on("click", save("remove")),
                        current &&
                          Button(h, {
                            kind: "quiet",
                            label: "Sign everyone out",
                            pending: m.busy === "signout",
                          })
                            .disabled(busy)
                            .on("click", save("signout")),
                        Button(h, {
                          label:
                            current?.status === "deleting"
                              ? "Unsharing…"
                              : m.busy === "save"
                                ? "Saving…"
                                : current
                                  ? "Save changes"
                                  : "Share",
                          kind: "primary",
                          pending: m.busy === "save",
                        })
                          .disabled(busy)
                          .on("click", save("save")),
                      ),
                  ),
        ],
      }),
    )
  },
})
