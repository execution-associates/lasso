import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema as S } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Empty, ErrorLine } from "../settings/parts.ts"
import { GrantEditor, Principals } from "./Grants.ts"
import { Servers } from "./Servers.ts"
import { GatewaySkills } from "./Skills.ts"
import { Policy, checkMetadata, getPolicy, savePolicy } from "./client.ts"

const modes = [
  ["off", "Off", "List upstream tools individually."],
  ["opt_in", "Opt-in", "Use ?codemode=search_and_execute to search and call tools with code."],
  ["default_on", "On by default", "Clients can opt out with ?codemode=off."],
  ["enforced", "Enforced", "All aggregate clients must use code mode."],
] as const
const M = UiSchema.TaggedEnum({
  Loaded: { policy: Policy, saved: S.Boolean },
  Failed: { reason: S.String },
  PickedMode: { codeMode: Policy.fields.codeMode },
  EditedMetadata: { value: S.String },
  ToggledCimd: {},
  ClickedCheck: {},
  Checked: { message: S.String },
  EditedBase: { value: S.String },
  ClickedSave: {},
  ClickedCopy: { value: S.String },
  Copied: { message: S.String },
})
const Check = Command.make("gateway/CheckMetadata", {}, () =>
  Effect.promise(async () => {
    const r = await checkMetadata()
    if (!r.ok) return M.Failed({ reason: r.reason })
    return r.value.ok
      ? M.Checked({
          message: "The saved client metadata is publicly reachable and matches this gateway.",
        })
      : M.Failed({
          reason: `${r.value.status ? `HTTP ${r.value.status} · ` : ""}${r.value.problem}`,
        })
  }),
)
const Settings = Command.make(
  "gateway/Settings",
  { args: { draft: S.NullOr(Policy) } },
  ({ draft }) =>
    Effect.promise(async () => {
      const r = draft
        ? await savePolicy({
            codeMode: draft.codeMode,
            redirectBase: draft.redirectBase,
            cimd: draft.cimd ?? false,
            clientMetadataUrl: draft.clientMetadataUrl ?? "",
          })
        : await getPolicy()
      return r.ok ? M.Loaded({ policy: r.value, saved: !!draft }) : M.Failed({ reason: r.reason })
    }),
)
const Copy = Command.make("gateway/Copy", { args: { value: S.String } }, ({ value }) =>
  Effect.promise(async () => {
    try {
      await navigator.clipboard.writeText(value)
      return M.Copied({ message: "Copied." })
    } catch {
      return M.Copied({ message: "Select the address and copy it manually." })
    }
  }),
)
const GatewaySettings = Html.component({
  name: "GatewaySettings",
  props: S.Struct({}),
  model: S.Struct({
    draft: S.NullOr(Policy),
    saving: S.Boolean,
    error: S.String,
    message: S.String,
  }),
  message: M,
  restore: false,
}).make({
  init: ($) =>
    $.set({ draft: null, saving: false, error: "", message: "" }).run(
      Settings.make({ draft: null }),
    ),
  update: {
    Loaded: ($, { policy, saved }) =>
      $.evolve({
        draft: policy,
        saving: false,
        error: "",
        message: saved ? "Settings saved." : "",
      }),
    Failed: ($, { reason }) => $.evolve({ saving: false, error: reason }),
    PickedMode: ($, { codeMode }) =>
      $.evolve({ draft: (d) => d && { ...d, codeMode }, message: "" }),
    EditedMetadata: ($, { value }) =>
      $.evolve({ draft: (d) => d && { ...d, clientMetadataUrl: value }, message: "" }),
    ToggledCimd: ($) => $.evolve({ draft: (d) => d && { ...d, cimd: !d.cimd }, message: "" }),
    ClickedCheck: ($) => $.evolve({ saving: true, message: "", error: "" }).run(Check.make()),
    Checked: ($, { message }) => $.evolve({ saving: false, message }),
    EditedBase: ($, { value }) =>
      $.evolve({ draft: (d) => d && { ...d, redirectBase: value }, message: "" }),
    ClickedSave: ($) =>
      $.evolve({ saving: true, error: "", message: "" }).run(
        Settings.make({ draft: $.model.draft }),
      ),
    ClickedCopy: ($, { value }) => $.run(Copy.make({ value })),
    Copied: ($, { message }) => $.evolve({ message }),
  },
  view: (h, m) => {
    const d = m.draft
    const address = (label: string, value: string) =>
      FormRow(
        h,
        { label },
        h.code.class("select-all text-12 wrap-anywhere").children(value),
        Button(h, { label: "Copy", kind: "link", ariaLabel: `Copy ${label}` }).on(
          "click",
          M.ClickedCopy({ value }),
        ),
      )
    const origin = globalThis.location?.origin ?? ""
    return PanelStack(
      h,
      Panel(
        h,
        { title: "Gateway settings" },
        m.error && ErrorLine(h, m.error),
        !d
          ? !m.error && Loading(h, "Loading gateway settings…")
          : h.div.class("flex flex-col gap-3").children(
              Form(
                h,
                FormRow(
                  h,
                  { label: "Code mode" },
                  h.div.class("flex min-w-0 flex-col gap-2").children(
                    modes.map(([codeMode, label, hint]) =>
                      h.label
                        .key(codeMode)
                        .class("flex items-start gap-2 text-13 wrap-anywhere")
                        .children(
                          h.input
                            .attr("type", "radio")
                            .attr("name", h.id("policy"))
                            .class("mt-1 accent-accent")
                            .disabled(m.saving)
                            .checked(d.codeMode === codeMode)
                            .on("change", M.PickedMode({ codeMode })),
                          h.span.children(
                            label,
                            h.span.class("block text-12 text-muted").children(hint),
                          ),
                        ),
                    ),
                  ),
                ),
                FormRow(
                  h,
                  { label: "OAuth redirect base", for: h.id("redirect") },
                  h.input
                    .id(h.id("redirect"))
                    .class(fieldClass("max-w-field"))
                    .disabled(m.saving)
                    .attr("placeholder", "Automatic")
                    .value(d.redirectBase)
                    .on("input", ({ value }) => M.EditedBase({ value })),
                  Hint(
                    h,
                    "Leave blank to use throne’s configured origin. Save to update the redirect URI.",
                  ),
                ),
                address("Registered redirect URI", d.callbackUrl),
                FormRow(
                  h,
                  { label: "Client metadata URL", for: h.id("metadata") },
                  h.input
                    .id(h.id("metadata"))
                    .class(fieldClass("max-w-field"))
                    .disabled(m.saving)
                    .value(d.clientMetadataUrl ?? "")
                    .attr("placeholder", d.callbackUrl.replace(/callback$/, "client-metadata.json"))
                    .on("input", ({ value }) => M.EditedMetadata({ value })),
                  Hint(
                    h,
                    "Leave blank to host the document here. Check the saved URL for public access before enabling it.",
                  ),
                  Button(h, { label: "Check" }).disabled(m.saving).on("click", M.ClickedCheck()),
                ),
                FormRow(
                  h,
                  { label: "Use client metadata (CIMD)", for: h.id("cimd") },
                  h.input
                    .id(h.id("cimd"))
                    .attr("type", "checkbox")
                    .disabled(m.saving)
                    .checked(d.cimd ?? false)
                    .on("change", M.ToggledCimd()),
                ),
              ),
              h.div.children(
                Button(h, { label: "Save settings", kind: "primary", pending: m.saving }).on(
                  "click",
                  M.ClickedSave(),
                ),
              ),
            ),
      ),
      Panel(
        h,
        {
          title: "Connect a client",
          description: "Use Streamable HTTP. Replace <id> with the server ID.",
        },
        Form(
          h,
          address("Aggregate", `${origin}/gw/mcp`),
          address("Per server", `${origin}/gw/s/<id>/mcp`),
          address("Skills", `${origin}/gw/skills/mcp`),
        ),
      ),
      m.message && Empty(h, m.message, true),
    )
  },
})
const tabs = ["Servers", "Access", "Skills", "Settings"] as const
const Tab = S.Literals(tabs)
const Message = UiSchema.TaggedEnum({
  PickedTab: { tab: Tab },
  ClickedImage: { src: S.String },
})
const GatewaySectionEvents = UiSchema.TaggedEnum({
  /** A picture in a skill's folder, to show full size. */
  OpenedImage: { src: S.String },
})
export const GatewaySection = Html.component({
  name: "GatewaySection",
  props: S.Struct({ principals: Principals }),
  model: S.Struct({ tab: Tab }),
  message: Message,
  events: GatewaySectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ tab: "Servers" }),
  update: {
    PickedTab: ($, { tab }) => $.evolve({ tab }),
    ClickedImage: ($, { src }) => $.emit(GatewaySectionEvents.OpenedImage({ src })),
  },
  view: (h, { tab }) =>
    PanelStack(
      h,
      h.div.class("overflow-x-auto").children(
        Segmented(h, {
          label: "MCP gateway",
          items: tabs.map((label) => ({
            label,
            on: tab === label,
            message: Message.PickedTab({ tab: label }),
          })),
        }),
      ),
      tab === "Servers"
        ? Servers(h, { props: {} })
        : tab === "Access"
          ? Panel(
              h,
              {
                title: "Access",
                description:
                  "Which servers, tools and skills each bot and agent gets. A tick saves at once; restart a bot to apply it.",
              },
              GrantEditor(h, {
                props: { bot: null, principals: h.props.principals, show: "all" },
              }),
            )
          : tab === "Skills"
            ? GatewaySkills(h, {
                props: { principals: h.props.principals },
                onEmit: { OpenedImage: ({ src }) => Message.ClickedImage({ src }) },
              })
            : GatewaySettings(h, { props: {} }),
    ),
})
