import { expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  inPlaceOfFormer,
  keepFormerInstall,
  presentSetting,
  setFormerAside,
} from "./former-name.ts"

test("the former install's rows are kept, a sealed one's seal and body as they were", () => {
  const dir = mkdtempSync(join(tmpdir(), "former-"))
  const rows = join(dir, ".alchemy/state/LassoNext/prod")
  mkdirSync(rows, { recursive: true })
  const seal = "alchemy:sealed:1:passphrase:abc\n"
  const row = (id: string) =>
    JSON.stringify({ logicalId: id, removalPolicy: "destroy", props: { a: 1 } })
  writeFileSync(join(rows, "Mod.json"), row("Mod"))
  writeFileSync(join(rows, "Env.json"), seal + row("Env"))
  writeFileSync(join(rows, "Database.json"), row("Database"))
  keepFormerInstall(dir, "prod")
  keepFormerInstall(dir, "prod")
  const read = (id: string) => readFileSync(join(rows, `${id}.json`), "utf8")
  expect(JSON.parse(read("Mod")).removalPolicy).toBe("retain")
  expect(read("Env").startsWith(seal)).toBe(true)
  expect(JSON.parse(read("Env").slice(seal.length))).toEqual({
    logicalId: "Env",
    removalPolicy: "retain",
    props: { a: 1 },
  })
  expect(read("Database")).toBe(row("Database"))
})

test("deploy settings from before are read under their present names", () => {
  expect(presentSetting("LASSO_ENV_LASSO_PORT", "8390")).toEqual(["THRONE_ENV_THRONE_PORT", "8390"])
  expect(presentSetting("LASSO_ENV_KEYS", "LASSO_PORT SECRETS")).toEqual([
    "THRONE_ENV_KEYS",
    "THRONE_PORT SECRETS",
  ])
  expect(presentSetting("LASSO_DB_NAME", "lasso-db")).toEqual(["THRONE_DB_NAME", "lasso-db"])
  expect(presentSetting("CLOUDFLARE_ZONE_ID", "z")).toEqual(["CLOUDFLARE_ZONE_ID", "z"])
})

test("a checkout from before asks the former binary its version and hears throne's", async () => {
  const home = mkdtempSync(join(tmpdir(), "former-home-"))
  const was = join(home, ".local/share/lasso")
  mkdirSync(was, { recursive: true })
  writeFileSync(join(was, "lasso"), "old")
  const script = setFormerAside(home, "/opt/throne")
  for (let i = 0; i < 2; i++) expect(Bun.spawnSync(["sh", "-c", script]).exitCode).toBe(0)
  expect(readlinkSync(join(was, "lasso"))).toBe("/opt/throne")
  expect(readFileSync(join(was, "lasso.before-throne"), "utf8")).toBe("old")
  // Nothing to set aside on a machine that never had it.
  const fresh = mkdtempSync(join(tmpdir(), "fresh-"))
  expect(Bun.spawnSync(["sh", "-c", setFormerAside(fresh, "/opt/throne")]).exitCode).toBe(0)
  expect(existsSync(join(fresh, ".local"))).toBe(false)
})

test("a unit stops the one it replaces before it starts, and turns it off", () => {
  const unit = inPlaceOfFormer(
    "throne-tap",
    "[Unit]\nDescription=x\n[Service]\nExecStart=y\n",
    "/h",
    "/t",
  )
  expect(unit).toContain(
    "[Unit]\nConflicts=lasso-tap.service\nAfter=lasso-tap.service\nDescription=x\n",
  )
  expect(unit).toMatch(/ExecStartPre=-\+.*systemctl disable lasso-tap\.service.*\nExecStart=y\n$/)
  // Only the server sets the former binary aside.
  expect(unit).not.toContain("before-throne")
})
