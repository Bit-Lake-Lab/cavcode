#!/usr/bin/env bash
# Runs upstream's test suites on the fork with the lock off (CAVCODE_LOCK=off restores upstream behaviour), one package
# at a time under nice, and fails only on failures not listed in cavcode/test/upstream-known-failures.txt.
#   cavcode/script/test-upstream.sh [<package> ...]   (default: every package with a test script)
# Do not run it while a dev background service runs: they share the local port 49375.
set -uo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root" || exit 1
packages=("$@")
if [ "${#packages[@]}" -eq 0 ]; then
  for manifest in packages/*/package.json; do
    if bun -e "process.exit(require('./$manifest').scripts?.test ? 0 : 1)" 2>/dev/null; then packages+=("$(basename "$(dirname "$manifest")")"); fi
  done
fi
out=$(mktemp -d)
for p in "${packages[@]}"; do
  start=$(date +%s)
  (cd "packages/$p" && CAVCODE_LOCK=off CI=1 nice bun run test) >"$out/$p.log" 2>&1
  code=$?
  echo "$p: exit $code ($(($(date +%s) - start))s)"
  grep -a "^(fail)" "$out/$p.log" | sed -E "s/^\(fail\) //; s/ \[[0-9.]+ ?m?s\]$//; s/^/$p: /" >>"$out/failures.txt"
  # A suite that died before reporting (crash, timeout of the runner) counts as a failure of the package.
  if [ "$code" != 0 ] && ! grep -aq "^(fail)" "$out/$p.log"; then echo "$p: (suite did not finish)" >>"$out/failures.txt"; fi
done
touch "$out/failures.txt"
sort -u "$out/failures.txt" -o "$out/failures.txt"
grep -v '^#' cavcode/test/upstream-known-failures.txt | sed '/^$/d' | sort -u >"$out/known.txt"
new=$(comm -23 "$out/failures.txt" "$out/known.txt")
if [ -n "$new" ]; then
  echo
  echo "New upstream test failures (logs in $out):"
  echo "$new"
  echo "Re-run a file alone first: the Vcs/Snapshot/service tests time out on a loaded machine."
  exit 1
fi
echo "Upstream tests: no failures beyond the known list ($(wc -l <"$out/failures.txt" | tr -d ' ') known ones seen)."
rm -rf "$out"
