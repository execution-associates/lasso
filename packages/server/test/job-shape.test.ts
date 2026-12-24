import { expect, test } from "bun:test"
import { shapeOf } from "../src/jobs/shape.ts"
import { checkSpec, importsOf } from "../src/jobs/spec.ts"

test("workflow text cannot make the build install packages", () => {
  expect(
    importsOf(`import { job } from "throne/jobs"
    import "side-effect"
    export {thing} from "@scope/package/subpath"
    export const workflow = [{id:"skip",description:"Keep the existing import",next:{}}]
    export default job({run: () => import("dynamic/path")})`),
  ).toEqual(["side-effect", "@scope/package", "dynamic"])
  expect(importsOf("export default job({")).toEqual([])
})

test("bundles must be JavaScript even without a diagram; ordinary jobs retain TypeScript", () => {
  for (const code of [
    "const x: number = 1",
    "import type { Workflow } from 'throne/jobs'",
    "const x = [] satisfies string[]",
  ]) {
    expect(() => checkSpec({ code: `// @bun\n${code}` })).toThrow(/plain JavaScript/)
    expect(checkSpec({ code }).code).toBe(code)
  }
  const code = `// @bun\nexport const workflow = [{id:"read",description:"Read as const"}];`
  expect(shapeOf(checkSpec({ code }).code)[0]?.description).toBe("Read as const")
})

test("invalid diagram metadata cannot silently redirect a job's graph", () => {
  const stage = `{id:"read", description:"Read notes"}`
  for (const invalid of [
    stage,
    `{id:"other", description:"Wait", next:"missing"}`,
    `{id:"other", description:input.text}`,
  ]) {
    expect(() => checkSpec({ code: `export const workflow = [${stage}, ${invalid}]` })).toThrow(
      /workflow stage/,
    )
  }
  expect(
    shapeOf(`export const workflow = [${stage}, {id:"end",description:"Stop",next:{}}] as const`),
  ).toEqual([
    { name: "read", kind: "stage", description: "Read notes", next: [{ to: "end", label: "" }] },
    { name: "end", kind: "stage", description: "Stop", next: [] },
  ])
})

test("exported job and run bindings follow forwarded context without recursing forever", () => {
  expect(
    shapeOf(`import { job } from "throne/jobs"
    function deliver(batch, { step }) {
      return step("send", {description:"Send notes"}, () => batch)
    }
    const drain = async (ctx) => {
      await deliver([], ctx)
      if (ctx.input.more) await drain(ctx)
    }
    export async function run(context) {
      await drain(context)
      await context.step("finish", () => true)
    }
    export const definition = job({ run })
    export default definition`),
  ).toEqual([
    { kind: "step", name: "send", description: "Send notes" },
    { kind: "step", name: "finish" },
  ])
})

test("a map over items draws the steps its function takes, and one of a job draws the job", () => {
  expect(
    shapeOf(`import { job } from "throne/jobs"
    export default job({ async run({ step, map }) {
      const items = await step("list", () => fetchAll())
      await map(items, async (item) => { await step("save", () => item) }, { concurrency: 8 })
      await map("resize", items)
    } })`),
  ).toEqual([
    { kind: "step", name: "list" },
    { kind: "step", name: "save" },
    { kind: "map", name: "resize" },
  ])
})

test("only the exported job contributes nodes, not bundled helpers, SQL or text", () => {
  expect(
    shapeOf(`
    import { job as define } from "throne/jobs"
    const unused = define({ async run({ step }) { await step("other", () => 1) } })
    function poll() {
      return define({ async run({ step: save, run }) {
        // step("comment", fn)
        db.run("UPDATE events SET delivered_at = ?")
        log('run("text")')
        await save("window", { retries: 1, description: "Record today's deliveries" }, () => 1)
        await run("notify", {description: "payload"}, {description: "Notify the team"})
        await run(input.child)
      } })
    }
    const inner = poll()
    const current = define({ async run(ctx) { return inner.run(ctx) } })
    export { current as default }
  `),
  ).toEqual([
    { kind: "step", name: "window", description: "Record today's deliveries" },
    { kind: "run", name: "notify", description: "Notify the team" },
  ])
})

test("typed context calls keep the SDK names, even without a literal description", () => {
  expect(
    shapeOf(`import job from "throne/jobs"
    export default job({ async run(ctx) {
      await ctx.step('old', () => 1)
      await ctx.sleep(500, {description: 'Pause briefly'})
      await ctx.waitFor<string>('go', { timeout: '1h', description: 'Wait for approval' })
      await ctx.bot('team', 'hello', {description: 'Send a greeting'})
      await ctx.agent({repo:'scratch', title:'audit', prompt:'review', description:'Review changes'})
      await ctx.map('resize', [], {concurrency:2, description:'Resize images'})
      await ctx.run('child', {description:'not a label'})
      await ctx.step('later', {description: input.label}, fn)
    } })`),
  ).toEqual([
    { kind: "step", name: "old" },
    { kind: "sleep", name: "500ms", description: "Pause briefly" },
    { kind: "waitFor", name: "go", description: "Wait for approval" },
    { kind: "bot", name: "team", description: "Send a greeting" },
    { kind: "agent", name: "audit", description: "Review changes" },
    { kind: "map", name: "resize", description: "Resize images" },
    { kind: "run", name: "child" },
    { kind: "step", name: "later" },
  ])
  expect(shapeOf("export default job({")).toEqual([])
})

test("a push to a bound webhook is a step of the shape, by the name the script has for it", () => {
  const shape = (params: string, call: string) =>
    shapeOf(`import { job } from "throne/jobs"
      export default job({ async run(${params}) { const list = []; list.push("no"); await ${call} } })`)
  const expected = [{ kind: "push", name: "ORDERS" }]
  expect(shape("{ hooks }", `hooks.ORDERS.push("2 tickets")`)).toEqual(expected)
  expect(shape("ctx", `ctx.hooks.ORDERS.push({ text: "2 tickets" })`)).toEqual(expected)
})
