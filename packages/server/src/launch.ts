// How lasso starts a program in a terminal. herdr-core gives a terminal its
// own environment, a service's: no ~/.bashrc, a short PATH. Claude Code
// started that way cannot find what the person's shell can, such as the
// status line command. So lasso starts programs the way a person would, from
// their interactive login shell, which then becomes the program.

/**
 * The argv that runs `argv` from an interactive login shell. With `stay`, the
 * terminal outlives the program: when it exits, the shell takes its place in
 * the same folder. An agent's Claude Code closed with ctrl+c is then marked
 * done (exits.ts); any other program leaves its prompt.
 */
export function fromLoginShell(
  argv: ReadonlyArray<string>,
  options: { readonly stay?: boolean } = {},
): ReadonlyArray<string> {
  if (process.env.LASSO_LAUNCH_SHELL === "0" || argv.length === 0) return argv
  // `"$@"` hands over the arguments untouched, so nothing is re-quoted.
  return options.stay
    ? ["bash", "-lic", '"$@"; exec bash -li', "lasso", ...argv]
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
