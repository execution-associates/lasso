// What the new-agent dialog starts on, kept in the database so every browser and
// every agent sees the same answers. The dialog writes each pick (never the model or effort) as it is
// made, whether or not it creates; anyone (the admin over MCP included) may set them by hand,
// such as "start this project's worktrees from origin/main". A project's own
// defaults are keyed by its repository path. A model profile is never one:
// the dialog always opens with none, and a profile once stored is dropped.
import type { Db } from "@lasso/chat-server/pg"

export type AgentKindDefault = "git" | "scratch" | "terminal"

export interface ProjectDefaults {
  /** What a worktree's branch starts from, such as origin/main; absent: the repository's HEAD. */
  readonly base?: string
  /** Put before every new branch's name, such as alice/. */
  readonly prefix?: string
}

export interface AgentDefaults {
  readonly kind?: AgentKindDefault
  /** The project picked last, as its repository path. */
  readonly project?: string
  /** A machine herdr-core knows; absent: this one. */
  readonly machine?: string
  /** What the agent runs: claude (absent) or omp. */
  readonly harness?: "claude" | "omp" | "claude-sdk"
  /** omp's default model and thinking level: set by hand, never by the dialog's picks. */
  readonly ompModel?: string
  readonly ompEffort?: string
  /** omp's model preset picked last; the dialog drops it when that machine has no such preset. */
  readonly ompPreset?: string
  /** Claude Code's default model and thinking effort (`--model`, `--effort`): set by hand, never by the dialog's picks. */
  readonly claudeModel?: string
  readonly claudeEffort?: string
  /** The extra CLI flags typed last (Advanced). */
  readonly extraArgs?: string
  readonly projects: Readonly<Record<string, ProjectDefaults>>
}

/** A change: a string sets a field, null clears it, absent leaves it. */
export interface DefaultsChange {
  readonly kind?: AgentKindDefault | null
  readonly project?: string | null
  readonly machine?: string | null
  readonly harness?: "claude" | "omp" | "claude-sdk" | null
  readonly ompModel?: string | null
  readonly ompEffort?: string | null
  readonly ompPreset?: string | null
  readonly claudeModel?: string | null
  readonly claudeEffort?: string | null
  readonly extraArgs?: string | null
}

export interface ProjectChange {
  readonly base?: string | null
  readonly prefix?: string | null
}

const key = "agent_defaults"
const kinds: ReadonlyArray<string> = ["git", "scratch", "terminal"]

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined

/** Drops what is empty, so a cleared field reads as absent. */
const compact = <T extends object>(value: { [K in keyof T]: T[K] | undefined }): T =>
  Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined)) as T

const apply = <T extends Record<string, unknown>>(
  current: T,
  change: Record<string, string | null | undefined>,
): T => {
  const next: Record<string, unknown> = { ...current }
  for (const [field, value] of Object.entries(change)) {
    if (value === undefined) continue
    next[field] = value === null ? undefined : text(value)
  }
  return compact<T>(next as { [K in keyof T]: T[K] | undefined })
}

export class AgentDefaultsStore {
  constructor(private readonly db: Db) {}

  async read(): Promise<AgentDefaults> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
    let raw: Record<string, unknown> = {}
    try {
      const parsed: unknown = row ? JSON.parse(row.value) : {}
      if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>
    } catch {
      // A damaged value reads as no defaults.
    }
    const projects: Record<string, ProjectDefaults> = {}
    if (raw.projects && typeof raw.projects === "object") {
      for (const [path, one] of Object.entries(raw.projects as Record<string, unknown>)) {
        if (!one || typeof one !== "object") continue
        const entry = compact<ProjectDefaults>({
          base: text((one as Record<string, unknown>).base),
          prefix: text((one as Record<string, unknown>).prefix),
        })
        if (Object.keys(entry).length > 0) projects[path] = entry
      }
    }
    const kind = text(raw.kind)
    const harness = text(raw.harness)
    return compact<AgentDefaults>({
      kind: kind !== undefined && kinds.includes(kind) ? (kind as AgentKindDefault) : undefined,
      project: text(raw.project),
      machine: text(raw.machine),
      harness:
        harness === "claude" || harness === "omp" || harness === "claude-sdk" ? harness : undefined,
      ompModel: text(raw.ompModel),
      ompEffort: text(raw.ompEffort),
      ompPreset: text(raw.ompPreset),
      claudeModel: text(raw.claudeModel),
      claudeEffort: text(raw.claudeEffort),
      extraArgs: text(raw.extraArgs),
      projects,
    })
  }

  /** A project's own defaults; none when it has none. */
  async forProject(path: string): Promise<ProjectDefaults> {
    return (await this.read()).projects[path] ?? {}
  }

  async set(
    change: DefaultsChange,
    project?: { readonly path: string; readonly change: ProjectChange },
  ): Promise<AgentDefaults> {
    if (change.kind != null && !kinds.includes(change.kind))
      throw new Error(`no kind ${change.kind}`)
    await this.db.tx(async () => {
      const current = await this.read()
      const { projects, ...rest } = current
      const { profile: _profile, ...kept } = change as DefaultsChange & { profile?: unknown }
      const top = apply(rest as Record<string, unknown>, { ...kept })
      const nextProjects: Record<string, ProjectDefaults> = { ...projects }
      if (project !== undefined) {
        const merged = apply({ ...projects[project.path] }, { ...project.change })
        if (Object.keys(merged).length > 0) nextProjects[project.path] = merged
        else delete nextProjects[project.path]
      }
      const next = { ...top, projects: nextProjects } as AgentDefaults
      await this.db.run(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key,
        JSON.stringify(next),
      )
    })
    return this.read()
  }
}
