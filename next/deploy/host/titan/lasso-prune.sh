#!/usr/bin/env bash
# Remove stale agent worktrees and scratch directories from the root disk, once
# restic provably holds their final state, and the per-worktree dev containers
# that go with them.
#
#   ~/.lasso/worktrees/<repo>/<wt>    unit is the SECOND level
#   ~/.lasso/scratch/<dir>            unit is the first level
#   ~/.herdr/worktrees/<repo>/<wt>    unit is the SECOND level
#   ~/.lasso/checkouts/<project>/<wt> unit is the SECOND level (lasso-next)
#
# ~/scratch is NEVER scanned: it is where durable downloads, archives and big
# files are kept on purpose, not a lasso-managed root.
#
# UNSAVED GIT WORK IS NEVER REMOVED, whatever the age. A unit holding a git
# checkout with uncommitted changes (untracked files included), a commit no
# remote-tracking ref contains (a branch without an upstream counts until its
# commits are on some remote), or -- for a whole repository inside the unit --
# any stash, is kept and logged as "kept, unsaved git work". A worktree's
# stashes live in its main repository, which removing the worktree leaves
# alone; a whole repository's stashes and every local branch go with its
# folder, so every branch is checked there. A checkout git cannot read is kept
# too.
#
# Installed as ~/.local/bin/lasso-prune (install -m 755 from this file) and run daily
# by the user units lasso-prune.{service,timer}.
#
# RESTIC IS THE WAY BACK, AND THE RUN PROVES IT FIRST. A worktree an agent
# walked away from can hold the only copy of uncommitted edits, or commits on a
# branch that never reached a remote. backup-system-to-b2.service snapshots /
# every hour, worktrees and scratch included (node_modules, target, .venv and
# .cache are excluded there, all regenerable), and keeps 24 hourly, 7 daily,
# 4 weekly and 6 monthly snapshots, so a removed tree is recoverable for at
# least 7 days. A unit is only removed when nothing in it is newer than its
# cutoff AND that backup's last run succeeded after the cutoff: that snapshot
# started after the tree's last write, so it holds the tree's final state. If
# the backup cannot be shown to have done that -- failed, still running after
# BACKUP_WAIT_SECS, not run since the cutoff -- nothing is removed and the run
# exits 1. Each removal logs branch, dirty count and unpushed commits, so
# `journalctl --user -u lasso-prune` says which trees are worth restoring:
#   sudo restic ... restore latest --include <path> --target /tmp/restore
# (the repository and its password are root's, in /root/.config/restic).
#
# Stale means BOTH untouched and unoccupied. Mtime alone is not enough: an
# agent can sit idle in a shell for days with the directory as its cwd, and
# pulling a tree out from under a live process is how you get a session that
# fails in a way nobody can reproduce. "Occupied" is any of:
#   - a process of this user whose cwd is inside the unit;
#   - a process of this user holding an open fd inside it (/proc/*/fd), which is
#     cheap -- one find over /proc, a few thousand readlinks -- and catches an
#     editor or a tail -f whose shell has cd'd elsewhere;
#   - a herdr pane whose cwd or foreground cwd is inside it, or a herdr
#     workspace opened on it. A workspace can be open on a worktree with no
#     process sitting in it, and herdr would then show a pane on a vanished tree.
#   - a folder lasso-next names: a terminal herdr-core knows (`hc ls --all`,
#     finished ones included, since they can be resumed), a parked agent
#     (its cwd and lasso.checkout label), or a bot's folder, all read
#     read-only from lasso-next's lasso.db. A lasso-next agent can be working
#     in a ~/.lasso/worktrees tree whose current-lasso record is closed (a
#     resumed agent), and only this keeps the closed-agent gate off it;
#   - the source of a disk device of an incus instance (an isb sandbox or a
#     service bind-mounting the folder), running or stopped: its processes
#     run as shifted uids that /proc readlink cannot see. Instances labelled
#     user.lasso.worktree are the dev containers swept below and do not count.
# Another user's processes (root's) are invisible to /proc readlink here; the
# age gate is what covers them.
#
# LASSO-NEXT UNREADABLE MEANS SLOWER, NEVER FASTER. When lasso-next's lasso.db
# exists but cannot be read, or herdr-core cannot be asked, the closed-agent
# gate is off for every worktree and dev container (everything gets AGE_DAYS)
# and the run exits 1 at the end. When incus cannot be asked, the lasso-next
# root (checkouts) is skipped and the run exits 1.
#
# A FAILURE NEVER ABORTS THE RUN. The 2026-09-21 run died under `set -e` on the
# first root-owned __pycache__ (left by a `sudo uv run`), so every unit after it
# went unpruned and the timer read as one failure a week. Now each unit either
# is removed, or is reported and left, and the run exits 1 at the end
# if any unit failed -- which is what makes it visible in
# `systemctl --user status lasso-prune`.
#
# CLOSED AGENTS AGE FASTER. A lasso worktree whose every agent record in
# lasso.db is closed is past its owner's intent, and 14 days of those is what
# filled the root disk: 2026-09-29, 88 of 99 worktrees (46.7G) had no open
# agent, the prune had freed 133M the day before, and lasso-created agents
# were opening ~20 worktrees a day. Those age out after CLOSED_AGE_DAYS
# instead; the backup gate and the occupancy check apply to them unchanged.
# A worktree with no agent
# record at all (herdr's, a hand-made one) or with any open one keeps the
# full AGE_DAYS; so does every worktree when lasso.db cannot be read.
#
# DEV CONTAINERS GO WITH THEIR WORKTREE. lasso's and ocai-website's dev scripts
# create one Incus container per worktree, labelled user.lasso.worktree, on a
# `dir` pool where each is a full ~1.9-3.4G copy of its base image. Their own
# rule is that a container may be deleted once its worktree is gone, and they
# say this timer applies it; before 2026-09-29 it did not, and 20 of them
# (~50G) outlived their agents. After the worktree scan, every instance whose
# labelled worktree is gone, or whose agents are all closed with nothing
# running inside it, is deleted.
#
# Environment:
#   AGE_DAYS=14        nothing in the unit newer than this many days
#   CLOSED_AGE_DAYS=1  the same gate for a lasso worktree whose agents are all
#                      closed in lasso.db
#   LASSO_DB           default $LASSO_ROOT/lasso.db (current lasso's)
#   LASSO_NEXT_DB      default $LASSO_ROOT/next/lasso.db (lasso-next's)
#   HC_BIN             default ~/.local/bin/hc (herdr-core's CLI); a missing
#                      binary with no lasso-next db means no lasso-next here
#   INCUS_BIN          default incus; empty skips the dev-container sweep
#   BACKUP_UNIT        default backup-system-to-b2.service; empty disables the
#                      backup gate (the tests do that, or pass a stub)
#   BACKUP_WAIT_SECS   default 1200: how long to wait for a running backup
#   SYSTEMCTL_BIN      default systemctl
#   DRY_RUN=1          report what would be removed and deleted, change nothing
#   HERDR_BIN          default ~/.local/bin/herdr; the user manager's PATH
#                      does not include ~/.local/bin
set -uo pipefail

