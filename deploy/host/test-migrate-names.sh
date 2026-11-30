#!/usr/bin/env bash
# Tests migrate-names.sh against real systemd units, with a stand-in for lasso.
# It installs and removes system units and a user's folders, so it runs only as
# root in a throwaway container that has systemd, python3 and curl, never on a
# host that runs lasso:
#
#   deploy/host/test-migrate-names.sh --i-am-in-a-throwaway-container
set -euo pipefail
[ "${1:-}" = --i-am-in-a-throwaway-container ] && [ "$(id -u)" = 0 ] || {
  echo "run as root in a throwaway container, with --i-am-in-a-throwaway-container" >&2
  exit 2
}
if systemctl cat lasso.service >/dev/null 2>&1 || systemctl cat lasso-next.service >/dev/null 2>&1; then
  echo "this machine has a lasso service: not here" >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
migrate=$here/migrate-names.sh
user=lassotest
id "$user" >/dev/null 2>&1 || useradd -m "$user"
home=$(getent passwd "$user" | cut -d: -f6)
share=$home/.local/share
units=/etc/systemd/system
port=18290
failures=0

ok() { printf 'ok    %s\n' "$1"; }
bad() {
  printf 'FAIL  %s\n' "$1"
  failures=$((failures + 1))
}
check() {
  local what=$1
  shift
  if "$@" >/dev/null 2>&1; then ok "$what"; else bad "$what"; fi
}
is_link_to() { [ -L "$1" ] && [ "$(readlink "$1")" = "$2" ]; }
is_real() { [ -e "$1" ] && [ ! -L "$1" ]; }
healthz() { [ "$(curl -s -m 3 "http://127.0.0.1:$port/healthz")" = ok ]; }
as_user() { runuser -u "$user" -- "$@"; }

# Everything any scenario leaves behind.
wipe() {
  systemctl stop lasso.service lasso-next.service lasso-release.path lasso-next-release.path 2>/dev/null || true
  systemctl disable lasso.service lasso-next.service lasso-release.path lasso-next-release.path 2>/dev/null || true
  pkill -u "$user" -f 'tail -f' 2>/dev/null || true
  rm -rf "$units"/lasso*.service "$units"/lasso*.service.d "$units"/lasso*.path \
    /etc/lasso*.env /etc/lasso*-release.conf /usr/local/lib/lasso /usr/local/lib/lasso-next \
    /var/backups/lasso-names* "$home/.lasso" "$share" "$home/.local/bin"
  systemctl daemon-reload
  systemctl reset-failed 2>/dev/null || true
}

# A host as lasso 9.2 left it: the earlier names, the service running.
old_install() {
  wipe
  as_user mkdir -p "$home/.lasso/next/bot-keys" "$share/lasso-next/mod" "$share/lasso-next/releases" \
    "$share/lasso-next-drop" "$home/.local/bin"
  as_user sh -c "echo data > '$home/.lasso/next/lasso.db'; echo key > '$home/.lasso/next/bot-keys/a'"
  # The stand-in: holds lasso.db open where lasso's own rule finds it, and
  # answers /healthz. FAIL_UNDER makes it exit when run from that folder.
  cat >"$share/lasso-next/lasso" <<'PY'
#!/usr/bin/env python3
import http.server, os, sys
here = os.path.dirname(os.path.abspath(sys.argv[0]))
if os.environ.get("FAIL_UNDER") and here.endswith(os.environ["FAIL_UNDER"]):
    sys.exit(1)
if not os.path.isdir(os.environ["LASSO_MOD_DIR"]):
    sys.exit(1)
home = os.path.expanduser("~")
state, earlier = home + "/.lasso/state", home + "/.lasso/next"
if not os.path.exists(state + "/lasso.db") and os.path.exists(earlier + "/lasso.db"):
    state = earlier
db = open(state + "/lasso.db", "a")
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(b"ok")
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", int(os.environ["LASSO_PORT"])), H).serve_forever()
PY
  chmod 755 "$share/lasso-next/lasso"
  printf '#!/bin/sh\necho ask\n' >"$share/lasso-next/lasso-ask"
  chmod 755 "$share/lasso-next/lasso-ask"
  chown -R "$user:" "$share/lasso-next"
  as_user ln -s "$share/lasso-next/lasso-ask" "$home/.local/bin/lasso-ask"
  as_user ln -s /usr/bin/true "$home/.local/bin/unrelated"
  printf 'LASSO_PORT=%s\nLASSO_MOD_DIR=%s/lasso-next/mod\nSECRET_TOKEN=keep-me\n%s' "$port" "$share" "${1:-}" >/etc/lasso-next.env
  chown "root:$user" /etc/lasso-next.env
  chmod 640 /etc/lasso-next.env
  cat >"$units/lasso-next.service" <<EOF
# lasso (next), edited by hand: this line must survive.
[Unit]
Description=lasso (next): the cockpit over herdr-core
[Service]
User=$user
Environment=HOME=$home
EnvironmentFile=/etc/lasso-next.env
ExecStart=$share/lasso-next/lasso
Restart=on-failure
RestartSec=2
[Install]
WantedBy=multi-user.target
EOF
  mkdir -p "$units/lasso-next.service.d"
  printf '[Service]\nEnvironment=FROM_DROPIN=1\n' >"$units/lasso-next.service.d/local.conf"
  install -d /usr/local/lib/lasso-next
  printf '#!/bin/sh\nexit 0\n' >/usr/local/lib/lasso-next/install-release.sh
  chmod 755 /usr/local/lib/lasso-next/install-release.sh
  printf 'DROP=%s\nRUN_AS=%s\nKEEP=5\n' "$share/lasso-next-drop" "$user" >/etc/lasso-next-release.conf
  printf '[Unit]\nDescription=old\n[Path]\nPathChanged=%s/current\nUnit=lasso-next-release.service\n[Install]\nWantedBy=multi-user.target\n' \
    "$share/lasso-next-drop" >"$units/lasso-next-release.path"
  printf '[Unit]\nDescription=old\n[Service]\nType=oneshot\nExecStart=/usr/local/lib/lasso-next/install-release.sh\n' \
    >"$units/lasso-next-release.service"
  systemctl daemon-reload
  systemctl enable --now lasso-next.service lasso-next-release.path >/dev/null 2>&1
  for _ in $(seq 1 20); do healthz && return 0 || sleep 0.5; done
  echo "the stand-in did not start" >&2
  journalctl -u lasso-next -n 20 --no-pager >&2
  exit 1
}

# The host as old_install left it, with lasso running.
expect_old() {
  local why=$1
  check "$why: the earlier service runs and answers" sh -c "systemctl is-active -q lasso-next.service && [ \"\$(curl -s -m 3 http://127.0.0.1:$port/healthz)\" = ok ]"
  check "$why: the earlier service is enabled" test "$(systemctl is-enabled lasso-next.service)" = enabled
  check "$why: the earlier unit is a file again" is_real "$units/lasso-next.service"
  check "$why: its drop-in is back" test -f "$units/lasso-next.service.d/local.conf"
  check "$why: no new unit is left" test ! -e "$units/lasso.service" -a ! -e "$units/lasso-release.path"
  check "$why: state is a folder under its earlier name" is_real "$home/.lasso/next"
  check "$why: no new state folder is left" test ! -e "$home/.lasso/state"
  check "$why: the install folder is back" is_real "$share/lasso-next"
  check "$why: the drop folder is back" is_real "$share/lasso-next-drop"
  check "$why: the env file is back, unchanged" grep -qx "LASSO_MOD_DIR=$share/lasso-next/mod" /etc/lasso-next.env
  check "$why: the env file is a file" is_real /etc/lasso-next.env
  check "$why: the release watch is back" systemctl is-active -q lasso-next-release.path
  check "$why: the installer is back" test -x /usr/local/lib/lasso-next/install-release.sh
  check "$why: the bin link points at the earlier folder" is_link_to "$home/.local/bin/lasso-ask" "$share/lasso-next/lasso-ask"
  check "$why: the data is intact" grep -qx data "$home/.lasso/next/lasso.db"
}

echo "== a move, a second run, a rollback, and a move again"
old_install
check "--check says there is work" sh -c "! '$migrate' --check --user $user"
check "--plan as the user changes nothing" sh -c "runuser -u $user -- bash -s -- --plan --user $user <'$migrate'"
check "the move succeeds" "$migrate" --user "$user"
check "lasso.service runs and answers" sh -c "systemctl is-active -q lasso.service && [ \"\$(curl -s -m 3 http://127.0.0.1:$port/healthz)\" = ok ]"
check "lasso.service is enabled" test "$(systemctl is-enabled lasso.service)" = enabled
check "the unit kept its hand edit, renamed" grep -qx "# lasso, edited by hand: this line must survive." "$units/lasso.service"
check "the unit runs the new path" grep -qx "ExecStart=$share/lasso/lasso" "$units/lasso.service"
check "the drop-in moved" test -f "$units/lasso.service.d/local.conf"
check "state moved" is_real "$home/.lasso/state"
check "the earlier state name is a link" is_link_to "$home/.lasso/next" state
check "the data is intact through both names" sh -c "grep -qx data '$home/.lasso/state/lasso.db' && grep -qx key '$home/.lasso/next/bot-keys/a'"
check "state kept its owner" test "$(stat -c %U "$home/.lasso/state")" = "$user"
check "the install folder moved, the earlier name a link" sh -c "[ ! -L '$share/lasso' ] && [ \"\$(readlink '$share/lasso-next')\" = lasso ]"
check "the drop folder moved, the earlier name a link" is_link_to "$share/lasso-next-drop" lasso-drop
check "the env file moved, the earlier name a link" is_link_to /etc/lasso-next.env lasso.env
check "the env file names the new folder" grep -qx "LASSO_MOD_DIR=$share/lasso/mod" /etc/lasso.env
check "the env file kept its other lines" grep -qx "SECRET_TOKEN=keep-me" /etc/lasso.env
check "the env file kept its owner and mode" test "$(stat -c '%U:%G %a' /etc/lasso.env)" = "root:$user 640"
check "the bin link points at the new folder" is_link_to "$home/.local/bin/lasso-ask" "$share/lasso/lasso-ask"
check "an unrelated bin link is untouched" is_link_to "$home/.local/bin/unrelated" /usr/bin/true
check "the release watch runs under its new name, enabled" sh -c "systemctl is-active -q lasso-release.path && [ \"\$(systemctl is-enabled lasso-release.path)\" = enabled ]"
check "the release watch watches the new drop folder" grep -qx "PathChanged=$share/lasso-drop/current" "$units/lasso-release.path"
check "the release conf moved with its extra setting" sh -c "grep -qx 'DROP=$share/lasso-drop' /etc/lasso-release.conf && grep -qx KEEP=5 /etc/lasso-release.conf"
check "the installer is the new one" test -x /usr/local/lib/lasso/install-release.sh
check "nothing earlier is left in /etc or /usr/local/lib" test ! -e /etc/lasso-next-release.conf -a ! -e /usr/local/lib/lasso-next -a ! -e "$units/lasso-next-release.path"
check "systemctl restart lasso-next still reaches it" sh -c "before=\$(systemctl show -p MainPID --value lasso.service); systemctl restart lasso-next && sleep 2 && [ \"\$(systemctl show -p MainPID --value lasso.service)\" != \"\$before\" ] && systemctl is-active -q lasso-next"
for _ in $(seq 1 20); do healthz && break || sleep 0.5; done
check "--check says there is nothing left" "$migrate" --check --user "$user"
check "a second run does nothing" sh -c "'$migrate' --user $user | grep -q 'nothing to do'"
check "lasso still runs after the second run" healthz
check "the rollback succeeds" "$migrate" --user "$user" --rollback
expect_old "after --rollback"
check "the move succeeds a second time" "$migrate" --user "$user"
check "lasso.service runs after the second move" sh -c "systemctl is-active -q lasso.service && [ \"\$(curl -s -m 3 http://127.0.0.1:$port/healthz)\" = ok ]"

echo "== a new name that is already taken stops the run before it starts"
old_install
as_user mkdir -p "$home/.lasso/state"
pid=$(systemctl show -p MainPID --value lasso-next.service)
check "the run refuses" sh -c "! '$migrate' --user $user"
check "lasso was never stopped" test "$(systemctl show -p MainPID --value lasso-next.service)" = "$pid"
rmdir "$home/.lasso/state"
expect_old "after a refused run"

echo "== another program holding the database: everything is put back"
old_install
as_user sh -c "tail -f '$home/.lasso/next/lasso.db' >/dev/null 2>&1 &"
sleep 1
check "the run fails" sh -c "! '$migrate' --user $user"
pkill -u "$user" -f 'tail -f' || true
expect_old "after a held database"

echo "== lasso not coming back under its new name: everything is put back"
old_install "FAIL_UNDER=/share/lasso
"
check "the run fails" sh -c "! '$migrate' --user $user"
expect_old "after an unhealthy start"

echo "== a host with no release installer and a stopped, disabled service"
old_install
systemctl disable --now lasso-next.service lasso-next-release.path >/dev/null 2>&1
rm -rf "$units"/lasso-next-release.* /etc/lasso-next-release.conf /usr/local/lib/lasso-next "$units/lasso-next.service.d"
systemctl daemon-reload
check "the move succeeds" "$migrate" --user "$user"
check "the service is left stopped and disabled" sh -c "! systemctl is-active -q lasso.service && [ \"\$(systemctl is-enabled lasso.service)\" != enabled ]"
check "no release units appear" test ! -e "$units/lasso-release.path" -a ! -e /usr/local/lib/lasso
check "it starts under its new name" sh -c "systemctl start lasso.service && sleep 2 && [ \"\$(curl -s -m 3 http://127.0.0.1:$port/healthz)\" = ok ]"

wipe
if [ "$failures" = 0 ]; then echo "all passed"; else echo "$failures failed"; fi
exit "$((failures > 0))"
