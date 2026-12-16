# Sourced by the deploy scripts: reads this install's settings from deploy.env
# into the environment: the one beside this repo's mise.toml, else this host's,
# ~/.config/lasso/deploy.env, which every checkout deploys with and no sandbox
# mounts (deploy.env.example lists every setting). A value may be an op:// reference: `with_secrets cmd…` then runs
# cmd under `op run`, which resolves them, and otherwise runs it as it is.
deploy_env_file=${LASSO_DEPLOY_ENV:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/deploy.env}
[[ -f $deploy_env_file || -n ${LASSO_DEPLOY_ENV:-} ]] ||
  deploy_env_file=${XDG_CONFIG_HOME:-$HOME/.config}/lasso/deploy.env
if [[ -f $deploy_env_file ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$deploy_env_file"
  set +a
fi

# Fails, naming the setting, when one a script needs is not set.
need() {
  local name
  for name in "$@"; do
    if [[ -z ${!name:-} ]]; then
      echo "$name is not set: copy deploy.env.example to deploy.env and fill it in" >&2
      exit 2
    fi
  done
}

# What to put before a command so its op:// references are resolved: `op run
# --` when the environment holds one, nothing otherwise.
secrets_prefix() {
  if [[ $(env) == *=op://* ]]; then echo "op run --"; fi
}

with_secrets() {
  if [[ $(env) == *=op://* ]]; then
    op run -- "$@"
  else
    "$@"
  fi
}
