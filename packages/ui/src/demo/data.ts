// Synthetic content for the public demo: a small studio's fleet, a couple of
// bots and their asks, and conversations that read like real sessions. Every
// time here is built from the moment the demo opens, so "12m" and "Running for
// 4m" read true whenever someone visits. Nothing here comes from a real lasso.
import type {
  Bot,
  Changes,
  Fleet,
  Machine,
  Meeting,
  ModelSettings,
  Parked,
  Project,
  Provider,
  Terminal,
} from "@lasso/protocol"
import type { Ask } from "../domain/chat.ts"
import type { UsageProvider } from "../domain/world.ts"
import type { Appearance } from "../model.ts"

/** One JSONL record of a Claude Code session, as `chatOfRecords` reads it. */
export type Json = Record<string, unknown>

export interface DemoSession {
  readonly id: string
  readonly records: Array<Json>
}

export interface DemoData {
  readonly now: number
  readonly fleet: Fleet
  readonly bots: Array<Bot>
  readonly asks: Array<Ask>
  readonly parked: Array<Parked>
  readonly projects: Array<Project>
  readonly machines: Array<Machine>
  readonly models: ModelSettings
  readonly providers: Array<Provider>
  readonly usage: Array<UsageProvider>
  readonly meeting: Meeting
  readonly appearance: Appearance
  readonly seen: Record<string, number>
  readonly pins: Array<string>
  readonly changes: Record<string, Changes>
  readonly sessions: Record<string, DemoSession>
}

const iso = (ms: number) => new Date(ms).toISOString()
const minute = 60_000
const hour = 60 * minute
const day = 24 * hour

// --------------------------------------------------------------- records

const user = (text: string, ts: number): Json => ({
  type: "user",
  timestamp: iso(ts),
  message: { role: "user", content: text },
})

const assistant = (blocks: ReadonlyArray<Json>, ts: number, id: string): Json => ({
  type: "assistant",
  timestamp: iso(ts),
  uuid: `msg-${id}`,
  message: { id: `msg-${id}`, role: "assistant", content: blocks },
})

const said = (text: string): Json => ({ type: "text", text })
const thought = (text: string): Json => ({ type: "thinking", thinking: text })
const call = (id: string, name: string, input: Json): Json => ({
  type: "tool_use",
  id,
  name,
  input,
})
const result = (id: string, content: unknown, ts: number): Json => ({
  type: "user",
  timestamp: iso(ts),
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: id, content }],
  },
})
const turnEnd = (ts: number): Json => ({
  type: "system",
  subtype: "turn_duration",
  timestamp: iso(ts),
})

// --------------------------------------------------------------- terminals

const terminal = (address: string, fields: Partial<Terminal>): Terminal => ({
  address,
  name: address,
  title: "",
  cwd: null,
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 0,
  labels: {},
  cols: 120,
  rows: 40,
  createdMs: 0,
  ...fields,
})

const agentLabels = (
  project: string,
  extra: Record<string, string> = {},
): Record<string, string> => ({
  "lasso.kind": "agent",
  "lasso.project": project,
  ...extra,
})

const botLabels = (name: string): Record<string, string> => ({
  "lasso.kind": "bot",
  "lasso.bot": name,
})

const portBot = (name: string, fields: Partial<Bot>): Bot => ({
  name,
  folder: `/home/you/bots/${name}`,
  machine: null,
  model: null,
  profile: null,
  channel: null,
  channels: [],
  args: [],
  ownMcpOnly: true,
  autostart: true,
  held: false,
  terminal: null,
  status: null,
  ...fields,
})

// ------------------------------------------------------------------ paper

const appearance: Appearance = {
  mode: "dark",
  light: "ocai",
  dark: "execution-associates",
  prefs: {
    "execution-associates": { texture: "subtle", backdrop: "none", dim: 0.55 },
    ocai: { texture: "subtle", backdrop: "none", dim: 0.55 },
  },
}

