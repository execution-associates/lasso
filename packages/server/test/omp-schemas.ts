// omp provides a subset of Zod. Optional is a schema method only.
const schema = () => ({ optional: () => ({}) })
export const ompSchemas = {
  object: schema,
  string: schema,
  number: schema,
  boolean: schema,
  array: schema,
  record: schema,
  enum: schema,
  unknown: schema,
}