# 14 days for a tree lasso does not know to be finished (herdr's, a hand-made
# one, or one with an open agent): a thread that pauses over a long weekend
# plus a few days of other work is common, and resuming into a vanished tree
# is the expensive failure even when restic has it.
AGE_DAYS="${AGE_DAYS:-14}"
DRY_RUN="${DRY_RUN:-0}"
: "${HOME:?HOME is unset}"
HERDR_BIN="${HERDR_BIN:-$HOME/.local/bin/herdr}"
LASSO_ROOT="${LASSO_ROOT:-$HOME/.lasso}"
HERDR_WT_ROOT="${HERDR_WT_ROOT:-$HOME/.herdr/worktrees}"
HC_BIN="${HC_BIN:-$HOME/.local/bin/hc}"
ME="$(id -un)"
# Canonical, because /proc reports resolved paths and a symlinked root would
# never match one.
LASSO_ROOT="$(realpath -m "$LASSO_ROOT")"
HERDR_WT_ROOT="$(realpath -m "$HERDR_WT_ROOT")"

# GNU find explicitly. A login shell's PATH resolves `find` to bfs here, which
# rejects a relative -newermt ("-14 days") with exit 2 -- the age gate once
# collapsed to "everything is stale" in exactly the shell a human tests from.
# The cutoff is also absolute ISO, which both accept.
FIND=/usr/bin/find
[[ -x "$FIND" ]] || FIND="find"
CUTOFF="$(date -d "-${AGE_DAYS} days" +%Y-%m-%dT%H:%M:%S)"
CLOSED_AGE_DAYS="${CLOSED_AGE_DAYS:-1}"
CLOSED_CUTOFF="$(date -d "-${CLOSED_AGE_DAYS} days" +%Y-%m-%dT%H:%M:%S)"
LASSO_DB="${LASSO_DB:-$LASSO_ROOT/lasso.db}"
LASSO_NEXT_DB="${LASSO_NEXT_DB:-$LASSO_ROOT/next/lasso.db}"
INCUS_BIN="${INCUS_BIN-incus}"
BACKUP_UNIT="${BACKUP_UNIT-backup-system-to-b2.service}"
BACKUP_WAIT_SECS="${BACKUP_WAIT_SECS:-1200}"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-systemctl}"

