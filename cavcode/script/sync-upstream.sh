#!/usr/bin/env bash
# Merges an opencode release into the fork (FORK.md §1.5, cavcode/docs/SYNC.md).
#
#   cavcode/script/sync-upstream.sh [<tag>]     merge that upstream tag (default: the newest vX.Y.Z)
#   cavcode/script/sync-upstream.sh --continue  after resolving the files it could not
#   options: --full (also run upstream's test suites)  --accept-locks (record ratchet changes)  --no-build
#
# Upstream conflicts are resolved by rule: pruned paths are deleted again, files we never changed take upstream's
# version, and each hook file takes upstream's version with our small patch re-applied. Only a hook whose patch no
# longer applies is left for a person. Then it runs the checks, and commits the merge on branch sync/<tag>.
set -uo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root" || exit 1
state="$(git rev-parse --git-dir)/cavcode-sync"
full=0
accept=""
build=1
continue=0
tag=""
for arg in "$@"; do
  case "$arg" in
    --continue) continue=1 ;;
    --full) full=1 ;;
    --accept-locks) accept="--accept-locks" ;;
    --no-build) build=0 ;;
    -h | --help)
      sed -n '2,11p' "$0"
      exit 0
      ;;
    -*)
      echo "unknown option $arg" >&2
      exit 2
      ;;
    *) tag="$arg" ;;
  esac
done

say() { printf '\033[1m== %s\033[0m\n' "$*"; }
die() {
  printf '\033[31m%s\033[0m\n' "$*" >&2
  exit 1
}
upstream_tag() { bun -e "console.log(require('./cavcode/package.json').upstream.tag)"; }

want_bun=$(bun -e "console.log(require('./package.json').packageManager.replace('bun@',''))")
have_bun=$(bun --version)
[ "$want_bun" = "$have_bun" ] || die "This repository needs bun $want_bun (found $have_bun): curl -fsSL https://bun.sh/install | bash -s bun-v$want_bun"

if [ "$continue" = 0 ]; then
  [ -z "$(git status --porcelain)" ] || die "The working tree has changes; commit or stash them first."
  git fetch -q upstream --tags || die "Could not fetch the upstream remote (git remote add upstream https://github.com/anomalyco/opencode.git)"
  old=$(upstream_tag)
  if [ -z "$tag" ]; then tag=$(git tag -l 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n1); fi
  git rev-parse -q --verify "refs/tags/$tag" >/dev/null || die "Unknown upstream tag $tag"
  [ "$old" != "$tag" ] || {
    echo "Already at $tag."
    exit 0
  }
  say "Merging upstream $tag into $(git branch --show-current) (fork is at $old)"
  git switch -q -c "sync/$tag" || die "Could not create branch sync/$tag"
  printf '%s %s\n' "$old" "$tag" >"$state"
  git merge -q --no-ff --no-commit "$tag" >/dev/null 2>&1 || true

  say "Re-pruning"
  grep -v '^#' cavcode/prune.txt | sed '/^$/d' | tr '\n' '\0' | xargs -0 git rm -r -f -q --ignore-unmatch -- >/dev/null 2>&1 || true

  say "Resolving conflicts by rule"
  human=()
  patch=$(mktemp)
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if [ "$f" = README.md ] || [ "$f" = NOTICE ]; then
      git checkout -q --ours -- "$f" && git add -- "$f"
      echo "  ours:      $f"
    elif ! git ls-files -u -- "$f" | grep -q '^[0-9]* [0-9a-f]* 3'; then
      git rm -q -f -- "$f"
      echo "  removed:   $f (deleted upstream)"
    elif git diff --quiet "$old" HEAD -- "$f" || [ "$f" = bun.lock ]; then
      git checkout -q --theirs -- "$f" && git add -- "$f"
      echo "  upstream:  $f"
    else
      git diff "$old" HEAD -- "$f" >"$patch"
      git checkout -q --theirs -- "$f" && git add -- "$f"
      if git apply -3 "$patch" >/dev/null 2>&1; then
        git add -- "$f"
        echo "  re-hooked: $f"
      else
        human+=("$f")
        echo "  CONFLICT:  $f"
      fi
    fi
  done < <(git diff --name-only --diff-filter=U)
  rm -f "$patch"

  if [ "${#human[@]}" -gt 0 ]; then
    echo
    say "${#human[@]} hook file(s) need a person"
    for f in "${human[@]}"; do
      echo "--- $f: our change, to re-apply on upstream's new version (intent: cavcode/docs/FORK.md §1.3)"
      git diff "$old" "HEAD" -- "$f" | sed 's/^/    /'
    done
    echo
    echo "Edit each file (keep the // cavcode: markers), git add it, then run: cavcode/script/sync-upstream.sh --continue"
    exit 1
  fi
else
  [ -f "$state" ] || die "No sync in progress."
  read -r old tag <"$state"
  [ -z "$(git diff --name-only --diff-filter=U)" ] || die "Some files still have conflicts: $(git diff --name-only --diff-filter=U | tr '\n' ' ')"
fi

say "Recording upstream $tag"
bun -e "
const fs = require('fs'); const file = 'cavcode/package.json'
const pkg = JSON.parse(fs.readFileSync(file, 'utf8')); pkg.upstream.tag = '$tag'
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n')"
nice bun install >/dev/null || die "bun install failed"
git add -A

failed=()
check() {
  local name=$1
  shift
  say "$name"
  if "$@"; then return 0; fi
  failed+=("$name")
}
check "check-hooks" bun cavcode/script/check-hooks.ts "$tag"
check "check-plugins" bun cavcode/script/check-plugins.ts
for package in cavcode packages/util packages/ai packages/core packages/server packages/tui packages/cli; do
  check "typecheck $package" bash -c "cd $package && nice bun check --no-script >/dev/null 2>&1 || (nice bun check --no-script; exit 1)"
done
check "cavcode tests" bash -c "cd cavcode && CI=1 nice bun run test"
if [ "$full" = 1 ]; then check "upstream tests" cavcode/script/test-upstream.sh; fi
if [ "$build" = 1 ]; then check "build ratchets and smoke" bun cavcode/script/check-build.ts $accept; fi

git add -A
if [ "${#failed[@]}" -gt 0 ]; then
  echo
  say "Merged but not committed; failing: ${failed[*]}"
  echo "Fix them on this branch, then run: cavcode/script/sync-upstream.sh --continue"
  exit 1
fi
git commit -q -m "Merge upstream opencode $tag" -m "Synced from $old with cavcode/script/sync-upstream.sh." || die "commit failed"
rm -f "$state"
say "Done: branch sync/$tag merges opencode $tag. Push it and open a pull request (merge commit, not squash)."
