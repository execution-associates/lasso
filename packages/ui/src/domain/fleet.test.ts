import { describe, expect, it } from "vitest"
import { blocked, bot, done, thrones, terminal, working as busy } from "./fleet.fixtures.ts"
import {
  agentById,
  besideTitleOf,
  rowTitleOf,
  agents,
  asksTrust,
  botState,
  byPriority,
  byProject,
  childrenOf,
  forkable,
  nestedOf,
  ownAgents,
  splitHostById,
  finished,
  folderName,
  idOf,
  isTerminal,
  endedById,
  parkable,
  permissionAsked,
  permissionOf,
  pinnedApart,
  projectOf,
  questionOf,
  questionsOf,
  quiet,
  startedByThrone,
  starterOf,
  statusLine,
  terminalOfBot,
  titleOf,
  unseen,
  waiting,
  working,
  reachOf,
  whereOf,
} from "./fleet.ts"
import { ask, at } from "./chat.fixtures.ts"
import { becameAgent, botParentKey, botParentOf } from "@throne/protocol"

const world = (...terminals: Parameters<typeof agents>[0]["terminals"]) => ({ terminals, asks: [] })
const addresses = (list: ReadonlyArray<{ readonly address: string }>) =>
  list.map((one) => one.address)

describe("what needs the person", () => {
  it("is every blocked agent, the longest wait first", () => {
    const fleet = world(blocked("t1", 30, "answer: Go? (Yes · No)"), blocked("t2", 10), busy("t3"))
    expect(
      waiting(fleet).map((one) => (one.kind === "agent" ? one.terminal.address : one.kind)),
    ).toEqual(["t2", "t1"])
  })

  it("orders a bot's ask with the agents by age, a money ask first within its minute", () => {
    const fleet = {
      terminals: [blocked("t1", Date.parse(at(10)))],
      asks: [ask("a1", 40, { category: "money" })],
    }
    expect(waiting(fleet).map((one) => one.kind)).toEqual(["ask", "agent"])
  })

  it("lists finished work until its turn is seen, and again after the next turn", () => {
    const fleet = world(done("t1", 5), terminal("t2"))
    expect(addresses(finished(fleet, {}))).toEqual(["t1"])
    expect(addresses(finished(fleet, { t1: 1 }))).toEqual([])
    expect(addresses(finished(world(done("t1", 5, { turn: 2 })), { t1: 1 }))).toEqual(["t1"])
  })

  it("splits the rest into working and quiet, and leaves ended terminals out", () => {
    const fleet = world(busy("t1"), terminal("t2"), terminal("t3", { live: false }), done("t4", 1))
    expect(addresses(working(fleet))).toEqual(["t1"])
    expect(addresses(quiet(fleet, { t4: 1 }))).toEqual(["t2", "t4"])
  })

  it("lists quiet agents above quiet terminals", () => {
    const shell = { labels: { "throne.kind": "terminal" } }
    const fleet = world(
      terminal("t1", shell),
      terminal("t2"),
      terminal("t3", shell),
      terminal("t4"),
    )
    expect(addresses(quiet(fleet, {}))).toEqual(["t2", "t4", "t1", "t3"])
  })

  it("says which turn looking at a terminal marks, and nothing once it is seen", () => {
    const fleet = [done("t1", 5)]
    expect(unseen(fleet, {}, "t1")).toEqual({ terminal: "t1", turn: 1 })
    expect(unseen(fleet, { t1: 1 }, "t1")).toBeUndefined()
    expect(unseen(fleet, {}, "nowhere")).toBeUndefined()
  })
})

