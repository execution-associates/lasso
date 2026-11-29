#!/usr/bin/env bash
# Installs the host side of lasso-next's Alchemy deploys, as root:
#
#   /usr/local/lib/lasso-next/install-release.sh   root's own copy of the installer
#   /etc/lasso-next-release.conf                   where the drop folder is, and whose it is
#   /etc/systemd/system/lasso-next-release.path    watches <drop>/current
#   /etc/systemd/system/lasso-next-release.service runs the installer
#
#   /etc/systemd/system/lasso-next.service         lasso itself, with --service only
#
#   sudo deploy/host/install-host.sh [--drop DIR] [--user NAME] [--no-enable] [--service]
#   sudo deploy/host/install-host.sh --uninstall
#
# The drop folder defaults to ~/.local/share/lasso-next-drop of the release
# user, the default of deploy.env's LASSO_RELEASE_DROP; pass --drop with the
# same value when deploy.env sets another. It is never inside a checkout (an
# agent's worktree cleanup would take the releases with it) and never inside
# ~/.local/share/lasso-next, where the installer keeps its verified copies.
# Run it again after changing install-release.sh or the drop folder: the
# units and the installer are copies. Enabling the path unit installs nothing
# by itself; the next pointer change does.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
drop=
# The user lasso runs as: the one who ran sudo, or --user.
user=${SUDO_USER:-}
enable=1
uninstall=0
service=0
while [ $# -gt 0 ]; do
  case $1 in
    --drop)
      drop=$2
      shift
      ;;
    --user)
      user=$2
      shift
      ;;
    --no-enable) enable=0 ;;
    --service) service=1 ;;
    --uninstall) uninstall=1 ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
  shift
done
[ "$(id -u)" = 0 ] || {
  echo "run with sudo" >&2
  exit 1
}
[ -n "$user" ] && [ "$user" != root ] || {
  echo "name the user lasso runs as: run it with sudo from that user, or pass --user NAME" >&2
  exit 2
}

units=/etc/systemd/system
if [ "$uninstall" = 1 ]; then
  systemctl disable --now lasso-next-release.path 2>/dev/null || true
  rm -f "$units/lasso-next-release.path" "$units/lasso-next-release.service" \
    /etc/lasso-next-release.conf /usr/local/lib/lasso-next/install-release.sh
  rmdir /usr/local/lib/lasso-next 2>/dev/null || true
  systemctl daemon-reload
  echo "removed the lasso-next release units and installer"
  exit 0
fi

home=$(getent passwd "$user" | cut -d: -f6)
[ -n "$home" ] || {
  echo "no home for $user" >&2
  exit 2
}
drop=${drop:-$home/.local/share/lasso-next-drop}
case $drop in /*) ;; *)
  echo "--drop must be absolute" >&2
  exit 2
  ;;
esac
case ${drop%/}/ in "$home/.local/share/lasso-next/"*)
  echo "--drop must be outside $home/.local/share/lasso-next, where the installer keeps its verified copies" >&2
  exit 2
  ;;
esac
runuser -u "$user" -- mkdir -p "$drop"

install -d -o root -g root -m 755 /usr/local/lib/lasso-next
install -o root -g root -m 755 "$here/install-release.sh" /usr/local/lib/lasso-next/install-release.sh
printf 'DROP=%q\nRUN_AS=%q\n' "$drop" "$user" >/etc/lasso-next-release.conf.new
chmod 644 /etc/lasso-next-release.conf.new
mv /etc/lasso-next-release.conf.new /etc/lasso-next-release.conf
sed "s|@DROP@|$drop|g" "$here/lasso-next-release.path.in" >"$units/lasso-next-release.path"
install -o root -g root -m 644 "$here/lasso-next-release.service" "$units/lasso-next-release.service"
chmod 644 "$units/lasso-next-release.path"
verify=("$units/lasso-next-release.path" "$units/lasso-next-release.service")
if [ "$service" = 1 ]; then
  # lasso itself. Its settings stay in /etc/lasso-next.env, which this never writes.
  uid=$(id -u "$user")
  sed -e "s|@USER@|$user|g" -e "s|@HOME@|$home|g" -e "s|@UID@|$uid|g" \
    "$here/lasso-next.service.in" >"$units/lasso-next.service.new"
  chmod 644 "$units/lasso-next.service.new"
  mv "$units/lasso-next.service.new" "$units/lasso-next.service"
  verify+=("$units/lasso-next.service")
fi
systemd-analyze verify "${verify[@]}"
systemctl daemon-reload
if [ "$enable" = 1 ]; then
  systemctl enable --now lasso-next-release.path
fi
echo "installed: drop folder $drop, release user $user, path unit $(systemctl is-active lasso-next-release.path)"
