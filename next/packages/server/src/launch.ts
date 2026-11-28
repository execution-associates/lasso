// How lasso starts a program in a terminal. herdr-core gives a terminal its
// own environment, a service's: no ~/.bashrc, a short PATH. Claude Code
// started that way cannot find what the person's shell can, such as the
// status line command. So lasso starts programs the way a person would, from
// their interactive login shell, which then becomes the program.

/** The argv that runs `argv` from an interactive login shell. */
export function fromLoginShell(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  if (process.env.LASSO_LAUNCH_SHELL === "0" || argv.length === 0) return argv
  // `exec "$@"` hands over the arguments untouched, so nothing is re-quoted.
  return ["bash", "-lic", 'exec "$@"', "lasso", ...argv]
}