describe("an agent's dialog", () => {
  it("asks every question of a dialog when the server read them from the transcript", () => {
    const questions = [
      {
        header: "Fallback",
        text: "Keep POST /api/host?",
        options: ["Keep", "Remove"],
        multi: false,
      },
      {
        header: "Handlers",
        text: "Which handlers follow the tab?",
        options: ["file-stat", "file-write"],
        multi: true,
      },
    ]
    const asking = terminal("t1", {
      status: {
        state: "blocked",
        kind: "question",
        msg: "answer: Keep POST /api/host? (Keep · Remove)",
        questions,
      },
      statusMs: 1,
    })
    expect(questionsOf(asking)).toEqual(questions)
  })

  it("reads a question from its status, as one question", () => {
    const asking = blocked("t1", 1, "answer: Keep it? (Keep · Drop · Ask me)")
    expect(questionOf(asking)).toEqual({ text: "Keep it?", options: ["Keep", "Drop", "Ask me"] })
    expect(questionsOf(asking)).toEqual([
      { header: "Question", text: "Keep it?", options: ["Keep", "Drop", "Ask me"], multi: false },
    ])
    expect(statusLine(asking)).toBe("Keep it?")
  })

  it("tells the folder-trust dialog from a permission", () => {
    const trust = terminal("t1", {
      status: { state: "blocked", kind: "permission", msg: "trust this folder" },
    })
    const bash = terminal("t2", {
      status: { state: "blocked", kind: "permission", msg: "Bash(rm -rf build)" },
    })
    expect(asksTrust(trust)).toBe(true)
    expect(permissionOf(trust)).toBeUndefined()
    expect(asksTrust(bash)).toBe(false)
    expect(permissionOf(bash)).toBe("Bash(rm -rf build)")
    expect(statusLine(bash)).toBe("Wants to run Bash(rm -rf build)")
  })

  it("says what a permission would allow: the dialog read off its screen, the call its status names, or that it knows nothing", () => {
    const permission = (msg: string, dialog?: { title: string; body: string; question: string }) =>
      terminal("t1", {
        status: {
          state: "blocked",
          kind: "permission",
          msg,
          ...(dialog ? { permission: dialog } : {}),
        },
      })
    expect(permissionAsked(permission("Bash(rm -rf build)"))).toEqual({
      question: "Allow this command?",
      what: "",
      detail: "rm -rf build",
    })
    expect(permissionAsked(permission("approve Bash: git push"))).toEqual({
      question: "Allow this command?",
      what: "",
      detail: "git push",
    })
    expect(permissionAsked(permission("approve Write: /a/notes.txt"))).toEqual({
      question: "Allow Write?",
      what: "",
      detail: "/a/notes.txt",
    })
    // Claude Code's status named no tool: never shown as if it were a command.
    const blind = permission("permission prompt")
    expect(permissionAsked(blind)).toEqual({
      question: "Allow what it asks?",
      what: "",
      detail: "",
    })
    expect(statusLine(blind)).toBe("Asks for your permission")
    const read = permission("permission prompt", {
      title: "Bash command · from the general-purpose agent",
      body: "ls -la",
      question: "Do you want to proceed?",
    })
    expect(permissionAsked(read)).toEqual({
      question: "Do you want to proceed?",
      what: "Bash command · from the general-purpose agent",
      detail: "ls -la",
    })
    expect(statusLine(read)).toBe("Asks to allow: Bash command · from the general-purpose agent")
  })

  it("leaves a dialog answered here out of the Inbox, its status still herdr-core's", () => {
    const asking = blocked("t1", 1, "answer: Keep it? (Keep · Drop)")
    expect(waiting({ ...world(asking), answering: ["t1"] })).toEqual([])
    expect(waiting(world(asking)).length).toBe(1)
  })

  it("says herdr-core's word for a quiet agent, and never calls a silent one idle", () => {
    const claude = (status: ReturnType<typeof terminal>["status"]) =>
      terminal("t1", { program: "claude", status })
    expect(statusLine(claude({ state: "idle", kind: null, msg: null }))).toBe(
      "Idle, waiting for a prompt",
    )
    expect(statusLine(claude(null))).toBe("No status yet")
  })
})

