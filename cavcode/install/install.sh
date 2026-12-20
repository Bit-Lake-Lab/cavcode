#!/usr/bin/env bash
# CavCode installer for macOS and Linux: https://cavchat.bitlakelab.com/code
# CavCode is built on opencode (https://opencode.ai); this script follows the shape of opencode's installer.
#
#   curl -fsSL https://cavchat.bitlakelab.com/code/install | bash
#   curl -fsSL https://cavchat.bitlakelab.com/code/install | bash -s -- --version 0.1.0
#
# Options: --version <x.y.z>   install that release instead of the latest
#          --no-modify-path    do not link cavcode into a PATH directory or add the install directory to PATH
# Environment: CAVCODE_INSTALL_DIR (default ~/.cavcode/bin), CAVCODE_API_URL (default https://cavchat-api.bitlakelab.com)
set -euo pipefail

api="${CAVCODE_API_URL:-https://cavchat-api.bitlakelab.com}"
api="${api%/}"
install_dir="${CAVCODE_INSTALL_DIR:-$HOME/.cavcode/bin}"
requested=""
modify_path=1

red() { printf '\033[31m%s\033[0m\n' "$*" >&2; }
bold() { printf '\033[1m%s\033[0m\n' "$*"; }
fail() {
  red "Error: $*"
  exit 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || fail "--version needs a value"
      requested="${2#v}"
      shift 2
      ;;
    --version=*)
      requested="${1#--version=}"
      requested="${requested#v}"
      shift
      ;;
    --no-modify-path)
      modify_path=0
      shift
      ;;
    -h | --help)
      sed -n '2,11p' "$0" 2>/dev/null || true
      exit 0
      ;;
    *) fail "Unknown option: $1" ;;
  esac
done

command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v tar >/dev/null 2>&1 || fail "tar is required"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  MINGW* | MSYS* | CYGWIN*) fail "On Windows, run in PowerShell: irm https://cavchat.bitlakelab.com/code/install.ps1 | iex" ;;
  *) fail "Unsupported operating system: $(uname -s)" ;;
esac

case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "Unsupported processor: $(uname -m)" ;;
esac

# A shell running under Rosetta reports x86_64 on an Apple silicon Mac; install the native build.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi

if [ "$os" = linux ]; then
  if [ -f /etc/alpine-release ] || (ldd --version 2>&1 | grep -qi musl); then
    fail "This Linux uses musl (for example Alpine). CavCode needs a glibc-based distribution for now."
  fi
fi

