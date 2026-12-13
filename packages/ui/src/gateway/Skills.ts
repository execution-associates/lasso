import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema as S } from "effect"
import { Button } from "../ui/Button.ts"
import { areaClass } from "../ui/Field.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Empty, ErrorLine } from "../settings/parts.ts"
import { Skills, listGrants, listSkills, saveRoots } from "./client.ts"

const M = UiSchema.TaggedEnum({
  Loaded: { data: Skills },
  Failed: { reason: S.String },
  EditedRoots: { roots: S.String },
  ClickedSave: {},
})
const Bot = S.NullOr(S.String)
const Load = Command.make("gateway/LoadSkills", { args: { bot: Bot } }, ({ bot }) =>
  Effect.promise(async () => {
    const [r, access] = await Promise.all([listSkills(), bot ? listGrants() : null])
    if (!r.ok) return M.Failed({ reason: r.reason })
    if (!access) return M.Loaded({ data: r.value })
    if (!access.ok) return M.Failed({ reason: access.reason })
    const names = new Set(
      access.value.grants
        .filter((g) => g.principal === `bot:${bot}` && g.kind === "skill")
        .map((g) => g.target),
    )
    return M.Loaded({
      data: { roots: [], skills: r.value.skills.filter((s) => names.has(s.name)) },
    })
  }),
)
const Save = Command.make(
  "gateway/SaveRoots",
  { args: { roots: Skills.fields.roots } },
  ({ roots }) =>
    Effect.promise(async () => {
      const r = await saveRoots(roots)
      return r.ok ? M.Loaded({ data: r.value }) : M.Failed({ reason: r.reason })
    }),
)
export const GatewaySkills = Html.component({
  name: "GatewaySkills",
  props: S.Struct({ bot: Bot }),
  model: S.Struct({ data: S.NullOr(Skills), roots: S.String, error: S.String, saving: S.Boolean }),
  message: M,
  restore: false,
}).make({
  init: ($) => $.set({ data: null, roots: "", error: "", saving: false }).run(Load.make($.props)),
  update: {
    Loaded: ($, { data }) =>
      $.evolve({ data, roots: data.roots.join("\n"), saving: false, error: "" }),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    EditedRoots: ($, { roots }) => $.evolve({ roots }),
    ClickedSave: ($) =>
      $.evolve({ saving: true, error: "" }).run(
        Save.make({
          roots: $.model.roots
            .split("\n")
            .map((x) => x.trim())
            .filter(Boolean),
        }),
      ),
  },
  view: (h, m) =>
    Panel(
      h,
      { title: h.props.bot ? "Gateway skills" : "Skills" },
      m.error && ErrorLine(h, m.error),
      !m.data
        ? !m.error && Loading(h, "Loading skills…")
        : h.div.class("flex min-w-0 flex-col gap-3").children(
            !h.props.bot &&
              h.label.class("flex flex-col gap-2 text-12 text-muted").children(
                "Skill roots, one directory per line",
                h.textarea
                  .class(areaClass("font-mono"))
                  .attr("rows", "3")
                  .attr("spellcheck", "false")
                  .disabled(m.saving)
                  .value(m.roots)
                  .on("input", ({ value }) => M.EditedRoots({ roots: value })),
              ),
            !h.props.bot &&
              h.div.children(
                Button(h, { kind: "primary", label: "Save roots", pending: m.saving }).on(
                  "click",
                  M.ClickedSave(),
                ),
              ),
            !m.data.skills.length
              ? Empty(h, h.props.bot ? "No gateway skills granted." : "No skills discovered.")
              : h.ul.class("divide-y divide-line").children(
                  m.data.skills.map((s) =>
                    h.li
                      .key(`${s.root}/${s.name}`)
                      .class("flex flex-col gap-1 py-2 text-12 wrap-anywhere text-muted")
                      .children(
                        h.code.class("text-13 text-strong").children(s.name),
                        s.description && h.p.children(s.description),
                        h.p.children(
                          `${s.root} · ${s.files} files · ${s.bytes.toLocaleString()} bytes`,
                        ),
                        s.problem && ErrorLine(h, s.problem),
                      ),
                  ),
                ),
          ),
    ),
})
