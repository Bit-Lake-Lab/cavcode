# CavCode 0.1.0: command-line reference

The exact user-facing surface of CavCode 0.1.0, for the documentation on the
website. CavCode is built on [opencode](https://opencode.ai) 2.6.4; everything
not listed here (agents, tools, sessions, MCP, the interface) works as in
opencode.

## Install

| Platform     | Command                                                          |
| ------------ | ---------------------------------------------------------------- |
| macOS, Linux | `curl -fsSL https://cavchat.bitlakelab.com/code/install \| bash` |
| Windows      | `irm https://cavchat.bitlakelab.com/code/install.ps1 \| iex`     |

`install.sh` options, passed after `bash -s --`
(`curl -fsSL https://cavchat.bitlakelab.com/code/install | bash -s -- --version 0.1.0`):

| Option             | Effect                                                           |
| ------------------ | ---------------------------------------------------------------- |
| `--version <v>`    | Install that version instead of the latest (`0.1.0` or `v0.1.0`) |
| `--no-modify-path` | Do not add the install directory to a shell startup file         |
| `-h`, `--help`     | Print the usage                                                  |

`install.ps1` parameters, for
`& ([scriptblock]::Create((irm https://cavchat.bitlakelab.com/code/install.ps1))) -Version 0.1.0`:
`-Version <v>` and `-NoModifyPath`.

Installer environment variables: `CAVCODE_INSTALL_DIR` (default
`~/.cavcode/bin`, `%USERPROFILE%\.cavcode\bin` on Windows), `CAVCODE_VERSION`
(Windows only, same as `-Version`).

What the installer does: picks the build for the OS and CPU (Apple silicon
under Rosetta counts as arm64; Windows on Arm gets the x64 build), checks it
against the release's `SHA256SUMS`, installs `cavcode` and `cavs-mesh` with
`LICENSE`, `LICENSE.opencode` and `NOTICE` into the install directory, removes
the macOS download quarantine (Windows: `Unblock-File`), and adds the directory
to `PATH` (the first of fish, zsh, bash, `.profile` that matches the shell; on
Windows the user `Path`). The line it adds ends with `# cavcode: .cavcode/bin`.
Linux needs glibc (musl distributions such as Alpine are refused with a
message).

## Commands

| Command                                                                        | What it does                                                                                                                                                         |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cavcode [<directory>]`                                                        | Start the interface (flags: `--continue`/`-c`, `--session`/`-s <id>`, `--prompt`/`-p <text>`, `--auto`)                                                              |
| `cavcode run "<message>"`                                                      | Run one prompt without the interface (`--auto` approves permissions that are not denied; `--model`, `--agent`, `--continue`, `--session`, `--file`, `--format json`) |
| `cavcode login [--no-browser]`                                                 | Sign in with your CavChat account. Prints a code and a link; `--no-browser` only prints them                                                                         |
| `cavcode logout`                                                               | Sign out on this computer                                                                                                                                            |
| `cavcode whoami`                                                               | Show the signed-in account                                                                                                                                           |
| `cavcode models [--all] [--json]`                                              | List the models this computer can run (`--all`: also those that need more memory)                                                                                    |
| `cavcode models pull <id>`                                                     | Download a model (the first one becomes the default)                                                                                                                 |
| `cavcode models use <id>`                                                      | Make a downloaded model the default                                                                                                                                  |
| `cavcode models rm <id>`                                                       | Delete a downloaded model (alias `remove`)                                                                                                                           |
| `cavcode remote on`                                                            | Let the CavChat apps of your account reach this computer; run in a project folder, it also offers that project to the apps                                           |
| `cavcode remote off`                                                           | Turn remote access off and disconnect every device                                                                                                                   |
| `cavcode remote status`                                                        | Show remote access, this computer's key fingerprint and the connected devices with theirs                                                                            |
| `cavcode upgrade [<version>]`                                                  | Install the latest (or that) release. Alias `update`                                                                                                                 |
| `cavcode uninstall [--purge] [-f]`                                             | Remove CavCode, keeping sessions, settings, the account and models unless `--purge`; `-f` skips the confirmation                                                     |
| `cavcode debug paths`                                                          | Show the data, config, cache and state directories                                                                                                                   |
| `cavcode mcp list \| add \| auth \| logout`                                    | MCP servers, as in opencode                                                                                                                                          |
| `cavcode session list \| delete \| export \| import`                           | Sessions, as in opencode                                                                                                                                             |
| `cavcode service start \| stop \| restart \| status`                           | The background server the interface and remote access use                                                                                                            |
| `cavcode stats`, `cavcode mini`, `cavcode acp`, `cavcode serve`, `cavcode api` | As in opencode                                                                                                                                                       |

`cavcode run`, `cavcode remote on` and the interface need a signed-in account
(once; after that local work needs no network). `cavcode models` works
without one.

Not in CavCode: `cavcode auth` (provider logins), `cavcode plugin`, `cavcode
pair`, `cavcode machine`, `cavcode github`, `cavcode web`.

## In the interface

| Slash command                             | What it does                                                       |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `/download` (aliases `/catalog`, `/pull`) | Download, list and delete models (ctrl+d deletes)                  |
| `/models`                                 | Switch between downloaded models (opencode's)                      |
| `/remote`                                 | Turn remote access on or off, see the devices and key fingerprints |
| `/account` (aliases `/login`, `/logout`)  | Account menu: remote access, models, account page, help, sign out  |

`/connect`, `/usage` and `/pair` are not available. The home screen footer
shows the account (`● name@example.com` or `○ not signed in`) and
`no model · /download` until a model is downloaded. With remote access on,
both footers show `◉ Remote on` (`◉ Remote on · 2 devices`).

## Remote access and key fingerprints

Remote access is off until you turn it on. The key exchange goes through the
CavChat relay; this version trusts the relay for it and shows fingerprints so
you can compare:

- `cavcode remote status` prints `Key fingerprint: b1e0 eb52 6838 5d58 (the
CavChat app shows the same)`: this computer's key, which the app shows in
  the computer's details.
- When a device connects, the interface shows a toast
  `<device> connected to this computer (key 0462 4714 32d8 fd70)` with the
  device's key, and `remote status` lists each device with its key under
  `KEY`.
- A fingerprint is the first 8 bytes of SHA-256 of the raw public key, in
  lowercase hex, in four groups joined by spaces, exactly as the apps show it
  (`cavcode/docs/remote-api.md` §2.7).

## Settings

There is no project configuration file in 0.1.0 (no `cavcode.json` in the
project, no `.cavcode/` directory). CavCode keeps its own settings in
`~/.config/cavcode/cavcode.json`, written by the commands above, not meant for
editing by hand:

| Key              | Set by                                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `model`          | `cavcode models use`, the first download                                                                         |
| `remote.enabled` | `cavcode remote on/off`, `/remote`                                                                               |
| `remote.name`    | not set by any command in 0.1.0; when present, the name the apps show for this computer (default: the host name) |

opencode's configuration files (`opencode.json` in `~/.config/cavcode/` or in
a project) still configure MCP servers, agents, permissions and formatters as
in opencode. Provider, model-catalog and plugin entries have no effect:
CavCode uses only the models downloaded through it and loads no external
plugins.

## Environment variables

| Variable                         | Effect                                                                   |
| -------------------------------- | ------------------------------------------------------------------------ |
| `CAVCODE_MODELS_DIR`             | Where downloaded models are kept (default `~/.local/share/cavcode/mesh`) |
| `CAVCODE_REMOTE=0`               | Keeps remote access off whatever the setting says                        |
| `CAVCODE_DISABLE_UPDATE_CHECK=1` | No "new version" notice                                                  |
| `CAVCODE_INSTALL_DIR`            | Install directory for the installer and `cavcode upgrade`                |

## Paths

| What                             | macOS and Linux                                                | Windows                                   |
| -------------------------------- | -------------------------------------------------------------- | ----------------------------------------- |
| Program                          | `~/.cavcode/bin`                                               | `%USERPROFILE%\.cavcode\bin`              |
| Data (sessions, account, models) | `~/.local/share/cavcode`                                       | `%USERPROFILE%\.local\share\cavcode`      |
| Models                           | `~/.local/share/cavcode/mesh`                                  | `%USERPROFILE%\.local\share\cavcode\mesh` |
| Settings                         | `~/.config/cavcode`                                            | `%USERPROFILE%\.config\cavcode`           |
| Cache                            | `~/.cache/cavcode`                                             | `%USERPROFILE%\.cache\cavcode`            |
| State and logs                   | `~/.local/state/cavcode`, logs in `~/.local/share/cavcode/log` | the same under `%USERPROFILE%`            |

`cavcode debug paths` prints them for the current user.

## Messages

| Situation                                                    | What CavCode says                                                                                                              |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Not signed in (CLI)                                          | `Sign in first with: cavcode login`                                                                                            |
| Not signed in (interface)                                    | dialog `CavCode needs your account` with `Sign in` / `Quit CavCode`                                                            |
| Session ended from the account page or "sign out everywhere" | `This CavCode session was signed out from your account. Sign in again with: cavcode login`                                     |
| The same, seen by remote access                              | `remote status`: `Remote access: on, but signed out: sign in with cavcode login`; `/remote`: `On · signed out`                 |
| No model downloaded (prompt)                                 | `No model is installed. Download one with /download in CavCode, or: cavcode models pull <id> (list them with: cavcode models)` |
| No model downloaded (first run of the interface)             | dialog `Download a model to start` with the recommended model first                                                            |
| No model fits this computer                                  | `No models are available for this computer yet.`                                                                               |

## Signing

0.1.0 has no publisher certificates. macOS binaries are signed ad hoc and not
notarized (the installer removes the quarantine; unpacking by hand needs
`xattr -d com.apple.quarantine cavcode cavs-mesh`). Windows binaries are
unsigned (the installer unblocks them; SmartScreen may still ask).