if [ -z "$requested" ]; then
  release_json="$(curl -fsSL "$api/v1/products/cavcode/releases/latest")" || fail "Could not reach the CavCode release server"
  version="$(printf '%s' "$release_json" | sed -n 's/^[^{]*{[^}]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)"
  [ -n "$version" ] || version="$(printf '%s' "$release_json" | grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n1 | sed 's/.*"\([^"]*\)"$/\1/')"
  [ -n "$version" ] || fail "The release server did not say which version is the latest"
else
  version="$requested"
fi

file="cavcode-${version}-${os}-${arch}.tar.gz"
base="$api/v1/products/cavcode/releases/$version"

tmp="$(mktemp -d "${TMPDIR:-/tmp}/cavcode-install.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

bold "Installing CavCode $version ($os-$arch)"
curl -fsSL -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" || fail "CavCode $version was not found"
expected="$(grep " \*\{0,1\}$file\$" "$tmp/SHA256SUMS" | awk '{print $1}' | head -n1)"
[ -n "$expected" ] || fail "CavCode $version has no build for $os-$arch"

curl -fL --progress-bar -o "$tmp/$file" "$base/$file" || fail "The download failed"

if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/$file" | awk '{print $1}')"
else
  actual="$(shasum -a 256 "$tmp/$file" | awk '{print $1}')"
fi
[ "$actual" = "$expected" ] || fail "The download is corrupted (checksum mismatch); try again"

mkdir -p "$tmp/extract"
tar -xzf "$tmp/$file" -C "$tmp/extract"
[ -f "$tmp/extract/cavcode" ] || fail "The archive does not contain cavcode"

mkdir -p "$install_dir"
# A running model runtime or p2p engine is left alone (CavChat or remote access may be using it): the rename below
# keeps its file; the runtime stops by itself once idle and the engine with remote access, and the next start uses the
# new one.
for binary in cavcode cavs-mesh cavchat-p2p; do
  [ -f "$tmp/extract/$binary" ] || continue
  chmod 755 "$tmp/extract/$binary"
  if [ "$os" = darwin ]; then xattr -d com.apple.quarantine "$tmp/extract/$binary" >/dev/null 2>&1 || true; fi
  # Rename over the old file, so a running copy keeps its inode and the swap is atomic.
  cp "$tmp/extract/$binary" "$install_dir/.$binary.new"
  mv -f "$install_dir/.$binary.new" "$install_dir/$binary"
done
for doc in LICENSE LICENSE.opencode NOTICE; do
  [ -f "$tmp/extract/$doc" ] && cp "$tmp/extract/$doc" "$install_dir/$doc"
done

"$install_dir/cavcode" --version >/dev/null 2>&1 || fail "The installed cavcode does not start on this computer"

# A piped installer cannot change the PATH of the terminal that runs it. A link in a directory that is already on that
# PATH (inherited from the user's terminal) makes `cavcode` work at once, there and in every terminal already open.
# Only directories the user can write to without sudo, and never over a `cavcode` that is not ours.
target="$install_dir/cavcode"
linked=""
path_line=""
on_path() {
  case ":$PATH:" in
    *":$1:"*) return 0 ;;
    *) return 1 ;;
  esac
}
if [ "$modify_path" = 1 ]; then
  for dir in "$HOME/.local/bin" "$HOME/bin" /opt/homebrew/bin /usr/local/bin; do
    on_path "$dir" || continue
    case "$dir" in
      "$HOME"/*) [ -d "$dir" ] || mkdir -p "$dir" 2>/dev/null || continue ;;
    esac
    [ -d "$dir" ] && [ -w "$dir" ] || continue
    if [ -L "$dir/cavcode" ]; then
      [ "$(readlink "$dir/cavcode")" = "$target" ] || continue
    elif [ -e "$dir/cavcode" ]; then
      continue
    fi
    ln -sfn "$target" "$dir/cavcode" 2>/dev/null || continue
    linked="$dir/cavcode"
    break
  done
fi

if [ "$modify_path" = 1 ] && [ -z "$linked" ] && ! on_path "$install_dir"; then
  shell_name="$(basename "${SHELL:-sh}")"
  case "$shell_name" in
    fish)
      rc="${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish"
      path_line="fish_add_path $install_dir # cavcode: .cavcode/bin"
      ;;
    zsh)
      rc="${ZDOTDIR:-$HOME}/.zshrc"
      path_line="export PATH=\"$install_dir:\$PATH\" # cavcode: .cavcode/bin"
      ;;
    bash)
      if [ "$os" = darwin ] && [ ! -f "$HOME/.bashrc" ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi
      path_line="export PATH=\"$install_dir:\$PATH\" # cavcode: .cavcode/bin"
      ;;
    *)
      rc="$HOME/.profile"
      path_line="export PATH=\"$install_dir:\$PATH\" # cavcode: .cavcode/bin"
      ;;
  esac
  mkdir -p "$(dirname "$rc")"
  touch "$rc"
  if ! grep -q ".cavcode/bin" "$rc" 2>/dev/null && ! grep -qF "$install_dir" "$rc" 2>/dev/null; then
    printf '\n%s\n' "$path_line" >>"$rc"
    echo "Added $install_dir to PATH in $rc"
  fi
fi

echo
bold "CavCode $version is installed in $install_dir"
[ -z "$linked" ] || echo "Linked $linked"
hash -r 2>/dev/null || true
found="$(command -v cavcode 2>/dev/null || true)"
if [ -n "$found" ] && [ "$found" != "$target" ] && [ "$found" != "$linked" ]; then
  echo "Note: another cavcode comes first on your PATH: $found"
  echo "Run: $target"
elif [ -n "$found" ]; then
  echo "Run: cavcode"
elif [ -n "$path_line" ]; then
  echo "To use it in this terminal now, run: export PATH=\"$install_dir:\$PATH\""
  echo "New terminals find it by themselves. Then run: cavcode"
else
  echo "Run: $target"
fi
echo "CavCode is built on opencode (https://opencode.ai). Docs: https://cavchat.bitlakelab.com/code/docs"
