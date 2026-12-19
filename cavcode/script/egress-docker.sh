#!/usr/bin/env bash
# Installs a built release in a Linux container and runs CavCode there with a logging DNS resolver, so every host the
# program and its runtime look up is recorded (FORK.md §3.4):
#
#   cavcode/script/egress-docker.sh <arm64|amd64> <account dir> [--model <id>] [--models-dir <host dir>]
#
# <account dir> holds account.json and device.json (cavcode/script/login-throwaway.ts). The release is installed with
# install.sh from a local copy: start `bun cavcode/script/serve-assets.ts dist/cavcode/assets --host 0.0.0.0` first.
# --models-dir keeps downloaded models between runs. The run fails if a lookup falls outside the allowed hosts.
set -uo pipefail
arch=${1:?arm64 or amd64}
account=$(cd "${2:?account dir}" && pwd)
shift 2
model=""
models=""
while [ $# -gt 0 ]; do
  case "$1" in
    --model) model=$2; shift 2 ;;
    --models-dir) models=$2; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
port=${SERVE_PORT:-18787}
mounts=(-v "$account:/account:ro")
if [ -n "$models" ]; then mkdir -p "$models" && mounts+=(-v "$(cd "$models" && pwd):/models"); fi
log=$(mktemp -d)

docker run --rm --platform "linux/$arch" --add-host host.docker.internal:host-gateway \
  -e MODEL="$model" -e PORT="$port" -e MODELS="${models:+/models}" "${mounts[@]}" -v "$log:/out" \
  debian:bookworm-slim bash -c '
set -u
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null && apt-get install -y -qq curl ca-certificates dnsmasq python3 git procps >/dev/null || exit 10
CAVCODE_API_URL=http://host.docker.internal:$PORT bash -c "curl -fsSL \$CAVCODE_API_URL/v1/products/cavcode/install.sh | bash" > /out/install.log 2>&1 || { cat /out/install.log; exit 11; }
export PATH=$HOME/.cavcode/bin:$PATH
cavcode --version | tee /out/version.txt
# From here on every lookup goes through dnsmasq, which logs it.
dnsmasq --log-queries --log-facility=/out/dns.log --server=1.1.1.1 --listen-address=127.0.0.1 --bind-interfaces --no-resolv
echo "nameserver 127.0.0.1" > /etc/resolv.conf
mkdir -p $HOME/.local/share/cavcode && cp /account/account.json /account/device.json $HOME/.local/share/cavcode/
[ -n "$MODELS" ] && export CAVCHAT_RUNTIME_DIR=$MODELS
cavcode whoami
cavcode models --all | tee /out/models.txt
if [ -z "$MODEL" ]; then MODEL=$(awk "/recommended/ {print \$1; exit}" /out/models.txt); fi
[ -n "$MODEL" ] || MODEL=$(awk "NR>1 && \$1 ~ /^[a-z0-9]/ {print \$1; exit}" /out/models.txt)
echo "model: $MODEL"
cavcode models pull "$MODEL" > /out/pull.log 2>&1; echo "pull exit $?"
tail -n 2 /out/pull.log
cavcode models use "$MODEL"
mkdir -p /work && cd /work && git init -q .
start=$(date +%s)
timeout 3600 cavcode run --auto "Create a file named hello.py that prints the result of 21 * 2, then run it with python3." > /out/run.log 2>&1; echo "run exit $? ($(( $(date +%s) - start )) s)"
tail -n 5 /out/run.log
[ -f hello.py ] && echo "hello.py prints: $(python3 hello.py)"
cavcode service stop >/dev/null 2>&1
pkill -f cavs-mesh
true
'
echo "== lookups (all in $log/dns.log)"
allowed='^(cavchat-api\.bitlakelab\.com|cavchat-models\.bitlakelab\.com|identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com|[a-z0-9.-]+\.r2\.cloudflarestorage\.com|[a-z0-9.-]+\.r2\.dev|registry\.npmjs\.org)$'
grep -oE 'query\[[A-Z]+\] [^ ]+' "$log/dns.log" | awk '{print $2}' | sort | uniq -c
outside=$(grep -oE 'query\[[A-Z]+\] [^ ]+' "$log/dns.log" | awk '{print $2}' | sort -u | grep -vE "$allowed")
if [ -n "$outside" ]; then
  echo "Lookups outside the allowed hosts:"
  echo "$outside"
  exit 1
fi
echo "Every lookup was an allowed host."
