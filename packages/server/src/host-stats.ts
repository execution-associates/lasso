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

// CPU use is the difference between two samples: since the last read, or over
// a short wait the first time.
let last: ReturnType<typeof cpuTimes> | undefined

const percent = (used: number, total: number) =>
  total > 0 ? Math.max(0, Math.min(100, Math.round((used / total) * 100))) : 0

const cpuPercent = async () => {
  if (!last) {
    last = cpuTimes()
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const before = last
  last = cpuTimes()
  return percent(last.busy - before.busy, last.total - before.total)
}

/** Linux's MemAvailable counts reclaimable cache as free, which `freemem` may not. */
const availableMemory = async () => {
  const meminfo = await readFile("/proc/meminfo", "utf8").catch(() => "")
  const kb = /^MemAvailable:\s+(\d+)/m.exec(meminfo)?.[1]
  return kb ? Number(kb) * 1024 : freemem()
}

export const readHostStats = async (): Promise<HostStats> => {
  const [cpu, free, fs] = await Promise.all([cpuPercent(), availableMemory(), statfs(homedir())])
  const used = fs.blocks - fs.bfree
  return {
    cpu,
    ram: percent(totalmem() - free, totalmem()),
    // As `df` counts it: the blocks kept for root are neither used nor free.
    disk: percent(used, used + fs.bavail),
  }
}
