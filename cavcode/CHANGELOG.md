# CavCode releases

## Unreleased

- A model can be added from a link: `cavcode models pull <link>`,
  `/add-model`, or the first row of `/download`. It takes a model of GitHub,
  Hugging Face or Ollama, or the address of a `.gguf` file. The link is checked
  before anything is downloaded; a model that cannot be used says why.
- The model runtime is cavs-mesh 0.14.0. Installed models are kept and read as
  they are. An idle 0.13.0 runtime is replaced on the next start.

## 0.2.22

- The model runtime is cavs-mesh 0.13.0. A session and its subagents, or
  several sessions, are answered at the same time instead of one after
  another. A long prompt no longer stops the answers under way. Converting a
  downloaded model takes half the time or less. Installed models are kept and
  read as they are. An idle 0.10.1 runtime is replaced on the next start.

## 0.2.21

- The model runtime is cavs-mesh 0.10.1, on CAVS DB 0.24: it also reads
  models stored in CAVS DB's newer model format. Installed models are kept
  and read as they are. An idle 0.9.22 runtime is replaced on the next start.

## 0.2.20

- The model runtime is cavs-mesh 0.9.22: its model store moves to CAVS DB
  0.22. Installed models are kept and read as they are. An idle 0.9.21
  runtime is replaced on the next start.

## 0.2.19

- A new data folder on the same computer (a reinstall, a test run) is the
  same device in the account instead of a new one each time: the
  installation id is made from the computer when there is none stored. An id
  already stored is kept. On macOS the device is named with the Mac's Computer
  Name, as the CavChat app names it.

## 0.2.18

- The model runtime is cavs-mesh 0.9.21: a tool call written as bare JSON
  with its arguments before the name, as Granite 3.1 and 3.2 write it, is
  read as a call instead of text. An idle 0.9.20 runtime is replaced on the
  next start.

## 0.2.17

- The model runtime is cavs-mesh 0.9.20. Qwen 3 Instruct 2507 calls its tools
  again instead of writing them as text; Granite 3 and Magistral Small 2506
  call tools, and Magistral's thoughts are kept apart from its answer; a call
  that Qwen 2.5 Coder wraps in both a code block and a tag is read as a call.
  An idle 0.9.19 runtime is replaced on the next start.

## 0.2.16

- The model runtime is cavs-mesh 0.9.19: Command R and Command R7B, gpt-oss,
  LFM2 and LFM3, DeepSeek 2, EXAONE, OLMo 3, GLM-4 and GLM-4.7-Flash,
  Nemotron, Qwen3-VL and Qwen3-Next, InternLM 2, Falcon, Laguna and Muse
  Glimmer, with their tool calls; FunctionGemma calls tools. It applies a
  model's repetition penalties from the catalog, and ends the thoughts of a
  model that always thinks in time for an answer. An idle older runtime is
  replaced on the next start.
- A model that goes on thinking after it closed its thoughts no longer leaves
  those thoughts in its answer: when the runtime sends the whole answer at the
  end of the stream, it replaces the streamed text and thoughts, on screen and
  in the conversation sent back to the model.
- A model's answer length is never below what its catalog entry asks for
  (4096 tokens for the models that always think; Command R7B's 8K context
  now allows 4096 instead of 2048).
- "convert again · downloads …" shows what the runtime says converting again
  downloads, less what it already has on disk.

## 0.2.15

- The CavChat mark in the welcome header is the brand's focus star: four
  curved blades around the focus frame, in seven rows, with the header's
  three lines beside the frame. The large mark above the wordmark has the
  same shape.

## 0.2.14

- A new look for the interface, after Claude Code's, in CavCode's colours. It
  opens with a header: the CavChat mark, `CavCode v<version>`, the model and
  its effort, the account and the folder. The prompt sits between two rules,
  with `? for shortcuts` below it (type `?` for the list). While the model
  works, a line above the prompt says for how long, how many tokens came and
  how to interrupt. Messages, answers and tools are marked `❯`, `✦` and `●`;
  the line under each turn and the token counts in the footer are gone.
- `/context` (also `/tokens` and `/cost`) shows how full the model's context
  is and the session's tokens, cache, turns, working time and speed. The
  footer only warns when the context is nearly full
  (`25% context left · /compact`).
- Session tabs are off by default; `"tabs": { "mode": "auto" }` in
  `~/.config/cavcode/cli.json` turns them back on.

## 0.2.13

- Models converted by an older version of the model runtime are converted
  again. One kept as it is converts from what is already on the computer, with
  nothing downloaded, the first time it is used. One whose conversion
  downloads it again is never downloaded without asking: `cavcode models` and
  `/download` say "convert again · downloads 575 MB", and a chat says how to
  start it (`cavcode models pull <id>`, or pick it in `/download`).
