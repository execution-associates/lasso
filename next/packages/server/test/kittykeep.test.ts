import { expect, test } from "bun:test"
import { KittyKeep, quiet } from "../src/kittykeep.ts"

const enc = new TextEncoder()
const dec = new TextDecoder()
const apc = (body: string) => enc.encode(`\x1b_G${body}\x1b\\`)

test("a placeholder picture's chunks are kept whole, made quiet", () => {
  const keep = new KittyKeep()
  const reader = keep.reader("t1")
  // As Claude Code sends one, split across reads at awkward places.
  const stream = enc.encode(
    "text\x1b[1m" +
      "\x1b_Ga=T,U=1,q=2,f=100,i=42,c=30,r=9,m=1;AAAA\x1b\\" +
      "\x1b_Gm=1,q=2;BBBB\x1b\\" +
      "\x1b_Gm=0;CCCC\x1b\\" +
      "\u{10EEEE}̅̅ more",
  )
  for (let i = 0; i < stream.length; i += 7) reader.feed(stream.subarray(i, i + 7))
  const kept = dec.decode(keep.replay("t1"))
  expect(kept).toBe(
    "\x1b_Ga=T,U=1,f=100,i=42,c=30,r=9,m=1,q=2;AAAA\x1b\\" +
      "\x1b_Gm=1,q=2;BBBB\x1b\\" +
      "\x1b_Gm=0,q=2;CCCC\x1b\\",
  )
  expect(keep.replay("t2")).toBeUndefined()
})

test("direct placements, queries and unfinished transmissions are not kept", () => {
  const keep = new KittyKeep()
  const reader = keep.reader("t1")
  reader.feed(apc("a=T,f=100,i=1;AAAA"))
  reader.feed(apc("a=q,i=31,s=1,v=1,a=q,t=d,f=24;AAAA"))
  reader.feed(apc("a=T,U=1,f=100,i=2,m=1;AAAA"))
  expect(keep.replay("t1")).toBeUndefined()
})

test("a deleted picture is forgotten, and a new one replaces the old", () => {
  const keep = new KittyKeep()
  const reader = keep.reader("t1")
  reader.feed(apc("a=T,U=1,f=100,i=5;AAAA"))
  reader.feed(apc("a=T,U=1,f=100,i=6;BBBB"))
  reader.feed(apc("a=T,U=1,f=100,i=5;CCCC"))
  expect(dec.decode(keep.replay("t1"))).toBe(
    "\x1b_Ga=T,U=1,f=100,i=6,q=2;BBBB\x1b\\\x1b_Ga=T,U=1,f=100,i=5,q=2;CCCC\x1b\\",
  )
  reader.feed(apc("a=d,d=I,i=6,q=2"))
  expect(dec.decode(keep.replay("t1"))).toBe("\x1b_Ga=T,U=1,f=100,i=5,q=2;CCCC\x1b\\")
  reader.feed(apc("a=d,d=A"))
  expect(keep.replay("t1")).toBeUndefined()
  expect(keep.size).toBe(0)
})

test("two viewers of one terminal never mix their chunks", () => {
  const keep = new KittyKeep()
  const a = keep.reader("t1")
  const b = keep.reader("t1")
  for (const part of [apc("a=T,U=1,f=100,i=9,m=1;AAAA"), apc("m=1;BBBB"), apc("m=0;CCCC")]) {
    a.feed(part)
    b.feed(part)
  }
  expect(dec.decode(keep.replay("t1"))).toBe(
    "\x1b_Ga=T,U=1,f=100,i=9,m=1,q=2;AAAA\x1b\\\x1b_Gm=1,q=2;BBBB\x1b\\\x1b_Gm=0,q=2;CCCC\x1b\\",
  )
})

test("quiet replaces any q", () => {
  expect(quiet("a=T,q=0,i=1")).toBe("a=T,i=1,q=2")
  expect(quiet("m=0")).toBe("m=0,q=2")
})
