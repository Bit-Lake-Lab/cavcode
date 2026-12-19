# CavCode

CavCode is the coding agent of the CavChat ecosystem. It runs in your terminal,
reads and edits your code, runs commands with your permission, and works with
models that run **on your own computer**. You sign in with your CavChat
account, and you can follow and drive your sessions from the CavChat apps on
your other devices.

**CavCode is built on [opencode](https://opencode.ai)** by the opencode team
(MIT License). Almost everything you see in CavCode — the terminal interface,
the agents, the tools, the sessions — is opencode's work. CavCode changes what
models it uses, how you sign in and how you reach it remotely. See
[NOTICE](NOTICE).

## Install

macOS and Linux:

```bash
curl -fsSL https://cavchat.bitlakelab.com/code/install | bash
```

Windows (PowerShell):

```powershell
irm https://cavchat.bitlakelab.com/code/install.ps1 | iex
```

Then run `cavcode` in a project folder. The first run asks you to sign in and
to pick a model to download.

## Commands

| Command | What it does |
| --- | --- |
| `cavcode` | Start the terminal interface in the current folder |
| `cavcode run "…"` | Run one prompt without the interface |
| `cavcode login` / `logout` / `whoami` | Sign in with your CavChat account, sign out, show who is signed in |
| `cavcode models` | List the models you can use (`list`, `pull <id>`, `rm <id>`, `use <id>`) |
| `cavcode remote on` / `off` / `status` | Let your CavChat apps reach this computer, stop it, see who is connected |
| `cavcode upgrade` | Update CavCode |

Inside the interface: `/download` to get models, `/models` to switch model,
`/remote` for remote access, `/account` for your account.

Documentation: https://cavchat.bitlakelab.com/code/docs

## This repository

This is a fork of [anomalyco/opencode](https://github.com/anomalyco/opencode).
CavCode's own code lives in [`cavcode/`](cavcode/); the few places where it
plugs into opencode are marked `cavcode:`. How the fork is kept in sync with
opencode is described in [`cavcode/docs/FORK.md`](cavcode/docs/FORK.md) and
[`cavcode/docs/SYNC.md`](cavcode/docs/SYNC.md).