log() { echo "lasso-prune: $*"; }
warn() { echo "lasso-prune: $*" >&2; }

failures=0
removed=0
held=0
would=0
skipped_recent=0
skipped_busy=0
skipped_git=0
closed_gated=0
containers_deleted=0
declare -a failed_units=()
declare -A prune_repos=()

fail() {   # fail <unit> <why>
  warn "FAILED $1: $2"
  failures=$((failures + 1))
  failed_units+=("$1")
}

[[ -d "$LASSO_ROOT" || -d "$HERDR_WT_ROOT" ]] || { warn "neither $LASSO_ROOT nor $HERDR_WT_ROOT exists; nothing to do"; exit 0; }

# --- the backup gate ---------------------------------------------------------
# One check for the whole run, against the NEWER of the two cutoffs, so it
# covers every unit either gate lets through. A system unit's properties are
# readable by any user, so the user manager can ask. `activating` is a backup
# in progress: its Result still describes the run before, so it is waited out
# rather than trusted. --timestamp=unix gives "@<epoch>".
backup_ok=0
backup_why=""
check_backup() {
  local props state result status started need waited=0
  if [[ -z "$BACKUP_UNIT" ]]; then backup_ok=1; backup_why="backup gate disabled"; return; fi
  need="$(date -d "$CUTOFF" +%s)"
  local c; c="$(date -d "$CLOSED_CUTOFF" +%s)"; (( c > need )) && need="$c"
  while :; do
    props="$("$SYSTEMCTL_BIN" show "$BACKUP_UNIT" --timestamp=unix \
      -p ActiveState -p Result -p ExecMainStatus -p ExecMainStartTimestamp 2>/dev/null)" \
      || { backup_why="systemctl show $BACKUP_UNIT failed"; return; }
    state="$(sed -n 's/^ActiveState=//p' <<<"$props")"
    [[ "$state" == activating || "$state" == deactivating ]] || break
    (( waited >= BACKUP_WAIT_SECS )) && { backup_why="$BACKUP_UNIT still $state after ${waited}s"; return; }
    sleep 30; waited=$((waited + 30))
  done
  result="$(sed -n 's/^Result=//p' <<<"$props")"
  status="$(sed -n 's/^ExecMainStatus=//p' <<<"$props")"
  started="$(sed -n 's/^ExecMainStartTimestamp=@\{0,1\}//p' <<<"$props" | tr -cd '0-9')"
  if [[ "$result" != success || "$status" != 0 ]]; then
    backup_why="$BACKUP_UNIT last run: result=${result:-?} status=${status:-?}"
  elif [[ -z "$started" ]] || (( started < need )); then
    backup_why="$BACKUP_UNIT has not run since $(date -d "@$need" -Is)"
  else
    backup_ok=1
    backup_why="$BACKUP_UNIT succeeded, started $(date -d "@$started" -Is)"
  fi
}

# --- occupancy --------------------------------------------------------------
# Snapshot once. Re-reading /proc per candidate would be slower and no more
# consistent; a process that starts mid-run is not protected either way, and
# the age gate makes that vanishingly unlikely.
# Only paths under the scanned roots are kept: a host has tens of thousands of
# open fds and a per-unit scan over all of them is the slow part.
declare -a busy_paths=()
relevant() { [[ "$1" == "$LASSO_ROOT" || "$1" == "$LASSO_ROOT/"* || "$1" == "$HERDR_WT_ROOT/"* ]]; }
collect_busy() {
  local p
  while IFS= read -r p; do
    relevant "$p" && busy_paths+=("$p")
  done < <(sort -u < <(
    # cwd of every process we can read, then every open fd. Sockets, pipes and
    # anon inodes read as "socket:[..]" and fail the leading-slash test above.
    "$FIND" /proc -mindepth 2 -maxdepth 2 -path '/proc/[0-9]*/cwd' -printf '%l\n' 2>/dev/null
    "$FIND" /proc -mindepth 3 -maxdepth 3 -path '/proc/[0-9]*/fd/*' -printf '%l\n' 2>/dev/null
  ))
}

