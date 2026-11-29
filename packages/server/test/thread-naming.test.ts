import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { migrate, Store } from "@lasso/chat-server"
import { ThreadNamer, threadInstruction } from "../src/thread-naming.ts"

const setup = (on = true) => {
  const db = new Database(":memory:", { strict: true })
  db.exec("PRAGMA foreign_keys = ON")
  migrate(db)
  const store = new Store(db, { dataDir: mkdtempSync(join(tmpdir(), "thread-naming-")) })
  store.addBot("eba")
  const ann = store.addPerson("Ann")
  store.grant(ann.id, "eba", true)
  const device = store.addDevice(ann.id, "ann-phone")
  const auth = { personId: ann.id, deviceId: device.id }
  const asked: Array<string> = []
  const namer = {
    settings: () => ({ llm: null, fallback: "claude" as const, agents: on, terminals: on }),
    name: async (instruction: string) => {
      asked.push(instruction)
      return { title: '"Staging redeploy plan."', source: "model" as const, ms: 3 }
    },
  }
  const names = new ThreadNamer({ namer, threads: store })
  return { store, ann, auth, asked, names }
}

const titleOf = (store: Store, person: string, id: string) =>
  (store.getThread(person, id) as { title: string }).title

test("a new thread is named from its first message, once, by the naming model", async () => {
  const { store, ann, auth, asked, names } = setup()
  const thread = store.createThread(ann.id, "eba")
  store.sendMessage(auth, thread.id, "Can you redeploy staging with Postgres 17?")
  await names.afterMessage(thread.id)
  expect(titleOf(store, ann.id, thread.id)).toBe("Staging redeploy plan")
  expect(asked).toHaveLength(1)
  expect(asked[0]).toContain("Person: Can you redeploy staging with Postgres 17?")
  // Named already: a later message names it no more.
  store.sendMessage(auth, thread.id, "And the api too")
  await names.afterMessage(thread.id)
  expect(asked).toHaveLength(1)
})

test("with Auto-title off nothing is asked", async () => {
  const { store, ann, auth, asked, names } = setup(false)
  const thread = store.createThread(ann.id, "eba")
  store.sendMessage(auth, thread.id, "hello")
  await names.afterMessage(thread.id)
  expect(asked).toHaveLength(0)
  expect(titleOf(store, ann.id, thread.id)).toBe("")
})

test("a person's rename is never named over, and a title given at the start stands", async () => {
  const { store, ann, auth, asked, names } = setup()
  const renamed = store.createThread(ann.id, "eba")
  store.updateThread(ann.id, renamed.id, { title: "Mine" })
  store.sendMessage(auth, renamed.id, "hello")
  await names.afterMessage(renamed.id)
  expect(titleOf(store, ann.id, renamed.id)).toBe("Mine")
  const given = store.createThread(ann.id, "eba", "Given")
  store.sendMessage(auth, given.id, "hello")
  await names.afterMessage(given.id)
  expect(titleOf(store, ann.id, given.id)).toBe("Given")
  expect(asked).toHaveLength(0)
  // A rename that lands while the model is thinking also stands.
  const racing = store.createThread(ann.id, "eba")
  store.sendMessage(auth, racing.id, "hello")
  const naming = names.afterMessage(racing.id)
  store.updateThread(ann.id, racing.id, { title: "Raced" })
  await naming
  expect(titleOf(store, ann.id, racing.id)).toBe("Raced")
})

test("Name with AI renames whatever the title, for the thread's own person only", async () => {
  const { store, ann, auth, names } = setup()
  const thread = store.createThread(ann.id, "eba", "Mine")
  store.sendMessage(auth, thread.id, "Can you redeploy staging?")
  const named = (await names.nameNow(ann.id, thread.id)) as { title: string }
  expect(named.title).toBe("Staging redeploy plan")
  const bob = store.addPerson("Bob")
  await expect(names.nameNow(bob.id, thread.id)).rejects.toMatchObject({ status: 404 })
  const empty = store.createThread(ann.id, "eba")
  await expect(names.nameNow(ann.id, empty.id)).rejects.toThrow("nothing has been said")
})

test("the store tells lasso of a person's message, never of a replay", () => {
  const { store, ann, auth } = setup()
  const told: Array<string> = []
  store.onPersonMessage = (_person, thread) => told.push(thread)
  const thread = store.createThread(ann.id, "eba")
  store.sendMessage(auth, thread.id, "one", "c1")
  store.sendMessage(auth, thread.id, "one", "c1")
  expect(told).toEqual([thread.id])
})

test("the instruction asks for a short name and nothing else", () => {
  const text = threadInstruction("Person: hi")
  expect(text).toContain("at most 50 characters")
  expect(text).toContain("Person: hi")
})