- The model runtime is cavs-mesh 0.9.10: Mistral 3 (Devstral Small 2),
  StarCoder and StarCoder 2, Molmo 3 and Granite 3.2 Vision; tool prompts
  written as transformers writes them; tool calls of Mistral-vocabulary models
  (Devstral) get the 9-character ids they expect; importer 2; a model resident
  on macOS is counted once. An idle 0.9.4 runtime is replaced on the next
  start.

## 0.2.12

- A model version that needs something the model runtime cannot do yet (a
  catalog entry's `requires`, such as Ollama's per-tensor layout) is listed as
  "needs a newer CavCode" and is not offered, in `cavcode models`, in
  `/download` and for the first-run pick. Asked anyway, the runtime's refusal
  says the same.
- The model runtime is cavs-mesh 0.9.4: Ollama models stored one tensor per
  file, Gemma 3n hears audio, Gemma 4 12B reads images and sounds (with a
  Metal fix), and removing a model no longer deletes files an install in
  progress still uses. An idle 0.9.3 runtime is replaced on the next start.

## 0.2.11

- An update says what it downloads on this computer: `cavcode models` and
  `/download` show "update · downloads 683 MB" when only part of the model
  changed (cavs-mesh 0.9.2 onward), and the whole model when the runtime
  cannot say. `cavcode models --json` gives it as `downloads_bytes`.
- The model runtime is cavs-mesh 0.9.3: it reports what an update downloads,
  two installs that share a file take turns instead of failing, Mistral
  models (v7 and v11 templates) call tools, Gemma 3n reads images, and a Gemma
  tokenizer fix. An idle older runtime is replaced on the next start.

## 0.2.10

- The first `cavcode run -m cavs/<model>` on a computer, or after CavChat
  installed a model, no longer says "Model unavailable": CavCode reads the
  model list before it offers the models, and the interface's first choice
  sees them too.

## 0.2.9

- Ships cavs-mesh 0.9.1: models that write their tool calls in the Llama,
  Qwen2.5 (Hermes), Mistral or DeepSeek format can edit files and run
  commands, so the catalog can offer them for coding.
- An idle model runtime with cavs-mesh 0.9.0 is replaced by 0.9.1 the next
  time CavCode uses it.
- A turn stopped for repeating a tool call no longer sends the model one more
  request before it ends.

## 0.2.8

- Ships cavs-mesh 0.9.0: an update of a model that is already installed
  downloads only the parts that changed and puts them straight into the store,
  with no temporary copy of the model, and a model's image or audio part is
  downloaded only when the model handles images or audio.
