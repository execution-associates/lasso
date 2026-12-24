// Throne's former name, lasso, and how the two are told as one: what an
// agent, a page, a job's script, a bot's folder or another release still
// calls by it. Names are read in either spelling and used as throne's; what
// something older reads is written in both. Pure, so the server, the UI and
// the chat server share it.

/** The former name itself. */
export const FORMER_NAME = "lasso"

/** A name's former spelling: `throne.kind` is `lasso.kind`, `THRONE_URL` is `LASSO_URL`. */
export const formerName = (name: string): string =>
  name.replaceAll("throne", "lasso").replaceAll("Throne", "Lasso").replaceAll("THRONE", "LASSO")

/** A former name as it is now. */
export const presentName = (name: string): string =>
  name.replaceAll("lasso", "throne").replaceAll("Lasso", "Throne").replaceAll("LASSO", "THRONE")

type Values<T> = Record<string, T>

/** `values` with each key that `is` former under its present name; one already there in its present name wins. */
const present = <T>(values: Readonly<Values<T>>, is: RegExp): Values<T> => {
  const out: Values<T> = {}
  for (const [key, value] of Object.entries(values)) if (!is.test(key)) out[key] = value
  for (const [key, value] of Object.entries(values))
    if (is.test(key)) out[presentName(key)] ??= value
  return out
}

/** `values` with each key that `is` present under its former name too; one already there is kept. */
const both = <T>(values: Readonly<Values<T>>, is: RegExp): Values<T> => {
  const out: Values<T> = { ...values }
  for (const [key, value] of Object.entries(values))
    if (is.test(key)) out[formerName(key)] ??= value
  return out
}

const formerLabel = /^lasso\./
const presentLabel = /^throne\./
/** On a terminal labelled only under the former name: its session was told of throne by that name. */
export const formerSessionLabel = "throne.former"

const formerVariable = /^LASSO_/
const presentVariable = /^THRONE_/

/** A terminal's labels as throne reads them. */
export const presentLabels = (labels: Readonly<Values<string>>): Values<string> =>
  Object.keys(labels).some((key) => formerLabel.test(key) && !(presentName(key) in labels))
    ? { ...present(labels, formerLabel), [formerSessionLabel]: "1" }
    : present(labels, formerLabel)
/** A terminal's labels as they are written: an older release beside or after this one reads them. */
export function bothLabels(labels: Readonly<Values<string>>): Values<string> {
  const out = both(labels, presentLabel)
  delete out[formerSessionLabel]
  delete out[formerName(formerSessionLabel)]
  return out
}

/** What herdr-core answered, each terminal's labels in it as throne reads them. */
export function presentRecords<T>(value: T): T {
  if (Array.isArray(value)) return value.map(presentRecords) as T
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value).map(([key, one]) => [
      key,
      key === "labels" && one !== null && typeof one === "object" && !Array.isArray(one)
        ? presentLabels(one as Values<string>)
        : presentRecords(one),
    ]),
  ) as T
}

/** An environment for what throne starts: scripts and agents may read either name. */
export const bothVariables = <T>(env: Readonly<Values<T>>): Values<T> => both(env, presentVariable)

/** Gives a process's environment throne's names for the variables set under the former ones. */
export function adoptVariables(env: Values<string | undefined>): void {
  for (const [key, value] of Object.entries(env))
    if (formerVariable.test(key) && value !== undefined) env[presentName(key)] ??= value
}

/** The terminal a request to a running session's extension is for: one from before knows it by the former header. */
export const terminalHeader = (terminal: string): Values<string> => ({
  "x-throne-terminal": terminal,
  [formerName("x-throne-terminal")]: terminal,
})

/** A request header by its name, or by its former one. */
export const headerOf = (headers: { get(name: string): string | null }, name: string) =>
  headers.get(name) ?? headers.get(formerName(name))