describe("names and groups", () => {
  it("groups by the project label, else the folder, ~ for a home", () => {
    expect(projectOf(terminal("t1", { labels: { "throne.project": "throne" } }))).toBe("throne")
    expect(projectOf(terminal("t1", { cwd: "/home/you/projects/chat" }))).toBe("chat")
    expect(folderName("/home/you")).toBe("~")
    expect(folderName("/home/you/x")).toBe("x")
  })

  it("names another machine's group after the project, so it never joins this one's", () => {
    expect(projectOf(terminal("laptop/t2", { cwd: "/Users/s/app" }))).toBe("app · laptop")
    const groups = byProject([
      terminal("t1", { cwd: "/home/s" }),
      terminal("t2", { cwd: "/w/app" }),
    ])
    // Home shells belong to no project and go last.
    expect(groups.map((group) => group.name)).toEqual(["app", "~"])
  })

  it("gives an agent an id that is one path segment", () => {
    expect(idOf(terminal("t7", { name: "fix-login" }))).toBe("fix-login")
    expect(idOf(terminal("laptop/t7", { name: null }))).toBe("laptop~t7")
    const fleet = world(terminal("laptop/t7", { name: null }))
    expect(agentById(fleet, "laptop~t7")?.address).toBe("laptop/t7")
  })

  it("titles a terminal by its title, else its name or program", () => {
    expect(titleOf(terminal("t1", { title: "Per-tab host" }))).toBe("Per-tab host")
    expect(titleOf(terminal("t1", { title: "", name: "shell-1" }))).toBe("shell-1")
  })

  it("promotes a throne shell that runs claude to an agent", () => {
    const shell = { "throne.kind": "terminal" }
    expect(becameAgent(terminal("t1", { program: "claude", labels: shell }))).toBe(true)
    expect(becameAgent(terminal("t1", { program: "omp", labels: shell }))).toBe(true)
    expect(becameAgent(terminal("t1", { program: "bash", labels: shell }))).toBe(false)
    expect(becameAgent(terminal("t1", { program: "claude", labels: shell, live: false }))).toBe(
      false,
    )
    // Already an agent, a bot, or a terminal throne did not start: nothing to relabel.
    expect(
      becameAgent(terminal("t1", { program: "claude", labels: { "throne.kind": "agent" } })),
    ).toBe(false)
    expect(
      becameAgent(terminal("t1", { program: "claude", labels: { "throne.kind": "bot" } })),
    ).toBe(false)
    expect(becameAgent(terminal("t1", { program: "claude" }))).toBe(false)
  })

  it("tells a plain terminal from an agent", () => {
    expect(isTerminal(terminal("t1", { labels: { "throne.kind": "terminal" } }))).toBe(true)
    expect(isTerminal(terminal("t1", { program: "bash" }))).toBe(true)
    // Oh My Pi is an agent too, started by throne or by hand.
    expect(isTerminal(terminal("t1", { program: "omp" }))).toBe(false)
    expect(isTerminal(terminal("t1"))).toBe(false)
    // claude exited and its shell took the foreground: a terminal, until `claude -c`.
    expect(
      isTerminal(terminal("t1", { program: "bash", labels: { "throne.kind": "agent" } })),
    ).toBe(true)
    expect(
      isTerminal(terminal("t1", { program: "claude", labels: { "throne.kind": "agent" } })),
    ).toBe(false)
    // An API-credits agent's runner is an agent; its shell after it is not.
    const sdk = { "throne.kind": "agent", "throne.harness": "claude-sdk" }
    expect(isTerminal(terminal("t1", { program: "throne", labels: sdk }))).toBe(false)
    expect(isTerminal(terminal("t1", { program: "bash", labels: sdk }))).toBe(true)
  })

  it("finds a finished terminal only when nothing live answers to its id", () => {
    const ended = terminal("t3", { live: false, program: null })
    expect(endedById(world(ended), "t3")?.address).toBe("t3")
    expect(endedById(world(terminal("t3")), "t3")).toBeUndefined()
    expect(agentById(world(ended), "t3")).toBeUndefined()
  })
})

describe("pins", () => {
  it("puts the pinned ones apart in the order pinned; the rest keep theirs, and a pin of nothing shows nothing", () => {
    const list = [terminal("t1"), terminal("t2"), terminal("t3"), terminal("t4")]
    const { pinned, rest } = pinnedApart(list, ["t3", "gone", "t1"])
    expect(pinned.map((one) => one.address)).toEqual(["t3", "t1"])
    expect(rest.map((one) => one.address)).toEqual(["t2", "t4"])
  })
})

