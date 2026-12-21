// Host locks, as flock(2) on a file: the kernel drops one when the process
// holding it dies, however it dies. Their descriptors are close-on-exec, so a
// command started under one (Alchemy, the ssh connection it leaves for a
// later run) never holds it after this process ends.
import { mkdirSync, openSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { dlopen, FFIType } from "bun:ffi"

const LOCK_SH = 1
const LOCK_EX = 2
const LOCK_NB = 4
const LOCK_UN = 8

const libc = dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
})
const flock = (fd: number, operation: number): boolean => libc.symbols.flock(fd, operation) === 0

const open = (path: string): number => {
  mkdirSync(dirname(path), { recursive: true })
  return openSync(path, "a")
}

/** An exclusive lock on `path`, held until this process ends; false when another holds it. */
export const tryLock = (path: string): boolean => flock(open(path), LOCK_EX | LOCK_NB)

/** An exclusive lock on `path`, waiting for it, held until this process ends. */
export const lock = (path: string, waiting?: () => void): void => {
  const fd = open(path)
  if (flock(fd, LOCK_EX | LOCK_NB)) return
  waiting?.()
  flock(fd, LOCK_EX)
}

const stateHome = () => process.env.XDG_STATE_HOME ?? join(process.env.HOME ?? "", ".local/state")

/** This host's deploy lock. */
export const deployLockPath = () => join(stateHome(), "lasso-deploy.lock")

let held = false

/**
 * Takes this host's deploy lock and holds it until this process ends, so two
 * deploys never install at the same time: the second waits for the first.
 * Plans take it too: every checkout stages into the same folder. A hotfix
 * reserves the next turn: normal waiters that win the kernel's queue first
 * let go of the install lock and wait on the reservation. Taking it a second
 * time in one process is a no-op.
 */
export const deployLock = (kind: "normal" | "hotfix" = "normal"): void => {
  if (held) return
  const file = deployLockPath()
  const fd = open(file)
  const gate = open(`${file}.priority`)
  if (kind === "hotfix") {
    flock(gate, LOCK_EX)
    flock(fd, LOCK_EX)
  } else {
    if (!flock(fd, LOCK_EX | LOCK_NB)) {
      const last = (Bun.spawnSync(["tail", "-1", file]).stdout.toString() || "").trim()
      console.error(`deploy: another deploy is running (${last}); waiting for it`)
      flock(fd, LOCK_EX)
    }
    while (!flock(gate, LOCK_SH | LOCK_NB)) {
      flock(fd, LOCK_UN)
      flock(gate, LOCK_SH)
      flock(gate, LOCK_UN)
      flock(fd, LOCK_EX)
    }
  }
  // The reservation is let go of; the install lock stays.
  flock(gate, LOCK_UN)
  writeFileSync(file, `${new Date().toISOString()} pid ${process.pid} from ${process.cwd()}\n`)
  held = true
}