- A model runtime already running with an older engine (CavChat's, or an
  older CavCode's) is replaced by CavCode's own when it is idle, as one from
  before model sources already was; a busy one is used as it is and replaced
  once it is idle. A runtime with the same or a newer engine is used as it is.

## 0.2.7

- A turn in which the model calls a tool with the same input three times in a
  row is stopped, with a message saying so, in the interface and in
  `cavcode run`; before, a small model could repeat the call for minutes.
- The model is told that file paths are relative to the project folder, and
  when `cavcode run` refuses a path outside the project, the model is told
  where it may write. Small models now create files in the project rather
  than at the root of the disk.

## 0.2.6

- Models come from their publishers: the model list is CavChat's catalog, and
  installing a model downloads it from Ollama or Hugging Face, checks it and
  prepares it for this computer. `cavcode models` has a `FROM` column, and
  `/download` says "from Ollama" or "from Hugging Face".
- Installs show their steps (`preparing`, `downloading` with the bytes,
  `verifying`, `converting`, `checking`, `cleaning up`) in `cavcode models
pull`, `cavcode models` and the interface's footer.
- An install that stops keeps what it downloaded: pulling the model again goes
  on from there, and when the model runtime stops answering during an install
  CavCode starts it again and goes on by itself.
- `cavcode models license <id>` and ctrl+l in `/download` show a model's
  licence, or its name and link when the publisher has no licence file.
- A failed install says why in plain words and what to do: how much space to
  free, to check the connection, to update CavCode, and so on.
- Retired models stay usable while installed and can be removed, but are no
  longer offered; models that need a newer CavCode say so. When the model list
  cannot be refreshed, CavCode says it is using the last one it received.
- The runtime folder's `config.json` can name another catalog
  (`{"catalog": "<url or path>"}`, or `"hub"`), as CavChat reads it.
- A model runtime from before these changes is replaced by CavCode's own once
  it is idle.
- Models installed before this version stay installed as they are: nothing is
  downloaded again.
- cavs-mesh 0.8.1 (catalog v5, installs from publishers).

## 0.2.5

- Windows: `cavcode remote firewall` lets the CavChat apps on your network
  through Windows Firewall, which otherwise keeps out direct connections and
  local sessions to a Windows computer. It adds two rules for CavCode's own
  programs, for the local subnet only, on Private and work networks
  (`--public` adds Public networks too, `--remove` deletes them), asking for
  administrator rights. `cavcode remote status` and `/remote` say when the
  firewall or a network Windows calls Public is in the way, and what to run.
  Sessions through the relay, and peer-to-peer connections it sets up, work
  without any rule.
- Peer-to-peer offers from Windows no longer list the addresses of WSL,
  Hyper-V and other virtual network adapters, which the apps cannot reach.

## 0.2.4

- Peer-to-peer connections: a CavChat app that is not on the same network can
  now connect to this computer directly across the internet, through the
  `cavchat-p2p` connection engine installed next to `cavcode`. The engine lets
  in only the device the app announced through the encrypted relay channel,
  once, and the session uses the connection only while it is really direct;
  otherwise it stays on the relay. `cavcode remote status` shows
  `direct · internet` (or `direct · this network`).
- Local sessions: the apps of your account on the same network find this
  computer by themselves and use it without the relay, so they keep working
  when the internet or the relay is down. Both sides prove with a device
  certificate from your account that they belong to it, so devices of other
  accounts can neither find nor reach the computer; signing out on a device
  ends its local sessions. On by default; `cavcode remote on --no-local` turns
  them off and `--local` turns them on again.
- Direct connections: a device that moves back to the relay and closes its
  direct connection right away no longer loses its open event streams.
- Connection engine hardening, ahead of the release: CavCode ships
  `cavchat-p2p` 0.2.0, whose local sessions use a new key and port every hour
  and never show this computer's device key on the network; it runs only the
  engine installed next to it, checked against the pinned hash, with a minimal
  environment, and restarts it with growing pauses if it keeps exiting. A
  relay's list of iroh relays can no longer replace the device key or stop
  local sessions, and with local sessions alone the engine uses no relay at
  all. A certificate renewal the engine refuses keeps the previous one (and
  its revocations) in force, or stops local sessions when it is about to
  expire; failed renewals wait longer each time and honour the account
  service's `Retry-After`. Local sessions also check the peer's account and
  role on the host, and a relay that closes a channel closes the peer-to-peer
  connections it let in at once.
- `cavcode remote status` and `/remote` say remote access is signed out when
  no account is signed in on this computer, instead of waiting for the
  background service or showing devices from an earlier session.

## 0.2.3

- Direct connections: a CavChat app on the same network as this computer
  connects to it directly instead of going through the relay, and moves back
  to the relay by itself when the direct connection fails. Only apps signed
  in to the same account can connect, with a one-time secret sent through the
  encrypted relay channel; CavCode listens only while an app sets one up,
  only on this computer's private addresses, and only takes connections from
  private networks. If the relay drops while a
  device is connected directly, the device keeps working and reconnects to
  the relay without reloading. `cavcode remote status` and `/remote` show
  each device's path. On by default; `cavcode remote on --no-direct` turns
  them off and `--direct` turns them on again.

## 0.2.2

- Report a bug, a problem or an idea to Bit Lake Lab Support from CavCode:
  `cavcode issue` in the terminal, `/issue` in the interface (also in the
  `/account` menu). You get a ticket number and a private link to follow it;
  replies come by email.
  - `cavcode issue` asks for what is missing, shows everything it will send
    and asks first. `--type`, `--title`, `--message` (or `--message-file`,
    `-` for standard input), `--image` (up to 5 screenshots), `--log` (recent
    log lines, home folder as `~`, secrets redacted), `--dry-run`, `--yes` and
    `--json` make it scriptable.
  - It works signed out too, with your name and email, so a sign-in problem can
    be reported: the interface's sign-in dialog offers `Report a problem`.
  - Each report says which CavCode, system, terminal, model runtime and model
    it comes from. It never includes prompts, chats, code, file paths or
    project names.

## 0.2.1

- `cavcode` works right after installing, in the same terminal and in the
  terminals already open. On macOS and Linux the installer links it into a
  folder that is already on your `PATH` (the first of `~/.local/bin`, `~/bin`,
  `/opt/homebrew/bin` and `/usr/local/bin` that you can write to without
  `sudo`, never over another `cavcode`). Only when there is no such folder
  does it add a line to your shell startup file, and then it prints the
  `export PATH=…` to run in this terminal. On Windows it works at once in the
  window that ran the installer; windows that were already open need to be
  reopened. `cavcode uninstall` removes the link. Coming from 0.2.0,
  `cavcode upgrade` keeps your current setup; run the install command again
  to get the link.
- The models CavChat installed are listed too, under
  `Also installed (from CavChat)`, in `cavcode models` and in `/download`.
  Those that can call tools, such as Gemma 4, can be chosen (marked
  `chat model — less reliable for coding`); the others say `can't use tools`.
- The home screen shows the CavChat mark above the CavCode wordmark, in
  terminals of at least 33 columns and 32 rows.

## 0.2.0

CavCode now shares its models with the CavChat desktop app on the same
computer.

- A model downloaded in CavCode or in CavChat is installed for both, and a
  model removed in either is gone from both. Each app sees the change while it
  is open: a download started in CavChat shows its progress in CavCode's
  footer and in `cavcode models`.
- CavCode lists the models made for coding (those that can call tools). The
  others, such as CavChat's voice models, are kept for CavChat and not shown.
- Removing a model asks first and says that CavChat uses it too.
  `cavcode models rm` takes `--force` (`-f`) to skip the question; without a
  terminal it is required.
- The models now live in a folder both apps use:
  `~/.local/share/cavchat/runtime` (`%USERPROFILE%\.local\share\cavchat\runtime`
  on Windows). The first run moves the models of 0.1.0 there, deleting
  nothing. `CAVCHAT_RUNTIME_DIR` moves the folder; `CAVCODE_MODELS_DIR` is
  still read.
- `cavcode upgrade`, `cavcode uninstall` and the install scripts no longer stop
  the model runtime while CavChat is using it.
- `cavcode uninstall --purge` keeps the models, since CavChat shares them.
  Remove them first with `cavcode models rm` if you want them gone.

Safety fixes, also for anyone on 0.1.0:

- CavCode no longer reads Claude Code's files: `~/.claude/CLAUDE.md`, the
  `CLAUDE.md` of a project and the skills in `.claude` folders are ignored.
  Instructions come from `AGENTS.md`.
- A path outside the project now always asks before it is read, written or
  used by a command, also in an auto-accept session. `cavcode run --auto`
  refuses it instead of approving it. Allow a folder in the `permissions` of
  `opencode.json` to use it without asking.
- This covers shell commands too: a redirection (`> ~/file`), a file argument
  of a program that may write (`cp`, `mv`, `rm`, `tee`, `touch`, …), and
  `sh -c` or `eval` of either. When CavCode cannot tell where a command
  writes (a variable or a command substitution as the target), it asks, and
  `--auto` refuses.
- Inline code given to an interpreter (`python3 -c`, `node -e`, `perl -e`,
  `ruby -e`, `osascript -e`, `php -r`, …) is checked too, for paths written in
  it. This is a safeguard, not a sandbox: a script or program run by CavCode
  can still write anywhere your user can, so keep `--auto` for work where
  that is acceptable.

Built on [opencode](https://opencode.ai) 2.6.4, as 0.1.0.

## 0.1.0

The first release of CavCode, the coding agent of the CavChat ecosystem, built
on [opencode](https://opencode.ai) 2.6.4.

- Sign in once with your CavChat account (`cavcode login`, or the first run of
  `cavcode`). After that, local work needs no network.
- Models run on your computer. `/download` in the interface, or
  `cavcode models`, lists the models this computer can run and downloads them;
  the first run recommends one for your memory.
- Remote access from the CavChat apps of the same account: turn it on with
  `/remote` or `cavcode remote on` (run in a project folder, it offers that
  project to the apps). It is off until you do. The interface shows "Remote
  on" and names each device that connects; `cavcode remote status` lists them
  with the computer's key fingerprint, which the app shows too; `cavcode
remote off` disconnects them.
- `cavcode upgrade` installs new releases; `cavcode uninstall` removes CavCode
  (add `--purge` to also delete sessions, settings and models).
- MCP servers work as in opencode. External plugins are not loaded.

Platforms: macOS (Apple silicon and Intel), Linux x64 and arm64 (glibc), and
Windows x64.

Signing: this release has no publisher certificates yet.

- macOS: the binaries are signed ad hoc, not notarized. The install script
  removes the download quarantine, so they run without a Gatekeeper prompt. If
  you unpack an archive by hand, run
  `xattr -d com.apple.quarantine cavcode cavs-mesh` first.
- Windows: the binaries are unsigned. The install script unblocks them;
  SmartScreen or your antivirus may still ask the first time.

Each archive's checksum is in `SHA256SUMS`, which the install scripts check.