describe("child terminals", () => {
  it("nest by herdr-core's own parent too: an agent's hc run --bg child, started by the agent", () => {
    const parent = terminal("t1", { labels: thrones })
    const kid = terminal("t2", { program: "bash", parent: "t1" })
    const fleet = world(parent, kid)
    expect(addresses(agents(fleet))).toEqual(["t1"])
    expect(addresses(childrenOf(fleet, "t1"))).toEqual(["t2"])
    expect(starterOf(kid)).toBe("agent")
    expect(
      starterOf(terminal("t3", { labels: { "throne.parent": "t1", "throne.by": "you" } })),
    ).toBe("you")
  })

  it("nest under their parent and leave the top level", () => {
    const parent = terminal("t1", { labels: thrones })
    const kid = terminal("t2", { program: "bash", labels: { "throne.parent": "t1" }, createdMs: 2 })
    const older = terminal("t3", {
      program: "bash",
      labels: { "throne.parent": "t1" },
      createdMs: 1,
    })
    const fleet = world(parent, kid, older)
    expect(addresses(agents(fleet))).toEqual(["t1"])
    expect(addresses(childrenOf(fleet, "t1"))).toEqual(["t3", "t2"])
  })

  it("an agent working for another nests under it in the sidebar but keeps a page of its own", () => {
    const parent = terminal("t1", { labels: thrones })
    const split = terminal("t2", {
      program: "bash",
      labels: { "throne.parent": "t1" },
      createdMs: 1,
    })
    const helper = terminal("t3", {
      labels: { "throne.kind": "agent", "throne.parent": "t1" },
      createdMs: 2,
    })
    const fleet = world(parent, split, helper)
    expect(addresses(agents(fleet))).toEqual(["t1"])
    expect(addresses(nestedOf(fleet, "t1"))).toEqual(["t2", "t3"])
    // Only the split is a tab on t1's page, and only it is closed with t1.
    expect(addresses(childrenOf(fleet, "t1"))).toEqual(["t2"])
    expect(splitHostById(fleet, "t3")?.address).toBe("t3")
    expect(splitHostById(fleet, "t2")).toBeUndefined()
    // It counts where any agent does: Now's lists, the badge, Archive finished.
    expect(addresses(ownAgents(fleet))).toEqual(["t1", "t3"])
    const busyHelper = { ...busy("t3"), labels: helper.labels }
    expect(addresses(working(world(parent, split, busyHelper)))).toEqual(["t3"])
  })

  it("an agent working for a bot (its fork) nests under the bot by name; a bot and its fork are forkable", () => {
    const bot = terminal("t1", { labels: { "throne.kind": "bot", "throne.bot": "stub" } })
    const fork = terminal("t4", {
      labels: {
        "throne.kind": "agent",
        "throne.parent": botParentKey("stub"),
        "throne.forkOf": "s",
      },
    })
    const fleet = world(bot, fork)
    expect(botParentOf(fork)).toBe("stub")
    expect(addresses(agents(fleet))).toEqual([])
    expect(addresses(nestedOf(fleet, "bot:stub"))).toEqual(["t4"])
    expect(addresses(ownAgents(fleet))).toEqual(["t4"])
    expect(splitHostById(fleet, "t4")?.address).toBe("t4")
    expect(forkable(fork)).toBe(true)
    expect(forkable(bot)).toBe(true)
    expect(forkable({ ...bot, live: false })).toBe(false)
    expect(
      forkable(terminal("t5", { program: "bash", labels: { "throne.kind": "terminal" } })),
    ).toBe(false)
    expect(
      forkable(
        terminal("t6", { labels: { "throne.kind": "agent", "throne.harness": "claude-sdk" } }),
      ),
    ).toBe(false)
  })
})

describe("an agent whose turn ended with a shell left running", () => {
  const serving = terminal("t1", {
    labels: thrones,
    status: { state: "working", kind: null, msg: "1 shell still running" },
    statusMs: 1,
  })

  it("reads as finished, not working, and can be parked", () => {
    const world = { terminals: [serving] }
    expect(working(world)).toEqual([])
    expect(finished(world, {})).toEqual([serving])
    expect(statusLine(serving)).toBe("1 shell still running")
    expect(parkable(serving)).toBe(true)
  })

  it("still works while herdr-core says anything else", () => {
    const running = terminal("t1", {
      status: { state: "working", kind: null, msg: "Running 2 shells still running" },
    })
    expect(working({ terminals: [running] })).toEqual([running])
  })
})

describe("parking and closing", () => {
  it("parks only throne's own agents between turns", () => {
    expect(parkable(terminal("t1", { labels: thrones }))).toBe(true)
    expect(parkable(busy("t1"))).toBe(false)
    expect(parkable(terminal("t1"))).toBe(false)
    expect(startedByThrone(terminal("t1", { labels: thrones }))).toBe(true)
    expect(startedByThrone(terminal("t1"))).toBe(false)
  })
})

