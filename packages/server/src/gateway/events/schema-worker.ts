import Ajv2020 from "ajv/dist/2020.js"
import addFormats from "ajv-formats"

export interface SchemaCheck {
  input?: Record<string, unknown>
  payload?: Record<string, unknown>
  value?: Record<string, unknown>
  batch?: Record<string, unknown>[]
}

// Only a chain of properties is a statically addressable argument. In particular,
// never resolve a header through a $ref, array, union, or conditional. Skip
// instance literals (a default or enum value may itself contain these keys).
function inspect(node: unknown, input: boolean, reachable: boolean, root = false): boolean {
  if (!node || typeof node !== "object") return true
  if (Array.isArray(node)) return node.every((child) => inspect(child, input, false))
  const schema = node as Record<string, unknown>
  for (const [key, child] of Object.entries(schema)) {
    switch (key) {
      case "$async":
        return false
      case "$schema":
        if (child !== "https://json-schema.org/draft/2020-12/schema") return false
        break
      case "$ref":
      case "$dynamicRef":
        if (typeof child !== "string" || !child.startsWith("#")) return false
        break
      case "x-mcp-header":
        if (
          input &&
          (root ||
            !reachable ||
            typeof child !== "string" ||
            !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(child) ||
            typeof schema.type !== "string" ||
            !["string", "integer", "boolean"].includes(schema.type))
        )
          return false
        break
      case "const":
      case "enum":
      case "default":
      case "examples":
        break
      case "properties":
      case "patternProperties":
      case "$defs":
      case "definitions":
      case "dependentSchemas":
      case "dependentRequired":
      case "dependencies":
        if (!child || typeof child !== "object") return false
        for (const sub of Object.values(child))
          if (!inspect(sub, input, reachable && key === "properties")) return false
        break
      default:
        if (!inspect(child, input, false)) return false
    }
  }
  return true
}

function check({ input, payload, value, batch }: SchemaCheck) {
  // Synchronous compilation only; there is no remote schema loader. Each schema
  // has its own registry so a peer's $id can never affect another contract.
  const ajv = addFormats(
    new Ajv2020({
      strict: false,
      strictNumbers: true,
      ownProperties: true,
      logger: false,
      addUsedSchema: false,
    }),
  )
  for (const schema of [input, payload]) {
    if (!schema) continue
    if (!inspect(schema, schema === input, true, true)) return false
    const validate = ajv.compile(schema)
    if ("$async" in validate || (value !== undefined && validate(value) !== true)) return false
    if (batch && !batch.every((item) => validate(item) === true)) return false
  }
  return true
}

globalThis.addEventListener("message", ({ data }: MessageEvent<SchemaCheck>) => {
  try {
    postMessage(check(data))
  } catch {
    // Never return peer-supplied schema fragments, arguments, or compiler errors.
    postMessage(false)
  }
})
postMessage("ready")
