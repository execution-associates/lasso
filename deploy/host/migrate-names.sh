#!/usr/bin/env bash
# Moves a host from the names lasso 9.0 to 9.2 installed under to today's, once:
#
#   lasso-next.service                 lasso.service
#   lasso-next-release.{path,service}  lasso-release.{path,service}
#   /etc/lasso-next.env                /etc/lasso.env
#   /etc/lasso-next-release.conf       /etc/lasso-release.conf
#   /usr/local/lib/lasso-next          /usr/local/lib/lasso
#   ~/.local/share/lasso-next          ~/.local/share/lasso
#   ~/.local/share/lasso-next-drop     ~/.local/share/lasso-drop
#   ~/.lasso/next                      ~/.lasso/state
#
#   sudo deploy/host/migrate-names.sh [--user NAME]   move them
#   sudo deploy/host/migrate-names.sh --rollback      put the earlier names back
#   deploy/host/migrate-names.sh --check [--user NAME]  exit 1 when this host still has earlier names
#   deploy/host/migrate-names.sh --plan [--user NAME]   say what a run would do, change nothing
#
# Each folder and file is renamed in place (never copied), and the earlier
# name stays behind as a link to it, so whatever still names one keeps working:
# a bot's .mcp.json, a path a running session holds, an older checkout's
# deploy, `systemctl restart lasso-next`. Remove the links when nothing needs
# them.
#
# Nothing is changed unless every check passes first: a new name that is
# already taken, or another program holding lasso's database open, stops the
# run before it starts. lasso is down for the few seconds between its stop and
# its start; terminals, agents and bots are herdr-core's and keep running.
# If a step fails, or lasso does not come back healthy, everything is put
# back as it was and the earlier service is started again. What the run
# replaced is kept in /var/backups/lasso-names (root only) for --rollback.
#
# Running it again does nothing.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

mode=migrate
user=${SUDO_USER:-}
while [ $# -gt 0 ]; do
  case $1 in
    --user)
      user=$2
      shift
      ;;
    --check) mode=check ;;
    --plan) mode=plan ;;
    --rollback) mode=rollback ;;
    -h | --help)
      sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
  shift
done
[ -n "$user" ] || user=$(id -un)
[ "$user" != root ] || {
  echo "name the user lasso runs as: run it with sudo from that user, or pass --user NAME" >&2
  exit 2
}
home=$(getent passwd "$user" | cut -d: -f6)
[ -n "$home" ] || {
  echo "no home for $user" >&2
  exit 2
}

# Overridable for the tests only.
units=${LASSO_MIGRATE_UNITS:-/etc/systemd/system}
etc=${LASSO_MIGRATE_ETC:-/etc}
lib=${LASSO_MIGRATE_LIB:-/usr/local/lib}
backup=${LASSO_MIGRATE_BACKUP:-/var/backups/lasso-names}

old_service=lasso-next.service
new_service=lasso.service
share=$home/.local/share

# The drop folder moves only when it is the default one.
old_conf=$etc/lasso-next-release.conf
conf_drop() { [ -r "$1" ] && sed -n 's/^DROP=//p' "$1" | head -1 || true; }
drop_before=$(conf_drop "$old_conf")
[ -n "$drop_before" ] || drop_before=$(conf_drop "$backup/lasso-next-release.conf")
drop_after=$drop_before
[ "$drop_before" = "$share/lasso-next-drop" ] && drop_after=$share/lasso-drop

# earlier:today, each renamed in place with a link left behind.
pairs=(
  "$home/.lasso/next:$home/.lasso/state"
  "$share/lasso-next:$share/lasso"
  "$share/lasso-next-drop:$share/lasso-drop"
  "$etc/lasso-next.env:$etc/lasso.env"
)

log() { printf '%s\n' "$*"; }
die() {
  log "error: $*" >&2
  exit 1
}
real() { [ -e "$1" ] && [ ! -L "$1" ]; }

