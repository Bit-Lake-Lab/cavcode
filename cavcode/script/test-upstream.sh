#!/usr/bin/env bash
# Runs upstream's own test suites with CavCode's changes switched off (CAVCODE_LOCK=off, see cavcode/src/lock/switch.ts)
# and compares the failing tests with cavcode/test/upstream-known-failures.txt. Exit 1 when a test that is not on that
# list fails. Usage: cavcode/script/test-upstream.sh [out-dir] [package...]
set -uo pipefail
root=$(git rev-parse --show-toplevel)
out=${1:-$root/.cavcode-test}
shift || true
mkdir -p "$out"
cd "$root"
if [ "$#" -gt 0 ]; then packages=("$@"); else
  packages=()
  for manifest in packages/*/package.json; do
    dir=$(dirname "$manifest")
    if bun -e "process.exit(require('./$manifest').scripts?.test ? 0 : 1)" 2>/dev/null; then packages+=("$(basename "$dir")"); fi
  done
fi
for package in "${packages[@]}"; do
  start=$(date +%s)
  (cd "packages/$package" && CAVCODE_LOCK=off CI=1 nice bun run test) >"$out/$package.log" 2>&1
  code=$?
  echo "$package: exit $code ($(( $(date +%s) - start ))s)"
done
# "(fail) suite > test [1.23ms]" -> "package: suite > test"
for package in "${packages[@]}"; do
  grep -a "^(fail)" "$out/$package.log" | sed -E "s/^\(fail\) //; s/ \[[0-9.]+ ?m?s\]$//; s/^/$package: /"
done | sort -u >"$out/failures.txt"
known="$root/cavcode/test/upstream-known-failures.txt"
grep -v '^#' "$known" 2>/dev/null | sed '/^$/d' | sort -u >"$out/known.txt"
comm -23 "$out/failures.txt" "$out/known.txt" >"$out/new-failures.txt"
echo "failing: $(wc -l <"$out/failures.txt" | tr -d ' '), not on the known list: $(wc -l <"$out/new-failures.txt" | tr -d ' ')"
if [ -s "$out/new-failures.txt" ]; then cat "$out/new-failures.txt"; exit 1; fi
