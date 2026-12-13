import bootstrap from "./codemode-guest.js" with { type: "text" }
import variant from "@jitl/quickjs-singlefile-cjs-release-sync"
import { newQuickJSWASMModuleFromVariant, type QuickJSHandle } from "quickjs-emscripten"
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
// this pump. Upstream identities, credentials and call dispatch stay in Lasso.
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
  const module = await newQuickJSWASMModuleFromVariant(variant)
  const vm = module.newContext()
  let pump: QuickJSHandle | undefined
  try {
    vm.runtime.setMemoryLimit(32 * 1024 * 1024)
    vm.runtime.setMaxStackSize(512 * 1024)
    vm.runtime.setInterruptHandler(timedOut)
    const signatures = execute
      ? null
      : tools.map(
          (t) => `declare function ${t.name}(args: ${schemaType(t.inputSchema)}): Promise<unknown>`,
        )
    const config = bounded(JSON.stringify([tools, signatures, normalize(code)]))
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
globalThis.addEventListener(
  "message",
  async ({ data }: MessageEvent<string>) => {
    const result = await run(JSON.parse(data))
    send({ type: "done", result })
  },
  { once: true },
)
