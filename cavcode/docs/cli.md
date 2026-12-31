# CavCode 0.2.23: command-line reference

The exact user-facing surface of CavCode 0.2.23, for the documentation on the
website. CavCode is built on [opencode](https://opencode.ai) 2.6.4; everything
not listed here (agents, tools, sessions, MCP, the interface) works as in
opencode.

## Install

| Platform     | Command                                                          |
| ------------ | ---------------------------------------------------------------- |
| macOS, Linux | `curl -fsSL https://cavchat.bitlakelab.com/code/install \| bash` |
| Windows      | `irm https://cavchat.bitlakelab.com/code/install.ps1 \| iex`     |

`install.sh` options, passed after `bash -s --`
(`curl -fsSL https://cavchat.bitlakelab.com/code/install | bash -s -- --version 0.2.23`):

| Option             | Effect                                                             |
| ------------------ | ------------------------------------------------------------------ |
| `--version <v>`    | Install that version instead of the latest (`0.2.23` or `v0.2.23`) |
| `--no-modify-path` | Do not link `cavcode` into PATH or edit a shell startup file       |
| `-h`, `--help`     | Print the usage                                                    |

`install.ps1` parameters, for
`& ([scriptblock]::Create((irm https://cavchat.bitlakelab.com/code/install.ps1))) -Version 0.2.23`:
`-Version <v>` and `-NoModifyPath`.

Installer environment variables: `CAVCODE_INSTALL_DIR` (default
`~/.cavcode/bin`, `%USERPROFILE%\.cavcode\bin` on Windows), `CAVCODE_VERSION`
(Windows only, same as `-Version`).

What the installer does: picks the build for the OS and CPU (Apple silicon
under Rosetta counts as arm64; Windows on Arm gets the x64 build), checks it
against the release's `SHA256SUMS`, installs `cavcode`, `cavs-mesh` and
`cavchat-p2p` with `LICENSE`, `LICENSE.opencode` and `NOTICE` into the install
directory, removes the macOS download quarantine (Windows: `Unblock-File`),
and makes `cavcode` a command:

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

| Command                                                                        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cavcode [<directory>]`                                                        | Start the interface (flags: `--continue`/`-c`, `--session`/`-s <id>`, `--prompt`/`-p <text>`, `--auto`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `cavcode run "<message>"`                                                      | Run one prompt without the interface (`--auto` approves permissions that are not denied; `--model`, `--agent`, `--continue`, `--session`, `--file`, `--format json`)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `cavcode login [--no-browser]`                                                 | Sign in with your CavChat account. Prints a code and a link; `--no-browser` only prints them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `cavcode logout`                                                               | Sign out on this computer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `cavcode whoami`                                                               | Show the signed-in account                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cavcode models [--all] [--json]`                                              | List the models this computer can run, with where each comes from (`FROM`: Ollama, Hugging Face) (`--all`: also those that need more memory or a newer CavCode). An install in progress, started here or in CavChat, shows its step, as `downloading 42% · 220 MB of 523 MB`. An update says what it downloads on this computer, as `update · downloads 683 MB` (only the parts that changed); `--json` gives it as `downloads_bytes`. A model to convert again for this version says whether that downloads it (`convert again · downloads 575 MB`), and `cavcode models pull <id>` converts it |
| `cavcode models pull <id>`                                                     | Install a model (the first one becomes the default): download it from its publisher, check it and convert it for this computer. An install of the same model already running, in CavChat for instance, is joined; an install that stopped goes on from where it stopped                                                                                                                                                                                                                                                                                                                          |
| `cavcode models pull <link> [--file <name>]`                                   | Install a model from a link: a model on GitHub, Hugging Face or Ollama, or the address of a `.gguf` file. It is checked before anything is downloaded (Models from a link, below)                                                                                                                                                                                                                                                                                                                                                                                                                |
| `cavcode models use <id>`                                                      | Make a downloaded model the default                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `cavcode models rm <id> [-f]`                                                  | Delete a downloaded model (alias `remove`). It is removed from CavChat too, so it asks first; `--force`/`-f` skips the question (needed without a terminal)                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `cavcode models license <id>`                                                  | Show a model's licence as its publisher gives it, else its name and link (alias `licence`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cavcode remote on [--direct \| --no-direct]`                                  | Let the CavChat apps of your account reach this computer; run in a project folder, it also offers that project to the apps. `--no-direct` keeps them on the relay                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `cavcode remote on --local \| --no-local`                                      | Turn local sessions on or off ([Local sessions](#local-sessions)); remote access stays on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `cavcode remote off`                                                           | Turn remote access off and disconnect every device                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `cavcode remote status`                                                        | Show remote access, direct connections, local sessions, the key fingerprint and the connected devices with theirs and their path                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `cavcode remote firewall [--public] [--remove]`                                | On Windows, let the apps on this network through Windows Firewall ([Windows Firewall](#windows-firewall)); elsewhere it does nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `cavcode issue`                                                                | Report a bug, a problem or an idea to Bit Lake Lab Support; asks first ([Reporting an issue](#reporting-an-issue))                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `cavcode upgrade [<version>]`                                                  | Install the latest (or that) release. Alias `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `cavcode uninstall [--purge] [-f]`                                             | Remove CavCode, keeping sessions, settings and the account unless `--purge`; models always stay (CavChat shares them); `-f` skips the confirmation                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `cavcode debug paths`                                                          | Show the data, config, cache and state directories                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `cavcode mcp list \| add \| auth \| logout`                                    | MCP servers, as in opencode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `cavcode session list \| delete \| export \| import`                           | Sessions, as in opencode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `cavcode service start \| stop \| restart \| status`                           | The background server the interface and remote access use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `cavcode stats`, `cavcode mini`, `cavcode acp`, `cavcode serve`, `cavcode api` | As in opencode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

`cavcode run`, `cavcode remote on` and the interface need a signed-in account
(once; after that local work needs no network). `cavcode models` and
`cavcode issue` work without one.

Not in CavCode: `cavcode auth` (provider logins), `cavcode plugin`, `cavcode
pair`, `cavcode machine`, `cavcode github`, `cavcode web`.

## In the interface

| Slash command                             | What it does                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| `/download` (aliases `/catalog`, `/pull`) | Install, list and delete models (ctrl+d deletes, after asking; ctrl+l shows the licence) |
| `/add-model`                              | Add a model from a link (also the first row of `/download`)                              |
| `/models`                                 | Switch between downloaded models (opencode's)                                            |
| `/remote`                                 | Turn remote access on or off, see the devices and key fingerprints                       |
| `/account` (aliases `/login`, `/logout`)  | Account menu: remote access, models, account page, help, sign out                        |
| `/issue [<title>]` (alias `/report`)      | Report an issue to Bit Lake Lab Support (also in `/account`)                             |
| `/context` (aliases `/tokens`, `/cost`)   | How full the model's context is; the session's tokens, cache, turns, working time, speed |

`/connect`, `/usage` and `/pair` are not available.

The interface opens with a header: the CavChat mark, `CavCode v<version>`, the
model (`Qwen 3.5 9B with high effort` when an effort is chosen) and the
account (`name@example.com` or `not signed in`; `No model yet · /download`
until a model is downloaded), and the folder. A session shows the same header
above its first message. The prompt sits between two rules. Below it,
`? for shortcuts` (type `?` in an empty prompt for the list) and, on the
right: `↓ <model> 42%` while a model downloads, whether the download started
in CavCode or in CavChat; `⏸ plan mode` for an agent other than build;
`⏵⏵ auto-accept on`; `25% context left · /compact` once three quarters of the
context are used; and `◉ Remote on` (`◉ Remote on · 2 devices`) with remote
access on. While the model works, the line above the prompt says for how
long, how many tokens came and how to interrupt:
`✦ Thinking… (13s · ↓ 1.2k tokens · esc to interrupt)`. Session tabs are off;
`"tabs": { "mode": "auto" }` in `~/.config/cavcode/cli.json` turns them on.

## Reporting an issue

`cavcode issue` and `/issue` send a ticket to Bit Lake Lab Support
(`https://support.bitlakelab.com`). The answer is a ticket number and a private
link to follow it; replies go to the reporter's email.

```bash
cavcode issue                                             # asks for the type, title and description
cavcode issue --type feature --title "Pick the model per project" --message "…"
cavcode issue --title "Crash on start" --message-file notes.txt --image shot.png --log
cavcode issue --title "…" --message-file - --yes < notes.txt         # no questions (signed out: add --name and --email)
```

| Flag                                                       | Effect                                                                                                                                                                                                          |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--type`, `-t <bug\|problem\|feature\|question\|feedback>` | The kind of report (default `bug`)                                                                                                                                                                              |
| `--title <text>`                                           | A short summary, at most 160 characters                                                                                                                                                                         |
| `--message`, `-m <text>`                                   | The description, at most 8000 characters                                                                                                                                                                        |
| `--message-file <path\|->`                                 | Read the description from a file, or from standard input with `-`                                                                                                                                               |
| `--image <path>`                                           | Attach a PNG, JPEG or WebP image of at most 2 MB; repeat for up to 5. It is sent as `image-1.png` and so on, never under its own name                                                                           |
| `--log`                                                    | Append the last 200 lines of CavCode's log under a `Log` heading, at most 6000 characters, with the home folder shown as `~` and secrets redacted                                                               |
| `--name <name>`, `--email <address>`                       | Who you are when you are not signed in; the reply goes to that address. Signed in, the account is used and these are ignored                                                                                    |
| `--dry-run`                                                | Print exactly what would be sent (address, headers, the ticket as JSON, the images) and send nothing                                                                                                            |
| `--yes`, `-y`                                              | Send without asking for confirmation                                                                                                                                                                            |
| `--json`                                                   | Print JSON: `{"reference", "number", "link", "id"}`, or `{"error": {"code", "message"}}` with exit code 1. It asks nothing, so it needs `--title`, `--message` (or `--message-file`) and `--yes` or `--dry-run` |

- In a terminal it asks for what is missing (the type when the title or the
  description is missing, the title, the description, and the name and email
  when not signed in), shows everything that will be sent and asks
  `Send this report?`. Without a terminal it needs `--title`, `--message` (or
  `--message-file`) and `--yes`, and `--name` and `--email` when not signed in.
- Signed in, the report is sent as the account (with a fresh sign-in token,
  and the account's name and email); signed out it is anonymous, with the name
  and email given. If Bit Lake Lab Support cannot verify the sign-in even with
  a renewed token, CavCode says so and sends the report with the account's
  name and email, not tied to the account. Someone who cannot sign in can
  still report, also from the interface: the `CavCode needs your account`
  dialog offers `Report a problem`.
- One report per 30 seconds from a computer (the CLI and the interface
  together); Bit Lake Lab Support takes up to 20 an hour from each person.
- `/issue` opens one dialog with the type, the title, the description, an
  `Include recent log lines` switch (off by default), the name and email when
  not signed in, and the details listed below. Sending shows a toast with the
  ticket number and its private link; a refusal shows at the top of the
  dialog, and Esc keeps the draft until the next `/issue`.

Every report carries these details, and nothing else about the computer: the
CavCode version (`cavcode_version`, also as the app version), `os`,
`os_version`, `arch`, `runtime` (the version of the model runtime in use, or the
bundled one when it is not running), `model` (the model in use, or `none`),
`terminal`, `shell` (its name only), `locale`, `remote` (`on`/`off`),
`signed_in` (`true`/`false`) and `source` (`cli` or `tui`), plus the user agent
`CavCode/<version> (<os> <arch>)`. Prompts, chats, code, file paths and project
names are never sent; the log, only with `--log` or the switch, may name files
under `~`.

## Where models come from

The list of models comes from CavChat's servers. The models themselves come
from their publishers: installing one downloads it from
[Ollama](https://ollama.com) or [Hugging Face](https://huggingface.co), checks
that it is exactly the file the list names, and prepares it for this computer.

- `cavcode models` says where each model comes from (`FROM`), and `/download`
  says `from Ollama` or `from Hugging Face`.
- An install shows its steps: `preparing`, `downloading` (with the bytes),
  `verifying`, `converting`, `checking`, `cleaning up`. In the interface the
  step shows in the footer (`↓ Qwen3 0.6B downloading 42%`).
- An install that stops (the connection dropped, CavCode or the computer was
  closed, Ctrl-C) keeps what it downloaded: `cavcode models pull <id>`, or
  picking the model again in `/download`, goes on from there. When the model
  runtime stops answering during an install, CavCode starts it again and goes
  on by itself, up to three times.
- `cavcode models license <id>` and ctrl+l in `/download` show the model's
  licence as its publisher gives it. Most models on Hugging Face publish no
  licence file; then the licence's name and link are shown.
- A model that is no longer offered (retired) is not listed any more, unless it
  is installed: then it keeps working, is marked
  `retired: no longer offered, remove only`, and can be removed, but not
  installed again or updated.
- A model that needs a newer CavCode says so (`needs a newer CavCode`, listed
  with `--all`): it was converted by a newer importer, or it needs something
  this model runtime cannot do yet. `cavcode upgrade` installs the newer one.
- When the list cannot be refreshed (no connection), CavCode uses the last one
  it received and says so: `The model list could not be refreshed, so this is
the last one received.`

When an install fails, CavCode says why and what to do:

| What happened                                  | What CavCode says                                                                                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Not enough free space                          | `Not enough free space: installing it needs 3.0 GB free and 1.0 GB is free. Free 2.0 GB or more, then run cavcode models pull <id>.`          |
| The publisher cannot be reached                | `Could not reach Ollama. Check the connection, then run cavcode models pull <id>: the download goes on from where it stopped.`                |
| The publisher no longer has that version       | `Ollama no longer has this version of the model. It comes back once the catalog points at a new one.`                                         |
| The download is not the file the list names    | `The download did not match the catalog, so it was deleted. Run cavcode models pull <id> to download it again.`                               |
| The prepared model is not what the list names  | `The installed model did not match the catalog, so it was removed. Update CavCode (cavcode upgrade), then run …`                              |
| The list could not be verified, or is older    | `The model list could not be verified, so nothing was installed. Try again later.` (or `… is older than the one this computer already has …`) |
| A newer CavCode or CavChat installed the model | `A newer version of CavCode or CavChat installed this model. Update CavCode (cavcode upgrade) to use it.`                                     |
| The model needs a newer CavCode                | `This model needs a newer version of CavCode. Update CavCode (cavcode upgrade), then run cavcode models pull <id>.`                           |
| The model does not run on this computer        | `This model does not run on this computer: <why>.`                                                                                            |
| The model is retired                           | `This model is no longer offered, so it cannot be installed. An installed copy can still be removed.`                                         |

## Models from a link

Besides the models of the list, CavCode installs one from a link you paste, with
`cavcode models pull <link>`, `/add-model`, or `Add a model from a link…` in
`/download`:

- a repository, a folder, a file or a release of GitHub;
- a model of Hugging Face or Ollama;
- the address of a `.gguf` file anywhere else.

The link is checked first, reading only the model's settings and the headers of
its files. CavCode then says what it would download, its licence and where it
comes from, or why it cannot be used. In the interface nothing is downloaded
until you accept:

| What the link holds                    | What CavCode does                                                          |
| -------------------------------------- | -------------------------------------------------------------------------- |
| A model this version runs              | Shows its size, context and licence, and installs it                       |
| Several models                         | Asks which one (`--file <name>` without a terminal)                        |
| A model the runtime does not run       | `This model is not supported: <why>.`                                      |
| A voice or embedding model             | Says that CavCode works with chat models; CavChat can add it               |
| A chat model that calls no tools       | Says that CavCode needs tools to read and change files; CavChat can add it |
| Code, with links to models in its page | Lists those links, to try one                                              |
| Nothing, a private page, or a web page | Says so                                                                    |

A model added this way is listed, chosen, shared with CavChat and removed like
the others. Nobody at Bit Lake Lab has tried it: that it runs does not mean it
codes well. It is not updated by itself; paste the link again for a newer
version.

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

## Direct connections

With remote access on, a CavChat app connects to this computer directly
instead of through the relay when it can, which is faster and keeps the relay
out of the traffic: over the local network, or peer to peer across the
internet through `cavchat-p2p`, the connection engine installed next to
`cavcode`. The relay still introduces the two sides, and the app moves back to
it when the direct connection fails; a session whose relay drops while it is
direct keeps working for up to 10 minutes and picks up a new relay connection
without a resync.

- Only an app signed in to the same account can connect: the app receives a
  one-time secret through the encrypted relay channel and must prove it on
  the direct connection; anything else is closed without an answer.
- CavCode listens on a random TCP port, only on this computer's private
  addresses (home and office networks, link-local, Tailscale-style
  `100.64.0.0/10`, IPv6 ULA; not those of containers or virtual machines),
  only while an app is setting up a direct connection, and only takes
  connections from private networks. On Windows the firewall needs a rule
  for it ([Windows Firewall](#windows-firewall)); macOS may ask to allow
  incoming connections the first time.
- Peer to peer, the engine lets in only the device the app announced through
  the relay, once per offer, and the connection carries the session only
  while it is really direct: when it can only go through an iroh relay, the
  session stays on (or goes back to) CavChat's relay. The engine's key is
  this computer's device identity, kept in the state directory and forgotten
  on sign-out.
- `cavcode remote status` shows each device's path under `PATH`: `relay`,
  `direct · this network`, `direct · internet`, `local · without the relay`
  (below), or `… · relay lost, waiting` while it waits for the relay.
  `/remote` shows the same next to each device.
- Direct connections are on by default. `cavcode remote on --no-direct` turns
  them off (devices on a direct connection move back to the relay without
  dropping anything) and `cavcode remote on --direct` turns them on again;
  both keep remote access on. `CAVCODE_REMOTE_DIRECT=0` keeps them off
  whatever the setting says.

### Local sessions

With remote access on, the apps of your account on the same network also find
this computer by themselves and use it without the relay at all, so they keep
working when the internet or the relay is down.

- Online, CavCode gets a device certificate for this computer from your
  account (renewed a few days before it expires) and keeps it in the state
  directory; the apps hold their own. Both sides check that the other's
  certificate is valid and of the same account before anything else, so a
  device of another account can neither find the computer nor connect.
- On the network the computer shows only a name and a key that change every
  hour, never its device key, so it cannot be followed from one network to
  another.
- Signing out on a device, or removing it from the account, ends its local
  sessions within 10 minutes of this computer being online; signing out here
  ends them all and forgets the certificate.
- The status shows `Local sessions: on, found by the apps on this network`
  once the computer is announced, and each such device with the path
  `local · without the relay`. They count toward the 8 devices a computer
  takes at once.
- Local sessions are on by default. `cavcode remote on --no-local` turns
  them off (and ends those running) and `cavcode remote on --local` turns
  them on again; both keep remote access on. `CAVCODE_REMOTE_LOCAL=0` keeps
  them off whatever the setting says.

### Windows Firewall

Windows Firewall drops every connection a program did not ask for unless a
rule lets it in, and it shows no prompt for CavCode's background service. So
on a Windows computer, without a rule, the apps on the same network cannot
connect to it directly over the network, and local sessions fail (the apps
may see the computer for a moment, then cannot reach it). What works without
any rule: sessions through the relay, and peer-to-peer connections the relay
sets up, which reach this computer through the firewall from the inside. A
Windows computer running only the CavChat app needs nothing.

- `cavcode remote firewall` adds two rules in a `CavCode` rule group: one
  lets in `cavcode.exe` over TCP (direct connections on the network), the
  other `cavchat-p2p.exe` over UDP (local sessions). Both name the installed
  programs by their full path and take connections only from the local
  subnet. Windows asks for administrator rights (a terminal already running
  as administrator does not ask). Running it again replaces the rules;
  `cavcode remote firewall --remove` deletes them. No other rule is touched.
- Windows puts each network in a profile: Private (home, office), Domain
  (work) or Public, the default for a network it has not seen before. The
  rules apply on Private and Domain networks. On your own Wi-Fi, mark the
  network Private in Windows settings (Network & internet, the network,
  Private network). `cavcode remote firewall --public` adds the rules for
  Public networks too; then anyone on that network (a café, an airport) can
  reach the two ports. Everything on them is authenticated and they are
  open only while CavCode needs them, but Private-only is the safer choice.
- `cavcode remote status` and `/remote` say when direct connections or local
  sessions are on but Windows Firewall keeps them out, or the network is
  Public, with the command to run. They check the firewall at most every two
  minutes.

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
| `remote.direct`  | `cavcode remote on --direct/--no-direct`; `false` keeps the apps on the relay (default: direct connections on)   |
| `remote.local`   | `cavcode remote on --local/--no-local`; `false` turns local sessions off (default: on)                           |

The shared models folder may hold a `config.json` written by hand or by a setup
script, which both CavCode and CavChat read:

- `{"catalog": "<url or path>"}`: the model list to use instead of CavChat's
  (a signed catalog file, for testing); `"catalog": "hub"` uses the list of
  the model hub below.
- `{"source": "<url>"}`: the model hub that models listed as coming from it
  are downloaded from, instead of the default one.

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
| `CAVCODE_REMOTE_DIRECT=0`        | Keeps direct connections off (every device on the relay) whatever the setting says                |
| `CAVCODE_REMOTE_LOCAL=0`         | Keeps local sessions off whatever the setting says                                                |
| `CAVCODE_P2P_BIN`                | Another `cavchat-p2p` to run instead of the one next to `cavcode` (development; not releases)     |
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
| Report sent                                                  | `Sent. Bit Lake Lab Support opened ticket <reference>.` and `Follow it here (a private link, keep it to yourself): <link>`            |
| A second report within 30 seconds                            | `Wait <n> seconds: a report was just sent from this computer.`                                                                        |
| Reporting without a terminal and without `--yes`             | `Use --yes to send without an interactive terminal, or --dry-run to see what would be sent.`                                          |
| Reporting signed out without `--name`/`--email`, no terminal | `Not signed in: give --name and --email so the reply can reach you, or sign in with: cavcode login`                                   |

## Signing

0.2.23 has no publisher certificates. macOS binaries are signed ad hoc and not
notarized (the installer removes the quarantine; unpacking by hand needs
`xattr -d com.apple.quarantine cavcode cavs-mesh cavchat-p2p`). Windows binaries are
unsigned (the installer unblocks them; SmartScreen may still ask).
