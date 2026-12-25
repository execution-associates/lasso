import bootstrap from "./codemode-guest.js" with { type: "text" }
import variant from "@jitl/quickjs-singlefile-cjs-release-sync"
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSHandle } from "quickjs-emscripten"
import type { Definition } from "./codemode.ts"
import { bounded, type FromWorker, type SandboxResult } from "./codemode-messages.ts"
import { object } from "./protocol.ts"
function schemaType(value: unknown, depth = 0): string {
  if (depth > 12) return "unknown"
  const s = object(value),
    child = (v: unknown) => schemaType(v, depth + 1)
  if (s.$ref || s.allOf || s.not) return "unknown"
  if (Array.isArray(s.enum) && s.enum.length)
    return s.enum.map((v) => JSON.stringify(v)).join(" | ")
  const union = s.oneOf ?? s.anyOf
  if (Array.isArray(union) && union.length) return union.map(child).join(" | ")
  switch (s.type) {
    case "number":
    case "integer":
      return "number"
    case "string":
    case "boolean":
    case "null":
      return s.type
    case "array":
      return `Array<${child(s.items)}>`
    case "object": {
      const required = new Set(Array.isArray(s.required) ? s.required : [])
      return `{ ${Object.entries(object(s.properties))
        .map(([key, v]) => `${JSON.stringify(key)}${required.has(key) ? "" : "?"}: ${child(v)}`)
        .join("; ")} }`
    }
    default:
      return "unknown"
  }
}
function normalize(input: string) {
  const code = input
    .trim()
    .replace(/^```(?:javascript|js|typescript|ts)?\s*/i, "")
    .replace(/```$/, "")
    .trim()
    .replace(/;$/, "")
  if (/^(?:\(\s*)?(?:async\s*)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/.test(code))
    return `return (${code}\n)(codemode)`
  if (/^(?:await\s+)?(?:codemode\.|Promise\.)/.test(code) && !code.includes(";"))
    return `return ${code}`
  return code
}

// This worker serves exactly one execution. The guest can only submit JSON to
// this pump. Upstream identities, credentials and call dispatch stay in Throne.
const send = (message: FromWorker) => postMessage(message)
interface Request {
  code: string
  tools: Definition[]
  execute: boolean
  timeoutMs: number
}
async function run({ code, tools, execute, timeoutMs }: Request): Promise<SandboxResult> {
  const deadline = performance.now() + timeoutMs,
    logs: string[] = []
  const timedOut = () => performance.now() >= deadline
  // QuickJS's own limit misses most of what arrays and buffers take, so the
  // WebAssembly memory is capped too: 64 MiB, in 64 KiB pages.
  const wasmMemory = new WebAssembly.Memory({ initial: 256, maximum: 1024 })
  const module = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory }))
  const vm = module.newContext()
  let pump: QuickJSHandle | undefined
  try {
    vm.runtime.setMemoryLimit(32 * 1024 * 1024)
    vm.runtime.setMaxStackSize(512 * 1024)
    vm.runtime.setInterruptHandler(timedOut)
    if (!execute) {
      const index = new Map(tools.map((t) => [t.name, t]))
      const lookup = vm.newFunction("lookup", (op, arg) => {
        const key = vm.getString(op),
          value = vm.getString(arg)
        if (key === "describe") {
          const t = index.get(value)
          return vm.newString(
            bounded(
              JSON.stringify(
                t
                  ? `declare function ${t.name}(args: ${schemaType(t.inputSchema)}): Promise<unknown>`
                  : "unknown",
              ),
            ),
          )
        }
        if (key === "tools")
          return vm.newString(
            bounded(
              JSON.stringify(
                tools.length > 100
                  ? tools.map(({ name, server, description }) => ({
                      name,
                      server,
                      description: description.split("\n", 1)[0]?.slice(0, 100),
                    }))
                  : tools,
              ),
            ),
          )
        const terms = value.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 64)
        const ranked = tools
          .map((tool) => {
            const name = tool.name.toLowerCase(),
              description = tool.description.toLowerCase()
            return {
              tool,
              score: terms.reduce(
                (n, term) => n + (name.includes(term) ? 3 : description.includes(term) ? 1 : 0),
                0,
              ),
            }
          })
          .filter((r) => !terms.length || r.score)
          .sort((a, b) => b.score - a.score)
        const hits = ranked.slice(0, 50).map((r) => r.tool)
        return vm.newString(
          bounded(
            JSON.stringify({ tools: hits, total: ranked.length, truncated: ranked.length > 50 }),
          ),
        )
      })
      vm.setProp(vm.global, "lookup", lookup)
      lookup.dispose()
    }
    const config = bounded(JSON.stringify([execute ? tools : null, normalize(code)]))
    const init = vm.evalCode(`(${bootstrap})(...JSON.parse(${JSON.stringify(config)}))`)
    if (init.error) {
      init.error.dispose()
      throw new Error("Invalid JavaScript or sandbox memory limit exceeded")
    }
    pump = init.value

    let reply = "",
      pending = 0
    const queue: string[] = []
    let wake: (() => void) | undefined
    globalThis.addEventListener("message", ({ data }: MessageEvent<string>) => {
      queue.push(data)
      wake?.()
    })
    for (;;) {
      if (timedOut()) throw new Error("Sandbox timeout")
      const jobs = vm.runtime.executePendingJobs(100)
      if (jobs.error) {
        jobs.error.dispose()
        throw new Error("Sandbox job failed")
      }
      const arg = vm.newString(reply)
      const output = vm.callFunction(pump, vm.undefined, arg)
      arg.dispose()
      if (output.error) {
        output.error.dispose()
        throw new Error("Cannot serialize result or sandbox memory limit exceeded")
      }
      const json = output.value.consume((v) => vm.getString(v))
      const state = JSON.parse(bounded(json))
      // Guest code can mutate its own built-ins, so also enforce bounds
      // here, independently of the guest console implementation.
      if (
        !Array.isArray(state.logs) ||
        state.logs.length > 100 ||
        state.logs.some((line: unknown) => typeof line !== "string") ||
        state.logs.join("").length > 8192
      )
        throw new Error("Invalid sandbox logs")
      logs.splice(0, logs.length, ...state.logs)
      if (state.done) {
        if (state.error !== undefined) throw new Error(String(state.error))
        return { status: "completed", result: state.result ?? null, logs }
      }

      if (
        !Array.isArray(state.calls) ||
        state.calls.length > 32 ||
        state.calls.some((item: unknown) => {
          const row = object(item)
          return (
            item !== row ||
            !Number.isSafeInteger(row.id) ||
            typeof row.name !== "string" ||
            row.args !== object(row.args)
          )
        })
      )
        throw new Error("Invalid sandbox calls")
      if (state.calls.length) {
        pending += state.calls.length
        send({ type: "calls", calls: state.calls, logs })
      }
      reply = ""
      if (vm.runtime.hasPendingJob()) continue
      if (!pending) throw new Error("Sandbox promise did not settle")
      if (!queue.length)
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      wake = undefined
      pending--
      reply = queue.shift()!
    }
  } catch (error) {
    return {
      status: "error",
      error: timedOut()
        ? "Sandbox timeout"
        : (error instanceof Error ? error.message : "Sandbox failed").slice(0, 2048),
      logs,
    }
  } finally {
    pump?.dispose()
    vm.dispose()
  }
}
const catalog: Definition[] = []
async function receive({ data }: MessageEvent<string>) {
  try {
    const message = JSON.parse(bounded(data))
    if (Array.isArray(message)) {
      for (const tool of message) catalog.push(tool)
      return
    }
    globalThis.removeEventListener("message", receive)
    send({ type: "done", result: await run({ ...message, tools: catalog }) })
  } catch {
    send({ type: "done", result: { status: "error", error: "Invalid sandbox request", logs: [] } })
  }
}
globalThis.addEventListener("message", receive)