# herdr's view: panes and workspaces. Its absence is not "nothing is open":
# if herdr cannot be asked, ~/.herdr/worktrees is skipped and the run fails at
# the end. The lasso roots still proceed -- their panes' shells are processes,
# which the /proc snapshot already covers.
herdr_ok=0
collect_herdr() {
  local out
  [[ -x "$HERDR_BIN" ]] || { warn "herdr not found at $HERDR_BIN"; return 1; }
  out="$("$HERDR_BIN" pane list 2>/dev/null)" || { warn "herdr pane list failed"; return 1; }
  jq -e '.result.panes' >/dev/null 2>&1 <<<"$out" || { warn "herdr pane list: unexpected output"; return 1; }
  while IFS= read -r p; do relevant "$p" && busy_paths+=("$p"); done \
    < <(jq -r '.result.panes[] | .cwd?, .foreground_cwd? | select(. != null)' <<<"$out")
  out="$("$HERDR_BIN" workspace list 2>/dev/null)" || { warn "herdr workspace list failed"; return 1; }
  jq -e '.result.workspaces' >/dev/null 2>&1 <<<"$out" || { warn "herdr workspace list: unexpected output"; return 1; }
  while IFS= read -r p; do relevant "$p" && busy_paths+=("$p"); done \
    < <(jq -r '.result.workspaces[] | .worktree.checkout_path? | select(. != null)' <<<"$out")
  return 0
}

# True if any recorded path is $1 or below it. This also covers this script's
# own cwd, so it can never remove the directory it was started from.
in_use() {
  local dir="$1" p
  for p in ${busy_paths[@]+"${busy_paths[@]}"}; do
    [[ "$p" == "$dir" || "$p" == "$dir/"* ]] && return 0
  done
  return 1
}

# lasso's own record of which agent owns which worktree. Read once, read-only,
# with a busy timeout because lasso holds it open in WAL mode. Any failure
# leaves both maps empty, which gives every worktree the full AGE_DAYS: an
# unreadable database must never make a tree look abandoned.
declare -A agent_open=() agent_closed=()
collect_agents() {
  local st wd out
  [[ -f "$LASSO_DB" ]] || return 0
  command -v sqlite3 >/dev/null || { warn "sqlite3 not found; every worktree gets ${AGE_DAYS}d"; return 0; }
  out="$(sqlite3 -readonly -cmd '.timeout 5000' "$LASSO_DB" \
    "select case when closed_at = '' then 'open' else 'closed' end, work_dir from agents where work_dir != ''" 2>/dev/null)" \
    || { warn "could not read $LASSO_DB; every worktree gets ${AGE_DAYS}d"; return 0; }
  while IFS='|' read -r st wd; do
    [[ -n "$wd" ]] || continue
    wd="$(realpath -m "$wd")"
    if [[ "$st" == open ]]; then agent_open["$wd"]=1; else agent_closed["$wd"]=1; fi
  done <<<"$out"
}