const models: ModelSettings = {
  profiles: {
    "work-credits": { gateway: true, session: [], subagent: [], fast: [] },
  },
  active: null,
  agents: [
    {
      name: "scout",
      model: "anthropic/claude-sonnet-5-5",
      description: "Searches the repository and reports what it found.",
    },
    {
      name: "reviewer",
      model: "anthropic/claude-opus-5-5",
      description: "Reviews a diff for bugs and cases the tests miss.",
    },
  ],
}

const providers: Array<Provider> = [
  {
    name: "anthropic",
    baseUrl: "https://api.anthropic.com",
    api: "anthropic",
    key: "env:ANTHROPIC_API_KEY",
    models: [
      {
        id: "claude-opus-5-5",
        contextWindow: 200000,
        maxOutputTokens: 64000,
        reasoning: true,
        reasoningEfforts: ["low", "medium", "high"],
        available: true,
      },
      {
        id: "claude-sonnet-5-5",
        contextWindow: 200000,
        maxOutputTokens: 64000,
        reasoning: true,
        reasoningEfforts: ["low", "medium", "high"],
        available: true,
      },
      {
        id: "claude-haiku-5-5",
        contextWindow: 200000,
        maxOutputTokens: 32000,
        available: true,
      },
    ],
    refreshed: { at: iso(Date.now()) },
  },
  {
    name: "codex",
    baseUrl: "https://chatgpt.com/backend-api/codex",
    api: "codex",
    key: "",
    detected: true,
    models: [
      {
        id: "gpt-6.3-astra",
        contextWindow: 400000,
        reasoning: true,
        available: true,
      },
      {
        id: "gpt-6.3-mini",
        contextWindow: 200000,
        reasoning: true,
        available: true,
      },
    ],
  },
]

const usage = (now: number): Array<UsageProvider> => [
  {
    name: "Claude Code",
    plan: "Max",
    shown: true,
    limits: [
      {
        label: "5-Hour Block",
        percent: 34,
        elapsedPct: 54,
        resetsAt: iso(now + 2.3 * hour),
        countdown: true,
        windowMs: 5 * hour,
      },
      {
        label: "7-Day Rolling",
        percent: 61,
        elapsedPct: 47,
        resetsAt: iso(now + 3.2 * day),
        windowMs: 7 * day,
      },
      {
        label: "Opus Weekly",
        percent: 22,
        elapsedPct: 17,
        resetsAt: iso(now + 4.4 * day),
        windowMs: 7 * day,
      },
    ],
  },
  {
    name: "Codex",
    plan: "Plus",
    shown: true,
    limits: [
      {
        label: "5-Hour Block",
        percent: 12,
        elapsedPct: 28,
        resetsAt: iso(now + 3.5 * hour),
        countdown: true,
        windowMs: 5 * hour,
      },
      {
        label: "7-Day Rolling",
        percent: 48,
        elapsedPct: 44,
        resetsAt: iso(now + 2.8 * day),
        windowMs: 7 * day,
      },
    ],
  },
]

// ------------------------------------------------------------------ world

