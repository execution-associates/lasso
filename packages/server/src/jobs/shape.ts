import { parse } from "@babel/parser"
import { traverseFast, type Node } from "@babel/types"
import { jobsModules } from "./former-name.ts"

export interface ShapeStep {
  kind: string
  name: string
  description?: string
  step?: string
  next?: Array<{ to: string; label: string }>
}

const literal = (node: Node | undefined) => {
  if (node?.type === "StringLiteral") return node.value
  if (node?.type === "TemplateLiteral" && !node.expressions.length)
    return node.quasis[0]?.value.cooked
  return undefined
}

const property = (node: Node | undefined, name: string) => {
  if (node?.type !== "ObjectExpression") return undefined
  for (const p of node.properties) {
    if (p.type === "SpreadElement" || p.computed) continue
    if ((p.key.type === "Identifier" ? p.key.name : literal(p.key)) === name)
      return p.type === "ObjectMethod" ? p : p.value
  }
  return undefined
}

// Read literal metadata only. Never load a job module in the server.
function workflowOf(value: Node | null | undefined): ShapeStep[] {
  while (value?.type === "TSSatisfiesExpression" || value?.type === "TSAsExpression")
    value = value.expression
  if (value?.type !== "ArrayExpression" || !value.elements.length)
    throw new SyntaxError("workflow needs a nonempty literal array of stages")
  const ids = new Set<string>()
  const steps = new Set<string>()
  const stages = value.elements.map((stage, index) => {
    if (stage?.type !== "ObjectExpression")
      throw new SyntaxError(`workflow stage ${index + 1} needs an object`)
    const id = literal(property(stage, "id"))
    const description = literal(property(stage, "description"))?.trim()
    if (!id?.trim() || !description || ids.has(id))
      throw new SyntaxError(`workflow stage ${index + 1} needs a unique id and description`)
    ids.add(id)
    const checkpoint = property(stage, "step")
    const step = literal(checkpoint)
    if (checkpoint && (!step?.trim() || steps.has(step)))
      throw new SyntaxError(`workflow stage ${id} needs a unique literal step key`)
    if (step) steps.add(step)
    const links = property(stage, "next")
    const next: Array<{ to: string; label: string }> = []
    if (!links) {
      const target = value.elements[index + 1]
      if (target) next.push({ to: literal(property(target, "id")) ?? "", label: "" })
    } else if (links.type === "ObjectExpression") {
      for (const branch of links.properties) {
        if (branch.type !== "ObjectProperty" || branch.computed)
          throw new SyntaxError(`workflow stage ${id} needs literal branches`)
        const label = branch.key.type === "Identifier" ? branch.key.name : literal(branch.key)
        if (!label?.trim()) throw new SyntaxError(`workflow stage ${id} needs a branch label`)
        next.push({ to: literal(branch.value) ?? "", label })
      }
    } else next.push({ to: literal(links) ?? "", label: "" })
    return { kind: "stage", name: id, description, ...(step ? { step } : {}), next }
  })
  for (const stage of stages) {
    for (const { to } of stage.next) {
      if (!ids.has(to))
        throw new SyntaxError(`workflow stage ${stage.name} points to unknown stage ${to}`)
    }
  }
  return stages
}

const optionsIndex: Record<string, number> = {
  step: 1,
  sleep: 1,
  waitFor: 1,
  bot: 2,
  agent: 0,
  run: 2,
  map: 2,
  push: 1,
}

