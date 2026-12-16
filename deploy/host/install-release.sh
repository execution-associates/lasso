#!/usr/bin/env bash
# Installs the lasso release that the drop folder's `current` names,
# the way scripts/deploy.sh does: the binary, the relay and the mod into
# ~/.local/share/lasso, then a restart of lasso.service. Run by
# lasso-release.service when the pointer changes, as root.
#
#   install-release.sh             install what `current` names
#   install-release.sh --force     install it even if it was rolled back from
#   install-release.sh --rollback  reinstall the previous release
#   install-release.sh --status    print the last status
#   install-release.sh --dry-run   (with any of the above) everything except the
#                                  privileged steps, as the release user, into
#                                  a scratch folder
#
# The drop folder is written from inside the sandbox, so nothing in it is
# trusted: root opens nothing there. The release user copies the release out
# of it into $DEST/releases/, where the sandbox cannot write, and every check
# is made on that copy: plain files and folders only, exactly the files the
# manifest lists, each with its sha256. Nothing from the release runs here;
# the lasso binary runs only as the service. Root's own steps are writing the
# allowed names of the release's env into /etc/lasso.env and restarting
# the service. Values from the env are never printed.
#
# A release that declares lasso's database (`database.json`, an isb Postgres
# published on loopback) gets it before the restart: the release user's isb
# adopts the database when it exists, refusing one whose settings differ,
# and creates it when it does not; its password goes into that user's
# ~/.pgpass, never printed, and LASSO_DATABASE_URL into /etc/lasso.env.
# shellcheck disable=SC2016 # sh -c scripts take their arguments as $1
set -euo pipefail
umask 022

conf=${LASSO_RELEASE_CONF:-/etc/lasso-release.conf}
# shellcheck source=/dev/null
[ -r "$conf" ] && . "$conf"
DROP=${LASSO_RELEASE_DROP:-${DROP:-}}
RUN_AS=${LASSO_RELEASE_USER:-${RUN_AS:?RUN_AS is not set: run deploy/host/install-host.sh, which writes it into $conf}}
SERVICE=${LASSO_RELEASE_SERVICE:-${SERVICE:-lasso}}
ENV_FILE=${LASSO_RELEASE_ENV_FILE:-${ENV_FILE:-/etc/lasso.env}}
KEEP=${KEEP:-3}
# The only names a release may set in /etc/lasso.env. Lasso brings a new value of
# one into lasso's database when it starts (server-settings.ts), so the release stays how
# a rotated token arrives.
ENV_NAMES=(LASSO_CLOUDFLARE_API_TOKEN LASSO_CLOUDFLARE_ACCOUNT_ID)

mode=install
force=0
dry=0
for arg in "$@"; do
  case $arg in
    --dry-run) dry=1 ;;
    --rollback) mode=rollback ;;
    --status) mode=status ;;
    --force) force=1 ;;
    -h | --help)
      sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

home=$(getent passwd "$RUN_AS" | cut -d: -f6)
[ -n "$home" ] || {
  echo "no user $RUN_AS" >&2
  exit 1
}
if [ "$dry" = 1 ]; then
  DEST=${LASSO_RELEASE_DEST:-$home/scratch/lasso-release-dry-run}
else
  DEST=${LASSO_RELEASE_DEST:-${DEST:-$home/.local/share/lasso}}
fi
[ -n "$DROP" ] || [ "$mode" = rollback ] || [ "$mode" = status ] || {
  echo "no drop folder: set DROP in $conf or LASSO_RELEASE_DROP" >&2
  exit 1
}

log() { printf '%s\n' "$*"; }
die() {
  log "error: $*" >&2
  exit 1
}

if [ "$(id -u)" = 0 ]; then
  as_user() { runuser -u "$RUN_AS" -- "$@"; }
else
  [ "$(id -un)" = "$RUN_AS" ] || die "run as root, or as $RUN_AS with --dry-run"
  [ "$dry" = 1 ] || [ "$mode" = status ] || die "only --dry-run and --status run without root"
  as_user() { "$@"; }
fi

if [ "$mode" = status ]; then
  as_user cat "$DEST/status.json" 2>/dev/null || log "no status yet in $DEST"
  exit 0
