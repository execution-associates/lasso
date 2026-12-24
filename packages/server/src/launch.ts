// How throne starts a program in a terminal. herdr-core gives a terminal its
// own environment, a service's: no ~/.bashrc, a short PATH. Claude Code
// started that way cannot find what the person's shell can, such as the
// status line command. So throne starts programs the way a person would, from
// their interactive login shell, which then becomes the program.

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

/** What throne gives a session that belongs to its terminal, not to one conversation in it. */
const claudeKept = new Set(["--plugin-dir", "--settings", "--mcp-config", "--append-system-prompt"])

/**
 * The shell that stays after a Claude Code agent, with a `claude` function: a
 * session started there by hand (`claude -c`, or an alias of it) gets throne's
 * mod, gateway servers and theme again. Its model, session,
 * permission mode, channels (they open a warning to answer) and prompt are the
 * person's to choose. A subcommand (`claude update`) runs as typed. Empty for
 * another program.
 */
function claudeAgain(argv: ReadonlyArray<string>): string {
  if (argv[0] !== "claude") return ""
  const given: string[] = []
  for (let i = 1; i < argv.length; i++) {
    const word = argv[i]!
    const equals = word.startsWith("--") ? word.indexOf("=") : -1
    const flag = equals < 0 ? word : word.slice(0, equals)
    if (!claudeKept.has(flag)) continue
    const value = equals < 0 ? argv[++i] : word.slice(equals + 1)
    if (value === undefined) break
    // `=`: --mcp-config is variadic, and spaced it would swallow a prompt after it.
    const add = `set -- ${quote(`${flag}=${value}`)} "$@"`
    // Throne deletes an old MCP config, and Claude Code will not start without a file it is given.
    const tests = flag === "--mcp-config" || flag === "--plugin-dir" ? [`-e ${quote(value)}`] : []
    // Asked for only the servers it names, a session gets no others.
    if (flag === "--mcp-config") tests.push('-z "$strict"')
    given.unshift(
      tests.length ? `if ${tests.map((one) => `[ ${one} ]`).join(" && ")}; then ${add}; fi` : add,
    )
  }
  if (given.length === 0) return ""
  // The session itself does not inherit the function: a `claude` its own
  // commands run is not this terminal's agent.
  const body = [
    "() {",
    'case "${1--}" in -* | /* | *[[:space:]]*) ;; *) command claude "$@"; return ;; esac',
    'local strict= word; for word in "$@"; do [ "$word" != --strict-mcp-config ] || strict=1; done',
    ...given,
    `env -u ${names.map(quote).join(" -u ")} claude "$@"`,
    "}",
  ].join("\n")
  return `exec env ${names.map((name) => quote(`${name}=${body}`)).join(" ")} bash -li`
}

/**
 * The names bash takes an exported function from its environment under: its
 * own, and the one macOS's does. The shell that stays can be either there.
 */
const names = ["BASH_FUNC_claude%%", "__BASH_FUNC<claude>()"]

/**
 * The argv that runs `argv` from an interactive login shell. With `stay`, the
 * terminal outlives the program: when it exits, the shell takes its place in
 * the same folder, so an agent closed with ctrl+c leaves a prompt where
 * `claude -c` brings it back, with what throne gave it (`claudeAgain`).
 */
export function fromLoginShell(
  argv: ReadonlyArray<string>,
  options: { readonly stay?: boolean } = {},
): ReadonlyArray<string> {
  if (process.env.THRONE_LAUNCH_SHELL === "0" || argv.length === 0) return argv
  // `"$@"` hands over the arguments untouched, so nothing is re-quoted.
  // A shell that stays for an omp agent reads throne's rcfile, which runs the
  // person's own bashrc and then puts throne's omp shim first on PATH (the
  // login profile resets PATH), so an `omp` restarted there (or behind the
  // person's own omp function, which runs `command omp`) keeps the palette
  // pinned for the terminal's screen.
  return options.stay
    ? [
        "bash",
        "-lic",
        `"$@"; ${
          claudeAgain(argv) ||
          'if [ -n "$THRONE_OMP_CONFIG" ] && [ -f "$HOME/.throne/omp/bashrc" ]; then exec bash --rcfile "$HOME/.throne/omp/bashrc" -i; fi; exec bash -li'
        }`,
        "throne",
        ...argv,
      ]
    : ["bash", "-lic", 'exec "$@"', "throne", ...argv]
}

/**
 * The environment every program throne starts gets, under the caller's own
 * (which wins). herdr-core tells a program it runs in Ghostty
 * (`TERM_PROGRAM=ghostty`), so omp draws its pictures with kitty's Unicode
 * placeholders, which throne's terminal (xterm.js and its image addon) cannot
 * show: each cell is a box with marks on it. Without them omp places its
 * pictures directly, as it does under herdr, and the addon draws those.
 */
export function programEnv(
  env: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  return { PI_NO_KITTY_PLACEHOLDERS: "1", ...env }
}
