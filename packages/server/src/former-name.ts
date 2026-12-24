// What throne takes over from an install under its former name, lasso, at the
// start of a process: the environment's variables and the folders in the home.
// Imported first by every entry, before a module reads either.
import { existsSync, lstatSync, symlinkSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { adoptVariables, FORMER_NAME } from "@throne/protocol/former-name"

/** The folders in a home throne keeps, each beside the name it had. */
const folders = [
  ["", ".throne", ".lasso"],
  [".config", "throne", "lasso"],
  [".cache", "throne", "lasso"],
] as const

/**
 * Leads throne's folders to the ones an earlier install made. Those stay where
 * they are: worktrees, sessions and sandboxes are known by their real path. A
 * folder already there under the present name is left alone.
 */
export function adoptFolders(home: string = homedir()): void {
  for (const [parent, name, former] of folders) {
    const at = join(home, parent, name)
    if (!existsSync(join(home, parent, former))) continue
    if (lstatSync(at, { throwIfNoEntry: false })) continue
    try {
      symlinkSync(former, at)
    } catch (error) {
      // Another throne starting at once made it.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
  }
}

/** The same for `~/.throne` in a shell on any machine, ahead of what uses it. */
export const adoptFolderScript = `[ -e "$HOME/.throne" ] || [ ! -d "$HOME/.${FORMER_NAME}" ] || ln -s .${FORMER_NAME} "$HOME/.throne" 2>/dev/null || :; `

/** For python (remote-mod.ts), `home` a Path. */
export const adoptFolderPython = `
if not os.path.lexists(home / '.throne') and (home / '.${FORMER_NAME}').is_dir():
    try:
        os.symlink('.${FORMER_NAME}', home / '.throne')
    except FileExistsError:
        pass
`

adoptVariables(process.env)