describe("bots in the fleet", () => {
  const spec = {
    name: "stub",
    folder: "/home/s/bots/stub",
    machine: null,
    model: null,
    channel: "chat",
    args: [],
    ownMcpOnly: true,
    shellSandbox: false,
    shellHosts: [],
    autostart: true,
    env: {},
    held: false,
    terminal: "t9",
    status: null,
  }

  it("keeps bots out of the agents", () => {
    const fleet = world(bot("stub", "t9"), terminal("t1"))
    expect(addresses(agents(fleet))).toEqual(["t1"])
    expect(terminalOfBot(fleet.terminals, "stub")?.address).toBe("t9")
  })

  it("says where a bot runs and how throne reaches that machine", () => {
    expect(whereOf({ ...spec, machine: "eba-box" }, "devbox")).toBe("eba-box")
    expect(whereOf(spec, "devbox")).toBe("devbox")
    const machines = [
      { name: "eba-box", target: "eba-box", via: false },
      { name: "odd", target: "fly ssh console -C", via: true },
    ]
    expect(reachOf("eba-box", machines)).toBe("via ssh eba-box")
    expect(reachOf("odd", machines)).toBe("via fly ssh console -C")
    expect(reachOf(null, machines)).toBe(null)
  })

  it("says a bot needs you while it asks, is stopped while held, and runs otherwise", () => {
    const fleet = world(bot("stub", "t9"))
    expect(botState(fleet, spec)).toBe("running")
    expect(botState({ ...fleet, asks: [ask("a1", 0, { bot: "stub" })] }, spec)).toBe("needs-you")
    expect(botState(world(), { ...spec, held: true, terminal: null })).toBe("stopped")
    // Stopped beats asking: its header offers Start, its asks show on their own.
    expect(
      botState(
        { ...world(), asks: [ask("a1", 0, { bot: "stub" })] },
        { ...spec, held: true, terminal: null },
      ),
    ).toBe("stopped")
  })
})

describe("agents by priority", () => {
  it("puts what needs you first, then working, then unseen finished, then idle; newest first within each", () => {
    const idle = terminal("idle", { createdMs: 900 })
    const seenDone = done("seen-done", 800)
    const unseenOld = done("unseen-old", 100)
    const unseenNew = done("unseen-new", 700)
    const busyOne = { ...busy("busy"), statusMs: 50 }
    const askOld = blocked("ask-old", 10)
    const askNew = blocked("ask-new", 20)
    const order = byPriority([idle, seenDone, unseenOld, unseenNew, busyOne, askOld, askNew], {
      "seen-done": 1,
    }).map((one) => one.address)
    expect(order).toEqual([
      "ask-new",
      "ask-old",
      "busy",
      "unseen-new",
      "unseen-old",
      "idle",
      "seen-done",
    ])
  })
})

describe("groups by machine", () => {
  it("lists this machine's first, named by its hostname, then each other machine's by name", () => {
    const groups = byProject(
      [
        terminal("sandbox/t1", { cwd: "/home/dev" }),
        terminal("sandbox/t2", { cwd: "/w/throne", labels: { "throne.project": "throne" } }),
        terminal("box/t3", { cwd: "/w/api", labels: { "throne.project": "api" } }),
        terminal("t4", { cwd: "/home/you" }),
        terminal("t5", { cwd: "/w/app", labels: { "throne.project": "app" } }),
      ],
      "devbox",
    ).map((group) => group.name)
    expect(groups).toEqual([
      "app · devbox",
      "~ · devbox",
      "api · box",
      "throne · sandbox",
      "~ · sandbox",
    ])
  })
})

describe("rowTitleOf", () => {
  const named = terminal("t1", {
    title: "yup.bet",
    cwd: "/work/yup.bet",
    labels: { "throne.project": "yup.bet" },
  })

  it("keeps an agent's name when it is its project's, with the harness beside it", () => {
    expect(rowTitleOf(named)).toBe("yup.bet")
    expect(besideTitleOf(named, "yup.bet")).toBe("claude")
  })

  it("shows a shell in its project's folder as its program, beside its project", () => {
    const shell = { ...named, program: "bash", title: "me@box: /work/yup.bet" }
    expect(rowTitleOf(shell)).toBe("bash")
    expect(besideTitleOf(shell, "bash")).toBe(projectOf(shell))
  })
})
