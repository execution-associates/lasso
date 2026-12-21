---
name: wrap
description: 'Ship a Lasso feature or apply a priority production hotfix. Use for "wrap", "/wrap", "wrap it up", "ship it", "/wrap hotfix", or an explicit request for an emergency deploy without the full release.'
---

# wrap: land a finished feature, release it, deploy it, close out

Run this from inside a lasso agent whose checkout's branch holds a finished feature. `$ARGUMENTS` may name the bump (`major`, `minor`, `patch`; default `patch`).

**Merging into main publishes it.** A `post-commit`/`post-merge` hook on the host may push `main` to origin the moment it moves. Everything is therefore verified on the feature branch with main already merged into it, where a break costs nothing.

## Priority hotfix

Only on `/wrap hotfix` or explicit authorization to skip the full release during an incident, use this section **instead of** the normal release below.

1. Identify the failing operation, affected records and last good state. Tell competing deployers to yield. Restore service first. If the fault is live configuration or job code, repair it through the supported API, not a binary deployment. Preserve unrelated fields, check each new revision and verify real runs. A job retry reuses the broken revision: replay missed events with their original input on the fixed revision only when safe. Do not replay a backlog of periodic side effects.
2. For repository changes, use step 0 and merge current `origin/main` into the branch. Keep the diff incident-only, run targeted checks in the sandbox and commit. For a binary change bump the patch above main and the installed version; for instructions or deploy tooling alone skip the bump and deploy. Land under step 4's wrap lock, rechecking main and repeating affected checks if it moved. Push main, **do not tag**, and release the wrap lock immediately after the push.
3. If the host needs new binaries, run `scripts/deploy.sh --hotfix` from that clean checkout. This skips the full suite without creating a verification stamp. It takes priority over queued normal installs. An active Alchemy install must finish its writes first. Never unlink a live flock, kill an installer mid-write, bypass the lock or force a downgrade. If superseded, verify the installed release contains the fix.
4. Check service health as in step 5 and the affected production operation, not just the build. Report what changed, recovery evidence, any missed work, and which gates were skipped. No release workflow, Mac publish, Latest change or self-deletion. The next normal wrap includes the fix and runs all gates.

## Normal release

An explicit request to wrap authorizes the full release of this feature, including merge, push, tag, deploy and closing this agent. Do not ask for confirmation again. Ask only when a decision only the user can make blocks safe completion, such as a conflict where either resolution would discard someone’s work.

## 0. Preconditions

1. `feature=$(git branch --show-current)`. Stop if it is `main` or empty.
2. Commit only changes that belong to the feature. Leave unrelated work intact and out of the release.
3. `MAIN=$(git worktree list --porcelain | awk '/^worktree /{w=$2} /^branch refs\/heads\/main$/{print w}')`. Stop if it is empty.

Steps 1 to 3 run without the wrap lock, so other wraps land while this one is reviewed and verified. The lock covers only step 4, landing on main, which takes seconds when main has not moved since step 1.

## 1. Merge main in and bump

```bash
git fetch origin
git merge origin/main
```

Resolve conflicts here. Read `.claude/skills/wrap/SKILL.md` again now that main is merged in, and follow that copy from here: main's wrap steps may have changed since this checkout began. The version is the bump `$ARGUMENTS` names applied to `origin/main`'s `package.json` version. Write it into `package.json`, and add `docs/releases/v<version>.md` when the release needs notes of its own (a major always does). Commit `chore: release v<version>` on the feature branch.

## 2. Review with fresh eyes

Have a fresh subagent that did not work on the change review `git diff origin/main...HEAD`. Any available model is fine, including the one that wrote the change.

The reviewer gets only the diff, this repo's CLAUDE.md and what the change is for, never this conversation's reasoning. Tell it not to edit, build or commit. How much review depends on what the diff touches:

- **Docs, copy, release notes, comments only:** no review; go on to verify.
- **Ordinary changes:** one review, asked for concrete bugs with a failure scenario each. Fix what it confirms, commit, and note what you dismissed and why.
- **Risky changes:** auth, the Access or bots listeners, secrets, the file or terminal routes, database migrations (`schema.ts`, chat's `db.ts`), `deploy.sh`, `alchemy.sh`, `infra/` or `install.sh`. Ask for a thorough review of races, failure paths and security, fix confirmed issues and proceed to verification. Once verification passes and blockers are resolved, merge without another approval. Report material findings and any remaining caveats in the release summary.

For behavior changes, include in the review whether the changed workflow is covered through the real application. A simulated command result alone is not end-to-end evidence. Retain focused coverage for edge cases, not a duplicate happy path.

## 3. Verify

```bash
mise run verify
```

This is the single release gate. It includes the browser journeys in the server tests and prints the output of failed jobs. Do not run a separate end-to-end suite or substitute a subset. If anything fails, fix it here, commit, and run verification again. Never on main. It ends with `verified: tree <hash>` when it passed with nothing uncommitted: that is what lets step 5 build without running them a second time, so nothing is committed after it.

## 4. Land, under the lock

One landing at a time. The lock is a directory every checkout sees:

```bash
LOCK="$(git rev-parse --git-common-dir)/lasso-wrap.lock"
mkdir "$LOCK" 2>/dev/null && printf 'terminal=%s\nbranch=%s\nstarted=%s\n' "$HC_TERMINAL_ID" "$feature" "$(date +%s)" >"$LOCK/owner" || cat "$LOCK/owner"
```

If another agent holds it, wait for the directory to go away in a background `until [ ! -d "$LOCK" ]; do sleep 10; done`, then retry. A holder keeps it for seconds to a few minutes; one that has held it past 20 minutes (`started`) is stuck: message it (`ListAgents`, `SendMessage`). Remove a lock only when its holder's terminal no longer exists (`list_agents`).

With the lock:

```bash
git fetch origin
git merge-base --is-ancestor origin/main HEAD && echo current
```

When it prints `current`, main has not moved since step 1 and the verified tree is final: merge it. Otherwise main moved, and the tree must be merged and verified again. Release the lock first (`rm -rf "$LOCK"`), so the wraps behind this one land while it verifies. Then `git merge origin/main`, make the version the bump of `origin/main`'s version again, as step 1 says, whether or not `package.json` conflicted (another wrap may have landed the very version this one picked, and then the merge is clean but the tag already exists), commit, `mise run verify`, and take the lock again from the top of this step. Review again only when resolving a conflict changed code. After two such misses, the third pass keeps the lock while it merges and verifies, so a busy main cannot starve this wrap. Then:

```bash
git -C "$MAIN" merge --no-ff "$feature" -m "Merge $feature: <one line>"   # the hook pushes main
git -C "$MAIN" push origin main                                            # a no-op where the hook already pushed
git -C "$MAIN" tag "v<version>"
git -C "$MAIN" push origin "v<version>"
```

Stay in this checkout: `$MAIN` moves with the next wrap, and steps 5 and 6 build this checkout's verified tree. Once `git ls-remote --tags origin "v<version>"` shows the tag, release the lock (`rm -rf "$LOCK"`) at once. Release it too whenever you stop before that, after saying what state main and the tag are in. Everything after this runs without it: the deploy and the Mac build each have a lock of their own, and a deploy never installs over a newer release.

## 5. Deploy, publish the Mac app, and check the release

None of this holds the wrap lock. Start the Mac build in the background first, from this checkout, so its notarizations overlap the release workflow:

```bash
desktop/scripts/publish-mac.sh <version>   # run_in_background
```

It builds, signs and notarizes on minime (about ten minutes), waits for the release to exist and for the workflow's `updater-json` job to write `latest.json` for Windows and Linux, then adds the Mac. It waits its turn when another Mac build is running. It ends with `desktop/scripts/check-mac.sh <version>`, which fails unless the release carries the DMG, the update archive and the Mac in `latest.json`. The Mac app is required: without it the README's download link (`releases/latest/download/Lasso.dmg`) breaks and no Mac copy updates.

Meanwhile deploy, from this checkout, now equal to main: `scripts/deploy.sh`. It says `this tree is verified` and builds without running step 3's checks again, and waits its turn when another deploy is installing. When a newer release is already installed it prints `NOT INSTALLED` and installs nothing: that release already holds this one, so report it as such, not as a deploy. Otherwise confirm `systemctl show lasso -p ActiveEnterTimestamp` moved and `curl -s http://127.0.0.1:$LASSO_PORT/healthz` (`LASSO_PORT` from `/etc/lasso.env`) answers `ok`.

Then check the release workflow:

```bash
gh run list --repo execution-associates/lasso --workflow release.yml -L 5
gh run watch <id of this tag's run> --repo execution-associates/lasso --exit-status
```

A failed run means fixing forward: a fix on main, a new patch version and tag. Never move a published tag.

If the Mac build fails, fix the cause and run it again. When minime is unreachable, retry every few minutes for up to half an hour. If it is still down, keep this agent open, file an ask (`ask_user`) saying the release lacks its Mac app, and run it again once minime is back.

## 6. Close

Once the release run has succeeded and the Mac build has finished, run `desktop/scripts/check-mac.sh <version>` again: the workflow's `updater-json` job can write `latest.json` after the Mac build gave up waiting for it, and that drops the Mac. If it fails, run `desktop/scripts/publish-mac.sh <version>` again. Then run `desktop/scripts/mark-latest.sh <version>`: the release workflow creates the release without marking it Latest, so the README's `releases/latest/download/` links keep serving the previous release until every download is attached, and this marks it once they are (publish-mac.sh already tried; it leaves a newer Latest alone). The wrap is finished when both pass, the release run succeeded and the deploy is done. Report the version, the release URL and the deploy time. Then delete yourself (`delete_self`), always: a wrap ends the agent. Stay open only when the person said to, in this conversation or a standing instruction, or while the Mac app is missing as step 5 says.
