import { expect, test } from "bun:test"
import { HumanInput } from "../src/human-input.ts"

test("keys and composer changes track activity separately per terminal until submission or clearing", () => {
  let now = 1
  const input = new HumanInput(() => now)
  expect(input.read("t1")).toEqual({ lastKeyAt: null, typing: false })
  for (const end of [13, 3, 21]) {
    input.keys("t1", Buffer.from("draft"))
    expect(input.read("t1")).toEqual({ lastKeyAt: now, typing: true })
    now++
    input.keys("t1", new Uint8Array([end]))
    expect(input.read("t1")).toEqual({ lastKeyAt: now, typing: false })
  }
  input.keys("t1", Buffer.from("first\rsecond"))
  expect(input.read("t1").typing).toBe(true)
  input.composer("t2", true)
  now++
  input.composer("t2", false)
  input.prune(new Set(["t2"]))
  expect(input.read("t1").lastKeyAt).toBeNull()
  expect(input.read("t2")).toEqual({ lastKeyAt: now, typing: false })
})

// Assert the actual counter through backspaces, without exposing it on the public API.
function draft(chunks: string[], count: number) {
  const input = new HumanInput(() => 1)
  for (const chunk of chunks) input.keys("t1", Buffer.from(chunk))
  if (count) {
    input.keys("t1", Buffer.from("\x7f".repeat(count - 1)))
    expect(input.read("t1").typing).toBe(true)
    input.keys("t1", Buffer.from("\b"))
  }
  expect(input.read("t1").typing).toBe(false)
}

test("legacy and kitty key presses count characters, releases and navigation add nothing", () => {
  draft(["hey", "é"], 4)
  for (const clear of [
    "\r",
    "\x03",
    "\x15",
    "\x1b[13u",
    "\x1b[99;5u",
    "\x1b[117;5:1u",
    "\x1b[99;133u",
  ])
    draft(["hey", clear], 0)
  draft(["hi\x7f\x08\x7f"], 0)
  draft(["\x1b[97u\x1b[98;;98u\x1b[127u"], 1)
  draft(["\x1b[97;1:1u\x1b[97;1:2u\x1b[97;1:3u"], 2)
  draft(["\x1b[97;129u\x1b[97;129:2u\x7f"], 1)
  draft(["hey\x1b", "\r"], 0)
  draft(["hey\x1b\r"], 3)
  draft(["hey\\", "\r"], 4)
  draft(["hey\x1b[13;1:3u\x1b[99;5:3u"], 3)
  draft(["\x1b[A\x1bOB\x1bb\x1b[120;3u\x1b[13;2u\x1b[I\x1b[<0;1;1M"], 0)
  draft(["\x1b[M !!"], 0)
  draft(["\x1b"], 0)
})

test("bracketed pastes preserve embedded newlines and fragmented sequence boundaries", () => {
  draft(["\x1b", "\x1b[200~a\r\x1b[201~"], 2)
  draft(["\x1b[200~a\rb\x1b[201~"], 3)
  draft(["\x1b[200~a\x1b\x1b[201~\r"], 0)
  draft(["\x1b[20", "0~ab\x1b[20", "1~\x1b[13", "u"], 0)
})

test("Win32 reports count repeats, AltGr, surrogate pairs and omitted fields", () => {
  draft(["\x1b[65;30;97;1;0;1_\x1b[0;0;", "233;1;0;3_\x1b[65;30;97;0;0;1_"], 4)
  draft(["\x1b[0;0;55357;1;0;1_\x1b[0;0;56832;1;0;1_"], 1)
  draft(["hello\x1b[8;14;8;1;0;3_"], 2)
  for (const clear of [
    "\x1b[13;28;13;1;0;1_",
    "\x1b[67;46;3;1;8;1_",
    "\x1b[85;22;21;1;4;1_",
    "\x1b[;;13;1_",
  ])
    draft(["x", clear], 0)
  draft(["\x1b[81;16;64;1;9;1_x\x7f\x1b[;;100;1_"], 2)
})

test("automatic terminal replies and focus leave the quiet clock alone, including split replies", () => {
  let now = 1
  const input = new HumanInput(() => now)
  input.keys("t1", Buffer.from("\x1b[A"))
  now++
  for (const reply of [
    "\x1b[I",
    "\x1b[O",
    "\x1b[?1;2c",
    "\x1b[>0;276;0c",
    "\x1b[24;1R",
    "\x1b[0n",
    "\x1b]11;rgb:1e1e/1e1e/2e2e\x07",
    "\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\",
    "\x1bP1+r544e=78\x1b\\",
    "\x1b_Gi=31;OK\x1b\\",
    "\x1b]52;c;" + "A".repeat(300) + "\x07",
  ]) {
    for (const byte of Buffer.from(reply)) input.keys("t1", Uint8Array.of(byte))
    expect(input.read("t1")).toEqual({ lastKeyAt: 1, typing: false })
  }
  draft(["\x1b_Gi=3", "1;OK\x1b", "\\hi"], 2)
  draft(["\x1b]0;x\x1b[97u"], 4)
  draft(["\x1b]", "hi"], 2)
  draft(["\x1b]hi", "there", "\x07"], 7)
})

test("a dialog key counts as activity only and another viewer cannot finish a terminal reply", () => {
  const input = new HumanInput(() => 11)
  input.keys("t1", Buffer.from("1"), 1, true)
  expect(input.read("t1")).toEqual({ lastKeyAt: 11, typing: false })
  input.keys("t1", Buffer.from("\x1b]11;hi"), 1)
  input.keys("t1", Buffer.from("there\x1b\\"), 2)
  expect(input.read("t1").typing).toBe(true)
  input.keys("t1", Buffer.from("\r"), 2, true)
  expect(input.read("t1").typing).toBe(true)
})
