// Where a pane's files live. A pane is named by a word (its folder is under the panes root) or by
// a path with a slash in it (that folder itself).
import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"

const NAME = /^[A-Za-z0-9._-]+$/

/** The root that named panes live under: $LASSO_PANES_DIR, else ~/.cache/lasso/panes. */
export function panesRoot(env: Record<string, string | undefined> = process.env) {
  if (env.LASSO_PANES_DIR) {
    return resolve(env.LASSO_PANES_DIR)
  }
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "lasso", "panes")
}

/** A pane's folder, made if it is missing. */
export function paneDir(nameOrPath: string, env: Record<string, string | undefined> = process.env) {
  let dir: string
  if (nameOrPath.includes("/")) {
    dir = resolve(nameOrPath)
  } else if (NAME.test(nameOrPath)) {
    dir = join(panesRoot(env), nameOrPath)
  } else {
    throw new Error(`a pane's name is letters, digits, dot, dash and underscore: ${nameOrPath}`)
  }
  mkdirSync(dir, { recursive: true })
  return dir
}

/** The pane's name: its folder's, which also names its agent socket. */
export const paneName = (dir: string) => basename(dir)

export const files = (dir: string) => ({
  spec: join(dir, "spec.json"),
  questions: join(dir, "questions.json"),
  answers: join(dir, "answers.jsonl"),
})
