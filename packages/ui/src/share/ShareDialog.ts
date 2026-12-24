import { shareErrors, shareErrorText } from "@throne/protocol"
import { Component, Command, UiSchema, Subscription } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { docsChanged } from "../docs/client.ts"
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
  shortUrl: Schema.optionalKey(S),
  revision: Schema.optionalKey(S),
  skipped: Schema.optionalKey(strings),
  status: S,
  error: Schema.NullOr(S),
  held: Schema.Number,
  viewers: strings,
  opened: strings,
})
const Data = Schema.Struct({
  canShare: Schema.optionalKey(B),
  folder: Schema.optionalKey(B),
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
  Fail: { error: S, refresh: Schema.optionalKey(B) },
  Change: { field: S, value: S },
  Permission: { email: S, value: S },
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
      page: Schema.optionalKey(S),
      doc: Schema.optionalKey(S),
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
        if (!result.ok)
          return M.Fail({
            error: result.status === 0 ? shareErrors.offline : shareErrorText(result.reason),
          })
        if (input.doc) docsChanged()
      }
      const answer = await request(
        "GET",
        `/api/shares?${new URLSearchParams(input.doc ? { doc: input.doc } : { page: input.page ?? "", id: input.id })}`,
      )
      if (!answer.ok)
        return M.Fail({
          refresh: input.action === "refresh",
          error: answer.status === 0 ? shareErrors.offline : shareErrorText(answer.reason),
        })
      try {
        return (input.action === "refresh" ? M.Refreshed : M.Loaded)({
          data: Schema.decodeUnknownSync(Data)(answer.body),
        })
      } catch {
        return M.Fail({ error: shareErrors.settings, refresh: input.action === "refresh" })
      }
    }),
)
export const Copy = Command.make("share/copy", { args: { url: S } }, ({ url }) =>
  Effect.promise(async () => {
    try {
      await navigator.clipboard.writeText(url)
      return M.Copied()
    } catch {
      return M.Fail({ error: shareErrors.copy })
    }
  }),
)
const pendingEmail = "Choose Invite to add this email address, or clear it before saving."
const blank = {
  host: "",
  account: "",
  people: {},
  visibility: "private",
  anonymousWrite: false,
  pushAnonymous: false,
}
const audience = <T extends typeof blank>(draft: T) =>
  draft.visibility === "public" ? draft : { ...draft, anonymousWrite: false, pushAnonymous: false }
const initialDraft = (data: typeof Data.Type, id: string) => {
  const host = data.hosts.find((h) => !h.slug)
  return audience(
    data.shares.find((r) => r.id === id) ?? {
      ...blank,
      account: host?.account ?? "",
      host: host?.host ?? "",
    },
  )
}

const serverError = (data: typeof Data.Type | null, id: string) =>
  data?.shares.find((r) => r.id === id)?.error ??
  data?.failures?.find((r) => r.page_id === id)?.reason ??
  ""

export function shareRefresh(
  previous: typeof Data.Type | null,
  data: typeof Data.Type,
  id: string,
  error: string,
) {
  const prior = previous?.shares.find((r) => r.id === id),
    current = data.shares.find((r) => r.id === id)
  const next = serverError(data, id)
  if (prior?.status === "deleting" && !current)
    return { draft: initialDraft(data, id), error: next }
  if (prior?.status !== "deleting" && current?.revision !== prior?.revision)
    return { draft: initialDraft(data, id), email: "", subdomain: "", error: shareErrors.changed }
  return { error: next === serverError(previous, id) ? error : next }
}

const pageProps = Schema.Struct({ page: S, id: S, title: S, address: B })
export const docShareTrigger = (id: string) => `doc-share-${id}`
const shareTarget = ({ page, id }: { page?: string; id: string }) =>
  page === undefined ? { doc: id, id } : { page, id }
