// How busy the machine throne runs on is, for the footer: CPU, RAM and the
// disk that holds the home folder, each as a percent used.
import { readFile, statfs } from "node:fs/promises"
import { cpus, freemem, homedir, totalmem } from "node:os"

export interface HostStats {
  readonly cpu: number
  readonly ram: number
  readonly disk: number
}

const cpuTimes = () => {
  let busy = 0
  let total = 0
  for (const { times } of cpus()) {
    const all = times.user + times.nice + times.sys + times.irq + times.idle
    total += all
    busy += all - times.idle
  }
  return { busy, total }
}

const percent = (used: number, total: number) =>
  total > 0 ? Math.max(0, Math.min(100, Math.round((used / total) * 100))) : 0

/** A reading stands this long, so readers close together share one. */
const freshMs = 5_000
/** A CPU sample older than this is too long a window to call current. */
const staleMs = 30_000

// CPU use is the difference between two samples: since the last reading, or
// over a short wait when there is none recent.
let last: (ReturnType<typeof cpuTimes> & { readonly at: number }) | undefined

const cpuPercent = async () => {
  if (!last || Date.now() - last.at > staleMs) {
    last = { ...cpuTimes(), at: Date.now() }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const before = last
  last = { ...cpuTimes(), at: Date.now() }
  return percent(last.busy - before.busy, last.total - before.total)
}

/** Linux's MemAvailable counts reclaimable cache as free, which `freemem` may not. */
const availableMemory = async () => {
  const meminfo = await readFile("/proc/meminfo", "utf8").catch(() => "")
  const kb = /^MemAvailable:\s+(\d+)/m.exec(meminfo)?.[1]
  return kb ? Number(kb) * 1024 : freemem()
}

const measure = async (): Promise<HostStats> => {
  const [cpu, free, fs] = await Promise.all([cpuPercent(), availableMemory(), statfs(homedir())])
  const used = fs.blocks - fs.bfree
  return {
    cpu,
    ram: percent(totalmem() - free, totalmem()),
    // As `df` counts it: the blocks kept for root are neither used nor free.
    disk: percent(used, used + fs.bavail),
  }
}

let cached: { readonly at: number; readonly stats: Promise<HostStats> } | undefined

export const readHostStats = (): Promise<HostStats> => {
  if (cached && Date.now() - cached.at < freshMs) return cached.stats
  const stats = measure()
  cached = { at: Date.now(), stats }
  // A failed reading is not kept.
  stats.catch(() => (cached = undefined))
  return stats
}
