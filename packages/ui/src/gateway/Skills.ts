import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema as S } from "effect"
import { Icon } from "../icons.ts"
import { Button } from "../ui/Button.ts"
import { areaClass } from "../ui/Field.ts"
import { FilesFace } from "../files/FilesFace.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Empty, ErrorLine } from "../settings/parts.ts"
import { Principals, resolve } from "./Grants.ts"
import { Grant, Policy, Skills, getPolicy, listGrants, listSkills, saveRoots } from "./client.ts"

const Who = S.NullOr(
  S.Struct({ policy: Policy, custom: S.Array(S.String), grants: S.Array(Grant) }),
)
export const SkillMessage = UiSchema.TaggedEnum({
  Loaded: { data: Skills },
  LoadedWho: { who: Who },
  Failed: { reason: S.String },
  EditedRoots: { roots: S.String },
  ClickedSave: {},
  ClickedSkill: { dir: S.String },
  ClickedSkills: {},
  ClickedImage: { src: S.String },
})
const M = SkillMessage
export const LoadSkills = Command.make("gateway/LoadSkills", {}, () =>
  Effect.promise(async () => {
    const r = await listSkills()
    return r.ok ? M.Loaded({ data: r.value }) : M.Failed({ reason: r.reason })
  }),
)
/** Who has each skill is a nicety: the list shows without it. */
export const LoadWho = Command.make("gateway/LoadSkillAccess", {}, () =>
  Effect.promise(async () => {
    const [grants, policy] = await Promise.all([listGrants(), getPolicy()])
    return M.LoadedWho({
      who:
        grants.ok && policy.ok
          ? {
              policy: policy.value,
              custom: grants.value.custom ?? [],
              grants: grants.value.grants,
            }
          : null,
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
export const GatewaySkillsEvents = UiSchema.TaggedEnum({
  /** A picture in a skill's folder, to show full size. */
  OpenedImage: { src: S.String },
})
export const GatewaySkills = Html.component({
  name: "GatewaySkills",
  props: S.Struct({ principals: Principals }),
  model: S.Struct({
    data: S.NullOr(Skills),
    who: Who,
    roots: S.String,
    error: S.String,
    saving: S.Boolean,
    /** The folder of the skill being browsed; null while the list shows. */
    open: S.NullOr(S.String),
  }),
  message: M,
  events: GatewaySkillsEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ data: null, who: null, roots: "", error: "", saving: false, open: null }).run(
      LoadSkills.make(),
      LoadWho.make(),
    ),
  update: {
    ClickedSkill: ($, { dir }) => $.evolve({ open: dir }),
    ClickedSkills: ($) => $.evolve({ open: null }),
    ClickedImage: ($, { src }) => $.emit(GatewaySkillsEvents.OpenedImage({ src })),
    Loaded: ($, { data }) =>
      $.evolve({ data, roots: data.roots.join("\n"), saving: false, error: "" }),
    LoadedWho: ($, { who }) => $.evolve({ who }),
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
  view: (h, m) => {
    const who = (name: string) => {
      if (!m.who) return ""
      const access = { ...m.who, servers: [], skills: [], skillError: "" }
      const has = (id: string) => {
        const at = resolve(access, id)
        return at.everything || at.grants.some((g) => g.kind === "skill" && g.target === name)
      }
      const named = h.props.principals.filter((p) => p.id.startsWith("bot:") && has(p.id))
      const bots = h.props.principals.filter((p) => p.id.startsWith("bot:")).length
      const parts = [
        has("agents") && "all agents",
        named.length &&
          (named.length === bots && bots > 1 ? "all bots" : named.map((p) => p.label).join(", ")),
      ].filter(Boolean)
      return parts.length ? `Given to ${parts.join(" and ")}` : "Given to nobody"
    }
    if (m.open !== null) {
      const dir = m.open
      return Panel(
        h,
        { title: dir.slice(dir.lastIndexOf("/") + 1), description: dir },
        h.div.children(
          Button(h, { kind: "quiet", label: [Icon(h, "left"), "All skills"] }).on(
            "click",
            M.ClickedSkills(),
          ),
        ),
        h.div
          .class("flex h-128 min-h-0 min-w-0 flex-col rounded-input border border-line")
          .children(
            FilesFace(h, {
              key: `skill-${dir}`,
              props: {
                host: null,
                root: dir,
                request: { seq: 1, path: `${dir}/SKILL.md`, line: null },
                readOnly: true,
                rootName: "The skill's folder",
              },
              onEmit: {
                OpenedImage: ({ src }) => M.ClickedImage({ src }),
                Showed: () => undefined,
              },
            }),
          ),
      )
    }
    return Panel(
      h,
      {
        title: "Skills",
        description: "Choose who gets each skill under Access.",
      },
      m.error && ErrorLine(h, m.error),
      !m.data
        ? !m.error && Loading(h, "Loading skills…")
        : h.div.class("flex min-w-0 flex-col gap-3").children(
            h.label.class("flex flex-col gap-2 text-12 text-muted").children(
              h.span.class("text-13 font-medium text-strong").children("Skill folders"),
              "Throne looks in each folder for subfolders containing a SKILL.md file. Each one becomes a skill you can give to agents and bots.",
              h.span.children(
                "Add one folder per line, for example ",
                h.code.children("~/.claude/skills"),
                ".",
              ),
              h.textarea
                .class(areaClass("font-mono"))
                .attr("aria-label", "Skill folders")
                .attr("placeholder", "~/.claude/skills")
                .attr("rows", "3")
                .attr("spellcheck", "false")
                .disabled(m.saving)
                .value(m.roots)
                .on("input", ({ value }) => M.EditedRoots({ roots: value })),
            ),
            h.div.children(
              Button(h, { kind: "primary", label: "Save folders", pending: m.saving }).on(
                "click",
                M.ClickedSave(),
              ),
            ),
            !m.data.skills.length
              ? Empty(
                  h,
                  m.data.roots.length
                    ? "Check that each skill has its own subfolder with a SKILL.md file, then save the folders again."
                    : "Add a folder above and save it to find skills.",
                )
              : h.ul.class("divide-y divide-line").children(
                  m.data.skills.map((s) => {
                    const lines = [
                      h.code.class("text-13 text-strong").children(s.name || s.root),
                      s.problem && ErrorLine(h, `Unavailable · ${s.problem}`),
                      s.description && h.p.children(s.description),
                      h.p.children(
                        `${s.root} · ${s.files} files · ${s.bytes.toLocaleString()} bytes`,
                      ),
                      !s.problem && s.name && who(s.name) && h.p.children(who(s.name)),
                    ]
                    const row = "flex w-full flex-col gap-1 py-2 text-12 wrap-anywhere text-muted"
                    return h.li.key(`${s.root}/${s.name}`).children(
                      // A root that cannot be read has no skill folder to open.
                      s.name
                        ? h.button
                            .class(
                              row,
                              "cursor-pointer rounded-control px-2 text-left hover:bg-here",
                            )
                            .attr("type", "button")
                            .attr("aria-label", s.name)
                            .attr("title", "Browse its files")
                            .on("click", M.ClickedSkill({ dir: `${s.root}/${s.name}` }))
                            .children(...lines)
                        : h.div.class(row, "px-2").children(...lines),
                    )
                  }),
                ),
          ),
    )
  },
})