fi

releases=$DEST/releases
as_user mkdir -p "$releases"
as_user touch "$DEST/.install.lock"
exec 9>>"$DEST/.install.lock"
flock -w 600 9 || die "another install holds $DEST/.install.lock"

status_file=$DEST/status.json
[ "$dry" = 1 ] && status_file=$DEST/status.dry-run.json
prior() { as_user jq -r "$1 // empty" "$status_file" 2>/dev/null || true; }
installed=$(prior .installed)
previous=$(prior .previous)
rolled_back_from=$(prior .rolled_back_from)

# Writes the status, to $DEST and (unless a dry run) mirrored into the drop
# folder for Alchemy to read. Args: attempted state installed previous rolled_back_from message
journal='[]'
write_status() {
  local json
  json=$(jq -n --arg attempted "$1" --arg state "$2" --arg installed "$3" --arg previous "$4" \
    --arg rolled "$5" --arg message "$6" --argjson journal "$journal" \
    --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{
      attempted: $attempted, state: $state, at: $at, message: $message,
      installed: ($installed | if . == "" then null else . end),
      previous: ($previous | if . == "" then null else . end),
      rolled_back_from: ($rolled | if . == "" then null else . end),
      journal: $journal }')
  printf '%s\n' "$json" | as_user tee "$status_file.tmp" >/dev/null
  as_user mv "$status_file.tmp" "$status_file"
  if [ "$dry" = 0 ] && [ -n "$DROP" ] && [ -d "$DROP" ]; then
    printf '%s\n' "$json" | as_user tee "$DROP/.status.json.tmp" >/dev/null
    as_user mv "$DROP/.status.json.tmp" "$DROP/status.json"
  fi
}

# Checks $1 holds exactly what its manifest lists. Prints why not.
verify() {
  local dir=$1 version=$2 listed present
  [ -f "$dir/manifest.json" ] || {
    log "$dir: no manifest.json"
    return 1
  }
  if [ -n "$(as_user find "$dir" -mindepth 1 ! -type f ! -type d -print -quit)" ]; then
    log "$dir: holds something that is not a plain file or folder"
    return 1
  fi
  [ "$(as_user jq -r '.version' "$dir/manifest.json")" = "$version" ] || {
    log "$dir: manifest is for another version"
    return 1
  }
  listed=$(as_user jq -r '.files | keys[]' "$dir/manifest.json" | LC_ALL=C sort)
  present=$(as_user find "$dir" -type f ! -path "$dir/manifest.json" -printf '%P\n' | LC_ALL=C sort)
  [ "$listed" = "$present" ] || {
    log "$dir: its files are not the ones the manifest lists"
    return 1
  }
  grep -qx lasso <<<"$listed" || {
    log "$dir: no lasso"
    return 1
  }
  as_user jq -r '.files | to_entries[] | "\(.value.sha256)  \(.key)"' "$dir/manifest.json" |
    as_user sh -c 'cd "$1" && sha256sum --check --quiet --strict' _ "$dir" || {
    log "$dir: a file does not match its sha256"
    return 1
  }
}

# Copies <drop>/<version> into $releases/<version> and verifies the copy.
take() {
  local version=$1 incoming=$releases/.incoming-$1
  if [ -d "$releases/$version" ] && verify "$releases/$version" "$version" >/dev/null; then
    log "$version is already on this host"
    return 0
  fi
  [ -d "$DROP/$version" ] || die "$DROP/$version does not exist"
  as_user rm -rf "$incoming"
  as_user cp -R --no-dereference --preserve=mode "$DROP/$version" "$incoming"
  if ! verify "$incoming" "$version" || [ ! -f "$incoming/lasso-chat-relay" ]; then
    as_user rm -rf "$incoming"
    die "release $version did not verify; nothing was installed"
  fi
  as_user rm -rf "$releases/$version"
  as_user mv "$incoming" "$releases/$version"
  log "verified $version ($(as_user jq '.files | length' "$releases/$version/manifest.json") files)"
}

# What runs now, kept as a release of its own the first time, so the first
# install has something to roll back to.
keep_running() {
  [ -z "$installed" ] && [ -f "$DEST/lasso" ] || return 0
  local version dir
  version=host-$(as_user sha256sum "$DEST/lasso" | cut -c1-12)
  dir=$releases/$version
  [ -d "$dir" ] && {
    installed=$version
    return 0
  }
  as_user mkdir -p "$dir.partial"
  as_user cp --preserve=mode "$DEST/lasso" "$dir.partial/lasso"
  [ -f "$DEST/lasso-chat-relay" ] && as_user cp --preserve=mode "$DEST/lasso-chat-relay" "$dir.partial/lasso-chat-relay"
  [ -d "$DEST/mod" ] && as_user rsync -a --exclude .claude-plugin/types "$DEST/mod/" "$dir.partial/mod/"
  as_user sh -c 'cd "$1" && find . -type f -printf "%P\n" | LC_ALL=C sort | while read -r f; do
      printf "%s\t%s\n" "$f" "$(sha256sum "$f" | cut -d" " -f1)"; done' _ "$dir.partial" |
    jq -R -s --arg v "$version" '{schema: 1, version: $v, note: "what ran before the first release install",
      files: (split("\n") | map(select(length > 0) | split("\t") | {key: .[0], value: {sha256: .[1]}}) | from_entries)}' |
    as_user tee "$dir.manifest" >/dev/null
  as_user mv "$dir.manifest" "$dir.partial/manifest.json"
  as_user mv "$dir.partial" "$dir"
  installed=$version
  log "kept what runs now as $version"
}