# What on this host still has an earlier name, one per line.
pending() {
  local pair
  for pair in "${pairs[@]}"; do
    real "${pair%%:*}" && log "${pair%%:*}"
  done
  local name
  for name in "$units/$old_service" "$units/$old_service.d" "$units/lasso-next-release.path" \
    "$units/lasso-next-release.service" "$old_conf" "$lib/lasso-next"; do
    real "$name" && log "$name"
  done
  return 0
}

# Why a run cannot start, one per line; nothing when it can.
blockers() {
  local pair old new name
  for pair in "${pairs[@]}"; do
    old=${pair%%:*} new=${pair##*:}
    real "$old" || continue
    [ -e "$new" ] || [ -L "$new" ] && log "$new already exists, beside $old"
    mountpoint -q "$old" 2>/dev/null && log "$old is a mount point"
  done
  if real "$units/$old_service"; then
    for name in "$units/$new_service" "$units/$new_service.d"; do
      [ -e "$name" ] || [ -L "$name" ] && log "$name already exists"
    done
  fi
  for name in "$units/lasso-release.path" "$units/lasso-release.service" "$etc/lasso-release.conf" "$lib/lasso"; do
    real "$old_conf" || continue
    [ -e "$name" ] || [ -L "$name" ] && log "$name already exists"
  done
  return 0
}

# Programs holding a file under lasso's state open: "<pid> <command>" per line.
holders() {
  local state=$home/.lasso/next p
  [ -L "$state" ] && state=$home/.lasso/state
  for p in /proc/[0-9]*; do
    if find "$p/fd" -maxdepth 1 -lname "$state/*" -print -quit 2>/dev/null | grep -q .; then
      log "${p#/proc/} $(tr '\0' ' ' <"$p/cmdline" 2>/dev/null | cut -c1-100)"
    fi
  done
  return 0
}

unit_loaded() { [ -e "$units/$1" ] || [ -L "$units/$1" ]; }
is_enabled() { [ "$(systemctl is-enabled "$1" 2>/dev/null)" = enabled ] && echo 1 || echo 0; }
is_active() { systemctl is-active --quiet "$1" 2>/dev/null && echo 1 || echo 0; }

# Waits for the service to be up and to stay up, and for its local listener
# to answer when the env file names its port.
healthy() {
  local service=$1 env=$2 port
  for _ in $(seq 1 20); do
    systemctl is-active --quiet "$service" && break
    sleep 1
  done
  sleep 3
  systemctl is-active --quiet "$service" || return 1
  [ "$(systemctl show -p NRestarts --value "$service")" = 0 ] || return 1
  port=$(sed -n 's/^LASSO_PORT=//p' "$env" 2>/dev/null | head -1)
  port=${port:-8290}
  command -v curl >/dev/null || return 0
  for _ in $(seq 1 20); do
    [ "$(curl -s -m 3 "http://127.0.0.1:$port/healthz" 2>/dev/null)" = ok ] && return 0
    sleep 1
  done
  return 1
}

rename_in() { sed -e 's/lasso (next)/lasso/g' -e 's/lasso-next/lasso/g' "$1"; }

# The links in ~/.local/bin that point into the install folder, pointed at $2 instead of $1.
repoint_bin() {
  local from=$1 to=$2 link target
  [ -d "$home/.local/bin" ] || return 0
  for link in "$home/.local/bin"/*; do
    [ -L "$link" ] || continue
    target=$(readlink "$link")
    case $target in
      "$from"/*)
        ln -sfn "$to/${target#"$from"/}" "$link"
        chown -h "$user:" "$link"
        ;;
    esac
  done
}

forward() {
  local pair old new had_release=0
  real "$old_conf" && had_release=1

  # 1. What this run replaces, kept for --rollback.
  if [ -e "$backup" ]; then mv "$backup" "$backup.$(date +%Y%m%d-%H%M%S)"; fi
  install -d -m 700 "$backup"
  local name
  for name in "$units/$old_service" "$units/$old_service.d" "$units/lasso-next-release.path" \
    "$units/lasso-next-release.service" "$old_conf" "$lib/lasso-next" "$etc/lasso-next.env"; do
    real "$name" && cp -a "$name" "$backup/"
  done
  {
    echo "service_enabled=$(is_enabled "$old_service")"
    echo "service_active=$(is_active "$old_service")"
    echo "path_enabled=$(is_enabled lasso-next-release.path)"
    echo "path_active=$(is_active lasso-next-release.path)"
  } >"$backup/state"
  # shellcheck source=/dev/null
  . "$backup/state"

  # 2. Stop, then make sure nothing else has the database open.
  systemctl stop lasso-next-release.path lasso-next-release.service 2>/dev/null || true
  if unit_loaded "$old_service"; then systemctl stop "$old_service"; fi
  local held
  held=$(holders)
  [ -z "$held" ] || {
    log "another program holds lasso's state open; stop it and run this again:"
    log "$held"
    return 1
  }

  # 3. The folders and the env file, renamed in place, the earlier name a link.
  for pair in "${pairs[@]}"; do
    old=${pair%%:*} new=${pair##*:}
    real "$old" || continue
    mv -T "$old" "$new"
    ln -s "$(basename "$new")" "$old"
    chown -h --reference="$new" "$old"
    log "moved $old to $new"
  done
  repoint_bin "$share/lasso-next" "$share/lasso"

  # The paths the env file names.
  if real "$etc/lasso.env"; then
    local tmp
    tmp=$(mktemp "$etc/.lasso.env.XXXXXX")
    chmod --reference="$etc/lasso.env" "$tmp"
    chown --reference="$etc/lasso.env" "$tmp"
    sed -E -e 's#/\.local/share/lasso-next(/|$)#/.local/share/lasso\1#g' \
      -e 's#/\.lasso/next(/|$)#/.lasso/state\1#g' "$etc/lasso.env" >"$tmp"
    mv "$tmp" "$etc/lasso.env"
    cp -a "$etc/lasso.env" "$backup/lasso.env.after"
  fi

  # 4. The units. The service keeps whatever was edited into it.
  if real "$units/$old_service"; then
    systemctl disable "$old_service" 2>/dev/null || true
    rename_in "$units/$old_service" >"$units/$new_service"
    chmod 644 "$units/$new_service"
    rm -f "$units/$old_service"
    if real "$units/$old_service.d"; then mv -T "$units/$old_service.d" "$units/$new_service.d"; fi
    # `systemctl restart lasso-next` still reaches it.
    ln -s "$new_service" "$units/$old_service"
  fi
  if [ "$had_release" = 1 ]; then
    systemctl disable lasso-next-release.path 2>/dev/null || true
    rm -f "$units/lasso-next-release.path" "$units/lasso-next-release.service"
    "$here/install-host.sh" --user "$user" --drop "$drop_after" --no-enable
    # Settings the installer was given beyond the two install-host.sh writes.
    grep -vE '^(DROP|RUN_AS)=' "$old_conf" | rename_in /dev/stdin >>"$etc/lasso-release.conf" || true
    rm -f "$old_conf"
    rm -rf "${lib:?}/lasso-next"
  fi
  systemctl daemon-reload

  # 5. Back up, as it was.
  if [ "${service_enabled:-0}" = 1 ]; then systemctl enable "$new_service"; fi
  if [ "${service_active:-0}" = 1 ]; then
    systemctl start "$new_service"
    healthy "$new_service" "$etc/lasso.env" || {
      log "$new_service did not come back healthy:"
      journalctl -u "$new_service" -n 20 --no-pager 2>/dev/null || true
      return 1
    }
  fi
  if [ "$had_release" = 1 ]; then
    if [ "${path_enabled:-0}" = 1 ]; then systemctl enable lasso-release.path; fi
    if [ "${path_active:-0}" = 1 ]; then systemctl start lasso-release.path; fi
  fi
}

# Puts back whatever a run changed, from what is on the host and the backup.
# Safe on a half-finished run and when run twice.
rollback() {
  local pair old new name
  [ -d "$backup" ] || die "no backup in $backup: nothing to roll back to"
  systemctl stop lasso-release.path lasso-release.service 2>/dev/null || true
  systemctl stop "$new_service" 2>/dev/null || true
  systemctl stop "$old_service" 2>/dev/null || true

  # The units and the installer, as they were.
  systemctl disable "$new_service" lasso-release.path 2>/dev/null || true
  if [ -e "$backup/$old_service" ]; then
    rm -f "$units/$new_service" "$units/$old_service"
    if real "$units/$new_service.d"; then rm -rf "${units:?}/$new_service.d"; fi
  fi
  if [ -e "$backup/lasso-next-release.conf" ]; then
    rm -f "$units/lasso-release.path" "$units/lasso-release.service" "$etc/lasso-release.conf"
    rm -rf "${lib:?}/lasso"
  fi
  for name in "$old_service" "$old_service.d" lasso-next-release.path lasso-next-release.service; do
    if [ -e "$backup/$name" ]; then
      rm -rf "${units:?}/$name"
      cp -a "$backup/$name" "$units/"
    fi
  done
  if [ -e "$backup/lasso-next-release.conf" ]; then cp -a "$backup/lasso-next-release.conf" "$old_conf"; fi
  if [ -e "$backup/lasso-next" ]; then
    rm -rf "${lib:?}/lasso-next"
    cp -a "$backup/lasso-next" "$lib/"
  fi

  # The folders and the env file, back under their earlier names.
  for pair in "${pairs[@]}"; do
    old=${pair%%:*} new=${pair##*:}
    if [ -L "$old" ] && real "$new"; then
      rm -f "$old"
      mv -T "$new" "$old"
      log "moved $new back to $old"
    fi
  done
  repoint_bin "$share/lasso" "$share/lasso-next"
  if [ -e "$backup/lasso-next.env" ] && real "$etc/lasso-next.env"; then
    if [ -e "$backup/lasso.env.after" ] && ! cmp -s "$etc/lasso-next.env" "$backup/lasso.env.after"; then
      cp -a "$etc/lasso-next.env" "$backup/lasso.env.at-rollback"
      log "the env file changed since the move; that version is kept as $backup/lasso.env.at-rollback"
    fi
    cp -a "$backup/lasso-next.env" "$etc/lasso-next.env"
  fi

  systemctl daemon-reload
  service_enabled=0 service_active=0 path_enabled=0 path_active=0
  # shellcheck source=/dev/null
  [ -r "$backup/state" ] && . "$backup/state"
  if [ "$service_enabled" = 1 ]; then systemctl enable "$old_service"; fi
  if [ "$path_enabled" = 1 ]; then systemctl enable lasso-next-release.path; fi
  if [ "$path_active" = 1 ]; then systemctl start lasso-next-release.path; fi
  if [ "$service_active" = 1 ]; then
    systemctl start "$old_service"
    healthy "$old_service" "$etc/lasso-next.env" || die "$old_service did not come back after the rollback: journalctl -u $old_service"
  fi
  mv "$backup" "$backup.rolled-back-$(date +%Y%m%d-%H%M%S)"
  log "rolled back: this host has its earlier names again"
}

todo=$(pending)
case $mode in
  check)
    [ -z "$todo" ] && exit 0
    log "this host still has earlier names (deploy/host/migrate-names.sh moves them):"
    log "$todo"
    exit 1
    ;;
  plan)
    if [ -z "$todo" ]; then
      log "nothing to do: this host has no earlier names"
      exit 0
    fi
    log "would move, leaving a link at each earlier name:"
    log "$todo"
    stop=$(blockers)
    if [ -n "$stop" ]; then
      log "but cannot start:"
      log "$stop"
      exit 1
    fi
    log "programs holding lasso's state open now (only lasso itself may, and it is stopped first):"
    holders
    exit 0
    ;;
esac

[ "$(id -u)" = 0 ] || die "run with sudo"
if [ "$mode" = rollback ]; then
  rollback
  exit 0
fi
if [ -z "$todo" ]; then
  log "nothing to do: this host has no earlier names"
  exit 0
fi
stop=$(blockers)
[ -z "$stop" ] || die "nothing was changed. $stop"

set +e
(
  set -e
  forward
)
status=$?
set -e
if [ "$status" != 0 ]; then
  log "the move failed; putting everything back" >&2
  rollback
  exit 1
fi
log "done: lasso runs as $new_service from $share/lasso on $home/.lasso/state"
log "the earlier names are links to the new ones; --rollback puts them back from $backup"