const sharing = new EventTarget()
const showShare = Command.make("share/show", { args: pageProps.fields }, (props) =>
  Effect.sync(() => {
    sharing.dispatchEvent(new CustomEvent("open", { detail: props }))
    return Component.noop
  }),
)
const closedShare = Command.make("share/closed", { args: { page: S } }, ({ page }) =>
  Effect.sync(() => {
    sharing.dispatchEvent(new CustomEvent("close", { detail: page }))
    return Component.noop
  }),
)
const HostMessage = UiSchema.TaggedEnum({ Show: { target: pageProps }, Hide: {} })
export const ShareHost = Html.component({
  name: "ShareHost",
  props: Schema.Struct({ page: S }),
  model: Schema.NullOr(pageProps),
  message: HostMessage,
  restore: false,
}).make({
  init: () => null,
  subscriptions: ({ props }) => [
    Subscription.make("share-open", props.page, (page) =>
      Stream.fromEventListener<CustomEvent<typeof pageProps.Type>>(sharing, "open").pipe(
        Stream.filter((e) => e.detail.page === page),
        Stream.map((e) => HostMessage.Show({ target: e.detail })),
      ),
    ),
  ],
  update: {
    Show: ($, { target }) => $.set(target),
    Hide: ($) => $.set(null).run(closedShare.make({ page: $.props.page })),
  },
  view: (h, target) =>
    h.div.class("contents").children(
      target &&
        ShareDialog(h, {
          key: target.id,
          props: { ...target, mode: "modal" },
          onEmit: { Closed: () => HostMessage.Hide() },
        }),
    ),
})
const Events = UiSchema.TaggedEnum({ Closed: {} })
export const ShareDialog = Html.component({
  name: "ShareDialog",
  props: Schema.Struct({
    page: Schema.optionalKey(S),
    id: S,
    title: S,
    address: Schema.optionalKey(B),
    phone: Schema.optionalKey(B),
    mode: Schema.optionalKey(Schema.Literals(["trigger", "modal"])),
  }),
  events: Events,
  message: M,
  restore: false,
  model: Schema.Struct({
    open: B,
    busy: S,
    refreshing: B,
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
      open: $.props.mode === "modal",
      busy: "load",
      refreshing: false,
      error: "",
      copied: false,
      email: "",
      role: "view",
      subdomain: "",
      data: null,
      draft: blank,
    }).run(loadShares.make({ ...shareTarget($.props), action: "load", config: blank })),
  update: {
    Refresh: ($) =>
      $.props.address || $.model.busy || $.model.refreshing
        ? $.model
        : $.evolve({ refreshing: true }).run(
            loadShares.make({
              ...shareTarget($.props),
              action: "refresh",
              config: blank,
            }),
          ),
    Refreshed: ($, { data }) => {
      // A save supersedes a poll even if its response arrives first.
      if (!$.model.refreshing) return $.model
      if (!$.model.open) return $.evolve({ data, refreshing: false, error: "" })
      return $.evolve({
        data,
        refreshing: false,
        ...shareRefresh($.model.data, data, $.props.id, $.model.error),
      })
    },
    Open: ($) => {
      if ($.props.mode === "trigger" && $.props.page !== undefined)
        return $.run(
          showShare.make({
            page: $.props.page,
            id: $.props.id,
            title: $.props.title,
            address: !!$.props.address,
          }),
        )
      const { data, busy } = $.model
      if (busy) return $.evolve({ open: true })
      if (!data)
        return $.evolve({ open: true, busy: "load", refreshing: false, error: "" }).run(
          loadShares.make({ ...shareTarget($.props), action: "load", config: blank }),
        )
      return $.evolve({
        open: true,
        copied: false,
        subdomain: "",
        email: "",
        draft: initialDraft(data, $.props.id),
        error: serverError(data, $.props.id),
      })
    },
    Close: ($) =>
      $.props.mode === "modal"
        ? $.evolve({ open: false }).emit(Events.Closed())
        : $.evolve({ open: false }),
    Fail: ($, { error, refresh }) =>
      refresh && !$.model.refreshing ? $.model : $.evolve({ busy: "", refreshing: false, error }),
    Loaded: ($, { data }) => {
      return $.evolve({
        data,
        busy: "",
        email: "",
        subdomain: "",
        draft: initialDraft(data, $.props.id),
        error: serverError(data, $.props.id),
      })
    },
    Change: ($, { field, value }) => {
      if (field === "email" || field === "role" || field === "subdomain")
        return $.evolve({ [field]: value })
      const d = $.model.draft
      return $.evolve({
        draft: audience({
          ...d,
          [field]: value,
          ...(field === "host"
            ? { account: $.model.data?.hosts.find((h) => h.host === value)?.account ?? "" }
            : {}),
        }),
      })
    },
    Permission: ($, { email, value }) =>
      $.evolve({
        draft: { ...$.model.draft, people: { ...$.model.draft.people, [email]: value } },
      }),
    Toggle: ($, { field }) =>
      $.evolve({ draft: { ...$.model.draft, [field]: !$.model.draft[field] } }),
    Save: ($, { action, email }) => {
      const { busy, draft, data, role, subdomain } = $.model
      if (busy) return $.model
      if (action === "save" && !email && $.model.email.trim())
        return $.evolve({
          error: pendingEmail,
        })
      const people = { ...draft.people },
        zone = data?.hosts.find((h) => h.host === draft.host)?.zone
      if (action === "invite") {
        if (!$.model.email.trim()) return $.evolve({ error: shareErrors.email })
        people[$.model.email.trim().toLowerCase()] = role
      }
      if (email && action !== "resend") delete people[email]
      if ($.props.page === undefined && draft.visibility === "public") {
        for (const member of Object.keys(people)) people[member] = "view"
      }
      const config = {
        ...audience(draft),
        people,
        host: subdomain.trim() ? subdomain.trim().toLowerCase() + "." + zone : draft.host,
      }
      return $.evolve({ busy: action + (email ?? ""), refreshing: false, error: "" }).run(
        loadShares.make({
          ...shareTarget($.props),
          revision: data?.shares.find((r) => r.id === $.props.id)?.revision ?? null,
          action: action === "invite" ? "save" : action,
          ...(email ? { email } : {}),
          config,
        }),
      )
    },
    Copy: ($, { url }) => $.evolve({ busy: "copy", refreshing: false }).run(Copy.make({ url })),
    Copied: ($) => $.evolve({ copied: true, busy: "" }),
  },
  subscriptions: ({ model, props }) => [
    props.mode === "trigger" &&
      props.page !== undefined &&
      Subscription.make("share-closed", props.page, (page) =>
        Stream.fromEventListener<CustomEvent<string>>(sharing, "close").pipe(
          Stream.filter((e) => e.detail === page),
          Stream.map(() => M.Refresh()),
        ),
      ),
    Subscription.make("share-presence", model.open ? "4 seconds" : "30 seconds", (every) =>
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
      .attr("href", "/settings/connections/cloudflare")
      .children("Settings › Connections › Cloudflare")
    const isDoc = h.props.page === undefined
    const viewOnly = isDoc && d.visibility === "public"
    // The wrapper keeps the select at its own width: a field is full width by itself.
    const permission = (role: string, email?: string) =>
      h.div.class("shrink-0").children(
        h.select
          .class(fieldClass())
          .attr("aria-label", email ? `Permission for ${email}` : "Permission")
          .value(viewOnly ? "view" : role)
          .disabled(busy || viewOnly)
          .on("change", ({ value }) =>
            email ? M.Permission({ email, value }) : M.Change({ field: "role", value }),
          )
          .children(
            h.option.attr("value", "view").children("Can view"),
            !viewOnly && h.option.attr("value", "edit").children("Can edit"),
          ),
      )
    const save = (action: string) => M.Save({ action })
    const item = isDoc ? "Doc" : "Page"
    const triggerId = isDoc
      ? docShareTrigger(h.props.id)
      : `share-trigger-${encodeURIComponent(h.props.page)}-${h.props.id}`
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
    const trigger = h.button
      .class(
        "grid flex-none cursor-pointer place-items-center rounded-control border border-transparent px-2 hover:border-faint hover:text-accent",
        h.props.phone ? "min-h-switch text-13" : "h-6 text-12",
        current?.visibility === "public" || current?.status === "failed"
          ? "text-warn"
          : "text-muted",
      )
      .attr("type", "button")
      .attr("id", triggerId)
      .attr("aria-label", label)
      .attr("aria-haspopup", "dialog")
      .on("click", M.Open())
      .children(label)
    if (h.props.mode === "trigger") return trigger
    return h.div.class("contents").children(
      h.props.mode !== "modal" && trigger,
      Modal(h, {
        key: "share-" + h.props.id,
        triggerId,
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
          m.error &&
            h.p
              .class("wrap-anywhere text-bad")
              .attr("role", "alert")
              .children(m.error === pendingEmail ? pendingEmail : shareErrorText(m.error)),
          h.props.address
            ? note("Address Pages cannot be shared. Open an HTML file or folder.")
            : !data
              ? busy && note("Loading…")
              : data.canShare === false
                ? h.div.class("flex flex-col gap-2").children(
                    note(isDoc ? "Only the owner can share this Doc." : shareErrors.owner),
                    current &&
                      Button(h, {
                        kind: "danger",
                        label: "Unshare",
                        pending: m.busy === "remove",
                      })
                        .disabled(busy)
                        .on("click", save("remove")),
                    current && settings,
                  )
                : !hosts.length && !current
                  ? h.div
                      .class("flex flex-col gap-2")
                      .children(
                        note(
                          data.accounts.length
                            ? "Set up a share host on a Cloudflare account."
                            : `Add a Cloudflare account to share this ${item}.`,
                        ),
                        settings,
                      )
                  : h.div.class("flex min-w-0 flex-col gap-4").children(
                      current
                        ? h.div.class("flex flex-col gap-2").children(
                            h.div.class("flex items-center gap-2").children(
                              h.input
                                .class(fieldClass())
                                .attr("aria-label", `${item} link`)
                                .attr("readonly", "")
                                .value(current.shortUrl ?? current.url),
                              Button(h, {
                                label: m.copied ? "Copied" : "Copy link",
                                pending: m.busy === "copy",
                              })
                                .disabled(!!m.busy)
                                .on("click", M.Copy({ url: current.shortUrl ?? current.url })),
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
                        : false,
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
                              })
                                .disabled(busy)
                                .on(
                                  "click",
                                  M.Change({ field: "visibility", value: label.toLowerCase() }),
                                )
                              return d.visibility !== "people" &&
                                d.visibility === label.toLowerCase()
                                ? dialog.initialFocus(button)
                                : button
                            }),
                          ),
                        note(
                          d.visibility === "private"
                            ? `Only you can open this ${item} in throne.`
                            : d.visibility === "people"
                              ? "Only invited people can open the link."
                              : isDoc
                                ? "Anyone with the link can view this Doc. Invited editors also become viewers."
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
                                .class(fieldClass("flex-1"))
                                .disabled(busy)
                                .attr("type", "email")
                                .attr("aria-label", "Email")
                                .attr("placeholder", "Email address")
                                .value(m.email)
                                .on("input", ({ value }) => M.Change({ field: "email", value })),
                              permission(m.role),
                              Button(h, {
                                label: "Invite",
                                type: "submit",
                                pending: m.busy === "invite",
                              }).disabled(busy || !selected?.sender),
                            ),
                          Object.entries(d.people).map(([email, role]) =>
                            h.div
                              .key(email)
                              .class("flex flex-wrap items-center gap-2")
                              .children(
                                h.div
                                  .class("min-w-0 flex-1")
                                  .children(
                                    h.span.class("wrap-anywhere").children(email),
                                    h.div
                                      .class("flex flex-wrap items-center gap-1")
                                      .children(
                                        permission(role, email),
                                        note(
                                          current?.opened.includes(email)
                                            ? "· Opened"
                                            : "· Not opened yet",
                                        ),
                                      ),
                                  ),
                                Button(h, {
                                  label: "Send again",
                                  ariaLabel: `Send again to ${email}`,
                                  kind: "quiet",
                                  pending: m.busy === "resend" + email,
                                })
                                  .disabled(busy || !selected?.sender)
                                  .on("click", M.Save({ action: "resend", email })),
                                Button(h, {
                                  label: "Remove",
                                  ariaLabel: `Remove ${email}`,
                                  kind: "quiet",
                                  pending: m.busy === "save" + email,
                                })
                                  .disabled(busy)
                                  .on("click", M.Save({ action: "save", email })),
                              ),
                          ),
                        ),
                      !isDoc &&
                        d.visibility === "public" &&
                        h.div.class("flex flex-col gap-3 border-t border-line pt-3").children(
                          Switch(h, {
                            label: "Allow anonymous edits",
                            hint: "A stranger can change or delete shared data.",
                            disabled: busy,
                            on: d.anonymousWrite,
                            message: M.Toggle({ field: "anonymousWrite" }),
                          }),
                          Switch(h, {
                            label: "Send anonymous events to the agent",
                            hint: "A stranger can put text directly into the agent’s session.",
                            disabled: busy,
                            on: d.pushAnonymous,
                            message: M.Toggle({ field: "pushAnonymous" }),
                          }),
                        ),
                      !current &&
                        h.div.class("flex flex-col gap-2").children(
                          h.label.class("flex flex-col gap-1").children(
                            "Account and host",
                            h.select
                              .class(fieldClass())
                              .disabled(busy)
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
                                .disabled(busy)
                                .value(m.subdomain)
                                .on("input", ({ value }) =>
                                  M.Change({ field: "subdomain", value }),
                                ),
                              "." + selected?.zone,
                            ),
                          note(
                            data.local
                              ? "Leave blank for the shared host."
                              : "Only configured hosts are available here. Set up a subdomain from local throne.",
                          ),
                        ),
                      !current &&
                        !isDoc &&
                        data.folder &&
                        note(
                          "Check for private files. Sharing publishes every file in this folder except hidden files and folders, symbolic links, node_modules and names skipped for security, such as credentials.json and *.key.",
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
