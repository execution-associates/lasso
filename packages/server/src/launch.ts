// How lasso starts a program in a terminal. herdr-core gives a terminal its
// own environment, a service's: no ~/.bashrc, a short PATH. Claude Code
// started that way cannot find what the person's shell can, such as the
// status line command. So lasso starts programs the way a person would, from
// their interactive login shell, which then becomes the program.

/**
 * The argv that runs `argv` from an interactive login shell. With `stay`, the
 * terminal outlives the program: when it exits, the shell takes its place in
 * the same folder, so an agent closed with ctrl+c leaves a prompt where
 * `claude -c` brings it back.
 */
export function fromLoginShell(
  argv: ReadonlyArray<string>,
  options: { readonly stay?: boolean } = {},
): ReadonlyArray<string> {
  if (process.env.LASSO_LAUNCH_SHELL === "0" || argv.length === 0) return argv
  // `"$@"` hands over the arguments untouched, so nothing is re-quoted.
  // A shell that stays for an omp agent reads lasso's rcfile, which runs the
  // person's own bashrc and then puts lasso's omp shim first on PATH (the
  // login profile resets PATH), so an `omp` restarted there (or behind the
  // person's own omp function, which runs `command omp`) keeps the palette
  // pinned for the terminal's screen.
  return options.stay
    ? [
        "bash",
        "-lic",
        '"$@"; if [ -n "$LASSO_OMP_CONFIG" ] && [ -f "$HOME/.lasso/omp/bashrc" ]; then exec bash --rcfile "$HOME/.lasso/omp/bashrc" -i; fi; exec bash -li',
        "lasso",
        ...argv,
      ]
    : ["bash", "-lic", 'exec "$@"', "lasso", ...argv]
}

/**
 * The environment every program lasso starts gets, under the caller's own
 * (which wins). herdr-core tells a program it runs in Ghostty
 * (`TERM_PROGRAM=ghostty`), so omp draws its pictures with kitty's Unicode
 * placeholders, which lasso's terminal (xterm.js and its image addon) cannot
 * show: each cell is a box with marks on it. Without them omp places its
 * pictures directly, as it does under herdr, and the addon draws those.
 */
export function programEnv(
  env: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  return { PI_NO_KITTY_PLACEHOLDERS: "1", ...env }
}
