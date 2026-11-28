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
  return options.stay
    ? ["bash", "-lic", '"$@"; exec bash -li', "lasso", ...argv]
    : ["bash", "-lic", 'exec "$@"', "lasso", ...argv]
}