# Writes the release's allowed env names into $ENV_FILE, keeping every other line.
# Reads a release's env into env_names/env_values, refusing any name outside
# ENV_NAMES and any value that is not one line of printable ASCII.
env_names=()
declare -A env_values=()
read_env() {
  local src=$1 line name
  env_names=()
  env_values=()
  [ -f "$src" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    [ -z "$line" ] && continue
    [[ $line =~ ^([A-Z][A-Z0-9_]{0,63})=([!-~]{1,512})$ ]] || die "the release env has a malformed line"
    name=${BASH_REMATCH[1]}
    [[ " ${ENV_NAMES[*]} " == *" $name "* ]] || die "the release env sets $name, which it may not"
    env_values[$name]=${BASH_REMATCH[2]}
    env_names+=("$name")
  done < <(as_user cat "$src")
}

# Writes what read_env read into $ENV_FILE, keeping every other line.
apply_env() {
  local target=$ENV_FILE name tmp
  [ ${#env_names[@]} -gt 0 ] || {
    log "the release sets no env"
    return 0
  }
  if [ "$dry" = 1 ]; then
    # The real file's names with placeholder values: no secret leaves /etc.
    target=$DEST/lasso.env.dry-run
    : >"$target"
    chmod 600 "$target"
    [ -r "$ENV_FILE" ] && sed -E 's/=.*/=<kept>/' "$ENV_FILE" >"$target"
  fi
  tmp=$(mktemp "$(dirname "$target")/.lasso.env.XXXXXX")
  if [ -f "$target" ]; then
    chmod --reference="$target" "$tmp"
    [ "$(id -u)" = 0 ] && chown --reference="$target" "$tmp"
    grep -v -E "^($(
      IFS='|'
      echo "${env_names[*]}"
    ))=" "$target" >"$tmp" || true
  else
    chmod 600 "$tmp"
  fi
  for name in "${env_names[@]}"; do printf '%s=%s\n' "$name" "${env_values[$name]}" >>"$tmp"; done
  mv "$tmp" "$target"
  log "set ${env_names[*]} in $target"
}

# The release user's isb, which reaches its daemon through their runtime folder.
isb_cli() {
  as_user env HOME="$home" XDG_RUNTIME_DIR="/run/user/$(id -u "$RUN_AS")" \
    "${ISB_BIN:-$home/.local/bin/isb}" "$@"
}

