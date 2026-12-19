# CavCode 0.2.1: command-line reference

The exact user-facing surface of CavCode 0.2.1, for the documentation on the
website. CavCode is built on [opencode](https://opencode.ai) 2.6.4; everything
not listed here (agents, tools, sessions, MCP, the interface) works as in
opencode.

## Install

| Platform     | Command                                                          |
| ------------ | ---------------------------------------------------------------- |
| macOS, Linux | `curl -fsSL https://cavchat.bitlakelab.com/code/install \| bash` |
| Windows      | `irm https://cavchat.bitlakelab.com/code/install.ps1 \| iex`     |

`install.sh` options, passed after `bash -s --`
(`curl -fsSL https://cavchat.bitlakelab.com/code/install | bash -s -- --version 0.2.1`):

| Option             | Effect                                                           |
| ------------------ | ---------------------------------------------------------------- |
| `--version <v>`    | Install that version instead of the latest (`0.2.1` or `v0.2.1`) |
| `--no-modify-path` | Do not link `cavcode` into PATH or edit a shell startup file     |
| `-h`, `--help`     | Print the usage                                                  |

`install.ps1` parameters, for
`& ([scriptblock]::Create((irm https://cavchat.bitlakelab.com/code/install.ps1))) -Version 0.2.1`:
`-Version <v>` and `-NoModifyPath`.

Installer environment variables: `CAVCODE_INSTALL_DIR` (default
`~/.cavcode/bin`, `%USERPROFILE%\.cavcode\bin` on Windows), `CAVCODE_VERSION`
(Windows only, same as `-Version`).

What the installer does: picks the build for the OS and CPU (Apple silicon
under Rosetta counts as arm64; Windows on Arm gets the x64 build), checks it
against the release's `SHA256SUMS`, installs `cavcode` and `cavs-mesh` with
`LICENSE`, `LICENSE.opencode` and `NOTICE` into the install directory, removes
the macOS download quarantine (Windows: `Unblock-File`), and makes `cavcode`
a command:

- macOS and Linux: a piped installer cannot change the `PATH` of the terminal
  that runs it, so it links `cavcode` into the first of `~/.local/bin`,
  `~/bin`, `/opt/homebrew/bin` and `/usr/local/bin` that is already on that
  `PATH` and writable without `sudo` (never over a `cavcode` that is not its
  own). `cavcode` then works at once, in that terminal and in every terminal
  already open (a shell that had remembered an old location needs `hash -r`).
  Only when no such directory exists does it add the install directory to the
  first of fish, zsh, bash, `.profile` that matches the shell, once, with a
  line ending in `# cavcode: .cavcode/bin`, and print the `export PATH=…` to
  run in this terminal.
- Windows: it adds the install directory to the user `Path` and puts it first
  in this window's session (`irm | iex` runs there), so `cavcode` works in
  this window at once; windows that were already open need to be reopened.

`cavcode upgrade` keeps the link; `cavcode uninstall` removes it only when it
points to the binary being uninstalled. An upgrade leaves a running model
runtime alone (CavChat may be using it); it stops by itself once idle and the
next one is the new version.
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
| `cavcode models [--all] [--json]`                                              | List the models this computer can run (`--all`: also those that need more memory). A download in progress, started here or in CavChat, shows as `downloading 42%`    |
| `cavcode models pull <id>`                                                     | Download a model (the first one becomes the default). A download of the same model already running, in CavChat for instance, is joined                               |
| `cavcode models use <id>`                                                      | Make a downloaded model the default                                                                                                                                  |
| `cavcode models rm <id> [-f]`                                                  | Delete a downloaded model (alias `remove`). It is removed from CavChat too, so it asks first; `--force`/`-f` skips the question (needed without a terminal)          |
| `cavcode remote on`                                                            | Let the CavChat apps of your account reach this computer; run in a project folder, it also offers that project to the apps                                           |
| `cavcode remote off`                                                           | Turn remote access off and disconnect every device                                                                                                                   |
| `cavcode remote status`                                                        | Show remote access, this computer's key fingerprint and the connected devices with theirs                                                                            |
| `cavcode upgrade [<version>]`                                                  | Install the latest (or that) release. Alias `update`                                                                                                                 |
| `cavcode uninstall [--purge] [-f]`                                             | Remove CavCode, keeping sessions, settings and the account unless `--purge`; models always stay (CavChat shares them); `-f` skips the confirmation                   |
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
| `/download` (aliases `/catalog`, `/pull`) | Download, list and delete models (ctrl+d deletes, after asking)    |
| `/models`                                 | Switch between downloaded models (opencode's)                      |
| `/remote`                                 | Turn remote access on or off, see the devices and key fingerprints |
| `/account` (aliases `/login`, `/logout`)  | Account menu: remote access, models, account page, help, sign out  |

`/connect`, `/usage` and `/pair` are not available. The home screen footer
shows the account (`● name@example.com` or `○ not signed in`) and
`no model · /download` until a model is downloaded, and `↓ <model> 42%` while a
model downloads, whether the download started in CavCode or in CavChat. With
remote access on, both footers show `◉ Remote on` (`◉ Remote on · 2 devices`).

## Models shared with CavChat

CavCode and the CavChat desktop app share their models on a computer:

- A model downloaded in either app is installed for both, and a model removed
  in either is gone from both. Each app sees the change while it is open.
- CavCode offers the models made for coding. The models CavChat installed for
  chat are listed after them, under `Also installed (from CavChat)`, in
  `cavcode models` (and `--json`, with `"from_cavchat": true`) and in
  `/download`:
  - those that can call tools (Gemma 4, for one) can be chosen, with
    `/models`, `/download` or `cavcode models use <id>`; they are marked
    `chat model — less reliable for coding`, and `/models` names them
    `<model> (chat model)`;
  - the others (voice models, chat models without tools) say `can't use tools`
    and cannot be chosen.
- These lists follow what CavChat installs or removes while CavCode is open.
- Removing a model in CavCode asks first and says that CavChat uses it too
  (`Remove <model>?` · `CavChat uses it too: it is removed there as well.`).
- A download started in CavChat shows in CavCode's footer, and `cavcode models`
  shows it as `downloading`; `cavcode models pull` of the same model joins it.
- The first run of 0.2.0 moves the models of CavCode 0.1.0 into the shared
  folder (Paths, below), unless it already holds models. Nothing is deleted;
  if the move is not possible, the old folder stays where it was and CavCode
  starts with no models.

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

There is no project configuration file in 0.2.0 (no `cavcode.json` in the
project, no `.cavcode/` directory). CavCode keeps its own settings in
`~/.config/cavcode/cavcode.json`, written by the commands above, not meant for
editing by hand:

| Key              | Set by                                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `model`          | `cavcode models use`, the first download                                                                         |
| `remote.enabled` | `cavcode remote on/off`, `/remote`                                                                               |
| `remote.name`    | not set by any command in 0.2.0; when present, the name the apps show for this computer (default: the host name) |

The shared models folder may hold a `config.json` written by hand or by a setup
script: `{"source": "<url>"}` makes both CavCode and CavChat download models
from that address instead of the default one.

opencode's configuration files (`opencode.json` in `~/.config/cavcode/` or in
a project) still configure MCP servers, agents, permissions and formatters as
in opencode. Provider, model-catalog and plugin entries have no effect:
CavCode uses only the models downloaded through it and loads no external
plugins.

Instructions come from `AGENTS.md` (in the project and its parent folders, and
`~/.config/cavcode/AGENTS.md`). CavCode does not read Claude Code's files:
no `CLAUDE.md`, no `~/.claude` and no `.claude` folders.

### Paths outside the project

Reading, writing or running a command on a path outside the project always
asks first, also in an auto-accept session of the interface. For shell
commands this means a redirection or a file argument outside the project, or
a target CavCode cannot work out (such as `> $DIR/file`); reading files
outside the project from the shell does not ask. `cavcode run
--auto` refuses it, and so does `cavcode run` without `--auto`. To let CavCode
use a folder outside the project without asking, allow it in the
`permissions` of `opencode.json`:

```json
{
  "permissions": [{ "action": "external_directory", "resource": "/path/to/folder/*", "effect": "allow" }]
}
```

Answering "always" in the interface does the same for that folder.

## Environment variables

| Variable                         | Effect                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------- |
| `CAVCHAT_RUNTIME_DIR`            | The models folder shared with CavChat (default in Paths, below); set the same value for both apps |
| `CAVCODE_MODELS_DIR`             | Older name of `CAVCHAT_RUNTIME_DIR`, still read; `CAVCHAT_RUNTIME_DIR` wins when both are set     |
| `CAVCODE_REMOTE=0`               | Keeps remote access off whatever the setting says                                                 |
| `CAVCODE_DISABLE_UPDATE_CHECK=1` | No "new version" notice                                                                           |
| `CAVCODE_INSTALL_DIR`            | Install directory for the installer and `cavcode upgrade`                                         |

## Paths

| What                            | macOS and Linux                                                                                 | Windows                                      |
| ------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Program                         | `~/.cavcode/bin`                                                                                | `%USERPROFILE%\.cavcode\bin`                 |
| Data (sessions, account)        | `~/.local/share/cavcode`                                                                        | `%USERPROFILE%\.local\share\cavcode`         |
| Models (shared with CavChat)    | `~/.local/share/cavchat/runtime` (`$XDG_DATA_HOME/cavchat/runtime` when `XDG_DATA_HOME` is set) | `%USERPROFILE%\.local\share\cavchat\runtime` |
| Model runtime log               | `serve.log` in the models folder                                                                | the same                                     |
| Models of CavCode 0.1.0 (moved) | `~/.local/share/cavcode/mesh`                                                                   | `%USERPROFILE%\.local\share\cavcode\mesh`    |
| Settings                        | `~/.config/cavcode`                                                                             | `%USERPROFILE%\.config\cavcode`              |
| Cache                           | `~/.cache/cavcode`                                                                              | `%USERPROFILE%\.cache\cavcode`               |
| State and logs                  | `~/.local/state/cavcode`, logs in `~/.local/share/cavcode/log`                                  | the same under `%USERPROFILE%`               |

`cavcode debug paths` prints CavCode's own directories for the current user.

## Messages

| Situation                                                    | What CavCode says                                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Not signed in (CLI)                                          | `Sign in first with: cavcode login`                                                                                                   |
| Not signed in (interface)                                    | dialog `CavCode needs your account` with `Sign in` / `Quit CavCode`                                                                   |
| Session ended from the account page or "sign out everywhere" | `This CavCode session was signed out from your account. Sign in again with: cavcode login`                                            |
| The same, seen by remote access                              | `remote status`: `Remote access: on, but signed out: sign in with cavcode login`; `/remote`: `On · signed out`                        |
| No model downloaded (prompt)                                 | `No model is installed. Download one with /download in CavCode, or: cavcode models pull <id> (list them with: cavcode models)`        |
| No model downloaded (first run of the interface)             | dialog `Download a model to start` with the recommended model first                                                                   |
| No model fits this computer                                  | `No models are available for this computer yet.`                                                                                      |
| Removing a model (CLI, without a terminal)                   | `CavChat uses <model> too, and removing it removes it there as well. Use --force to remove it without asking.`                        |
| Removing a model (interface)                                 | dialog `Remove <model>?` with `CavChat uses it too: it is removed there as well. This frees <size>. You can download it again later.` |

## Signing

0.2.1 has no publisher certificates. macOS binaries are signed ad hoc and not
notarized (the installer removes the quarantine; unpacking by hand needs
`xattr -d com.apple.quarantine cavcode cavs-mesh`). Windows binaries are
unsigned (the installer unblocks them; SmartScreen may still ask).
