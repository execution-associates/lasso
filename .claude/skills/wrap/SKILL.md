---
name: wrap
description: 'Wrap up a finished feature in a lasso checkout: merge main into the branch, bump the version, review the diff with a model of the other family, verify, then take the wrap lock only to merge to main and tag; deploy it on this host, publish the Mac app, wait for the GitHub Release, then close this agent. Use when the user says "wrap", "/wrap", "wrap it up", "ship it", or asks to land or release a finished lasso feature from inside a lasso agent.'
---

# wrap: land a finished feature, release it, deploy it, close out

Run this from inside a lasso agent whose checkout's branch holds a finished feature. `$ARGUMENTS` may name the bump (`major`, `minor`, `patch`; default `patch`).

**Merging into main publishes it.** A `post-commit`/`post-merge` hook on the host may push `main` to origin the moment it moves. Everything is therefore verified on the feature branch with main already merged into it, where a break costs nothing.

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

The session that wrote the change is the worst one to judge it, and so is another model of the same family, so a reviewer from the other family that never saw the work reads `git diff origin/main...HEAD`:

- **Work done mostly by Anthropic models** (Claude Code, Claude in omp): review with the Astra subagent (`lasso:astra` in Claude Code).
- **Work done mostly by other models** (Astra, GPT, Gemini): review with an Opus subagent (`model: opus` in Claude Code, an Opus model in omp's task tool).

The reviewer gets only the diff, this repo's CLAUDE.md and what the change is for, never this conversation's reasoning. Tell it not to edit, build or commit. How much review depends on what the diff touches:

- **Docs, copy, release notes, comments only:** no review; go on to verify.
- **Ordinary changes:** one review, asked for concrete bugs with a failure scenario each. Fix what it confirms, commit, and note what you dismissed and why.
- **Risky changes:** auth, the Access or bots listeners, secrets, the file or terminal routes, database migrations (`schema.ts`, chat's `db.ts`), `deploy.sh` or `install.sh`. Ask for a thorough review of races, failure paths and security, fix confirmed issues and proceed to verification. Once verification passes and blockers are resolved, merge without another approval. Report material findings and any remaining caveats in the release summary.

## 3. Verify

```bash
mise run verify
```

It runs every check and test at once and prints the output of the ones that fail. If one fails, fix it here, commit, and run it again. Never on main. It ends with `verified: tree <hash>` when it passed with nothing uncommitted: that is what lets step 5 build without running them a second time, so nothing is committed after it.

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

**On omp**, the script installs everything and then fails at its `sudo systemctl restart lasso` with `The "no new privileges" flag is set`. omp's bash tool puts a seccomp filter (which sets no-new-privileges) on the commands it starts, and the script's `sudo` inherits it. omp leaves the filter off a setuid program it starts itself, so run the restart as its own command, `sudo` first, then confirm as above:

```bash
sudo -n systemctl restart lasso
```

Then check the release workflow:

```bash
gh run list --repo execution-associates/lasso --workflow release.yml -L 5
gh run watch <id of this tag's run> --repo execution-associates/lasso --exit-status
```

A failed run means fixing forward: a fix on main, a new patch version and tag. Never move a published tag.

If the Mac build fails, fix the cause and run it again. When minime is unreachable, retry every few minutes for up to half an hour. If it is still down, keep this agent open, file an ask (`ask_user`) saying the release lacks its Mac app, and run it again once minime is back.

## 6. Close

Once the release run has succeeded and the Mac build has finished, run `desktop/scripts/check-mac.sh <version>` again: the workflow's `updater-json` job can write `latest.json` after the Mac build gave up waiting for it, and that drops the Mac. If it fails, run `desktop/scripts/publish-mac.sh <version>` again. Then run `desktop/scripts/mark-latest.sh <version>`: the release workflow creates the release without marking it Latest, so the README's `releases/latest/download/` links keep serving the previous release until every download is attached, and this marks it once they are (publish-mac.sh already tried; it leaves a newer Latest alone). The wrap is finished when both pass, the release run succeeded and the deploy is done. Report the version, the release URL and the deploy time. Then delete yourself (`delete_self`), always: a wrap ends the agent. Stay open only when the person said to, in this conversation or a standing instruction, or while the Mac app is missing as step 5 says.