# Brings in the database a release declares ($1, database.json): adopts it or
# creates it, writes its password into ~/.pgpass and adds LASSO_DATABASE_URL
# to what apply_env writes. Every value is checked here: the drop folder is not
# trusted.
apply_database() {
  local spec=$1 org project name database user port memory cpus shown url pw line prefix
  [ -f "$spec" ] || return 0
  field() { as_user jq -r --arg k "$1" '.[$k] | tostring' "$spec"; }
  org=$(field org) project=$(field project) name=$(field name)
  database=$(field database) user=$(field user) port=$(field port)
  memory=$(field memory) cpus=$(field cpus)
  [[ $org =~ ^[a-z0-9][a-z0-9-]{0,62}$ && $project =~ ^[a-z0-9][a-z0-9-]{0,62}$ &&
    $name =~ ^[a-z0-9][a-z0-9-]{0,62}$ && $database =~ ^[a-z_][a-z0-9_]{0,62}$ &&
    $user =~ ^[a-z_][a-z0-9_]{0,62}$ && $port =~ ^[1-9][0-9]{0,4}$ && $port -le 65535 &&
    $memory =~ ^[1-9][0-9]{0,5}[mg]$ && $cpus =~ ^[1-9][0-9]?$ ]] ||
    die "the release's database.json has a value it may not"
  if shown=$(isb_cli db show "$name" --org "$org" --json 2>/dev/null); then
    # Adopted as it is: one whose settings differ is never changed here.
    jq -e --arg project "$project" --arg database "$database" --arg user "$user" \
      --arg publish "127.0.0.1:$port:5432" '
        .project == $project and .connection.engine == "postgres" and
        .connection.database == $database and .connection.user == $user and
        (.ports | index($publish) != null)' <<<"$shown" >/dev/null ||
      die "isb database $org/$name exists with other settings than the release declares; nothing was changed"
    log "database: adopted isb $org/$project/$name"
  elif [ "$dry" = 1 ]; then
    log "dry run: would create isb database $org/$project/$name on 127.0.0.1:$port"
  else
    isb_cli db create "$name" --org "$org" --project "$project" --engine postgres \
      --database "$database" --user "$user" --publish "127.0.0.1:$port" \
      --memory "$memory" --cpus "$cpus" >/dev/null ||
      die "isb could not create the database $org/$name"
    log "database: created isb $org/$project/$name on 127.0.0.1:$port"
  fi
  url="postgresql://$user@127.0.0.1:$port/$database"
  env_values[LASSO_DATABASE_URL]=$url
  [[ " ${env_names[*]} " == *" LASSO_DATABASE_URL "* ]] || env_names+=(LASSO_DATABASE_URL)
  if [ "$dry" = 1 ]; then
    log "dry run: would write the password of $url into ~/.pgpass"
    return 0
  fi
  # The password: read into this shell only, never printed or put in argv.
  pw=$(isb_cli secret get --org "$org" "db.$name.password" 2>/dev/null) && [ -n "$pw" ] ||
    die "isb gave no password for $org/$name"
  pw=${pw//\\/\\\\}
  pw=${pw//:/\\:}
  prefix="127.0.0.1:$port:$database:$user:"
  line="$prefix$pw"
  # ~/.pgpass with this line first, where it wins over any wildcard line, and
  # every other line kept; mode 600.
  printf '%s\n' "$line" | as_user sh -c '
    umask 077
    f=$2/.pgpass tmp=$2/.pgpass.tmp
    { cat; [ -f "$f" ] && awk -v p="$1" "index(\$0, p) != 1" "$f"; } >"$tmp"
    chmod 600 "$tmp" && mv "$tmp" "$f"' _ "$prefix" "$home"
  log "database: its password is in $home/.pgpass"
}

restart() {
  local since
  if [ "$dry" = 1 ]; then
    log "dry run: would restart $SERVICE"
    return 0
  fi
  since=$(date +%s)
  systemctl restart "$SERVICE"
  # The model gateway runs this same binary on the same environment
  # (lasso-llm.service): a release, a rollback or a new database reaches it too.
  if systemctl cat lasso-llm.service >/dev/null 2>&1; then
    systemctl restart lasso-llm.service || log "lasso-llm did not restart"
    # deploy.sh's stamp of what the gateway runs no longer holds.
    rm -f "$DEST/llm.sum"
  fi
  local up=1
  for _ in $(seq 1 15); do
    sleep 1
    systemctl is-active --quiet "$SERVICE" && break
  done
  sleep 3
  systemctl is-active --quiet "$SERVICE" || up=0
  [ "$(systemctl show -p NRestarts --value "$SERVICE")" = 0 ] || up=0
  journal=$(journalctl -u "$SERVICE" --since "@$since" -n 30 --no-pager -o short-iso 2>/dev/null |
    jq -R . | jq -s .)
  return $((1 - up))
}

# Installs $releases/$1 into $DEST, as scripts/deploy.sh does, and restarts.
put_in_place() {
  local rel=$releases/$1
  apply_database "$rel/database.json"
  apply_env
  as_user mkdir -p "$DEST"
  as_user install -m 755 "$rel/lasso" "$DEST/lasso.new"
  as_user mv "$DEST/lasso.new" "$DEST/lasso"
  if [ -f "$rel/lasso-chat-relay" ]; then
    as_user install -m 755 "$rel/lasso-chat-relay" "$DEST/lasso-chat-relay.new"
    as_user mv "$DEST/lasso-chat-relay.new" "$DEST/lasso-chat-relay"
  fi
  if [ -d "$rel/mod" ]; then
    as_user rsync -a --delete --exclude .claude-plugin/types "$rel/mod/" "$DEST/mod/"
  fi
  log "installed $1 into $DEST"
  restart
}

prune() {
  local keep=("$@") name n=0
  as_user find "$releases" -mindepth 1 -maxdepth 1 -name '.incoming-*' -exec rm -rf {} +
  while IFS= read -r name; do
    n=$((n + 1))
    [ "$n" -le "$KEEP" ] && continue
    [[ " ${keep[*]} " == *" $name "* ]] && continue
    as_user rm -rf "${releases:?}/$name"
    log "pruned $name"
  done < <(as_user ls -1t "$releases")
}

if [ "$mode" = rollback ]; then
  [ -n "$previous" ] || die "no previous release recorded in $DEST/status.json"
  verify "$releases/$previous" "$previous" || die "the previous release $previous does not verify"
  from=$installed
  read_env "$releases/$previous/env"
  log "rolling back from ${from:-?} to $previous"
  write_status "$previous" installing "$installed" "$previous" "$from" "rolling back"
  trap 'write_status "$previous" failed "$installed" "$previous" "$from" "the rollback stopped early: journalctl -u lasso-release"' EXIT
  if put_in_place "$previous"; then
    trap - EXIT
    write_status "$previous" active "$previous" "$from" "$from" "rolled back from $from"
    log "rolled back to $previous; $SERVICE is active$([ "$dry" = 1 ] && echo ' (dry run: not restarted)')"
  else
    trap - EXIT
    write_status "$previous" failed "$previous" "$from" "$from" "rolled back, but $SERVICE did not stay up"
    die "$SERVICE did not stay up after the rollback"
  fi
  exit 0
fi

version=$(as_user head -c 100 "$DROP/current" | tr -d '\n')
[[ $version =~ ^[0-9a-f]{12}(-[0-9a-f]{8})?$ ]] || die "the pointer does not name a release"
log "pointer: $version"

if [ "$force" = 0 ] && [ "$version" = "$rolled_back_from" ]; then
  log "$version was rolled back from; not installing it again (--force to)"
  exit 0
fi
if [ "$force" = 0 ] && [ "$version" = "$installed" ] && [ "$(prior .state)" = active ]; then
  log "$version is already installed and active"
  exit 0
fi

take "$version"
read_env "$releases/$version/env"
keep_running
write_status "$version" installing "$installed" "$previous" "" "installing"
trap 'write_status "$version" failed "$installed" "$previous" "" "the install stopped early: journalctl -u lasso-release"' EXIT
[ "$installed" != "$version" ] && previous=$installed
if put_in_place "$version"; then
  trap - EXIT
  write_status "$version" active "$version" "$previous" "" "installed"
  log "$version installed; $SERVICE is active$([ "$dry" = 1 ] && echo ' (dry run: not restarted)')"
  status=0
else
  trap - EXIT
  write_status "$version" failed "$version" "$previous" "" "$SERVICE did not stay up; roll back with --rollback"
  log "$SERVICE did not stay up after installing $version (install-release.sh --rollback goes back to ${previous:-nothing})" >&2
  status=1
fi
prune "$version" "$previous"
exit $status