# lasso-next's view: every folder it names is busy. Read-only, like lasso.db.
# next_ok=0 when lasso-next is here but could not be fully read, which turns
# the closed-agent gate off (agents_all_closed is then never true).
next_ok=1
next_why=""
add_busy() {   # add_busy <path>...: canonical, and only under the scanned roots
  local p
  for p in "$@"; do
    [[ "$p" == /* ]] || continue
    p="$(realpath -m "$p")"
    relevant "$p" && busy_paths+=("$p")
  done
}
collect_next() {
  local out have_db=0 have_hc=0
  [[ -f "$LASSO_NEXT_DB" ]] && have_db=1
  [[ -x "$HC_BIN" ]] && have_hc=1
  (( have_db || have_hc )) || return 0          # no lasso-next on this host
  if (( have_db )); then
    if ! command -v sqlite3 >/dev/null; then
      next_ok=0; next_why="sqlite3 not found"
    elif out="$(sqlite3 -readonly -cmd '.timeout 5000' "$LASSO_NEXT_DB" \
        "select cwd from parked where coalesce(machine, '') = ''
         union all select json_extract(labels, '$.\"lasso.checkout\"') from parked
           where coalesce(machine, '') = '' and json_valid(labels)
         union all select folder from bots where coalesce(machine, '') = ''" 2>/dev/null)"; then
      mapfile -t _next_paths <<<"$out"
      add_busy ${_next_paths[@]+"${_next_paths[@]}"}
    else
      next_ok=0; next_why="could not read $LASSO_NEXT_DB"
    fi
  fi
  if (( ! have_hc )); then
    next_ok=0; next_why="${next_why:+$next_why; }herdr-core's hc not found at $HC_BIN"
  elif out="$(timeout 30 "$HC_BIN" ls --all --json </dev/null 2>/dev/null)" \
      && jq -e '.terminals | type == "array"' >/dev/null 2>&1 <<<"$out"; then
    # An address with a machine prefix (box/t1) is a terminal on another host.
    mapfile -t _next_paths < <(jq -r '.terminals[] | select((.address // "") | contains("/") | not)
                                      | .cwd? // empty' <<<"$out")
    add_busy ${_next_paths[@]+"${_next_paths[@]}"}
  else
    next_ok=0; next_why="${next_why:+$next_why; }hc ls --all failed"
  fi
  (( next_ok )) || warn "lasso-next not fully readable ($next_why); the closed-agent gate is off, every unit gets ${AGE_DAYS}d"
}

# incus instances' bind mounts: busy, running or stopped. Not the labelled dev
# containers, which sweep_dev_containers owns. mounts_ok=0 when incus is
# configured but cannot be asked.
mounts_ok=1
collect_mounts() {
  local out
  [[ -n "$INCUS_BIN" ]] || return 0
  command -v "$INCUS_BIN" >/dev/null || return 0
  out="$("$INCUS_BIN" list --all-projects --format json </dev/null 2>/dev/null)" || { mounts_ok=0; return; }
  mapfile -t _mounts < <(jq -r '.[] | select((.config["user.lasso.worktree"] // "") == "")
      | (.expanded_devices // {}) | to_entries[] | select(.value.type == "disk")
      | .value.source // empty' <<<"$out" 2>/dev/null) || { mounts_ok=0; return; }
  add_busy ${_mounts[@]+"${_mounts[@]}"}
}

# True only if lasso knows the worktree AND every agent on it is closed, and
# lasso-next could be read (it may have resumed an agent there).
agents_all_closed() {
  (( next_ok )) || return 1
  [[ -n "${agent_closed[$1]+x}" && -z "${agent_open[$1]+x}" ]]
}

# 0 = something is newer than the cutoff, 1 = nothing is, 2 = the walk failed.
# -print -quit exits 0 whether or not it matched, so a non-zero exit with no
# hit is a real error, and "could not look" must never read as "stale". A hit
# stands regardless: find also exits non-zero after a permission warning on
# one unreadable subdirectory.
recently_touched() {   # recently_touched <dir> [cutoff]
  local dir="$1" cutoff="${2:-$CUTOFF}" hit rc=0 err
  err="$(mktemp)"
  hit="$("$FIND" "$dir" -newermt "$cutoff" -print -quit 2>"$err")" || rc=$?
  if (( rc != 0 )) && [[ -z "$hit" ]]; then
    sed 's/^/lasso-prune:   /' "$err" >&2; rm -f "$err"; return 2
  fi
  rm -f "$err"
  [[ -n "$hit" ]] && return 0
  return 1
}

last_activity() {
  local newest
  # awk, not `sort | head -1`: under systemd SIGPIPE is ignored, so sort gets
  # EPIPE from the early-exiting head and writes an error into the journal.
  newest="$( { "$FIND" "$1" -printf '%T@\n' 2>/dev/null || true; } | awk '$1 > m {m = $1} END {if (m) print m}')"
  [[ -n "$newest" ]] && date -d "@${newest%.*}" '+%Y-%m-%dT%H:%M:%S%z' 2>/dev/null || echo unknown
}

byte_size() { local o; o="$(du -sb "$1" 2>/dev/null | cut -f1)"; echo "${o:-0}"; }
human() { numfmt --to=iec "${1:-0}" 2>/dev/null || echo "${1}B"; }

# The main repository behind a gitlink (.git FILE). Asks git first, falls back
# to parsing `gitdir:` for a worktree git can no longer open.
main_repo_of() {
  local wt="$1" common gitdir
  common="$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || common=""
  if [[ -n "$common" && "$common" == */.git ]]; then echo "${common%/.git}"; return 0; fi
  gitdir="$(sed -n 's/^gitdir: *//p' "$wt/.git" 2>/dev/null | head -1)"
  [[ -n "$gitdir" ]] || return 1
  [[ "$gitdir" == /* ]] || gitdir="$wt/$gitdir"
  case "$gitdir" in */.git/worktrees/*) echo "${gitdir%/.git/worktrees/*}" ;; *) return 1 ;; esac
}

# Every gitlink in a unit, its own .git and nested checkouts (a scratch dir can
# hold a whole worktree of another repo), as paths relative to the unit.
gitlinks_in() {
  "$FIND" "$1" -maxdepth 3 \( -name node_modules -o -name target -o -name .venv \) -prune -o \
    -name .git -type f -printf '%P\n' 2>/dev/null
}

# Every checkout in a unit, worktree (.git file) or whole repository (.git
# directory), as "<f|d> <path relative to the unit>". Deeper than gitlinks_in
# would miss nothing that matters: a checkout's own .git is at its top.
checkouts_in() {
  "$FIND" "$1" -maxdepth 4 \( -name node_modules -o -name target -o -name .venv \) -prune -o \
    -name .git \( -type f -printf 'f %P\n' -o -type d -printf 'd %P\n' -prune \) 2>/dev/null
}

# Prints why the unit must be kept for its git state, and returns 0, or
# returns 1 when every checkout in it is clean and fully on a remote.
unsaved_git_work() {   # unsaved_git_work <unit>
  local unit="$1" kind rel wt n br why=""
  while read -r kind rel; do
    [[ -n "$rel" ]] || continue
    wt="$unit/${rel%/.git}"; [[ "$rel" == .git ]] && wt="$unit"
    local name="${rel%/.git}"; [[ "$rel" == .git ]] && name="."
    if ! git -C "$wt" rev-parse --git-dir >/dev/null 2>&1; then
      why+=" $name: git cannot read it;"; continue
    fi
    n="$(git --no-optional-locks -C "$wt" status --porcelain 2>/dev/null | grep -c . || true)"
    (( ${n:-0} > 0 )) && why+=" $name: $n uncommitted;"
    # HEAD always (a detached HEAD's commits too); every local branch for a
    # whole repository, whose branches go with the folder.
    local refs=(HEAD)
    if [[ "$kind" == d ]]; then
      mapfile -t -O 1 refs < <(git -C "$wt" for-each-ref --format='%(refname)' refs/heads 2>/dev/null)
      n="$(git -C "$wt" stash list 2>/dev/null | grep -c . || true)"
      (( ${n:-0} > 0 )) && why+=" $name: $n stash(es);"
    fi
    for br in "${refs[@]}"; do
      git -C "$wt" rev-parse -q --verify "$br^{commit}" >/dev/null 2>&1 || continue   # unborn
      n="$(git -C "$wt" rev-list --count "$br" --not --remotes 2>/dev/null)" || n="?"
      [[ "$n" == 0 ]] || why+=" $name: ${br#refs/heads/} has $n commit(s) on no remote;"
    done
  done < <(checkouts_in "$unit")
  [[ -n "$why" ]] || return 1
  echo "${why%;}"
  return 0
}

# One line per gitlink: what restic is the only copy of. unpushed counts
# commits on this checkout's HEAD that no remote-tracking ref contains.
git_summary() {   # git_summary <unit> <gitlink-relative-path>
  local unit="$1" rel="$2" wt branch dirty up
  wt="$unit/${rel%/.git}"; [[ "$rel" == .git ]] && wt="$unit"
  branch="$(git -C "$wt" symbolic-ref --short -q HEAD 2>/dev/null || echo "(detached)")"
  dirty="$(git --no-optional-locks -C "$wt" status --porcelain 2>/dev/null | grep -c . || true)"
  up="$(git -C "$wt" rev-list --count HEAD --not --remotes 2>/dev/null || echo "?")"
  echo "[${rel%/.git}: $branch dirty=${dirty:-0} unpushed=$up]"
}

# Remove a unit. rm as this user first; whatever
# survives is reported with its owner. When passwordless sudo works
# non-interactively, ONLY the leftovers owned by another user are removed
# with it -- each named by path, never the unit as a whole -- and a final rm
# as this user clears what is left.
remove_unit() {
  local unit="$1" p
  rm -rf -- "$unit" 2>/dev/null && return 0
  [[ -e "$unit" ]] || return 0
  if sudo -n true 2>/dev/null; then
    while IFS= read -r p; do
      [[ "$p" == "$unit"/* ]] || continue
      sudo -n rm -rf -- "$p" || true
    done < <("$FIND" "$unit" -mindepth 1 ! -user "$ME" -prune -print 2>/dev/null)
    rm -rf -- "$unit" 2>/dev/null && return 0
  fi
  [[ -e "$unit" ]] || return 0
  warn "could not fully remove $unit; what is left:"
  "$FIND" "$unit" -mindepth 1 ! -user "$ME" -printf 'lasso-prune:   %u %p\n' 2>/dev/null | head -20 >&2
  return 1
}

# --- one unit -----------------------------------------------------------------
process_unit() {   # process_unit <source> <unit>
  local source="$1" unit="$2" rc size when gl links cutoff="$CUTOFF"
  [[ -L "$unit" ]] && return 0          # never follow a symlink out of the root
  if [[ "$source" == lasso-worktrees ]] && agents_all_closed "$unit"; then
    cutoff="$CLOSED_CUTOFF"
  fi
  recently_touched "$unit" "$cutoff"; rc=$?
  [[ "$cutoff" == "$CLOSED_CUTOFF" && $rc -eq 1 ]] && closed_gated=$((closed_gated + 1))
  if (( rc == 2 )); then fail "$unit" "find could not walk it; refusing to judge it stale"; return; fi
  if (( rc == 0 )); then skipped_recent=$((skipped_recent + 1)); return; fi
  if in_use "$unit"; then log "busy, kept: $unit"; skipped_busy=$((skipped_busy + 1)); return; fi
  local unsaved
  if unsaved="$(unsaved_git_work "$unit")"; then
    log "kept, unsaved git work: $unit (${unsaved# })"
    skipped_git=$((skipped_git + 1))
    return
  fi

  size="$(byte_size "$unit")"
  when="$(last_activity "$unit")"
  mapfile -t links < <(gitlinks_in "$unit")
  for gl in ${links[@]+"${links[@]}"}; do
    local wtpath="$unit/${gl%/.git}"; [[ "$gl" == .git ]] && wtpath="$unit"
    local m; m="$(main_repo_of "$wtpath" || true)"
    [[ -n "$m" && -d "$m" ]] && prune_repos["$m"]=1
  done

  local summary=""
  for gl in ${links[@]+"${links[@]}"}; do summary+=" $(git_summary "$unit" "$gl")"; done
  summary="${summary# }"
  if [[ "$DRY_RUN" == "1" ]]; then
    log "would remove $unit ($(human "$size"), last activity $when) ${summary}"
    would=$((would + 1))
    return
  fi
  if (( ! backup_ok )); then
    log "held, backup unproven: $unit ($(human "$size"), last activity $when) ${summary}"
    held=$((held + 1))
    return
  fi
  if remove_unit "$unit"; then
    log "removed $unit ($(human "$size"), last activity $when) ${summary}"
    removed=$((removed + 1))
  else
    fail "$unit" "not fully removed"
  fi
}

# --- main ---------------------------------------------------------------------
collect_busy
collect_agents
collect_next
collect_mounts
if collect_herdr; then herdr_ok=1; fi
check_backup
log "backup gate: $backup_why"

avail_before="$(df --output=avail -B1 "$HOME" | tail -1 | tr -cd '0-9')"

scan_two_level() {   # scan_two_level <root> <source>
  local root="$1" source="$2" repo_dir wt
  [[ -d "$root" ]] || return 0
  for repo_dir in "$root"/*/; do
    [[ -d "$repo_dir" ]] || continue
    repo_dir="${repo_dir%/}"
    for wt in "$repo_dir"/*/; do
      [[ -d "$wt" ]] || continue
      wt="${wt%/}"
      # Every gitlink under the root names a main repo whose worktree list may
      # hold a stale entry -- including a unit a failed run half-deleted, whose
      # own .git is already gone and can only be pruned through a sibling.
      local m; m="$(main_repo_of "$wt" 2>/dev/null || true)"
      [[ -n "$m" && -d "$m" && "$DRY_RUN" != "1" ]] && prune_repos["$m"]=1
      process_unit "$source" "$wt"
    done
    # The <repo> level is only a grouping directory.
    [[ "$DRY_RUN" == "1" ]] || rmdir "$repo_dir" 2>/dev/null || true
  done
}

scan_two_level "$LASSO_ROOT/worktrees" lasso-worktrees

if [[ -d "$LASSO_ROOT/scratch" ]]; then
  for sc in "$LASSO_ROOT/scratch"/*/; do
    [[ -d "$sc" ]] || continue
    sc="${sc%/}"
    process_unit lasso-scratch "$sc"
  done
fi

# lasso-next's worktrees: the same rules (AGE_DAYS untouched, not busy, no
# unsaved git work), never the closed-agent gate. Skipped when incus could not
# say what it mounts.
if (( mounts_ok )); then
  scan_two_level "$LASSO_ROOT/checkouts" lasso-checkouts
else
  fail incus "incus list failed; $LASSO_ROOT/checkouts skipped"
fi

if (( herdr_ok )); then
  scan_two_level "$HERDR_WT_ROOT" herdr-worktrees
elif [[ -d "$HERDR_WT_ROOT" ]]; then
  fail "$HERDR_WT_ROOT" "herdr could not be asked which worktrees it has open; skipped"
fi

# --- per-worktree dev containers --------------------------------------------
# After the worktree scan, so a container whose worktree was removed a moment
# ago goes in the same run. Two signals, either one enough:
#   - the labelled worktree path no longer exists (the dev scripts' own rule);
#   - every lasso agent on that worktree is closed AND no process, fd or herdr
#     pane is inside it. This one does not wait for the worktree's age gate:
#     a container is disposable (the next task rebuilds it from dev-base in
#     about a minute), a worktree is not, and at ~1.9G per container on a
#     `dir` pool, two days of closed agents is ~40G. A human running
#     `mise run dev` in a closed agent's tree is a process inside it, so busy.
# A relative or empty label is skipped rather than resolved against this
# script's cwd. </dev/null on every call: `incus` reads instance YAML from a
# non-tty stdin on some subcommands, and a user unit's stdin is not a terminal.
sweep_dev_containers() {
  local out proj name wt why
  [[ -n "$INCUS_BIN" ]] || return 0
  command -v "$INCUS_BIN" >/dev/null || { log "incus not found; dev containers not checked"; return 0; }
  out="$("$INCUS_BIN" list --all-projects --format json </dev/null 2>/dev/null)" \
    || { fail incus "incus list failed; dev containers not checked"; return; }
  while IFS=$'\t' read -r proj name wt; do
    [[ -n "$name" && "$wt" == /* ]] || continue
    if [[ ! -e "$wt" ]]; then
      why="worktree $wt is gone"
    elif agents_all_closed "$(realpath -m "$wt")" && ! in_use "$(realpath -m "$wt")"; then
      why="every agent on $wt is closed and nothing runs in it"
    else
      continue
    fi
    if [[ "$DRY_RUN" == "1" ]]; then
      log "would delete dev container $proj/$name ($why)"
    elif "$INCUS_BIN" delete --force --project "$proj" "$name" </dev/null >/dev/null 2>&1; then
      log "deleted dev container $proj/$name ($why)"
      containers_deleted=$((containers_deleted + 1))
    else
      fail "$proj/$name" "incus delete failed"
    fi
  done < <(jq -r '.[] | select((.config["user.lasso.worktree"] // "") != "")
                  | [.project, .name, .config["user.lasso.worktree"]] | @tsv' <<<"$out" 2>/dev/null)
}
sweep_dev_containers

# `git worktree prune` removes only the administrative entries whose checkout
# is gone, so running it on every main repo seen is safe, and without it
# `git worktree list` keeps advertising paths that no longer exist. herdr keeps
# no worktree state of its own (its list is read from git), so this is also
# the whole of the herdr-side cleanup.
if [[ "$DRY_RUN" != "1" ]]; then
  for m in "${!prune_repos[@]}"; do
    git -C "$m" worktree prune 2>/dev/null || fail "$m" "git worktree prune failed"
  done
fi

avail_after="$(df --output=avail -B1 "$HOME" | tail -1 | tr -cd '0-9')"
if [[ "$DRY_RUN" == "1" ]]; then
  log "DRY RUN: would remove ${would} unit(s) (${closed_gated} past the ${CLOSED_AGE_DAYS}d closed-agent gate); kept ${skipped_recent} recent, ${skipped_busy} busy, ${skipped_git} with unsaved git work; age ${AGE_DAYS}d"
else
  # A df delta rather than a du sum: bun/npm hardlink node_modules against
  # shared caches, so du bills the same blocks once per directory.
  delta=$(( ${avail_after:-0} - ${avail_before:-0} )); (( delta < 0 )) && delta=0
  log "removed ${removed} unit(s); freed $(human "$delta") on /home; kept ${skipped_recent} recent, ${skipped_busy} busy, ${skipped_git} with unsaved git work; age ${AGE_DAYS}d (${CLOSED_AGE_DAYS}d for closed agents, ${closed_gated} unit(s)); deleted ${containers_deleted} dev container(s)"
fi
if (( ! next_ok )); then
  fail lasso-next "$next_why; the closed-agent gate was off"
fi
if (( held )); then
  fail backup "${held} stale unit(s) held: ${backup_why}"
fi
if (( failures )); then
  warn "${failures} failure(s): ${failed_units[*]}"
  exit 1
fi
exit 0
