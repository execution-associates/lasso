---
name: wrap
description: 'Wrap up a finished feature in a lasso checkout: take the wrap lock, merge main into the branch, bump the version, review the diff with fresh context, verify, merge to main, tag, wait for the GitHub Release, deploy it on this host, publish the mod, then close this agent. Use when the user says "wrap", "/wrap", "wrap it up", "ship it", or asks to land or release a finished lasso feature from inside a lasso agent.'
---

# wrap: land a finished feature, release it, deploy it, close out

Run this from inside a lasso agent whose checkout's branch holds a finished feature. `$ARGUMENTS` may name the bump (`major`, `minor`, `patch`; default `patch`).

**Merging into main publishes it.** A `post-commit`/`post-merge` hook on the host may push `main` to origin the moment it moves. Everything is therefore verified on the feature branch with main already merged into it, where a break costs nothing.

An explicit request to wrap authorizes the full release of this feature, including merge, push, tag, deploy, mod publication and closing this agent. Do not ask for confirmation again. Ask only when a decision only the user can make blocks safe completion, such as a conflict where either resolution would discard someone’s work.

## 0. Preconditions and the lock

1. `feature=$(git branch --show-current)`. Stop if it is `main` or empty.
2. Commit only changes that belong to the feature. Leave unrelated work intact and out of the release.
3. `MAIN=$(git worktree list --porcelain | awk '/^worktree /{w=$2} /^branch refs\/heads\/main$/{print w}')`. Stop if it is empty.
4. One wrap at a time. The lock is a directory every checkout sees:

   ```bash
   LOCK="$(git rev-parse --git-common-dir)/lasso-wrap.lock"
   mkdir "$LOCK" 2>/dev/null && printf 'terminal=%s\nbranch=%s\nstarted=%s\n' "$HC_TERMINAL_ID" "$feature" "$(date +%s)" >"$LOCK/owner" || cat "$LOCK/owner"
   ```

   If another agent holds it: message it (`ListAgents`, `SendMessage`), wait for the directory to go away in a background `until [ ! -d "$LOCK" ]; do sleep 20; done`, then retry. Remove a lock only when its holder's terminal no longer exists (`list_agents`). Release it at the end, or as soon as you stop before step 4.

## 1. Merge main in and bump

```bash
git fetch origin
git merge origin/main
```

Resolve conflicts here. Read `.claude/skills/wrap/SKILL.md` again now that main is merged in, and follow that copy from here: main's wrap steps may have changed since this checkout began. Compute the next version from `package.json` and `$ARGUMENTS`. Write it into `package.json`, and add `docs/releases/v<version>.md` when the release needs notes of its own (a major always does). Commit `chore: release v<version>` on the feature branch.

## 2. Review with fresh eyes

The session that wrote the change is the worst one to judge it, so a reviewer that never saw the work reads `git diff origin/main...HEAD`. How much review depends on what the diff touches:

- **Docs, copy, release notes, comments only:** no review; go on to verify.
- **Ordinary changes:** one fresh-context review. Run the `code-review` skill at `medium` on the branch, or start a subagent that gets only the diff and this repo's CLAUDE.md, never this conversation's reasoning. Fix what it confirms, commit, and note what you dismissed and why.
- **Risky changes:** auth, the Access or bots listeners, secrets, the file or terminal routes, database migrations (`schema.ts`, chat's `db.ts`), `deploy.sh` or `install.sh`. Review at `high`, fix confirmed issues and proceed to verification. Once verification passes and blockers are resolved, merge without another approval. Report material findings and any remaining caveats in the release summary.

## 3. Verify

```bash
mise run verify
```

It runs every check and test at once and prints the output of the ones that fail. If one fails, fix it here, commit, and run it again. Never on main. It ends with `verified: tree <hash>` when it passed with nothing uncommitted: that is what lets step 6 build without running them a second time, so the bump is committed before this step and nothing is committed after it.

## 4. Merge to main and tag

```bash
cd "$MAIN"
git merge --no-ff "$feature" -m "Merge $feature: <one line>"   # the hook pushes main
git push origin main                                            # a no-op where the hook already pushed
git tag "v<version>" && git push origin "v<version>"
```

## 5. Wait for the release

```bash
gh run list --repo execution-associates/lasso --workflow release.yml -L 1
gh run watch <id> --repo execution-associates/lasso --exit-status
gh release view "v<version>" --repo execution-associates/lasso --json assets -q '.assets[].name'
```

A failed run means fixing forward: a fix on main, a new patch version and tag. Never move a published tag.

## 6. Deploy

From this checkout, now equal to main: `scripts/deploy.sh`. It says `this tree is verified` and builds in this checkout's own sandbox without running step 3's checks again (it runs them itself when the tree is not the one step 3 passed), and waits its turn when another deploy is installing. Confirm `systemctl show lasso -p ActiveEnterTimestamp` moved and `curl -s http://127.0.0.1:$LASSO_PORT/healthz` (`LASSO_PORT` from `/etc/lasso.env`) answers `ok`.

**On omp**, the script installs everything and then fails at its `sudo systemctl restart lasso` with `The "no new privileges" flag is set`. omp's bash tool puts a seccomp filter (which sets no-new-privileges) on the commands it starts, and the script's `sudo` inherits it. omp leaves the filter off a setuid program it starts itself, so run the restart as its own command, `sudo` first:

```bash
sudo -n systemctl restart lasso
```

Then confirm as above.

## 6b. Publish the mod

Sessions run the mod Claude Code syncs from the plugin marketplace, never `mod/` in this repo, so a change to `mod/` reaches no session until it is published. After the deploy (a new mod may call routes only the new server has), from this checkout:

```bash
scripts/publish-mod.sh            # --minor when this release is minor or major
```

It runs the mod's tests, says `nothing changed` and publishes nothing when `mod/` matches the published copy, and otherwise pushes the next mod version to the marketplace. Report the mod version it printed with the release.

## 6c. Publish the Mac app

Required: a release without its Mac app breaks the README's download link (`releases/latest/download/Lasso.dmg`) and stops every Mac copy from updating. The release workflow attaches the desktop app for Windows and Linux; the Mac build is signed and notarized on minime. From this checkout, once the release exists:

```bash
desktop/scripts/publish-mac.sh <version>
```

It takes about ten minutes (two notarizations), waits for the workflow's `updater-json` job to write `latest.json` for Windows and Linux before adding the Mac to it, and waits its turn when another Mac build is running. It ends with `desktop/scripts/check-mac.sh <version>`, which fails unless the release carries the DMG, the update archive and the Mac in `latest.json`.

If it fails, fix the cause and run it again. When minime is unreachable, retry every few minutes for up to half an hour. If it is still down, release the wrap lock (step 7) so other wraps can go on, keep this agent open, file an ask (`ask_user`) saying the release lacks its Mac app, and run 6c once minime is back. The wrap is not finished until `desktop/scripts/check-mac.sh <version>` passes.

## 7. Release the lock and close

Run `desktop/scripts/check-mac.sh <version>` once more; if it fails, go back to 6c (or, with minime down past half an hour, release the lock as 6c says and stay open until it passes). Then release the lock and tell anyone queued on it. Report the version, the release URL and the deploy time. Then delete yourself (`delete_self`), always: a wrap ends the agent. Stay open only when the person said to, in this conversation or a standing instruction.
