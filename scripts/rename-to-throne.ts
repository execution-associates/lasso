#!/usr/bin/env bun
// Renames lasso to throne in this checkout's tracked files, and moves the
// files named for it. A branch from before the rename runs this on itself,
// commits, and then merges main, so the two sides differ only where the branch
// changed something.
//
//   bun scripts/rename-to-throne.ts            rewrite the checkout
//   bun scripts/rename-to-throne.ts --check    list what is still named lasso
//
// KEEP is what stays: names kept in databases, hashed or signed, registered
// with Apple or Cloudflare, or shared with an older install. FALLBACK files
// hold both names on purpose and are left as they are written.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const root = join(import.meta.dir, "..")
const check = process.argv.includes("--check")

/** Left whole: history, and the files whose subject is the old name. */
const SKIP = [
  /^docs\/(releases|spikes)\//,
  /^scripts\/rename-to-throne\.ts$/,
  /(^|\/)former-name(\.test)?\.(ts|js)$/,
  /^packages\/server\/e2e\/former-name\.ts$/,
  /(^|\/)(bun\.lock|Cargo\.lock)$/,
  /\.(png|ico|icns|jpe?g|webp|gif|woff2?|ttf|otf|wasm|mp3|wav|mp4|pdf|gz)$/,
]

const KEEP: ReadonlyArray<RegExp> = [
  // Kept in databases.
  /\blasso_(?:job|synced|fired|admin_person|admin_device|push_kinds|share_)\b/,
  /\bpush_via_lasso\b/,
  /\blasso\.ask_by\b/,
  /\blasso\.(?:job\.run_status|agent\.status)\b/,
  /\blasso:absent\b/,
  /\blasso\.db\b/,
  /source='lasso'|DEFAULT 'lasso'|,'lasso',/,
  // Hashed, signed or sealed: another spelling is another value.
  /\blasso-share-v1\b/,
  /\blasso:bot-generation:/,
  /\blasso-llm:(?! )/,
  // The sharing worker's name, bucket, routes, cookies and signed headers.
  /\blasso-share\b/,
  /\/_lasso\b/,
  /__(?:Host|Secure)-lasso\b/,
  /\b[Xx]-[Ll]asso-(?:[Ss]ignature|[Tt]ime|SHA256|sha256)\b/,
  // An alert webhook's headers, which its receiver checks.
  /\b[Xx]-[Ll]asso-(?:[Ee]vent|[Dd]elivery|[Tt]imestamp)\b/,
  // Apple, and what is signed with it.
  /com\.orangecountyai\.Lasso(?:\.ios|\.uitests)?/,
  /Lasso iOS App Store/,
  // What an installed app kept, and the links it opens.
  /"lasso\.(?:current|recent)"/,
  /<string>lasso<\/string>|\["throne", "lasso"\]|"throne" \| "lasso"/,
  // Claude Code wants a variable's name written out where a mod reads it.
  /\$\.env\.get\("LASSO_\w+"\)/,
  /LASSO_IOS_SIGNING_KEYCHAIN|lasso-ios-signing/,
  // Secrets by the names they are stored under.
  /LASSO_DESKTOP_UPDATER_(?:KEY|PASSWORD)|\blasso-verify-token\b/,
  // Alchemy's state: the stack, its resource types and ids, its folder.
  /\bLassoNext\b/,
  /\bLasso(?:Hostname|Admin|RuntimeToken)\b/,
  /\bLasso\.(?:MacApp|Release|GitHubRelease|IosBuild|IsbSandbox|IsbDatabase)\b/,
  /\blasso-infra\b/,
  // titan's database, and locks checkouts from before the rename also take.
  /\blasso-db\b/,
  /\blasso-sccache\b/,
  /\blasso-(?:deploy|wrap|mark-latest)\.lock\b/,
]

const kept = new RegExp(KEEP.map((one) => `(?:${one.source})`).join("|"), "g")
const rename = (text: string) =>
  text.replaceAll("lasso", "throne").replaceAll("Lasso", "Throne").replaceAll("LASSO", "THRONE")

/** `text` renamed everywhere but in what is kept. */
export const renamed = (text: string): string => {
  let out = ""
  let at = 0
  for (const match of text.matchAll(kept)) {
    out += rename(text.slice(at, match.index)) + match[0]
    at = match.index + match[0].length
  }
  return out + rename(text.slice(at))
}

if (import.meta.main) {
  let listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root })
  // A sandbox has a worktree's files and not its repository: what .gitignore lets through.
  if (check && listed.exitCode !== 0) {
    const git = mkdtempSync(join(tmpdir(), "names-"))
    try {
      Bun.spawnSync(["git", "init", "-q", "--bare", git])
      listed = Bun.spawnSync(
        [
          "git",
          `--git-dir=${git}`,
          `--work-tree=${root}`,
          "ls-files",
          "-z",
          "-o",
          "--exclude-standard",
        ],
        { cwd: root },
      )
    } finally {
      rmSync(git, { recursive: true, force: true })
    }
  }
  if (listed.exitCode !== 0) throw new Error("git ls-files failed")
  const files = listed.stdout.toString().split("\0").filter(Boolean)
  let changed = 0
  const left: Array<string> = []
  for (const file of files) {
    const path = join(root, file)
    const skip = SKIP.some((one) => one.test(file))
    if (!skip) {
      let text: string
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path))
      } catch {
        continue
      }
      // A line about the former name says so, and keeps it.
      const next = text
        .split("\n")
        .map((line, i) => {
          if (/former-name/.test(line)) return line
          const to = renamed(line)
          if (to !== line && check) left.push(`${file}:${i + 1}: ${line.trim().slice(0, 160)}`)
          return to
        })
        .join("\n")
      if (next !== text && !check) {
        writeFileSync(path, next)
        changed++
      }
    }
    // Files are moved whatever they hold, but for release history.
    const to = /^docs\/(releases|spikes)\//.test(file) ? file : renamed(file)
    if (to !== file) {
      if (check) left.push(`${file}: the file's own name`)
      else {
        mkdirSync(dirname(join(root, to)), { recursive: true })
        renameSync(path, join(root, to))
      }
    }
  }
  if (check) {
    if (left.length > 0) {
      console.error(left.join("\n"))
      console.error(
        `\n${left.length} still named lasso. Rename them, or if one must keep it, put it in a former-name file, mark its line former-name, or add it to KEEP.`,
      )
      process.exit(1)
    }
    console.log("nothing is left named lasso")
  } else console.log(`renamed in ${changed} files`)
}