export const buildDemo = (now = Date.now()): DemoData => {
  const terminals: Array<Terminal> = [
    terminal("t1", {
      name: "fix-login",
      title: "Fix the login redirect",
      cwd: "/home/you/work/portal",
      program: "claude",
      status: { state: "working", kind: null, msg: "Running the auth tests" },
      statusMs: now - 2 * minute,
      turn: 1,
      labels: agentLabels("portal", {
        "lasso.branch": "fix/login-redirect",
        "lasso.repo": "portal",
      }),
      createdMs: now - 9 * minute,
    }),
    terminal("t2", {
      name: "auth-audit",
      title: "Upgrade auth dependencies",
      cwd: "/home/you/work/portal",
      program: "claude",
      status: {
        state: "blocked",
        kind: "question",
        msg: "answer: Upgrade the auth libraries now? (Upgrade both · Security fixes only · Keep pinned)",
        questions: [
          {
            header: "Dependencies",
            text: "Upgrade the auth libraries now?",
            options: ["Upgrade both", "Security fixes only", "Keep pinned"],
            multi: false,
          },
        ],
      },
      statusMs: now - 6 * minute,
      turn: 0,
      labels: agentLabels("portal", { "lasso.branch": "deps/auth-upgrade" }),
      createdMs: now - 20 * minute,
    }),
    terminal("t3", {
      name: "release-notes",
      title: "Draft the release notes",
      cwd: "/home/you/work/lasso",
      program: "claude",
      status: {
        state: "done",
        kind: null,
        msg: "Wrote 6 bullets in RELEASE.md",
      },
      statusMs: now - 12 * minute,
      turn: 1,
      labels: agentLabels("lasso", { "lasso.branch": "docs/v11-notes" }),
      createdMs: now - 45 * minute,
    }),
    terminal("t4", {
      name: "billing-hooks",
      title: "Refactor billing webhooks",
      cwd: "/home/you/work/t500",
      program: "claude",
      status: {
        state: "done",
        kind: null,
        msg: "Refactored the handler; 18 tests pass",
      },
      statusMs: now - 70 * minute,
      turn: 1,
      labels: agentLabels("t500"),
      createdMs: now - 2 * hour,
    }),
    terminal("t7", {
      name: "analytics-charts",
      title: "Port analytics charts",
      cwd: "/home/you/work/marketing-site",
      program: "claude",
      status: { state: "working", kind: null, msg: "Rendering the chart previews" },
      statusMs: now - 3 * minute,
      turn: 0,
      labels: agentLabels("marketing-site", { "lasso.branch": "feat/analytics-charts" }),
      createdMs: now - 18 * minute,
    }),
    terminal("t6", {
      name: "stub",
      title: "stub",
      cwd: "/home/you/bots/stub",
      program: "claude",
      status: { state: "done", kind: null, msg: null },
      statusMs: now - 25 * minute,
      turn: 1,
      labels: botLabels("stub"),
      createdMs: now - 2 * day,
    }),
    terminal("t8", {
      name: "notebook",
      title: "notebook",
      cwd: "/home/you/bots/notebook",
      program: "claude",
      status: { state: "done", kind: null, msg: null },
      statusMs: now - 2 * hour,
      turn: 1,
      labels: botLabels("notebook"),
      createdMs: now - 2 * day,
    }),
  ]

  const bots: Array<Bot> = [
    portBot("stub", {
      folder: "/home/you/bots/stub",
      model: "claude-sonnet-5-5",
      channel: "lasso-chat",
      channels: ["lasso-chat"],
      autostart: true,
      held: false,
      terminal: "t6",
      status: { state: "done", kind: null, msg: null },
      health: { state: "ok", reason: null, since: null, down: false },
      claudeCode: {
        running: "2.1.0",
        installed: "2.1.0",
        latest: "2.1.0",
        checkedAt: iso(now - 3 * hour),
        updated: null,
      },
    }),
    portBot("notebook", {
      folder: "/home/you/bots/notebook",
      model: "claude-haiku-5-5",
      channel: "lasso-chat",
      channels: ["lasso-chat"],
      autostart: true,
      held: false,
      terminal: "t8",
      status: { state: "done", kind: null, msg: null },
      health: { state: "ok", reason: null, since: null, down: false },
      claudeCode: {
        running: "2.1.0",
        installed: "2.1.0",
        latest: "2.1.0",
        checkedAt: iso(now - 3 * hour),
        updated: null,
      },
    }),
    portBot("scout", {
      folder: "/home/you/bots/scout",
      model: null,
      channel: null,
      channels: [],
      autostart: false,
      held: false,
      terminal: null,
      status: null,
      health: { state: "stopped", reason: null, since: null, down: false },
    }),
  ]

  const asks: Array<Ask> = [
    {
      id: "ask_invoice",
      bot: "stub",
      question: "Send the invoice for Acme's December retainer?",
      why: "Drafted for $4,800, net 15, due Friday. I can send it now or wait until the timesheet is confirmed.",
      category: "money",
      options: [
        { id: "send", label: "Send the $4,800 invoice" },
        { id: "hold", label: "Hold until Monday" },
        { id: "split", label: "Split into two invoices" },
      ],
      allow_other: true,
      state: "open",
      revision: 1,
      created_at: iso(now - 14 * minute),
    },
    {
      id: "ask_summary",
      bot: "notebook",
      question: "Post the weekly summary to the team channel?",
      why: "Drafted from this week's notes: 3 launches shipped, the portal cutover moved to Monday, and 2 decisions open.",
      category: "other",
      options: [
        { id: "post", label: "Post it" },
        { id: "edit", label: "Let me edit it first" },
        { id: "skip", label: "Skip this week" },
      ],
      allow_other: true,
      state: "open",
      revision: 1,
      created_at: iso(now - 18 * minute),
    },
    {
      id: "ask_dinner",
      bot: "stub",
      question: "Book the offsite dinner for Thursday?",
      why: "Six people, around 7pm, near the office.",
      category: "other",
      options: [
        { id: "rosas", label: "Rosa's, 7pm" },
        { id: "cafe", label: "Café Lune, 7:30pm" },
      ],
      allow_other: true,
      state: "answered",
      revision: 2,
      created_at: iso(now - 6 * hour),
      answer: { choice: "rosas", label: "Rosa's, 7pm" },
      resolution: "Booked for six at 7pm under your name.",
      resolved_at: iso(now - 5.2 * hour),
      closed_at: iso(now - 5.2 * hour),
      updated_at: iso(now - 5.2 * hour),
    },
    {
      id: "aask_release",
      bot: "",
      question: "Publish the release notes to the changelog?",
      why: "The notes are drafted in RELEASE.md.",
      category: "other",
      options: [
        { id: "publish", label: "Publish now" },
        { id: "draft", label: "Keep as draft" },
      ],
      allow_other: true,
      state: "answered",
      revision: 2,
      created_at: iso(now - 40 * minute),
      agent: {
        address: "t3",
        title: "Draft the release notes",
        page: "/agent/t3",
        source: "tool",
        terminal_only: false,
      },
      blocking: true,
      answer: { choice: "draft", label: "Keep as draft" },
      closed_at: iso(now - 30 * minute),
      updated_at: iso(now - 30 * minute),
    },
  ]

  const parked: Array<Parked> = [
    {
      id: 7,
      title: "Migrate contact form",
      cwd: "/home/you/work/marketing-site",
      machine: null,
      labels: agentLabels("marketing-site"),
      summary: "Moved the contact form to the new endpoint and verified submissions.",
      parkedMs: now - 2.5 * hour,
      session: "parked-7",
      address: "t0",
      name: "contact-form",
    },
  ]

  const projects: Array<Project> = [
    { name: "portal", path: "/home/you/work/portal" },
    { name: "lasso", path: "/home/you/work/lasso" },
    { name: "t500", path: "/home/you/work/t500" },
    { name: "marketing-site", path: "/home/you/work/marketing-site" },
  ]

  const machines: Array<Machine> = [
    {
      name: "buildbox",
      state: "connected",
      target: "you@buildbox.tailnet",
      via: false,
      temporary: false,
    },
    {
      name: "laptop",
      state: "connected",
      target: "you@laptop.tailnet",
      via: false,
      temporary: false,
    },
  ]

  const changes: Record<string, Changes> = {
    t1: {
      repository: true,
      branch: "fix/login-redirect",
      files: [
        { path: "src/middleware.ts", status: "modified" },
        { path: "src/auth/session.test.ts", status: "added" },
      ],
      diff: `diff --git a/src/middleware.ts b/src/middleware.ts
--- a/src/middleware.ts
+++ b/src/middleware.ts
@@ -12,8 +12,9 @@ export async function onRequest(request: Request) {
-  const cookie = request.headers.get("cookie") ?? ""
-  if (!cookie.includes("session=")) return Response.redirect("/dashboard")
+  const session = await readSession(request)
+  if (session === null) return Response.redirect("/login")
   return next(request)
 }
`,
      truncated: false,
    },
    t2: {
      repository: true,
      branch: "deps/auth-upgrade",
      files: [{ path: "package.json", status: "modified" }],
      diff: `diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -18,7 +18,7 @@
-    "jose": "^4.14.4",
-    "cookie": "^0.6.0"
+    "jose": "^6.0.4",
+    "cookie": "^0.7.2"
   }
`,
      truncated: false,
    },
    t3: {
      repository: true,
      branch: "docs/v11-notes",
      files: [{ path: "RELEASE.md", status: "added" }],
      diff: `diff --git a/RELEASE.md b/RELEASE.md
new file mode 100644
--- /dev/null
+++ b/RELEASE.md
@@ -0,0 +1,10 @@
+# lasso v11
+
+## Plan
+- Areas, projects and tasks with a weekly review
+- Rhythms: habits and rates, kept per day
+`,
      truncated: false,
    },
    t4: {
      repository: true,
      branch: "refactor/billing-webhooks",
      files: [{ path: "src/billing/webhook.ts", status: "modified" }],
      diff: `diff --git a/src/billing/webhook.ts b/src/billing/webhook.ts
--- a/src/billing/webhook.ts
+++ b/src/billing/webhook.ts
@@ -1,6 +1,10 @@
 export async function handle(request: Request) {
+  const event = await verifySignature(request)
   const body = await request.json()
+  if (event === null) return new Response("bad signature", { status: 401 })
   return processEvent(body)
 }
`,
      truncated: false,
    },
    t7: {
      repository: true,
      branch: "feat/analytics-charts",
      files: [{ path: "src/charts/Chart.tsx", status: "added" }],
      diff: `diff --git a/src/charts/Chart.tsx b/src/charts/Chart.tsx
new file mode 100644
--- /dev/null
+++ b/src/charts/Chart.tsx
@@ -0,0 +1,8 @@
+export function Chart({ rows }: { rows: Row[] }) {
+  return <canvas data-rows={rows.length} />
+}
`,
      truncated: false,
    },
  }

  const sessions: Record<string, DemoSession> = {
    t1: {
      id: "demo-t1",
      records: [
        user(
          "The portal sends signed-out visitors straight to /dashboard after login. Find out why and fix it.",
          now - 9 * minute,
        ),
        assistant(
          [
            thought("Check the middleware and the session cookie name."),
            said("I'll trace the redirect and the session check."),
            call("c1", "Read", { file_path: "/home/you/work/portal/src/auth/session.ts" }),
          ],
          now - 8 * minute,
          "t1-1",
        ),
        result(
          "c1",
          'export const SESSION_COOKIE = "portal_session"\nexport function readSession(request: Request) {}',
          now - 8 * minute + 10_000,
        ),
        assistant(
          [call("c2", "Grep", { pattern: "redirect\\(", path: "src" })],
          now - 7 * minute,
          "t1-2",
        ),
        result(
          "c2",
          'src/middleware.ts:42:  return Response.redirect("/dashboard")\nsrc/routes/login.ts:18: redirect("/dashboard")',
          now - 7 * minute + 5000,
        ),
        assistant(
          [
            said(
              "Found it: the middleware still looks for an old `session=` cookie, so every signed-out request is sent to `/dashboard`.",
            ),
            call("c3", "Edit", {
              file_path: "/home/you/work/portal/src/middleware.ts",
              old_string:
                '  const cookie = request.headers.get("cookie") ?? ""\n  if (!cookie.includes("session=")) return Response.redirect("/dashboard")',
              new_string:
                '  const session = await readSession(request)\n  if (session === null) return Response.redirect("/login")',
            }),
          ],
          now - 5 * minute,
          "t1-3",
        ),
        result(
          "c3",
          "The file /home/you/work/portal/src/middleware.ts has been updated.",
          now - 5 * minute + 10_000,
        ),
        assistant(
          [
            said(
              "Updated the middleware to read the real session and send missing sessions to `/login` instead.",
            ),
          ],
          now - 4 * minute,
          "t1-4",
        ),
        turnEnd(now - 3 * minute),
        user(
          "Run the auth tests and check for any other redirects to /dashboard.",
          now - 2 * minute,
        ),
        assistant(
          [call("c4", "Bash", { command: "bun test src/auth src/middleware.test.ts" })],
          now - 90_000,
          "t1-5",
        ),
      ],
    },
    t2: {
      id: "demo-t2",
      records: [
        user("Audit our auth dependencies for known issues.", now - 20 * minute),
        assistant([call("p1", "Bash", { command: "bun audit --json" })], now - 19 * minute, "t2-1"),
        result(
          "p1",
          '{"jose":{"severity":"high","title":"JWT algorithm confusion"},"cookie":{"severity":"low","title":"Improper prefix handling"}}',
          now - 19 * minute + 8000,
        ),
        assistant(
          [call("p2", "Read", { file_path: "/home/you/work/portal/package.json" })],
          now - 18 * minute,
          "t2-2",
        ),
        result(
          "p2",
          '"dependencies": {\n  "jose": "^4.14.4",\n  "cookie": "^0.6.0"\n}',
          now - 18 * minute + 4000,
        ),
        assistant(
          [
            said(
              "Two packages need attention: `jose` is two majors behind and has a published bypass, and `cookie` is a patch release behind. Upgrading `jose` changes one API call in `session.ts`. How would you like to proceed?",
            ),
          ],
          now - 8 * minute,
          "t2-3",
        ),
      ],
    },
    t3: {
      id: "demo-t3",
      records: [
        user("Draft the v11 release notes from the merged PRs since v10.", now - 45 * minute),
        assistant(
          [call("r1", "Bash", { command: "git log v10..HEAD --oneline --no-merges" })],
          now - 44 * minute,
          "t3-1",
        ),
        result(
          "r1",
          "a1b2 Plan: areas, projects and tasks\nc3d4 Plan: rhythms and weekly review\ne5f6 Fleet: terminals on other machines",
          now - 44 * minute + 6000,
        ),
        assistant(
          [said("I grouped the changes into four themes and wrote six bullets in RELEASE.md.")],
          now - 40 * minute,
          "t3-2",
        ),
        assistant(
          [
            call("r2", "Write", {
              file_path: "/home/you/work/lasso/RELEASE.md",
              content: "# lasso v11\n\n## Plan\n- Areas, projects and tasks\n",
            }),
          ],
          now - 38 * minute,
          "t3-3",
        ),
        result("r2", "File created successfully.", now - 38 * minute + 5000),
        assistant(
          [said("Done — RELEASE.md has the v11 notes, and all 42 tests pass.")],
          now - 13 * minute,
          "t3-4",
        ),
        turnEnd(now - 12 * minute),
      ],
    },
    t4: {
      id: "demo-t4",
      records: [
        user("Clean up the billing webhook handler.", now - 2 * hour),
        assistant(
          [call("b1", "Read", { file_path: "/home/you/work/t500/src/billing/webhook.ts" })],
          now - 2 * hour + 30_000,
          "t4-1",
        ),
        result(
          "b1",
          "export async function handle(request: Request) {\n  const body = await request.json()\n  return processEvent(body)\n}",
          now - 2 * hour + 40_000,
        ),
        assistant(
          [
            said(
              "I've split signature verification out of the handler and left the retry logic as it was. All 18 tests pass.",
            ),
          ],
          now - 70 * minute,
          "t4-2",
        ),
        turnEnd(now - 70 * minute + 2000),
      ],
    },
    t7: {
      id: "demo-t7",
      records: [
        user("Port the old analytics dashboard to the new chart component.", now - 18 * minute),
        assistant(
          [
            said("I'll start with the three report types and keep the existing filters."),
            call("a1", "Read", { file_path: "/home/you/work/marketing-site/src/charts/Chart.tsx" }),
          ],
          now - 16 * minute,
          "t7-1",
        ),
        result(
          "a1",
          "export function Chart({ rows }: { rows: Row[] }) {\n  return null\n}",
          now - 16 * minute + 5000,
        ),
        assistant(
          [call("a2", "Bash", { command: "bun test src/charts" })],
          now - 4 * minute,
          "t7-2",
        ),
      ],
    },
    t6: {
      id: "demo-t6",
      records: [
        user(
          "Draft the Acme invoice for December and check which invoices are still open.",
          now - 2 * hour,
        ),
        assistant(
          [call("s1", "Read", { file_path: "/home/you/bots/stub/invoices.md" })],
          now - 2 * hour + 20_000,
          "t6-1",
        ),
        result(
          "s1",
          "Acme · December retainer · $4,800 · net 15 · due Friday\nNorthwind · November · $2,300 · 9d overdue",
          now - 2 * hour + 30_000,
        ),
        assistant(
          [
            said(
              "Acme's December retainer is $4,800, net 15, due Friday. I left it as a draft so you can approve sending it.",
            ),
          ],
          now - 90 * minute,
          "t6-2",
        ),
        user("Anything else unpaid?", now - 60 * minute),
        assistant(
          [
            said(
              "Northwind's November invoice for $2,300 is 9 days overdue. Everything else is settled.",
            ),
          ],
          now - 58 * minute,
          "t6-3",
        ),
        turnEnd(now - 57 * minute),
      ],
    },
    t8: {
      id: "demo-t8",
      records: [
        user("Put together this week's summary for the team.", now - 3 * hour),
        assistant(
          [
            said(
              "Here's the draft: three launches shipped, the portal cutover moved to Monday, and two decisions are still open — the Acme invoice and the 52 Labs domain renewals.",
            ),
          ],
          now - 2.5 * hour,
          "t8-1",
        ),
        user("Nice. Hold it until I approve posting.", now - 2 * hour),
        assistant(
          [said("Drafted and held. Say the word and I'll post it to #team.")],
          now - 2 * hour + 30_000,
          "t8-2",
        ),
        turnEnd(now - 2 * hour + 35_000),
      ],
    },
    "parked:7": {
      id: "parked-7",
      records: [
        user("Move the contact form to the new endpoint.", now - 3 * hour),
        assistant(
          [
            said(
              "Moved the form to /api/contact and confirmed a test submission arrives. The tests pass.",
            ),
          ],
          now - 2.5 * hour,
          "p7-1",
        ),
        turnEnd(now - 2.5 * hour + 2000),
      ],
    },
  }

  return {
    now,
    fleet: { core: "studio", connected: true, terminals },
    bots,
    asks,
    parked,
    projects,
    machines,
    models,
    providers,
    usage: usage(now),
    meeting: {
      title: "Weekly sync",
      start: iso(now + 25 * minute),
      end: iso(now + 55 * minute),
      location: "https://meet.example.com/lasso-weekly",
      link: "https://meet.example.com/lasso-weekly",
      description: "Agenda: Q4 close, portal demo, and next week's priorities.",
    },
    appearance,
    seen: { t1: 1, t2: 0, t4: 1 },
    pins: ["t1", "bot:stub"],
    changes,
    sessions,
  }
}