// Follow only the default export. A bundled script can contain other complete jobs,
// and a database's run(sql) is not the job context's run(child).
export function shapeOf(
  code: string,
  invalid?: (message: string) => never,
  bundled = false,
): readonly ShapeStep[] {
  let body
  try {
    body = parse(code, {
      sourceType: "module",
      plugins: bundled ? [] : ["typescript"],
      attachComment: false,
    }).program.body
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    // A broken revision still needs to open in the editor.
    if (bundled) invalid?.(`main.ts: // @bun requires plain JavaScript. ${error.message}`)
    return []
  }
  const bindings = new Map<string, Node>()
  const constructors = new Set<string>()
  let entry: Node | undefined
  for (const statement of body) {
    if (
      statement.type === "ExportNamedDeclaration" &&
      statement.declaration?.type === "VariableDeclaration"
    ) {
      for (const decl of statement.declaration.declarations) {
        if (decl.id.type !== "Identifier" || decl.id.name !== "workflow") continue
        try {
          return workflowOf(decl.init)
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error
          // Older revisions with invalid metadata must still open for editing.
          invalid?.(error.message)
        }
      }
    }
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (statement.type === "ImportDeclaration" && jobsModules.includes(statement.source.value)) {
      for (const spec of statement.specifiers) constructors.add(spec.local.name)
    } else if (declaration?.type === "VariableDeclaration") {
      for (const decl of declaration.declarations) {
        if (decl.id.type === "Identifier" && decl.init) bindings.set(decl.id.name, decl.init)
      }
    } else if (declaration?.type === "FunctionDeclaration" && declaration.id) {
      bindings.set(declaration.id.name, declaration)
    } else if (statement.type === "ExportDefaultDeclaration") entry = statement.declaration
    else if (statement.type === "ExportNamedDeclaration") {
      for (const spec of statement.specifiers) {
        if (
          spec.type === "ExportSpecifier" &&
          spec.exported.type === "Identifier" &&
          spec.exported.name === "default"
        )
          entry = spec.local
      }
    }
  }
  const resolve = (node: Node | undefined) => {
    const seen = new Set<Node>()
    while (node?.type === "Identifier" && bindings.has(node.name)) {
      if (seen.has(node)) return undefined
      seen.add(node)
      node = bindings.get(node.name)
    }
    return node
  }
  const out: ShapeStep[] = []
  const visited = new Set<Node>()
  function visit(target: Node | undefined) {
    const root = resolve(target)
    if (!root || visited.has(root)) return
    visited.add(root)
    const factory =
      root?.type === "CallExpression" &&
      root.callee.type === "Identifier" &&
      !constructors.has(root.callee.name)
        ? resolve(root.callee)
        : root
    traverseFast(factory, (node) => {
      if (
        node.type !== "CallExpression" ||
        node.callee.type !== "Identifier" ||
        !constructors.has(node.callee.name)
      )
        return
      visitRun(resolve(property(resolve(node.arguments[0]), "run")), 0)
      return traverseFast.skip
    })
  }
  function visitRun(run: Node | undefined, position: number) {
    if (!run || !("params" in run) || !("body" in run)) return
    const context = run.params[position]
    if (!context || visited.has(context)) return
    visited.add(context)
    const methods = new Map<string, string>()
    if (context?.type === "ObjectPattern") {
      for (const p of context.properties) {
        if (
          p.type === "ObjectProperty" &&
          p.key.type === "Identifier" &&
          p.value.type === "Identifier"
        )
          methods.set(p.value.name, p.key.name)
      }
    }
    traverseFast(run.body, (call) => {
      if (call.type !== "CallExpression") return
      const fn = call.callee
      let kind
      let hook: string | undefined
      if (fn.type === "Identifier") {
        kind = methods.get(fn.name)
        if (!kind && context.type === "Identifier" && bindings.has(fn.name)) {
          const index = call.arguments.findIndex(
            (arg) => arg.type === "Identifier" && arg.name === context.name,
          )
          if (index >= 0) visitRun(resolve(fn), index)
        }
      } else if (
        fn.type === "MemberExpression" &&
        !fn.computed &&
        fn.object.type === "Identifier" &&
        context?.type === "Identifier" &&
        fn.property.type === "Identifier"
      ) {
        if (fn.object.name === context.name) kind = fn.property.name
        else if (
          fn.property.name === "run" &&
          call.arguments[0]?.type === "Identifier" &&
          call.arguments[0].name === context.name
        ) {
          // A wrapper can guard the run and delegate to another job with the same context.
          visit(fn.object)
        }
      }
      // hooks.ORDERS.push(…), or context.hooks.ORDERS.push(…)
      if (
        fn.type === "MemberExpression" &&
        fn.property.type === "Identifier" &&
        fn.property.name === "push" &&
        fn.object.type === "MemberExpression" &&
        !fn.object.computed &&
        fn.object.property.type === "Identifier"
      ) {
        const from = fn.object.object
        const hooks =
          from.type === "Identifier"
            ? methods.get(from.name) === "hooks"
            : from.type === "MemberExpression" &&
              from.object.type === "Identifier" &&
              context.type === "Identifier" &&
              from.object.name === context.name &&
              from.property.type === "Identifier" &&
              from.property.name === "hooks"
        if (hooks) {
          kind = "push"
          hook = fn.object.property.name
        }
      } else if (kind === "push") return
      if (!kind || !Object.hasOwn(optionsIndex, kind)) return
      const [first] = call.arguments
      const name =
        hook ??
        (kind === "agent"
          ? literal(property(first, "title") ?? property(first, "repo"))
          : kind === "sleep" && first?.type === "NumericLiteral"
            ? `${first.value}ms`
            : literal(first))
      if (!name) return
      const options = call.arguments[optionsIndex[kind]!]
      const description = literal(property(options, "description"))?.trim()
      out.push(description ? { kind, name, description } : { kind, name })
    })
  }
  visit(entry)
  return out
}
