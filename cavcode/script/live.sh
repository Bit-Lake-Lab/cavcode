#!/bin/sh
# Every live check of CavCode (a real model, a real binary) runs through this script: a throwaway home and a scratch
# project, so nothing CavCode or the model does can reach the real home (~/.claude, ~/.zshrc, ~/.cavcode, the
# account). FORK.md §10.4.
#
#   cavcode/script/live.sh <cavcode binary> <arguments…>
#
# - The home is a new temporary folder, or CAVCODE_LIVE_HOME to reuse one (a scratch home already signed in with
#   script/login-throwaway.ts). The real home is refused.
# - The command runs in <home>/project, a new git repository.
# - Models go to <home>/runtime, a models folder of its own, never the one CavChat shares. Its config.json is copied
#   from the real one when there is one, so models come from the same hub (CAVCODE_HUB_URL still wins). Set
#   CAVCHAT_RUNTIME_DIR to a scratch folder to keep downloads between runs.
# - `uninstall` is refused: it removes the binary's own folder, which for an installed binary is the real
#   ~/.cavcode/bin whatever HOME says.
set -eu

if [ $# -lt 1 ]; then
  echo "usage: cavcode/script/live.sh <cavcode binary> <arguments…>" >&2
  exit 2
fi
binary=$1
shift
case "$binary" in
/*) ;;
*) binary="$(pwd)/$binary" ;;
esac
for argument in "$@"; do
  if [ "$argument" = "uninstall" ]; then
    echo "live.sh: uninstall removes the binary's own folder; run it only on a copy outside ~/.cavcode" >&2
    exit 2
  fi
done

real_home=$HOME
shared=${XDG_DATA_HOME:-$real_home/.local/share}/cavchat/runtime
live=${CAVCODE_LIVE_HOME:-$(mktemp -d "${TMPDIR:-/tmp}/cavcode-live-XXXXXX")}
live=$(cd "$live" && pwd -P)
real=$(cd "$real_home" && pwd -P)
case "$real/" in
"$live"/*)
  echo "live.sh: $live is the real home or holds it" >&2
  exit 2
  ;;
esac

runtime=${CAVCHAT_RUNTIME_DIR:-$live/runtime}
mkdir -p "$runtime"
if [ -d "$shared" ] && [ "$(cd "$runtime" && pwd -P)" = "$(cd "$shared" && pwd -P)" ]; then
  echo "live.sh: $runtime is the shared models folder; use a scratch one" >&2
  exit 2
fi
[ -f "$runtime/config.json" ] || [ ! -f "$shared/config.json" ] || cp "$shared/config.json" "$runtime/config.json"

export HOME="$live" USERPROFILE="$live" ZDOTDIR="$live"
export XDG_DATA_HOME="$live/data" XDG_CONFIG_HOME="$live/config" XDG_STATE_HOME="$live/state" XDG_CACHE_HOME="$live/cache"
export CAVCHAT_RUNTIME_DIR="$runtime" CAVCODE_DISABLE_UPDATE_CHECK=1
unset CAVCODE_MODELS_DIR CAVCODE_INSTALL_DIR

mkdir -p "$live/project"
[ -d "$live/project/.git" ] || git -C "$live/project" init -q
echo "live.sh: home $live, project $live/project, models $runtime" >&2
cd "$live/project"
exec "$binary" "$@"
