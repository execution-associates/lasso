// The prototype's sample data: a believable evening on titan. Every time is
// relative to `now`, so the elapsed counters read right whenever it opens.
import type { Bot, Terminal } from "../protocol.ts"
import type { Ask, Message, Thread } from "./parley.ts"
import type { AgentDetail, FileChange, JobRow, Line, World } from "./world.ts"

const min = 60_000
const home = "/home/stephan"

const terminal = (fields: Partial<Terminal> & { address: string; name: string }): Terminal => ({
  title: "",
  cwd: `${home}/projects/lasso`,
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels: {},
  cols: 120,
  rows: 40,
  createdMs: 0,
  ...fields,
})

const agentLabels = (project: string, branch: string | null) => ({
  "lasso.kind": "agent",
  "lasso.project": project,
  ...(branch === null
    ? {}
    : {
        "lasso.branch": branch,
        "lasso.checkout": `${home}/.lasso/worktrees/${project}/${branch.split("/").at(-1)}`,
      }),
})

const p = (text: string): Line => ({ kind: "prompt", text })
const say = (text: string): Line => ({ kind: "say", text })
const tool = (text: string): Line => ({ kind: "tool", text })
const out = (text: string): Line => ({ kind: "out", text })
const ok = (text: string): Line => ({ kind: "ok", text })
const dim = (text: string): Line => ({ kind: "dim", text })

const file = (path: string, status: FileChange["status"], diff: string): FileChange => {
  const lines = diff.split("\n")
  return {
    path,
    status,
    added: lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length,
    removed: lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length,
    diff,
  }
}

const detail = (fields: Partial<AgentDetail>): AgentDetail => ({
  model: "claude-opus-5-5",
  profile: "default",
  screen: [],
  files: [],
  dirty: false,
  steps: [],
  finish: "Finished; tests pass.",
  ...fields,
})

const hostFiles = [
  file(
    "src/reqhost.go",
    "modified",
    `@@ -41,22 +41,14 @@ func hostOf(req *http.Request) string {
 	if h := req.Header.Get("X-Lasso-Host"); h != "" {
 		return h
 	}
 	if h := req.URL.Query().Get("host"); h != "" {
 		return h
 	}
-	// Fall back to whatever the last POST /api/host attached, so a tab
-	// opened before per-tab hosts keeps working.
-	globalHostMu.RLock()
-	defer globalHostMu.RUnlock()
-	if globalHost != "" {
-		return globalHost
-	}
-	return "local"
+	return "local"
 }

-var (
-	globalHostMu sync.RWMutex
-	globalHost   string
-)
+// A tab names its host on every request; nothing is process-wide.`,
  ),
  file(
    "src/fileapi.go",
    "modified",
    `@@ -88,9 +88,9 @@ func (s *server) fileStat(w http.ResponseWriter, req *http.Request) {
-	host := currentHost()
+	host := hostOf(req)
 	backend, err := s.resolveBackend(req.Context(), host)
 	if err != nil {
 		writeError(w, http.StatusBadGateway, err)
 		return
 	}
@@ -140,7 +140,7 @@ func (s *server) fileWrite(w http.ResponseWriter, req *http.Request) {
-	host := currentHost()
+	host := hostOf(req)`,
  ),
  file(
    "src/reqhost_test.go",
    "added",
    `@@ -0,0 +1,18 @@
+package main
+
+import (
+	"net/http/httptest"
+	"testing"
+)
+
+func TestFileHostFollowsTheTab(t *testing.T) {
+	req := httptest.NewRequest("GET", "/api/file-stat?path=/etc/hosts", nil)
+	req.Header.Set("X-Lasso-Host", "minime")
+	if got := hostOf(req); got != "minime" {
+		t.Fatalf("hostOf = %q, want minime", got)
+	}
+	plain := httptest.NewRequest("GET", "/api/file-stat?path=/etc/hosts", nil)
+	if got := hostOf(plain); got != "local" {
+		t.Fatalf("hostOf without a header = %q, want local", got)
+	}
+}`,
  ),
]

const gateFiles = [
  file(
    "packages/gate/src/grants.ts",
    "modified",
    `@@ -12,8 +12,15 @@ export const Grant = Schema.Struct({
   agent: Schema.String,
   upstream: Schema.String,
   access: Access,
-  skills: Schema.Boolean,
+  /** Which of the upstream's skills the agent may load. */
+  skills: SkillAccess,
 })

+export const skillAllowed = (access: SkillAccess, name: string): boolean =>
+  access.mode === "all" || (access.mode === "named" && access.names.includes(name))
+
 export const grantOf = (grants: ReadonlyArray<Grant>, agent: string, upstream: string) =>
   grants.find((grant) => grant.agent === agent && grant.upstream === upstream)`,
  ),
  file(
    "packages/gate/src/grants.test.ts",
    "modified",
    `@@ -30,6 +30,14 @@ describe("grants", () => {
     expect(grantOf(grants, "jessica", "gmail")?.access.mode).toBe("all")
   })
+
+  it("allows only the named skills", () => {
+    const access = { mode: "named", names: ["invoices"] } as const
+    expect(skillAllowed(access, "invoices")).toBe(true)
+    expect(skillAllowed(access, "e-sign")).toBe(false)
+  })
 })`,
  ),
]

const pruneFiles = [
  file(
    "scripts/container.sh",
    "modified",
    `@@ -201,6 +201,18 @@ container_list() {
   isb ls --label lasso.worktree --format '{{.Name}} {{.Labels.lasso.worktree}}'
 }

+# Deletes the dev containers whose worktree is gone. A dry run unless -y.
+container_prune() {
+  local act="--dry-run"
+  [ "\${1:-}" = "-y" ] && act=""
+  isb prune --label lasso.worktree --missing-path $act
+}
+`,
  ),
  file(
    "mise.toml",
    "modified",
    `@@ -88,3 +88,7 @@ run = "scripts/container.sh list"
+
+[tasks."dev:prune"]
+description = "Delete dev containers whose worktree is gone (dry run; -y to act)"
+run = "scripts/container.sh prune"`,
  ),
]

const ogFiles = [
  file(
    "src/pages/work/[slug]/og.png.ts",
    "modified",
    `@@ -14,11 +14,13 @@ export const GET: APIRoute = async ({ params }) => {
   const study = await getEntry("work", params.slug!)
-  const title = study.data.title
+  // Long client names wrapped under the logo; set the title on two lines.
+  const title = balance(study.data.title, 28)
   return render(
     <Card
       title={title}
-      kicker="Case study"
+      kicker={study.data.client}
+      plate={study.data.plate ?? "coast-dusk"}
     />,
   )`,
  ),
  file(
    "src/content/work/ticket-500.md",
    "modified",
    `@@ -1,6 +1,7 @@
 ---
 title: "Ticket 500: a box office that stays up on sale day"
 client: "Ticket 500"
+plate: "pier-night"
 published: 2026-10-14
 ---`,
  ),
  file("public/og/ticket-500.png", "modified", "Binary file not shown."),
]

const ftsFiles = [
  file(
    "packages/server/src/search.ts",
    "modified",
    `@@ -1,9 +1,24 @@
-export const searchThreads = (db: Database, person: string, text: string) =>
-  db
-    .query("SELECT * FROM messages WHERE text LIKE ?")
-    .all(\`%\${text}%\`)
+// Searched in the FTS index, then filtered to the person's own threads:
+// a hit in someone else's thread reads as no hit at all.
+export const searchThreads = (db: Database, person: string, text: string) =>
+  db
+    .query(
+      \`SELECT m.id, m.thread_id, snippet(messages_fts, 0, '[', ']', '…', 12) AS snippet
+         FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
+         JOIN threads t ON t.id = m.thread_id
+        WHERE messages_fts MATCH ?1 AND t.person = ?2
+        ORDER BY rank LIMIT 50\`,
+    )
+    .all(quoteFts(text), person)`,
  ),
]

