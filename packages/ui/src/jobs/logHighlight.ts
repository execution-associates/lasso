// A run's log as coloured pieces, for the run page. A log is whatever its
// script printed, so there is no grammar to give it: a line is scanned for
// what reads the same in any log (times, levels, quoted strings, numbers,
// links, key=value, JSON), and a log that carries its own ANSI colours is
// shown in those
// where it uses them. Pieces are text with a class, never HTML.

/** One run of text in a line, with the classes it carries (or none). */
export type Piece = { readonly text: string; readonly kind: string | null }

/** Past this a log is shown plain: colouring it would stall the page on every poll. */
const tooBig = 400_000
/** Past this a line is shown plain: a failed token rescans the rest of its line, so a long one costs its square. */
const longLine = 2_000

const dim = "text-ansi-dim"
const bad = "font-semibold text-ansi-red"
const warn = "font-semibold text-ansi-yellow"
const good = "text-ansi-green"
const string = "text-ansi-green"
const number = "text-ansi-yellow"
const key = "text-ansi-blue"
const link = "text-ansi-blue underline decoration-faint underline-offset-2"

// Order matters: the first alternative that matches at a place wins.
const tokens: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\w-])/y,
    dim,
  ],
  [/(?<![\w:.])\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?![\w:])/y, dim],
  [/https?:\/\/[^\s"'<>`)\]]+/y, link],
  [/"(?:[^"\\\n]|\\.)*"(?=\s*:)/y, key],
  [/"(?:[^"\\\n]|\\.)*"/y, string],
  [
    /\b(?:ERROR|Error|error|ERR|FATAL|Fatal|fatal|FAIL|FAILED|FAILURE|Failed|failed|PANIC|panic|Traceback|Exception|\w+(?:Error|Exception))\b/y,
    bad,
  ],
  [/\b(?:WARN|WARNING|Warning|warning|warn|DEPRECATED|deprecated)\b/y, warn],
  [
    /\b(?:OK|ok|SUCCESS|Success|succeeded|Succeeded|PASS|PASSED|passed|Passed|done|Done|Finished)\b/y,
    good,
  ],
  [/\b(?:true|false|null|undefined|None|True|False|nil|NaN)\b/y, number],
  [/(?<![\w.-])[A-Za-z_][\w.-]*(?==[^=])/y, key],
  [
    /(?<![\w.])-?\d+(?:\.\d+)*(?:ms|µs|us|ns|[smhd]|KB|MB|GB|KiB|MiB|GiB|[KMGB%]|F|C)?(?![\w.])/y,
    number,
  ],
]

/** Where the scan may next try a token: the start of a word, a quote, a digit, a sign. */
const start = /["\w-]/

const scan = (line: string): Array<Piece> => {
  if (line.length > longLine) return [{ text: line, kind: null }]
  if (/^\s+at\s/.test(line) || /^\s+File "/.test(line)) return [{ text: line, kind: dim }]
  const pieces: Array<Piece> = []
  let plain = ""
  let at = 0
  const push = (text: string, kind: string | null) => {
    if (kind === null) {
      plain += text
      return
    }
    if (plain !== "") pieces.push({ text: plain, kind: null })
    plain = ""
    pieces.push({ text, kind })
  }
  while (at < line.length) {
    let hit: readonly [string, string] | null = null
    const before = at === 0 ? "" : line[at - 1]!
    const quote = line[at] === '"'
    // An escaped quote (\") opens no string: in JSON stringified twice it would open thousands.
    if (start.test(line[at]!) && (quote ? before !== "\\" : !/\w/.test(before))) {
      for (const [pattern, kind] of tokens) {
        pattern.lastIndex = at
        const found = pattern.exec(line)
        if (found !== null && found[0] !== "") {
          hit = [found[0], kind]
          break
        }
      }
    }
    if (hit === null) {
      // The rest of a word goes whole, so a token never starts inside one.
      const word = /\w+|[^]/y
      word.lastIndex = at
      const rest = word.exec(line)![0]
      push(rest, null)
      at += rest.length
    } else {
      push(hit[0], hit[1])
      at += hit[0].length
    }
  }
  if (plain !== "") pieces.push({ text: plain, kind: null })
  return pieces
}

// ANSI SGR colours onto the theme's palette, which has these six (cyan reads as blue).
const foreground: Record<number, string> = {
  30: dim,
  31: "text-ansi-red",
  32: "text-ansi-green",
  33: "text-ansi-yellow",
  34: "text-ansi-blue",
  35: "text-ansi-magenta",
  36: "text-ansi-blue",
  37: "text-ink",
  90: dim,
  91: "text-ansi-red",
  92: "text-ansi-green",
  93: "text-ansi-yellow",
  94: "text-ansi-blue",
  95: "text-ansi-magenta",
  96: "text-ansi-blue",
  97: "text-ink",
}

const ansi = (text: string): Array<Array<Piece>> => {
  let colour: string | null = null
  let bold = false
  let faint = false
  const kind = () => {
    const classes = [colour ?? (faint ? dim : null), bold ? "font-semibold" : null].filter(Boolean)
    return classes.length === 0 ? null : classes.join(" ")
  }
  return text.split("\n").map((line) => {
    // A line with no escapes, printed while no colour is on, gets the scan's colours.
    if (!line.includes("\x1b") && kind() === null) return scan(line.replace(/\r/g, ""))
    const pieces: Array<Piece> = []
    // Every escape sequence is cut out; only SGR (…m) changes the colour.
    // OSC (titles, links) ends at BEL or ESC \; a lone ESC takes its next character.
    for (const part of line.split(
      // oxlint-disable-next-line no-control-regex
      /(\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[\d;:?<=>]*[ -/]*[@-~]|\x1b[()][\w]|\x1b[^]?|\r)/,
    )) {
      if (part === "" || part === "\r") continue
      // oxlint-disable-next-line no-control-regex
      const sgr = /^\x1b\[([\d;]*)m$/.exec(part)
      if (sgr !== null) {
        const codes = sgr[1] === "" ? [0] : sgr[1]!.split(";").map(Number)
        for (let i = 0; i < codes.length; i++) {
          const code = codes[i]!
          if (code === 0) [colour, bold, faint] = [null, false, false]
          else if (code === 1) bold = true
          else if (code === 2) faint = true
          else if (code === 22) [bold, faint] = [false, false]
          else if (code === 39) colour = null
          else if (code === 38 || code === 48) i += codes[i + 1] === 5 ? 2 : 4
          else if (foreground[code] !== undefined) colour = foreground[code]!
        }
        continue
      }
      if (part.startsWith("\x1b")) continue
      const last = pieces[pieces.length - 1]
      const now = kind()
      if (last !== undefined && last.kind === now)
        pieces[pieces.length - 1] = { text: last.text + part, kind: now }
      else pieces.push({ text: part, kind: now })
    }
    return pieces
  })
}

let last: { text: string; lines: ReadonlyArray<ReadonlyArray<Piece>> } | null = null

/**
 * The log's lines, each a list of pieces. The last answer is kept: the page
 * asks again on every render and every poll.
 */
export const highlightLog = (text: string): ReadonlyArray<ReadonlyArray<Piece>> => {
  if (last !== null && last.text === text) return last.lines
  const body = text.replace(/\n$/, "")
  const lines =
    text.length > tooBig
      ? body.split("\n").map((one) => [{ text: one, kind: null }])
      : text.includes("\x1b")
        ? ansi(body)
        : body.split("\n").map(scan)
  last = { text, lines }
  return lines
}