export const seed = (now: number): World => {
  const terminals: Array<Terminal> = [
    terminal({
      address: "t7",
      name: "lasso-7",
      title: "Per-tab host for the file viewer",
      cwd: `${home}/.lasso/worktrees/lasso/per-tab-host`,
      status: {
        state: "blocked",
        kind: "question",
        msg: "answer: Keep POST /api/host as a fallback for tabs opened before this change? (Keep it for one release · Remove it now · Show me both diffs)",
      },
      statusMs: now - 14 * min,
      createdMs: now - 52 * min,
      turn: 3,
      labels: agentLabels("lasso", "lasso/per-tab-host"),
    }),
    terminal({
      address: "t11",
      name: "gate-2",
      title: "Skill grants per upstream",
      cwd: `${home}/.lasso/worktrees/gate/skill-grants`,
      status: {
        state: "blocked",
        kind: "permission",
        msg: "Bash(bun test packages/gate --coverage && rm -rf .cache/gate-test)",
      },
      statusMs: now - 6 * min,
      createdMs: now - 31 * min,
      turn: 2,
      labels: agentLabels("gate", "gate/skill-grants"),
    }),
    terminal({
      address: "t14",
      name: "titan-iac-1",
      title: "Rotate the titan tunnel credentials",
      cwd: `${home}/projects/titan-iac`,
      status: { state: "blocked", kind: "permission", msg: "trust this folder" },
      statusMs: now - 2 * min,
      createdMs: now - 2 * min,
      turn: 0,
      labels: agentLabels("titan-iac", null),
    }),
    terminal({
      address: "t9",
      name: "parley-4",
      title: "Thread search with FTS5",
      cwd: `${home}/.lasso/worktrees/parley/fts-search`,
      status: { state: "working", kind: null, msg: null },
      statusMs: now - 23 * min - 14_000,
      createdMs: now - 40 * min,
      labels: agentLabels("parley", "parley/fts-search"),
    }),
    terminal({
      address: "t12",
      name: "isb-3",
      title: "Egress allowlist for VMs",
      cwd: `${home}/.lasso/worktrees/isb/vm-egress`,
      status: { state: "working", kind: null, msg: null },
      statusMs: now - 48 * min - 41_000,
      createdMs: now - 70 * min,
      labels: agentLabels("isb", "isb/vm-egress"),
    }),
    terminal({
      address: "minime/t4",
      name: "lasso-9",
      title: "Mac app: hover preview in the Files column",
      cwd: "/Volumes/External/minime/src/lasso-desktop",
      status: { state: "working", kind: null, msg: null },
      statusMs: now - 72 * min - 5_000,
      createdMs: now - 95 * min,
      labels: agentLabels("lasso", "lasso/files-hover"),
    }),
    terminal({
      address: "t5",
      name: "lasso-5",
      title: "Prune dev containers whose worktree is gone",
      cwd: `${home}/.lasso/worktrees/lasso/dev-prune`,
      status: {
        state: "done",
        kind: null,
        msg: "Added mise run dev:prune with a dry run by default; 14 tests pass.",
      },
      statusMs: now - 35 * min,
      createdMs: now - 81 * min,
      turn: 4,
      labels: agentLabels("lasso", "lasso/dev-prune"),
    }),
    terminal({
      address: "t8",
      name: "exa-site-2",
      title: "Open Graph images for case studies",
      cwd: `${home}/.lasso/worktrees/exa-site/og-images`,
      status: {
        state: "done",
        kind: null,
        msg: "Regenerated 6 OG images; the Ticket 500 title now wraps on two lines.",
      },
      statusMs: now - 64 * min,
      createdMs: now - 2 * 60 * min,
      turn: 2,
      labels: agentLabels("exa-site", "exa-site/og-images"),
    }),
    terminal({
      address: "t3",
      name: "parley-2",
      title: "Review the attachment sweep",
      cwd: `${home}/projects/parley`,
      status: { state: "idle", kind: null, msg: null },
      statusMs: now - 2 * 60 * min - 12 * min,
      createdMs: now - 5 * 60 * min,
      turn: 6,
      labels: agentLabels("parley", null),
    }),
    terminal({
      address: "t1",
      name: "shell-1",
      title: "titan",
      cwd: home,
      program: "bash",
      status: null,
      statusMs: now - 3 * 60 * min,
      createdMs: now - 9 * 60 * min,
      turn: 0,
      labels: { "lasso.kind": "terminal", "lasso.command": "" },
    }),
    // Children: terminals started from inside another (`hc run --bg`).
    terminal({
      address: "t31",
      name: "lasso-7-tests",
      title: "bun test --watch packages/server",
      cwd: `${home}/.lasso/worktrees/lasso/per-tab-host`,
      program: "bun",
      statusMs: now - 31 * min,
      createdMs: now - 31 * min,
      turn: 0,
      labels: {
        "lasso.kind": "terminal",
        "lasso.project": "lasso",
        "lasso.parent": "t7",
        "lasso.by": "agent",
        "lasso.command": "bun test --watch packages/server",
      },
    }),
    terminal({
      address: "t32",
      name: "lasso-7-shell",
      title: "shell",
      cwd: `${home}/.lasso/worktrees/lasso/per-tab-host`,
      program: "bash",
      statusMs: now - 18 * min,
      createdMs: now - 18 * min,
      turn: 0,
      labels: {
        "lasso.kind": "terminal",
        "lasso.project": "lasso",
        "lasso.parent": "t7",
        "lasso.by": "you",
        "lasso.command": "",
      },
    }),
    terminal({
      address: "t33",
      name: "isb-3-watch",
      title: "cargo watch -x 'test -p isb-net'",
      cwd: `${home}/.lasso/worktrees/isb/vm-egress`,
      program: "cargo",
      statusMs: now - 44 * min,
      createdMs: now - 44 * min,
      turn: 0,
      labels: {
        "lasso.kind": "terminal",
        "lasso.project": "isb",
        "lasso.parent": "t12",
        "lasso.by": "agent",
        "lasso.command": "cargo watch -x 'test -p isb-net'",
      },
    }),
    // The bots' own terminals.
    ...["jessica", "stub", "clem", "exa"].map((name, index) =>
      terminal({
        address: `t2${index}`,
        name,
        title: name,
        cwd: `${home}/bots/${name}`,
        status: { state: "idle", kind: null, msg: null },
        statusMs: now - (index + 1) * 9 * min,
        createdMs: now - 26 * 60 * min,
        labels: { "lasso.kind": "bot", "lasso.bot": name },
      }),
    ),
    ...["olivia", "fitty", "harbor"].map((name) =>
      terminal({
        address: `lasso-bot-${name}/t1`,
        name,
        title: name,
        cwd: `/home/dev/bots/${name}`,
        status: { state: "idle", kind: null, msg: null },
        statusMs: now - 17 * min,
        createdMs: now - 26 * 60 * min,
        labels: { "lasso.kind": "bot", "lasso.bot": name },
      }),
    ),
  ]

  const details: Record<string, AgentDetail> = {
    t7: detail({
      screen: [
        p(
          "The file viewer still follows a process-wide host. Make it per tab, like the terminal, and drop the global if nothing needs it.",
        ),
        say("I'll trace where the host is read today."),
        tool('Grep("currentHost", path: "src/")'),
        out("Found 14 matches in 6 files"),
        tool("Read(src/reqhost.go)"),
        out("Read 212 lines"),
        say(
          "Every /api call already carries X-Lasso-Host from the tab. Three handlers still fall back to the global: file-stat, file-write and the upload trio.",
        ),
        tool("Update(src/reqhost.go)"),
        out("Updated src/reqhost.go with 1 addition and 12 removals"),
        tool("Update(src/fileapi.go)"),
        out("Updated src/fileapi.go with 2 additions and 2 removals"),
        tool("Bash(hc run --bg -- bun test --watch packages/server)"),
        out("Started t31 beside this terminal"),
        tool("Bash(go test ./src -run 'TestFileHost|TestReqHost')"),
        ok("ok  	lasso	3.214s"),
        say(
          "One decision before I delete the global: tabs opened before this change never set the header and still POST /api/host.",
        ),
      ],
      files: hostFiles,
      dirty: true,
      chat: [
        {
          kind: "user",
          text: "The file viewer still follows a process-wide host. Make it per tab, like the terminal, and drop the global if nothing needs it.",
        },
        {
          kind: "thinking",
          seconds: 12,
          text: "Per-tab hosts already exist for the terminal (X-Lasso-Host). The file endpoints may still read the global set by POST /api/host. Find every reader first; old tabs that never send the header are the risk.",
        },
        {
          kind: "todos",
          todos: [
            { text: "Find every reader of the process-wide host", state: "done" },
            { text: "Make the file endpoints read the tab's host", state: "done" },
            { text: "Decide what happens to POST /api/host", state: "active" },
            { text: "Remove the global and its lock", state: "pending" },
            { text: "Test both paths", state: "pending" },
          ],
        },
        {
          kind: "task",
          text: "Explore: every reader of currentHost",
          summary: "6 tool calls · 41s",
          tools: [
            { name: "Grep", target: '"currentHost" in src/', summary: "14 matches in 6 files" },
            { name: "Read", target: "src/reqhost.go", summary: "212 lines" },
            { name: "Read", target: "src/fileapi.go", summary: "388 lines" },
            { name: "Read", target: "src/upload.go", summary: "140 lines" },
            { name: "Grep", target: '"/api/host" in src/web', summary: "3 matches" },
            { name: "Read", target: "src/web/src/lib/host.ts", summary: "96 lines" },
          ],
        },
        {
          kind: "text",
          text: "Every `/api` call already carries **X-Lasso-Host** from the tab. Three handlers still fall back to the global: `file-stat`, `file-write` and the upload trio.",
        },
        {
          kind: "tool",
          name: "Read",
          target: "src/reqhost.go",
          summary: "212 lines",
          input: "src/reqhost.go",
          output:
            'func hostOf(req *http.Request) string {\n\tif h := req.Header.Get("X-Lasso-Host"); h != "" {\n\t\treturn h\n\t}\n\t…',
        },
        {
          kind: "tool",
          name: "Edit",
          target: "src/reqhost.go",
          summary: "+1 -12",
          added: 1,
          removed: 12,
          diff: '@@ -48,13 +48,2 @@ func hostOf(req *http.Request) string {\n-\t// Fall back to whatever the last POST /api/host attached.\n-\tglobalHostMu.RLock()\n-\tdefer globalHostMu.RUnlock()\n-\tif globalHost != "" {\n-\t\treturn globalHost\n-\t}\n-\treturn "local"\n+\treturn "local"\n }',
        },
        {
          kind: "tool",
          name: "Edit",
          target: "src/fileapi.go",
          summary: "+2 -2",
          added: 2,
          removed: 2,
          diff: "@@ -88,3 +88,3 @@ func (s *server) fileStat(w http.ResponseWriter, req *http.Request) {\n-\thost := currentHost()\n+\thost := hostOf(req)\n@@ -140,3 +140,3 @@ func (s *server) fileWrite(w http.ResponseWriter, req *http.Request) {\n-\thost := currentHost()\n+\thost := hostOf(req)",
        },
        {
          kind: "tool",
          name: "Write",
          target: "src/reqhost_test.go",
          summary: "+18",
          added: 18,
          removed: 0,
          input: "src/reqhost_test.go",
          output: "func TestFileHostFollowsTheTab(t *testing.T) { … }",
        },
        { kind: "spawn", text: "bun test --watch packages/server", address: "t31" },
        {
          kind: "tool",
          name: "Bash",
          target: "go test ./src -run 'TestFileHost|TestReqHost'",
          summary: "ok 3.2s",
          input: "go test ./src -run 'TestFileHost|TestReqHost'",
          output: "ok  \tlasso\t3.214s",
        },
        {
          kind: "text",
          text: "One decision before I delete the global: tabs opened before this change never set the header and still `POST /api/host`.",
        },
      ],
      questions: [
        {
          header: "Fallback",
          text: "Keep POST /api/host as a fallback for tabs opened before this change?",
          options: ["Keep it for one release", "Remove it now", "Show me both diffs"],
          multi: false,
        },
        {
          header: "Handlers",
          text: "Which handlers should follow the tab's host in this change?",
          options: ["file-stat", "file-write", "the upload trio", "file-delete"],
          multi: true,
        },
      ],
      finish: "File endpoints follow the tab's host; the global is gone. 9 tests pass.",
    }),
    t5: detail({
      screen: [
        p(
          "Add a mise task that deletes dev containers whose worktree is gone. Dry run by default.",
        ),
        say(
          "Added `mise run dev:prune`, a dry run unless `-y`. It never touches a container whose worktree exists. 14 tests pass.",
        ),
      ],
      files: pruneFiles,
      dirty: false,
      chat: [
        {
          kind: "user",
          text: "Add a mise task that deletes dev containers whose worktree is gone. Dry run by default.",
        },
        {
          kind: "thinking",
          seconds: 9,
          text: "The container names carry the worktree; isb can prune by label and missing path, so the task only has to call that and default to a dry run.",
        },
        {
          kind: "todos",
          todos: [
            { text: "Read how scripts/container.sh names and lists containers", state: "active" },
            { text: "Add container_prune with a dry run by default", state: "pending" },
            { text: "Wire it as mise run dev:prune", state: "pending" },
            { text: "Run it against the real list", state: "pending" },
          ],
        },
        {
          kind: "tool",
          name: "Read",
          target: "scripts/container.sh",
          summary: "264 lines",
          input: "scripts/container.sh",
          output:
            "container_list() {\n  isb ls --label lasso.worktree --format '{{.Name}} {{.Labels.lasso.worktree}}'\n}",
        },
        {
          kind: "tool",
          name: "Grep",
          target: '"missing-path" in ~/projects/isb/docs',
          summary: "2 matches",
          input: "missing-path",
          output:
            "docs/cli.md:212: isb prune --label KEY --missing-path\ndocs/cli.md:219: deletes sandboxes whose label's path is gone",
        },
        {
          kind: "tool",
          name: "Edit",
          target: "scripts/container.sh",
          summary: "+7",
          added: 7,
          removed: 0,
          diff: '@@ -201,6 +201,13 @@ container_list() {\n+# Deletes the dev containers whose worktree is gone. A dry run unless -y.\n+container_prune() {\n+  local act="--dry-run"\n+  [ "${1:-}" = "-y" ] && act=""\n+  isb prune --label lasso.worktree --missing-path $act\n+}\n+',
        },
        {
          kind: "tool",
          name: "Edit",
          target: "mise.toml",
          summary: "+4",
          added: 4,
          removed: 0,
          diff: '@@ -88,3 +88,7 @@ run = "scripts/container.sh list"\n+\n+[tasks."dev:prune"]\n+description = "Delete dev containers whose worktree is gone (dry run; -y to act)"\n+run = "scripts/container.sh prune"',
        },
        {
          kind: "tool",
          name: "Bash",
          target: "mise run dev:prune",
          summary: "ok 1.8s",
          input: "mise run dev:prune",
          output:
            "would delete dev-lasso-old-ui-3f2a (worktree gone)\nwould delete dev-lasso-chat-queue-91be (worktree gone)\n2 containers to delete; run with -y to act",
        },
        {
          kind: "tool",
          name: "Bash",
          target: "bun test scripts",
          summary: "ok 14 pass 2.3s",
          input: "bun test scripts",
          output: " 14 pass\n 0 fail\nRan 14 tests across 3 files. [2.30s]",
        },
        {
          kind: "todos",
          todos: [
            { text: "Read how scripts/container.sh names and lists containers", state: "done" },
            { text: "Add container_prune with a dry run by default", state: "done" },
            { text: "Wire it as mise run dev:prune", state: "done" },
            { text: "Run it against the real list", state: "done" },
          ],
        },
        {
          kind: "text",
          text: "Added `mise run dev:prune`. It is a **dry run** unless you pass `-y`, and it never touches a container whose worktree still exists.\n\n- `scripts/container.sh`: `container_prune`\n- `mise.toml`: the `dev:prune` task\n\nOn titan it would delete 2 containers today. 14 tests pass.",
        },
        {
          kind: "turnEnd",
          files: [
            { path: "scripts/container.sh", added: 7, removed: 0 },
            { path: "mise.toml", added: 4, removed: 0 },
          ],
        },
      ],
    }),
    t11: detail({
      screen: [
        p("Grants should name which skills an agent gets per upstream, not just on or off."),
        say("Reading the grant schema and its tests."),
        tool("Read(packages/gate/src/grants.ts)"),
        out("Read 148 lines"),
        tool("Update(packages/gate/src/grants.ts)"),
        out("Updated packages/gate/src/grants.ts with 9 additions and 1 removal"),
        tool("Update(packages/gate/src/grants.test.ts)"),
        out("Updated packages/gate/src/grants.test.ts with 6 additions"),
        say("Running the gate tests with coverage, then clearing the test cache."),
      ],
      files: gateFiles,
      dirty: true,
      spawn: "bun test packages/gate --coverage --watch",
      finish: "Grants carry named skills; coverage 94% on grants.ts.",
    }),
    t14: detail({
      screen: [
        p("Rotate the titan tunnel credentials and update the cloudflared unit."),
        dim("Do you trust the files in this folder?"),
        dim(`${home}/projects/titan-iac`),
      ],
      finish: "New tunnel credentials in 1Password; cloudflared restarted cleanly.",
    }),
    t9: detail({
      screen: [
        p(
          "Add full-text search over a person's threads. Use FTS5 and never return a hit from someone else's thread.",
        ),
        say(
          "Plan: an FTS5 table kept by triggers, the query filtered to the person, then per-hit checks.",
        ),
        tool("Read(packages/server/src/db.ts)"),
        out("Read 402 lines"),
        tool("Update(packages/server/src/db.ts)"),
        out("Updated packages/server/src/db.ts with 22 additions"),
        tool("Update(packages/server/src/search.ts)"),
        out("Updated packages/server/src/search.ts with 15 additions and 4 removals"),
        tool("Bash(bun test packages/server)"),
      ],
      files: ftsFiles,
      dirty: true,
      steps: [
        "Running bun test packages/server · 41 of 58",
        "Reading packages/server/src/threads.ts",
        "Editing packages/server/src/search.ts",
        "Running bun test packages/server · 58 of 58",
      ],
      finish: "Search uses FTS5 filtered by person; 58 tests pass.",
    }),
    t12: detail({
      screen: [
        p(
          "VMs with a closed network should still reach the hosts in their egress list. Allowlist by name, not IP.",
        ),
        tool("Read(crates/isb-net/src/proxy.rs)"),
        out("Read 611 lines"),
        say(
          "The proxy resolves names before it checks them. I'll check the SNI first, then resolve.",
        ),
        tool("Update(crates/isb-net/src/allow.rs)"),
        out("Updated crates/isb-net/src/allow.rs with 31 additions and 8 removals"),
        tool("Bash(hc run --bg -- cargo watch -x 'test -p isb-net')"),
        out("Started t33 beside this terminal"),
        tool("Bash(cargo test -p isb-net)"),
      ],
      steps: [
        "cargo test -p isb-net · compiling",
        "Reading crates/isb-net/src/proxy.rs",
        "Editing crates/isb-net/src/allow.rs",
        "cargo test -p isb-net · 112 passed",
      ],
      finish: "Egress checks the SNI before resolving; 112 tests pass.",
    }),
    "minime/t4": detail({
      screen: [
        p(
          "The Files column's hover preview should never fetch past its caps. Check the preview path.",
        ),
        tool("Read(mac/Sources/LassoDesktopKit/File/HoverPreview.swift)"),
        out("Read 188 lines"),
        tool("Bash(mac/Scripts/dev.sh test --filter HoverPreview)"),
        ok("Test Suite 'HoverPreviewTests' passed: 9 tests"),
        tool("Bash(mac/Scripts/dev.sh parity)"),
      ],
      steps: [
        "Running dev.sh parity · 12 of 31 states",
        "Running dev.sh parity · 24 of 31 states",
        "Reading mac/Spec/fixtures/files-hover.json",
      ],
      finish: "Preview stops at 256 KB; parity passes on all 31 states.",
    }),
    t8: detail({
      screen: [
        p("The OG images for case studies cut off long titles. Fix the card and regenerate them."),
        tool("Read(src/pages/work/[slug]/og.png.ts)"),
        out("Read 61 lines"),
        tool("Update(src/pages/work/[slug]/og.png.ts)"),
        out("Updated with 4 additions and 2 removals"),
        tool("Bash(bun run build && bun run og)"),
        ok("Generated 6 images in public/og"),
        say(
          "Regenerated all six. The Ticket 500 title now balances over two lines. The changes are not committed yet.",
        ),
      ],
      files: ogFiles,
      dirty: true,
    }),
    t3: detail({
      screen: [
        p(
          "Review the attachment sweep for anything that could delete a file the person still has.",
        ),
        say(
          "The sweep reads retention per person at each run and removes files past it. Nothing deletes on a quota change alone.",
        ),
        say(
          "Two notes: the sweep holds one connection for the whole pass, and an attachment_removed event is sent per file. Both look right.",
        ),
      ],
    }),
    t1: detail({
      model: "",
      profile: "",
      screen: [
        dim("Last login: Fri Nov 28 08:02:11 2026 from 100.79.171.47"),
        dim("stephan@titan:~$ uptime"),
        dim(" 21:14:03 up 23 days,  4:51,  3 users,  load average: 2.14, 1.88, 1.73"),
        dim("stephan@titan:~$ systemctl --user is-active herdr lasso-desktop-tunnel"),
        dim("active"),
        dim("active"),
      ],
    }),
    t31: detail({
      model: "",
      profile: "",
      screen: [
        dim("$ bun test --watch packages/server"),
        dim("bun test v1.4.2"),
        dim(" "),
        dim("packages/server/src/reqhost.test.ts:"),
        dim("  ✓ hostOf reads X-Lasso-Host [0.41ms]"),
        dim("  ✓ hostOf falls back to local [0.08ms]"),
        dim("packages/server/src/fileapi.test.ts:"),
        dim("  ✓ file-stat follows the tab's host [2.10ms]"),
        dim("  ✓ file-write follows the tab's host [1.88ms]"),
        dim(" "),
        dim(" 58 pass"),
        dim(" 0 fail"),
        dim(" 141 expect() calls"),
        dim("Ran 58 tests across 9 files. [1.42s]"),
      ],
    }),
    t32: detail({
      model: "",
      profile: "",
      screen: [
        dim("stephan@titan:~/.lasso/worktrees/lasso/per-tab-host$ git status --short"),
        dim(" M src/fileapi.go"),
        dim(" M src/reqhost.go"),
        dim("?? src/reqhost_test.go"),
      ],
    }),
    t33: detail({
      model: "",
      profile: "",
      screen: [
        dim("$ cargo watch -x 'test -p isb-net'"),
        dim("[Running 'cargo test -p isb-net']"),
        dim(
          "   Compiling isb-net v1.0.3 (/home/stephan/.lasso/worktrees/isb/vm-egress/crates/isb-net)",
        ),
        dim("    Finished test [unoptimized + debuginfo] target(s) in 6.82s"),
        dim("     Running unittests src/lib.rs"),
        dim("test result: ok. 112 passed; 0 failed; 0 ignored; finished in 0.94s"),
        dim("[Finished running. Exit status: 0]"),
      ],
    }),
    t20: detail({
      screen: [
        dim("parley: 1 new message in Cloudflare invoice"),
        tool("gmail.search(from:billing@cloudflare.com newer_than:2d)"),
        out("1 thread: Your Cloudflare invoice is available"),
        tool("odoo.search_read(account.move, partner: Cloudflare, last 2)"),
        out("Oct: $41.78 · Sep: $41.78"),
        say("New invoice is $42.18, within $0.40 of October. Asking Stephan before paying."),
        tool('parley.ask(money, "Pay the $42.18 Cloudflare invoice from the EXA card?")'),
        ok("Ask filed in Stephan's Inbox"),
      ],
    }),
    t21: detail({ screen: [dim("Waiting for the next event on parley.")] }),
    t22: detail({ screen: [dim("Waiting for the next event on parley.")] }),
    t23: detail({ screen: [dim("Waiting for the next event on parley.")] }),
    "lasso-bot-olivia/t1": detail({ screen: [dim("Waiting for the next event on parley.")] }),
    "lasso-bot-harbor/t1": detail({ screen: [dim("Waiting for the next event on parley.")] }),
    "lasso-bot-fitty/t1": detail({
      screen: [
        dim("parley: job Sunday meal plan fired"),
        say("I need this week's runs to size the meals."),
        tool("parley.ask(permission, Bash curl … strava.com)"),
      ],
    }),
  }

  const bot = (fields: Partial<Bot> & { name: string }): Bot => ({
    folder: `~/bots/${fields.name}`,
    machine: null,
    model: "anthropic/claude-opus-5-5",
    profile: null,
    channel: "parley",
    channels: [],
    args: [],
    ownMcpOnly: true,
    shellSandbox: false,
    shellHosts: [],
    autostart: true,
    sandbox: false,
    forwards: [],
    env: {},
    held: false,
    terminal: null,
    status: { state: "idle", kind: null, msg: null },
    ...fields,
  })

  const bots: Array<Bot> = [
    bot({
      name: "jessica",
      terminal: "t20",
      channels: ["gmail-push"],
      env: {
        GMAIL_TOKEN: "ya29.a0AfB_byC4kq7vN2mTz8Lx1pQeR",
        TODOIST_API_TOKEN: "0f3c9a7e51d24b8c96e0a4f2d7b1c853",
        ODOO_API_KEY: "odoo_8Kd2nQ7vXw4LmZp9R3tY",
        LASSO_URL: "http://127.0.0.1:8090",
        TZ: "America/Los_Angeles",
      },
    }),
    bot({
      name: "stub",
      terminal: "t21",
      profile: "frugal",
      env: {
        GH_TOKEN: "github_pat_11AB4Q7ZI0kV2mXr8Np3",
        LINEAR_API_KEY: "lin_api_Hq7m2Kx9Vt4Wp8Lz3Rb6",
      },
    }),
    bot({ name: "clem", terminal: "t22", env: { TZ: "America/Los_Angeles" } }),
    bot({
      name: "ledger",
      held: true,
      terminal: null,
      status: null,
      env: { ODOO_API_KEY: "odoo_3Rt9Mv2Xq7Lp4Kz8Wn6B" },
    }),
    bot({
      name: "exa",
      terminal: "t23",
      channels: ["mattermost"],
      env: {
        MATTERMOST_TOKEN: "mm8x3kq7p2vz9t4wn6rb5yc1hd",
        KANEO_TOKEN: "kaneo_Vx7p2Qm9Lt4Rz8Wk3N",
      },
    }),
    bot({
      name: "olivia",
      folder: "~/bots/olivia",
      machine: "lasso-bot-olivia",
      sandbox: true,
      terminal: "lasso-bot-olivia/t1",
      profile: "gateway-only",
      model: "refuseless/deepseek-v4.1",
      forwards: [8090],
      shellSandbox: true,
      shellHosts: ["arxiv.org", "*.semanticscholar.org"],
      env: { SEMANTIC_SCHOLAR_KEY: "s2k_Pq7Zm2Xv9Lt4Rw8Kd3N" },
    }),
    bot({
      name: "fitty",
      folder: "~/bots/fitty",
      machine: "lasso-bot-fitty",
      sandbox: true,
      terminal: "lasso-bot-fitty/t1",
      profile: "frugal",
      forwards: [8090],
      shellSandbox: true,
      shellHosts: ["www.strava.com"],
      env: { STRAVA_TOKEN: "2f9c71a4e8b05d36c1a9f7e42b8d0c5a" },
    }),
    bot({
      name: "harbor",
      folder: "~/bots/harbor",
      machine: "lasso-bot-harbor",
      sandbox: true,
      terminal: "lasso-bot-harbor/t1",
      profile: "frugal",
      forwards: [8090],
      env: { CALENDAR_TOKEN: "ya29.c0Hb7Xq2Mv9Lt4Rz8Wk3", PRACTICE_TZ: "America/Los_Angeles" },
    }),
  ]

  const roles: Record<string, string> = {
    jessica: "Personal assistant",
    stub: "Release steward for lasso",
    clem: "Calendar and scheduling",
    ledger: "Bookkeeping in Odoo",
    exa: "EXA team assistant",
    olivia: "Research and reading list",
    fitty: "Training log and meals",
    harbor: "Front desk for Harbor Dental",
  }

  const iso = (ms: number) => new Date(ms).toISOString()
  const thread = (id: string, botName: string, title: string, ago: number): Thread => ({
    id,
    bot: botName,
    kind: "thread",
    title,
    archived: false,
    created_at: iso(now - ago),
  })
  const threads: Array<Thread> = [
    thread("j-invoice", "jessica", "Cloudflare invoice", 25 * min),
    thread("j-travel", "jessica", "Thanksgiving travel", 3 * 60 * min),
    thread("j-ticket500", "jessica", "Ticket 500 renewal", 5 * 60 * min),
    thread("j-week", "jessica", "Week of December 1", 20 * 60 * min),
    thread("j-venue", "jessica", "OCAI December meetup venue", 26 * 60 * min),
    thread("j-dentist", "jessica", "Dentist reschedule", 2 * 24 * 60 * min),
    thread("s-release", "stub", "Release 7.42 notes", 4 * 60 * min),
    thread("s-ci", "stub", "Flaky macOS runner", 28 * 60 * min),
    thread("c-standup", "clem", "Standup times next week", 7 * 60 * min),
    thread("l-close", "ledger", "November close", 3 * 24 * 60 * min),
    thread("e-kaneo", "exa", "Kaneo board cleanup", 6 * 60 * min),
    thread("e-guests", "exa", "Guest access for Northwind", 30 * 60 * min),
    thread("o-memory", "olivia", "Reading list: agent memory", 9 * 60 * min),
    thread("f-meals", "fitty", "Meal plan for the week", 40 * min),
    thread("f-strava", "fitty", "Connect Strava", 15 * min),
    thread("h-week", "harbor", "Front desk this week", 50 * min),
  ]

  let cursor = 0
  const message = (
    threadId: string,
    role: "person" | "bot",
    text: string,
    ago: number,
  ): Message => {
    cursor += 1
    return {
      id: `m${cursor}`,
      thread_id: threadId,
      cursor: String(cursor),
      role,
      text,
      done: true,
      created_at: iso(now - ago),
    }
  }

  const messages: Array<Message> = [
    message(
      "j-invoice",
      "bot",
      "Cloudflare's November invoice for the **EXA** account came in: **$42.18**, due December 3.\n\nIt is within $0.40 of October ($41.78). The difference is Workers requests, up 6%.",
      25 * min,
    ),
    message(
      "j-travel",
      "person",
      "Can you check whether the Alaska flight on Wednesday moved?",
      3 * 60 * min,
    ),
    message(
      "j-travel",
      "bot",
      "It did. **AS 1121** now leaves SNA at **6:55 am** (it was 7:40). Seat 8C is kept.\n\n- Calendar event moved\n- Lyft reminder moved to 5:30 am\n- Landing at SEA is now 9:41 am\n\nShould I tell your mom about the earlier landing?",
      3 * 60 * min - 2 * min,
    ),
    message("j-travel", "person", "Yes, text her.", 2 * 60 * min + 50 * min),
    message(
      "j-travel",
      "bot",
      'Sent. She answered: "See you at 10 then, I\'ll be at arrivals."',
      2 * 60 * min + 41 * min,
    ),
    message(
      "j-ticket500",
      "bot",
      "Ticket 500's hosting renews on **December 12** at $240 a year. Their traffic is up 30% since September, which puts them past the current plan's limit in about six weeks.\n\nThree ways to go:\n\n1. Renew as is and revisit in January\n2. Move them to the $360 plan and bill the difference\n3. Ask Dana first\n\nI'd pick 3: she mentioned budget cuts on the last call.",
      5 * 60 * min,
    ),
    message(
      "j-ticket500",
      "bot",
      "Dana's last email (Nov 19) is in the thread `Re: Q1 planning` if you want it before deciding.",
      5 * 60 * min - 3 * min,
    ),
    message(
      "j-week",
      "bot",
      "Your week of December 1:\n\n- **Mon** OCAI board call at 10:00\n- **Tue** Ticket 500 check-in, Dentist (held)\n- **Wed** Nothing booked; I kept the morning clear for the lasso release\n- **Thu** EXA team sync, then dinner with Priya at 7\n- **Fri** Weekly review at 4\n\nTodoist has 12 open tasks due this week; 3 are overdue.",
      20 * 60 * min,
    ),
    message("j-week", "person", "Move the overdue ones to Wednesday morning.", 19 * 60 * min),
    message(
      "j-week",
      "bot",
      "Moved all three to Wednesday 9:00–11:00 and blocked the time on your calendar.",
      19 * 60 * min - min,
    ),
    message(
      "j-venue",
      "person",
      "Find a venue for about 60 people on December 18 in Irvine. Projector, evening, under $1,500.",
      26 * 60 * min,
    ),
    message(
      "j-venue",
      "bot",
      "Three fit:\n\n1. **Cove at UCI Research Park**, 80 seats, $1,200, AV included. Free that evening.\n2. **Irvine Spectrum community room**, 60 seats, $600, bring your own projector.\n3. **Vast offices**, 70 seats, free for community events, but they need a week's notice.\n\nCove is the safest. Want me to ask them for a hold?",
      25 * 60 * min,
    ),
    message(
      "j-dentist",
      "bot",
      "Dr. Patel's office offered **Tue Dec 9 at 10:20** or **Thu Dec 11 at 3:40**. I held neither; Tuesday collides with nothing.",
      2 * 24 * 60 * min,
    ),
    message(
      "s-release",
      "bot",
      "Draft notes for **7.42** are ready:\n\n- Per-tab hosts for the file viewer\n- `mise run dev:prune`\n- The Mac app's Files column previews stop at their caps\n\nCI is green on Linux; the macOS runner is still flaky.",
      4 * 60 * min,
    ),
    message(
      "s-ci",
      "bot",
      "The macOS runner failed 3 of the last 20 runs, always in `TestDesktopContract` at the same fixture load. Looks like a race on the fixtures folder.",
      28 * 60 * min,
    ),
    message(
      "c-standup",
      "bot",
      "Next week's standups: Mon–Thu at 9:15, Friday skipped for the review. Priya can't make Tuesday.",
      7 * 60 * min,
    ),
    message(
      "l-close",
      "bot",
      "November close is 80% done. Waiting on two Stripe payouts to reconcile before I post the last entries.",
      3 * 24 * 60 * min,
    ),
    message(
      "e-kaneo",
      "bot",
      "The EXA board has 14 tasks untouched for 30 days. I can archive the 9 in **Done** and ask owners about the other 5.",
      6 * 60 * min,
    ),
    message(
      "e-guests",
      "bot",
      "Northwind asked for guest access for two people. That adds them to the Northwind team only.",
      30 * 60 * min,
    ),
    message(
      "o-memory",
      "bot",
      "Five papers on agent memory this week. The best two:\n\n- *Episodic Recall for Long-Horizon Agents* (sharp ablations)\n- *Notes as State* (close to how the bots keep NOTES.md)\n\nSummaries are in `reading/2026-11-28.md`.",
      9 * 60 * min,
    ),
    message(
      "f-meals",
      "bot",
      "The Sunday meal plan job fired. I want to size portions to this week's runs, which needs one Strava call.",
      40 * min,
    ),
    message(
      "f-strava",
      "bot",
      "I added Strava's MCP server to my `.mcp.json` so I can read runs without your token in my env. It needs you to sign in once.\n\n[Sign in to Strava](https://lasso.knowsuchagency.ai/b/fitty/oauth/start?server=strava)\n\nLasso runs the sign-in and keeps the token in my fnox store.",
      15 * min,
    ),
    message("h-week", "person", "How many new-patient bookings came in this week?", 52 * min),
    message(
      "h-week",
      "bot",
      "Seven new patients booked this week, **three** of them for Saturday cleanings. Two asked about insurance; I answered from the practice's coverage sheet.",
      50 * min,
    ),
  ]

  const unread: Record<string, number> = {
    "j-invoice": 1,
    "j-ticket500": 2,
    "j-venue": 1,
    "s-release": 1,
    "o-memory": 1,
    "f-meals": 1,
    "f-strava": 1,
  }

  const asks: Array<Ask> = [
    {
      id: "ask-cloudflare",
      bot: "jessica",
      thread_id: "j-invoice",
      question: "Pay the $42.18 Cloudflare invoice from the EXA card?",
      why: "Due December 3. Within $0.40 of last month.",
      category: "money",
      options: [
        { id: "approve", label: "Approve" },
        { id: "decline", label: "Decline" },
      ],
      allow_other: true,
      state: "open",
      revision: 1,
      created_at: iso(now - 24 * min),
    },
    {
      id: "ask-strava",
      bot: "fitty",
      thread_id: "f-meals",
      question: "Let fitty call Strava with your token?",
      why: "To read this week's runs for the meal plan.",
      category: "permission",
      options: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
      allow_other: false,
      state: "open",
      revision: 1,
      permission: {
        tool_name: "Bash",
        description: "Fetch this week's runs from Strava",
        input_preview:
          'curl -s -H "Authorization: Bearer $STRAVA_TOKEN" "https://www.strava.com/api/v3/athlete/activities?per_page=20"',
      },
      created_at: iso(now - 39 * min),
    },
  ]

  const job = (
    id: string,
    botName: string,
    name: string,
    cron: string,
    message: string,
    fields: Partial<JobRow> = {},
  ): JobRow => ({
    id,
    bot: botName,
    name,
    message,
    cron,
    time_zone: "America/Los_Angeles",
    enabled: true,
    last_run: iso(now - 47 * min),
    last_status: "ok",
    ...fields,
  })
  const jobs: Array<JobRow> = [
    job(
      "jb1",
      "jessica",
      "Morning brief",
      "30 8 * * 1-5",
      "Read my three inboxes and today's calendar, then send me a brief in this week's thread.",
      {
        last_run: iso(now - 9 * 60 * min),
        last_status: "ok · 11 items",
      },
    ),
    job(
      "jb2",
      "jessica",
      "Inbox sweep",
      "*/30 * * * *",
      "Archive newsletters and receipts. Flag anything from a client.",
      {
        last_run: iso(now - 12 * min),
        last_status: "ok · archived 23",
      },
    ),
    job(
      "jb3",
      "jessica",
      "Invoice watch",
      "0 * * * *",
      "A new invoice arrived. Check it against last month and ask me before paying.",
      {
        command: "bin/invoices --new --since 1h",
        last_run: iso(now - 26 * min),
        last_status: "ok · 1 new",
      },
    ),
    job(
      "jb4",
      "jessica",
      "Weekly review",
      "0 16 * * 5",
      "Draft my weekly review in Todoist and post the summary to ~stephan.",
      {
        last_run: iso(now - 6 * 24 * 60 * min),
      },
    ),
    job("jb5", "jessica", "Bill reminders", "0 9 * * *", "List bills due in the next 7 days.", {
      enabled: false,
      last_run: iso(now - 4 * 24 * 60 * min),
      last_status: "failed · Todoist timed out",
    }),
    job(
      "jb6",
      "stub",
      "Release check",
      "0 10 * * *",
      "Check CI on main and draft release notes if anything merged.",
    ),
    job(
      "jb7",
      "clem",
      "Tomorrow's calendar",
      "0 18 * * *",
      "Send me tomorrow's calendar and anything that needs a reply.",
    ),
    job(
      "jb8",
      "ledger",
      "Bank feed reconcile",
      "0 6 * * *",
      "Reconcile yesterday's bank feed in Odoo.",
      { enabled: false },
    ),
    job("jb9", "exa", "Stale tasks", "0 9 * * 1", "List Kaneo tasks untouched for 30 days."),
    job(
      "jb10",
      "olivia",
      "arXiv digest",
      "0 7 * * *",
      "Five new papers on agents, with one line each.",
    ),
    job(
      "jb11",
      "fitty",
      "Sunday meal plan",
      "0 17 * * 0",
      "Plan the week's meals around the training load.",
      {
        last_run: iso(now - 40 * min),
        last_status: "waiting on an ask",
      },
    ),
  ]

  const mcp = (
    name: string,
    kind: "stdio" | "http",
    target: string,
    auth: "signed-in" | "needs-sign-in" | "none",
    addedBy: "bot" | "person",
  ) => ({ name, kind, target, auth, addedBy })
  const skill = (name: string, description: string) => ({ name, description })

  /** A quota window `gone` into a window of `length`, reset when it ends. */
  const limit = (
    label: string,
    percent: number,
    length: number,
    gone: number,
    countdown = false,
  ) => ({
    label,
    percent,
    resetsAt: iso(now + length - gone),
    ...(countdown ? { countdown: true } : {}),
    elapsedPct: Math.round((gone / length) * 100),
    windowMs: length,
  })

  const secret = (...names: Array<string>) => Object.fromEntries(names.map((name) => [name, true]))
  return {
    connected: true,
    fnox: {
      jessica: {
        provider: "age",
        secret: secret("GMAIL_TOKEN", "TODOIST_API_TOKEN", "ODOO_API_KEY"),
      },
      stub: { provider: "1password", secret: secret("GH_TOKEN", "LINEAR_API_KEY") },
      clem: { provider: "age", secret: {} },
      ledger: { provider: "age", secret: secret("ODOO_API_KEY") },
      exa: { provider: "age", secret: secret("MATTERMOST_TOKEN", "KANEO_TOKEN") },
      olivia: { provider: "age", secret: secret("SEMANTIC_SCHOLAR_KEY") },
      fitty: { provider: "age", secret: secret("STRAVA_TOKEN") },
      harbor: { provider: "age", secret: secret("CALENDAR_TOKEN") },
    },
    terminals,
    details,
    bots,
    roles,
    threads,
    messages,
    unread,
    asks,
    jobs,
    parked: [
      {
        id: 1,
        title: "Sidebar layout lease",
        cwd: `${home}/.lasso/worktrees/lasso/sidebar-lease`,
        machine: null,
        labels: agentLabels("lasso", "lasso/sidebar-lease"),
        summary: "The lease renews on every drag; tests pass. Waiting on review.",
        parkedMs: now - 26 * 60 * min,
      },
      {
        id: 2,
        title: "Pricing page copy",
        cwd: `${home}/.lasso/worktrees/exa-site/pricing-copy`,
        machine: null,
        labels: agentLabels("exa-site", "exa-site/pricing-copy"),
        summary: "Draft in content/pricing.md, three tiers.",
        parkedMs: now - 5 * 60 * min,
      },
      {
        id: 3,
        title: "Volume snapshot schedule",
        cwd: `${home}/.lasso/worktrees/isb/snapshots`,
        machine: null,
        labels: agentLabels("isb", "isb/snapshots"),
        summary: "Blocked on the incus 6.8 snapshot API.",
        parkedMs: now - 3 * 24 * 60 * min,
      },
    ],
    models: {
      gateway: { url: "http://127.0.0.1:8090/llm" },
      active: "default",
      profiles: {
        default: {
          session: ["anthropic/claude-opus-5-5", "refuseless/deepseek-v4.1-flash-fast"],
          subagent: ["anthropic/claude-sonnet-5", "refuseless/deepseek-v4.1-flash-fast"],
          fast: ["anthropic/claude-haiku-5", "refuseless/deepseek-v4.1-flash-fast"],
        },
        frugal: {
          session: ["anthropic/claude-sonnet-5", "refuseless/deepseek-v4.1"],
          subagent: ["refuseless/deepseek-v4.1-flash-fast"],
          fast: ["refuseless/deepseek-v4.1-flash-fast"],
        },
        "gateway-only": {
          session: ["refuseless/deepseek-v4.1", "refuseless/qwen3.5-coder"],
          subagent: ["refuseless/deepseek-v4.1-flash-fast"],
          fast: ["refuseless/deepseek-v4.1-flash-fast"],
        },
      },
      agents: [
        {
          name: "Explore",
          model: "refuseless/deepseek-v4.1-flash-fast",
          description: "Read-only searches across a codebase",
        },
      ],
    },
    providers: [
      {
        name: "anthropic",
        baseUrl: "https://api.anthropic.com",
        api: "anthropic",
        key: "op://titan/anthropic/api-key",
        models: [
          {
            id: "claude-opus-5-5",
            contextWindow: 1_000_000,
            maxOutputTokens: 64_000,
            reasoning: true,
          },
          {
            id: "claude-sonnet-5",
            contextWindow: 1_000_000,
            maxOutputTokens: 64_000,
            reasoning: true,
          },
          { id: "claude-haiku-5", contextWindow: 200_000, maxOutputTokens: 32_000 },
        ],
      },
      {
        name: "refuseless",
        baseUrl: "https://api.refuseless.ai/v1",
        api: "openai-chat",
        key: "env:REFUSELESS_API_KEY",
        models: [
          { id: "deepseek-v4.1-flash-fast", contextWindow: 131_072, maxOutputTokens: 16_384 },
          {
            id: "deepseek-v4.1",
            contextWindow: 163_840,
            maxOutputTokens: 32_768,
            reasoning: true,
            reasoningEfforts: ["low", "medium", "high"],
          },
          { id: "qwen3.5-coder", contextWindow: 262_144, maxOutputTokens: 32_768 },
        ],
      },
    ],
    naming: {
      model: "refuseless/deepseek-v4.1-flash-fast",
      fallback: "clis",
      agents: true,
      terminals: true,
      test: null,
    },
    machines: [
      { name: "minime", state: "connected", target: "minime", via: false, temporary: false },
      {
        name: "lasso-bot-olivia",
        state: "connected",
        target: "isb exec lasso-bot-olivia",
        via: true,
        temporary: false,
      },
      {
        name: "lasso-bot-fitty",
        state: "connected",
        target: "isb exec lasso-bot-fitty",
        via: true,
        temporary: false,
      },
      {
        name: "lasso-bot-harbor",
        state: "connected",
        target: "isb exec lasso-bot-harbor",
        via: true,
        temporary: false,
      },
    ],
    mcp: {
      jessica: [
        mcp("parley", "stdio", "lasso channel --bot jessica", "none", "person"),
        mcp("gmail", "http", "https://gmail.mcp.claude.com/mcp", "signed-in", "person"),
        mcp("todoist", "http", "https://ai.todoist.net/mcp", "signed-in", "bot"),
        mcp("calendar", "http", "https://calendar.mcp.claude.com/mcp", "signed-in", "bot"),
        mcp("odoo", "http", "https://odoo.mcp.knowsuchagency.com/mcp", "signed-in", "person"),
      ],
      stub: [
        mcp("parley", "stdio", "lasso channel --bot stub", "none", "person"),
        mcp("linear", "http", "https://mcp.linear.app/mcp", "needs-sign-in", "bot"),
        mcp("github", "stdio", "github-mcp-server stdio", "none", "bot"),
      ],
      clem: [
        mcp("parley", "stdio", "lasso channel --bot clem", "none", "person"),
        mcp("calendar", "http", "https://calendar.mcp.claude.com/mcp", "signed-in", "bot"),
      ],
      ledger: [
        mcp("odoo", "http", "https://odoo.mcp.knowsuchagency.com/mcp", "signed-in", "person"),
      ],
      exa: [
        mcp("parley", "stdio", "lasso channel --bot exa", "none", "person"),
        mcp("kaneo", "http", "https://projects.execution.associates/mcp", "signed-in", "bot"),
      ],
      olivia: [
        mcp("parley", "stdio", "lasso channel --bot olivia", "none", "person"),
        mcp(
          "browser",
          "stdio",
          "chrome-devtools-mcp --browser-url http://127.0.0.1:8090/cdp",
          "none",
          "bot",
        ),
      ],
      fitty: [
        mcp("parley", "stdio", "lasso channel --bot fitty", "none", "person"),
        mcp("strava", "http", "https://mcp.strava.com/mcp", "needs-sign-in", "bot"),
      ],
      harbor: [
        mcp("parley", "stdio", "lasso channel --bot harbor", "none", "person"),
        mcp("calendar", "http", "https://calendar.mcp.claude.com/mcp", "signed-in", "person"),
      ],
    },
    skills: {
      jessica: [
        skill("inbox-triage", "Sort the three inboxes; archive what needs no answer."),
        skill("weekly-review", "Close the week: overdue, done, next."),
        skill("invoices", "Check an invoice against past months before asking to pay."),
      ],
      stub: [skill("release-notes", "Write release notes from merged pull requests.")],
      olivia: [
        skill("paper-summary", "One paragraph per paper, with what it changes for the bots."),
      ],
      fitty: [skill("meal-plan", "Plan the week's meals around the training load.")],
      harbor: [
        skill("appointments", "Book, move and cancel appointments; never give medical advice."),
        skill("insurance-questions", "Answer coverage questions from the practice's own sheet."),
      ],
    },
    people: {
      harbor: [
        { email: "frontdesk@harbordental.example", invited: now - 9 * 24 * 60 * min },
        { email: "dr.okafor@harbordental.example", invited: now - 2 * 24 * 60 * min },
      ],
    },
    drifted: { olivia: true },
    access: {
      team: "knowsuchagency.cloudflareaccess.com",
      account: "Knowsuchagency",
      connected: true,
      hostname: "lasso.knowsuchagency.ai",
      admins: ["stephan@knowsuchagency.com"],
      sessionHours: 168,
    },
    push: {
      key: true,
      devices: [
        {
          id: "d1",
          name: "Stephan's iPhone · Safari",
          added: now - 8 * 24 * 60 * min,
          here: false,
          kinds: { question: true, permission: true, botAsk: true, finished: false },
        },
        {
          id: "d2",
          name: "This browser · Chrome on Mac",
          added: now - 40 * 24 * 60 * min,
          here: true,
          kinds: { question: true, permission: false, botAsk: true, finished: false },
        },
      ],
    },
    usage: [
      {
        name: "Claude Code",
        plan: "Max 20x",
        limits: [
          limit("5-Hour Block", 42, 5 * 60 * min, (5 * 60 - 112) * min, true),
          limit("Weekly", 61, 7 * 24 * 60 * min, 0.48 * 7 * 24 * 60 * min),
          limit("Opus Weekly", 78, 7 * 24 * 60 * min, 0.48 * 7 * 24 * 60 * min),
        ],
      },
    ],
    projects: [
      { name: "lasso", path: `${home}/projects/lasso` },
      { name: "parley", path: `${home}/projects/parley` },
      { name: "gate", path: `${home}/projects/gate` },
      { name: "isb", path: `${home}/projects/isb` },
      { name: "exa-site", path: `${home}/projects/exa-site` },
      { name: "titan-iac", path: `${home}/projects/titan-iac` },
      { name: "~", path: home },
    ],
  }
}

/** What a bot says back in the mock, by bot, after a short wait. */
export const cannedReply = (bot: string, text: string): string => {
  const asked = text.length > 60 ? `${text.slice(0, 57)}…` : text
  switch (bot) {
    case "jessica":
      return `On it. I'll look into "${asked}" and come back here.\n\n- Checked your calendar: nothing conflicts\n- I'll ask before anything costs money`
    case "stub":
      return `Noted. I'll fold that into the next release notes and check CI on **main** first.`
    case "fitty":
      return `Got it. I'll adjust the plan; nothing leaves the sandbox except the Strava call you allowed.`
    default:
      return `Understood: "${asked}". I'll reply here when it's done.`
  }
}
