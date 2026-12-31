# CavCode fork design

CavCode is a fork of [opencode](https://opencode.ai) (MIT, © opencode / Anomaly).
It runs only local models on CAVS Mesh, listed only by our backend's signed catalog. It
signs in with the CavChat account, and the CavChat apps of the same account can
drive it remotely. The cross-repository contract is
`cavchat-cloud/docs/CAVCODE.md`, called "the contract" below. This file covers
how the fork is built and kept in sync.

Status: **implemented (v0.2.23)**. This file started as the phase-1 design; the
sections below now describe what was built, and say so where the design
changed. The day-to-day sync procedure is in [`SYNC.md`](SYNC.md).

Since 0.2.0 CavCode shares one model runtime and one model folder per computer
with the CavChat desktop app. That contract is `cavchat-cloud/docs/MODELS.md`
("MODELS.md" below); it wins over this file and over the contract where they
differ (runtime folder, catalog file, API level, events). Since 0.2.6 the
catalog is our backend's catalog v5 and models come from their publishers
(Ollama, Hugging Face): `cavchat-cloud/docs/SOURCES.md` ("SOURCES.md" below)
wins where it differs from both.

- Line numbers refer to upstream tag `v2.6.4`, the base.
- All churn figures were measured on `upstream/dev` on 2026-12-18.

---

## 0. Decisions at a glance

1. **Base and sync.** The base is release tag `v2.6.4`. The repo is the private
   `Bit-Lake-Lab/cavcode`. `main` holds the upstream release plus our work.
   - A sync merges the next upstream **release tag** using
     `cavcode/script/sync-upstream.sh`.
   - Two real merges were simulated, including one 6,724-commit jump. In both,
     the script resolved every conflict with no human input.
2. **Our code** lives in one top-level folder, `cavcode/`, which is the
   workspace package `@cavcode/cavcode`.
   - Upstream files are touched only at **22 hook points**, about 67 lines.
     Each one carries a `// cavcode:` marker.
   - Everything else uses opencode's own extension points: plugins,
     transforms, policies, RPC, TUI plugins, service config, env, and build
     plugins.
3. **Only our runtime.** These layers each block other providers, so any one
   failing still leaves the others:
   - A **built-in plugin allowlist** (hook in `PluginInternal.list`). It drops
     every third-party provider, websearch, models.dev and Console plugin.
   - A **policy document** that outranks user and project config:
     `provider.use` is denied for everything except `cavs`, and the same
     pattern applies to integrations.
   - Env kill switches.
   - An **empty bundled catalog**.

   We prove it three ways: a provider/model lock test, an in-process egress
   test, a Docker DNS-sinkhole egress test of the compiled binary, and a
   ratchet on the hosts found in the binary.

4. **Prune.** About 11,400 of upstream's 17,706 files are deleted: the desktop
   app, Rust ports, cloud services, SDKs, Nix, workflows, extra plugins and
   translated READMEs. Pruned paths are re-deleted automatically on every
   sync.
5. **Branding.**
   - Binary `cavcode`, with its own data directories (`~/.local/share/cavcode`,
     and so on).
   - TUI logo and name.
   - `cavcode --version` prints `0.1.0 (opencode 2.6.4)`.
   - User-visible strings are rewritten at bundle time from a reviewed lock
     file, so source files stay untouched.
   - LICENSE stays as is. NOTICE and README credit opencode.
6. **Models.** The `cavs` provider is backed by `cavs-mesh serve`, shared
   with CavChat (MODELS.md).
   - The CLI has `cavcode models [list|pull|rm|use]`.
   - The TUI has a `/download` catalog dialog showing install state, size and
     progress.
   - On first run, CavCode suggests a model based on the machine's RAM.
7. **Account.** CavChat is an opencode integration with a device-link method.
   - It is stored in opencode's own credential store (SQLite, mode 0600).
   - Commands: `cavcode login|logout|whoami`.
   - The heartbeat runs in the background service. On `session_revoked` the
     credential is wiped and the remote host stops.
   - The user signs in once at first run. After that, local work never needs
     the network.
8. **Remote.** The host runs inside the managed background service
   (`cavcode serve --service`).
   - It opens a WebSocket to the relay and encrypts end to end
     (`cavcode-remote/1`).
   - It forwards an **allowlist** of `/api/*` routes to the service's own
     loopback listener with Basic auth; the API itself never listens beyond
     loopback.
   - It is **off by default**. Turn it on with `/remote` or
     `cavcode remote on`.
   - With remote access on, apps on the same network can switch a channel to
     a **direct connection** (`cavcode-path/1`, cavchat-cloud
     `docs/DIRECT.md`): a TCP listener on a random port, bound only to the
     private addresses it offers, open only while an offer is open, taking
     only private sources (at most 4 handshakes from one) and only
     connections that prove a one-time secret sent through the relay channel. On by default;
     `cavcode remote on --no-direct` or `CAVCODE_REMOTE_DIRECT=0` turns it
     off.
   - The same offers can carry an **`iroh` path** (DIRECT.md §4): a peer to
     peer connection through the `cavchat-p2p` engine, a sidecar driven over
     stdin/stdout (`src/remote/p2p/`). The engine admits only the endpoint
     the client announced, once per offer, and the host uses the connection
     only while its route is direct.
   - **Local sessions** (`cavcode/local/1`, DIRECT.md §5) let apps of the
     same account on the network use the computer with no relay: device
     certificates from the account API (authority pinned in the code),
     revocations every 10 minutes, DNS-SD readable only by the account. On by
     default; `cavcode remote on --no-local` or `CAVCODE_REMOTE_LOCAL=0` turns
     them off.
   - The protocol the app follows is in `cavcode/docs/remote-api.md`.
9. **Release.**
   - All 5 targets are cross-compiled from this Mac with Bun.
   - `cavs-mesh` is bundled, pinned in `cavcode/mesh.json` and updated with
     `cavcode/script/bump-mesh.ts`.
   - `cavchat-p2p` is bundled the same way, pinned in `cavcode/p2p.json` and
     updated with `cavcode/script/bump-p2p.ts` (builds under
     `CAVCODE_P2P_DIST`, default `/Volumes/Data/cavcode-dist/p2p`; every
     binary must be listed in the build's `SHA256SUMS`). The release refuses
     an engine older than 0.2.0 and one whose `--version` differs from the
     pin, and signs it on macOS with the hardened runtime, no entitlements
     and the fixed identifier `cavchat-p2p` (`cavcode/script/lib/sign.ts`).
     The fixed identifier makes the ad hoc signature deterministic, so the
     signing leaves the pinned bytes as they are: cavchat-p2p's
     `build-all.sh` signs the macOS sidecars the same way before writing
     `SHA256SUMS`, `bump-p2p.ts` refuses a macOS engine that is not already
     signed so, and the release checks every engine it is about to ship
     against the pin after signing. A built CavCode runs only the engine next
     to it whose size and hash match the pin, and ignores `CAVCODE_P2P_BIN`.
   - Assets go to R2 through `cavchatctl`.
   - Upgrades use our own `Updater.Service`. Install scripts install into
     `~/.cavcode/bin`.

---

## 1. Base, branches and upstream sync

### 1.1 Repository layout

- `Bit-Lake-Lab/cavcode` is **private**. Remote `upstream` is
  `https://github.com/anomalyco/opencode.git`, fetch only.
- `main` = `v2.6.4` + prune + hooks + `cavcode/`. Releases are tagged
  `cavcode-v0.1.0`. Never use plain `v*`: those names belong to upstream tags
  we fetch.
- `upstream.tag` in `cavcode/package.json` holds the last merged upstream tag,
  e.g. `v2.6.4`. It is the single source for "which opencode are we" (version
  string, sync base). (The design called it `cavcode/UPSTREAM`.)
- Work happens on branches merged into `main` by PR. A sync is a PR from
  `sync/<tag>`.

### 1.2 Why we merge tags, not `dev`

- Upstream release tags are single "release: vX.Y.Z" commits cut off `dev`.
  **They are not ancestors of one another.**
- Upstream ships fast. On 2026-12-17/18 alone it tagged v2.6.0, 2.6.1, 2.6.3
  and 2.6.4. Minors came every 1–3 weeks (v2.1.0 on 10-20, v2.2.0 on 10-27,
  v2.3.0 on 11-13, v2.4.0 on 11-23, v2.5.0 on 12-09, v2.6.0 on 12-17).
- `upstream/dev` had 6,275 commits in the last month. 4,105 of them were in
  `packages/desktop`, and 1,308 in the ten packages the CLI is made of.
- Tags are what upstream tested and released. Merging a tag brings in
  everything since the last one. The only systematic conflicts are the version
  lines that each release commit rewrites (`CHANGELOG.md`, `bun.lock`, about
  25 `package.json` files), and the script resolves those.
- Recommended cadence: sync the newest patch of each minor, plus any patch
  with a fix we need. Syncing every patch also works, since syncs are cheap.

### 1.3 What we change in upstream files

Rules:

- Every edit to an upstream file is a **hook**. A hook is the smallest change
  that hands control to `cavcode/`, and it carries a `// cavcode:` comment.
- `cavcode/script/check-hooks.ts` keeps a manifest of expected hook counts per
  file and fails if a marker is lost or an unlisted file differs from
  upstream:
  - `git diff <upstream.tag> -- . ':!cavcode'` must list exactly the files of
    `cavcode/build/hooks.manifest`, each with its count of `cavcode` lines.

| #   | File                                                | Change                                                                                                                                                                                       | Lines | Commits 2 mo / 1 mo            |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------ |
| H1  | `packages/util/src/global.ts:12`                    | `const app = "cavcode"`. Own XDG data, config, cache and state dirs, also in dev and tests.                                                                                                  | 1     | 0 / 0                          |
| H2  | `packages/core/src/plugin/internal.ts`              | Import after line 1. `pre: resolve(CavcodePlugins.pre(pre))` and `post: resolve(CavcodePlugins.post(post))` in `list()` (lines 332-335).                                                     | 3     | 51 / 27                        |
| H3  | `packages/tui/src/plugin/builtins.ts`               | Import, plus `...CavcodeTui.plugins` at the end of `builtins`.                                                                                                                               | 2     | 2 / 0                          |
| H4  | `packages/tui/src/logo.ts`                          | `logo` becomes the CavCode wordmark (`go` is kept).                                                                                                                                          | 4     | 0 / 0                          |
| H5  | `packages/cli/src/index.ts`                         | Import. `Runtime.run(...CavcodeCli.commands(Commands, Handlers), { version: CavcodeCli.version })` (line 147). `Effect.provide(CavcodeCli.updater)` (line 157).                              | 3     | 9 / 5                          |
| H6  | `packages/cli/src/server-process.ts`                | Import. After `if (server === undefined) return` (line 211): `if (options.mode === "service") yield* CavcodeService.start({ password, server })`.                                            | 2     | 12 / 7                         |
| H7  | `packages/cli/script/build.ts`                      | Import. `const binary = CavcodeBuild.binary` (line 21). `...CavcodeBuild.plugins(item)` first in the plugin list (line 207). `...CavcodeBuild.define` after `OPENCODE_CLI_NAME` (line 244).  | 4     | 14 / 5                         |
| H8  | `packages/cli/src/services/retained-image.ts:64`    | Windows: retain `~/.cavcode/bin/cavcode.exe`.                                                                                                                                                | 1     | 0 / 0                          |
| H9  | `packages/server/src/cors.ts:3,18`                  | Trust our origin instead of `https://*.opencode.ai`. Security-relevant, because the default trust applies to every request.                                                                  | 1–2   | 0 / 0                          |
| H10 | `package.json`                                      | `"cavcode"` added to `workspaces.packages`. Possibly also dropping the orphaned `vite@8.2.4` patch entry (see 1.4).                                                                          | 1–2   | 122 / 27 (version bumps; auto) |
| H11 | `.gitignore`                                        | Append `.claude/`.                                                                                                                                                                           | 1     | 3 / 3                          |
| H12 | `README.md`                                         | Replaced by ours (credits opencode). The sync rule is "ours wins".                                                                                                                           | —     | 7 / 1                          |
| H13 | `packages/core/src/permission.ts`                   | Import. In `evaluateInput`: an `ask` that `CavcodePermission.needsPerson` names (a path outside the project) returns `required: true` (§3.5).                                                | 2     | —                              |
| H14 | `packages/tui/src/editor.ts`                        | Import. `connection: CavcodeEditor.connection(discoverEditorConnection)`: never Claude Code's `~/.claude/ide` lock files (§3.5).                                                             | 2     | —                              |
| H15 | `packages/core/src/shell/permissions.ts`            | Import. After the `cd` directories: `CavcodeShell.written` adds the paths the command writes; when it cannot tell, the request is `*` (§3.5).                                                | 3     | —                              |
| H16 | `packages/tui/src/component/logo.tsx`               | Import. First in the logo box: `<CavcodeLogo.Mark>`, the CavChat mark above the wordmark, left out in small terminals (§5).                                                                  | 2     | —                              |
| H17 | `packages/cli/src/run/noninteractive.ts`            | Import. The reply to a refused request: `CavcodeRun.refusal` names the working directory for a path outside the project, else upstream's text (§3.5).                                        | 2     | —                              |
| H18 | `packages/tui/src/routes/home.tsx`                  | Import. Before `return (`: when `cavcodeLook.Home` is set, the home screen is ours, with upstream's `Prompt`, its forms and the function that draws one handed to it (§5.1).                 | 3     | 3 / 3                          |
| H19 | `packages/tui/src/component/prompt/index.tsx`       | Import. `cavcodeLook.prompt.Working` above the prompt, `Chevron` before the input, `Footer` before upstream's footer; props spread last on the prompt's boxes (rules, padding, hidden rows). | 9     | 25 / 14                        |
| H20 | `packages/tui/src/routes/session/index.tsx`         | Import. `session.Top` first in each transcript row, `flow` on the transcript's wrapper, `Spacer` after the prompt; props spread last on the person's message, the turn footer, block tools.  | 10    | 56 / 21                        |
| H21 | `packages/tui/src/routes/session/message-parts.tsx` | Import. `session.Bullet` before an answer's text; the dot and its colour of an inline tool row (`toolIcon`, `useToolIconColor`), `toolRow` spread on the row.                                | 6     | 6 / 4                          |
| H22 | `packages/tui/src/config/index.tsx`                 | Import. Session tabs default to `cavcodeTabs` (`off`) when the configuration names no mode (§5.1).                                                                                           | 2     | 12 / 5                         |
| H23 | `packages/ai/src/protocols/openai-chat.ts`          | Import. `ParserState.whole` from `CavcodeStream.whole(choice)` in `step`; `finishEvents` returns `CavcodeStream.ended(events, state.whole)`: serve's whole message (§3.3).                   | 4     | 44 / 29                        |

Totals: 22 files and about 71 lines of code. H2 sits in a file that
changes often (about one commit a day), and so do H19 and H20 (the prompt and
the session screen, 25 and 56 commits in two months up to 2026-12-19); their
hooks are single lines next to stable markup, and all five look hooks (H18–H22)
re-applied with no conflict onto `upstream/dev` of 2026-12-19, as does H23 (OpenAI Chat's parser, 44 commits in two
months: its four lines sit at the import list and at the ends of the parser state, of `step`'s state and of
`finishEvents`). H2's hook is in `list()`, which changed
4 times in 2 months. A changed `list()` still re-applies cleanly with
`git apply -3` unless the `return { pre, post }` shape itself changes.

### 1.4 Prune list (`cavcode/prune.txt`)

Pruned paths are deleted on `main` and **re-deleted on every sync**, which
also removes new upstream files under them. 128 such files appeared between
v2.6.1 and v2.6.4.

| Path                                                                                      | Files at v2.6.4 | Upstream commits, last month | Why it goes                                                                                    |
| ----------------------------------------------------------------------------------------- | --------------- | ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `.github/workflows`                                                                       | 28              | 35                           | Upstream CI, release and bots. They use opencode infra and secrets.                            |
| `.github/{ISSUE_TEMPLATE,CODEOWNERS,pull_request_template.md,catalog-refresh,nix-hashes}` | few             | —                            | Upstream team process.                                                                         |
| `packages/desktop`                                                                        | 4,616           | 4,105                        | Rust desktop app and web UI. We build headless (`--skip-web-ui`); the CavChat apps are our UI. |
| `packages/cli-rs`                                                                         | 2,278           | 276                          | Rust client rewrite, not shipped.                                                              |
| `packages/ai-rs`                                                                          | 302             | 97                           | Rust port of `@opencode/ai`, crates.io.                                                        |
| `packages/process-daemon`                                                                 | 64              | 5                            | Rust PTY daemon. The CLI embeds the prebuilt npm `@opencode/pty@0.6.1`.                        |
| `packages/plugins`                                                                        | 121             | 16                           | Cloudflare, Vercel, S3 and Figma artifact plugins.                                             |
| `packages/data`                                                                           | 221             | 60                           | opencode cloud data app and server.                                                            |
| `services`                                                                                | 3,784           | 224                          | opencode.ai site, update, files, legacy and data services.                                     |
| `sdks`                                                                                    | 15              | 15                           | VS Code extension and others.                                                                  |
| `salesforce`                                                                              | 13              | 0                            | Salesforce integration.                                                                        |
| `nix`, `flake.nix`, `flake.lock`                                                          | 8               | 19                           | Nix packaging.                                                                                 |
| `install`                                                                                 | 1               | 4                            | opencode's installer. Ours is `cavcode/install/`.                                              |
| `README.*.md` (21 translations)                                                           | 21              | —                            | Upstream marketing. Our README replaces them.                                                  |

Kept on purpose:

- `.github/TEAM_MEMBERS`, which `packages/script/src/index.ts:51-56` requires.
- (As built, `.github` is pruned except `TEAM_MEMBERS`; the codesign
  entitlements are copied to `cavcode/build/entitlements.plist`.)
- `specs/`, `patches/`, `script/`, `AGENTS.md`, `CONTRIBUTING.md`, `LICENSE`.

Candidates to check in phase 2, pruned only if the tooling accepts it:

- `packages/sdk` (47 files), `packages/locale` (5) and `packages/nav-menus` (9).
  The CLI does not import them.
- `turbo.json` names `@opencode/sdk#verify:package`. Root `script/pack.ts`
  packs `sdk`, but we never run it.

How the build changes:

- Workspace globs that now match nothing (`services/*`, `packages/data/*`,
  `packages/plugins/*`) stay as they are. Bun 1.4.4 accepts an empty glob:
  tested in scratch with a workspace containing `services/*` and no
  `services/` folder.
- `bun.lock` is regenerated by `bun install` after every sync.
- `patchedDependencies["vite@8.2.4"]` becomes orphaned. If Bun refuses it,
  H10 also drops that line.
- The binary is built with `--skip-web-ui`, because `packages/desktop/target/web`
  is gone. The local API is unchanged; only the bundled browser UI is missing.
- `packages/simulation` must stay, because `verifySimulationGraph` needs it in
  the build graph.
- Upstream tests that refer to pruned paths or to the `opencode` directory
  name are listed with reasons in `cavcode/test/upstream-known-failures.txt`.
  Examples: `cli/test/updater-install.test.ts`, which needs `install`, and
  `util/test/global.test.ts:30,86`, which expects `.../opencode`. The sync
  check runs the upstream suites with those excluded.

### 1.5 `cavcode/script/sync-upstream.sh`

```
sync-upstream.sh [<tag>]        # default: newest vX.Y.Z tag on upstream
```

1. **Preconditions.**
   - Clean tree.
   - `bun --version` equals root `packageManager` (`bun@1.4.4` today). If it
     doesn't, print the exact install command and stop.
   - `git fetch upstream --tags`.
2. `OLD=<upstream.tag>`. `NEW=<tag>`. Then
   `git switch -c sync/$NEW main` and `git merge --no-ff --no-commit $NEW`.
   Conflicts are expected.
3. **Re-prune.** `git rm -r -f -q --ignore-unmatch -- $(cat cavcode/prune.txt)`
   plus `README.*.md`.
4. **Resolve each remaining unmerged path `f`, in this order:**
   1. `f` is in the "ours wins" list (`README.md`): keep ours.
   2. Upstream deleted `f` (no stage 3) and we never touched it: `git rm`.
   3. We never changed `f` (`git diff --quiet $OLD HEAD -- f`), or `f` is
      `bun.lock`: take theirs.
   4. Otherwise `f` is a hook file. Take theirs, then re-apply our patch with
      `git diff $OLD HEAD -- f | git apply -3`. If that fails, leave the
      conflict and add `f` to HUMAN.
5. If HUMAN is not empty, stop. For each file, print the intent of its hook
   (from the table in 1.3), `git diff $OLD HEAD -- f`, and how to continue
   (`sync-upstream.sh --continue`).
6. Record `NEW` as `upstream.tag`, then `bun install` (regenerates `bun.lock`
   without the pruned workspaces), then `git add -A`.
7. **Checks.** Long jobs run under `nice`.
   - `check-hooks`: the hook manifest and the "only these files differ" rule.
   - `check-plugins`: compares upstream's built-in plugin IDs against our
     allowlist (section 3.1). New IDs are printed. They stay **dropped** until
     someone adds them to the allowlist.
   - The same for top-level CLI commands (part of `check-plugins` as built).
   - `bun turbo typecheck --concurrency=3`.
   - Our tests: `bun test` in `cavcode/`, which covers lock, egress, account,
     remote, mesh and updater with fakes.
   - The `check-remote-routes` test: every allowlisted remote route must still
     exist in `packages/protocol/openapi.json` with the same method.
   - Upstream suites (`cavcode/script/test-upstream.sh`, with `--full` only:
     they take long and clash with a running dev service), minus
     `cavcode/test/upstream-known-failures.txt`.
   - A host build (`--single`) followed by the ratchets:
     `cavcode/build/brand.lock` (rewritten literals) and
     `cavcode/build/hosts.lock` (URL hosts found in the binary). A ratchet
     diff stops the sync until someone reviews it and accepts it with
     `--accept-locks`.
   - The compiled smoke test: `cavcode --version`, `cavcode models list` and
     `cavcode run` against the fake mesh.
8. `git commit -m "Merge upstream opencode $NEW"` on `sync/$NEW`. A failing
   check leaves the merge staged but uncommitted; fix it and run
   `sync-upstream.sh --continue`. The PR is merged with a merge commit, never
   squashed, so the next sync has the right merge base.

### 1.6 Validation (done in phase 1)

I built a fork state in a scratch worktree: prune plus hooks H1–H8, H10 and
H12, plus `cavcode/package.json`. Then I merged a newer release into it.

| Fork base → merged tag | Upstream commits | Conflicts                                                                 | Left for a human |
| ---------------------- | ---------------- | ------------------------------------------------------------------------- | ---------------- |
| v2.6.1 → v2.6.4        | 4 releases       | 1,238 (25 content, all version bumps; 1,213 modify/delete in pruned dirs) | 0                |
| v2.4.5 → v2.6.4        | 6,724            | 1,126                                                                     | 0                |

- In both cases `git diff --cached v2.6.4 -- <not pruned, not cavcode>` was
  exactly the 9 hook files plus README. The hooks had re-applied cleanly onto
  the new upstream code.
- In the larger jump, the `internal.ts`, `index.ts`, `server-process.ts` and
  `build.ts` hooks all merged cleanly.
- Two resolver rules (4.1 and 4.2 above) came out of the larger jump:
  - Upstream deleted packages (`packages/app`, `gui-plugins`, `patchmark`,
    `session-ui`) that conflicted only on version bumps.
  - `README.md` needed the "ours wins" rule.

The prototype resolver is in the scratchpad (`sync-prototype.sh`). Phase 2
turns it into the real script.

### 1.7 What a human still resolves

| Case                                                                                                                                                                                        | How often                   | Effort                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------- |
| A hook's anchor was rewritten upstream, so `apply -3` fails. Most likely in `internal.ts` `list()`, the `Runtime.run` line, `server-process.ts` around line 211, or the build plugin array. | Rare. None in 6.7k commits. | 5–30 min. The hook intent is in 1.3.                       |
| New upstream built-in plugin or CLI command                                                                                                                                                 | Most minors                 | Decide: allowlist it or leave it dropped.                  |
| A new host in the binary, or new brand literals (ratchets)                                                                                                                                  | Most minors                 | Review the diff, accept or add a rewrite.                  |
| An upstream API change that breaks our plugin, RPC, TUI-plugin or HttpApi usage                                                                                                             | Occasionally                | Typecheck and our tests point at it. Fix it in `cavcode/`. |
| A remote route renamed or removed                                                                                                                                                           | Rare                        | Update `remote-api.md` and tell the app. Cross-repo.       |
| A `packageManager` bump                                                                                                                                                                     | Every few weeks             | Install the new Bun (the script tells you how).            |

Expected cost: a routine sync is one command plus about 10–20 minutes of
review and test time. When a hooked function is restructured, add up to about
an hour.

---

## 2. Where our code lives

```
cavcode/                         workspace package @cavcode/cavcode (deps: workspace packages only)
  package.json                   version = CavCode version (0.1.0)
  UPSTREAM                       last merged upstream tag
  prune.txt                      paths deleted from upstream
  mesh.json                      pinned cavs-mesh (version, commit, sha256 per target, signing key)
  p2p.json                       pinned cavchat-p2p (version, commit, sha256 per target)
  src/
    hooks/                       the only modules upstream files import (H2, H3, H5, H6, H7)
      plugins.ts                 CavcodePlugins.pre/post: built-in allowlist + our server plugins
      tui.ts                     CavcodeTui.plugins
      cli.ts                     CavcodeCli.commands/version/updater
      service.ts                 CavcodeService.start (heartbeat, remote host)
    lock/                        allowlists (plugin IDs, commands), policy document, env kill switches
    mesh/                        ensure/spawn/reuse cavs-mesh, client (catalog, pull SSE, delete), RAM pick
    provider/                    the `cavs` provider plugin
    account/                     CavChat integration (device link, Identity Toolkit, refresh, heartbeat), API client
    remote/                      relay socket, sessions, cavcode-remote/1 crypto, tunnel, route allowlist
      direct/                    cavcode-path/1: offers, LAN listener, iroh path, handshake, frames, path switching
      p2p/                       cavchat-p2p sidecar: process, typed commands, streams, device key, certificates
      local/                     cavcode/local/1 sessions: length-prefixed messages, path.info, tunnel
    updater/                     Updater.Service for our release API
    tui/                         TUI plugins: /download, /remote, /issue, first-run, status slot, account notices
      look/                      the interface's look (§5.1): welcome header, prompt and footer, transcript marks, /context
    cli/                         models, login/logout/whoami, remote, issue, upgrade/uninstall handlers
    support/                     reports to Bit Lake Lab Support: details, redaction, ticket, client (§7.1)
    skills/                      cavcode docs skill (credits opencode); replaces upstream's opencode/report skills
  build/
    hooks.ts                     CavcodeBuild.binary/plugins/define
    overrides/                   modules swapped at bundle time (empty models catalog, parsers config)
    rewrites.ts, brand.lock      bundle-time string rewrites + reviewed lock
    hosts.lock                   reviewed URL hosts in the compiled binary
  script/                        sync-upstream.sh, bump-mesh.ts, bump-p2p.ts, release.ts, check-*.ts, egress-docker.sh,
                                 dev-remote-host.ts (a host on a fake relay, for testing the apps)
  install/                       install.sh, install.ps1 (served by the website)
  test/                          bun tests + fakes (fake mesh, fake cloud/relay, remote test client)
  docs/                          FORK.md (this), remote-api.md, RELEASING.md
NOTICE                           credit + third-party notices (root, new file; never conflicts)
```

- `cavcode/` imports upstream packages (`@opencode/core/...`,
  `@opencode/plugin/effect`, `@opencode/cli/...`). Upstream imports only
  `@cavcode/cavcode/hooks/*`.
- The package cycle (core → cavcode → core) is only at the package level. Our
  hook modules must not import `plugin/internal.ts`.
- Our package has **no third-party npm dependencies**. Bun gives us `fetch`,
  `WebSocket` with headers, `crypto.subtle` (ECDH P-256, HKDF, AES-GCM) and
  `Bun.spawn`. So updating our own dependencies is only `bump-mesh`,
  `bump-p2p` and the contract.

### 2.1 Why each hook can't be an extension point

| Hook              | Why no extension point works                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1 data dirs      | `Global` is built before any config or plugin loads. `OPENCODE_CONFIG_DIR` moves config only. Sharing `~/.local/share/opencode` with a real opencode would mix databases, credentials and the service registration.                                                                                                 |
| H2 plugin list    | Built-ins are a hardcoded array. Config `plugins: ["-id"]` can remove them, but users can undo that in their own config, and `guarded` IDs (`opencode.provider.opencode`, policy) cannot be removed at all (`internal.ts:309`). Our server plugins also have to be _built in_, because external plugins are denied. |
| H3 TUI builtins   | The same: a hardcoded array. External TUI plugins load from npm or config, which we deny.                                                                                                                                                                                                                           |
| H4 logo           | `logo.ts` exports constants. There is no theme or plugin slot for the home wordmark.                                                                                                                                                                                                                                |
| H16 mark          | The wordmark is drawn by `component/logo.tsx` from `logo.ts`; there is no slot above it for the CavChat mark.                                                                                                                                                                                                       |
| H5 CLI            | `Commands` and `Handlers` are fixed values passed to `Runtime.run`. The updater layer is provided right there. There is no CLI plugin API.                                                                                                                                                                          |
| H6 service        | The only place that knows the service password and server after start. A server plugin cannot see the password or the listener.                                                                                                                                                                                     |
| H7 build          | The binary name, plugin array and defines are local constants in the script.                                                                                                                                                                                                                                        |
| H8 retained image | A hardcoded install path, used during Windows upgrades.                                                                                                                                                                                                                                                             |
| H9 CORS           | A hardcoded regex. The `cors` option only _adds_ origins.                                                                                                                                                                                                                                                           |
| H10–H12           | Package wiring, the git ignore rule, the README.                                                                                                                                                                                                                                                                    |
| H18–H21 look      | Slots only add content in fixed places (`home.footer`, `prompt.footer`, `session.composer.top`) and cannot change or hide upstream's own boxes: the home logo, the prompt's panel and status rows, the turn footers and the transcript's marks. Plugins cannot mount slots of their own.                            |
| H22 tabs          | The default of `tabs.mode` is computed in `resolve`; a TUI plugin runs after the configuration is resolved and cannot change it.                                                                                                                                                                                    |
| H23 whole message | The parser drops the finish chunk's `message`; only it can end the text block with a value of its own (`text-end.text`). The `http.response` hook sees the bytes, but the text they carried is already on screen.                                                                                                   |

### 2.2 Extension points used instead of edits

| Need                                                                  | Mechanism (no upstream diff)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lock providers, integrations, websearch, pairing and external plugins | A policy document injected with `config.integration(id, document)`. The same mechanism the Console uses at `core/src/plugin/provider/opencode.ts:335`. Its policies outrank global, project and env config; only managed policies are above it (`core/src/config.ts:366-440`).                                                                                                                                                                                            |
| Filter what remains                                                   | `ctx.provider.transform`, `ctx.model.transform`, `ctx.integration.transform`, `ctx.websearch.transform`, `ctx.skill.transform`.                                                                                                                                                                                                                                                                                                                                           |
| Rewrite model requests to the live Mesh URL and token                 | Session hook `http.request` (`plugin/src/effect/session.ts:94-101`; `request` is mutable).                                                                                                                                                                                                                                                                                                                                                                                |
| Models download from the TUI and the apps                             | `ctx.rpc.register` (`plugin/src/effect/rpc.ts`). Served at `POST /api/rpc/{rpcID}/{method}`, with `rpc.*` events on `/api/event`.                                                                                                                                                                                                                                                                                                                                         |
| TUI features                                                          | TUI plugin API (`plugin/src/tui/context.ts`): keymap commands with `slash`, dialogs with actions, slots (`home.footer.status`), toasts, `client`.                                                                                                                                                                                                                                                                                                                         |
| Default service port                                                  | `ServiceConfig` (`cli/src/services/service-config.ts`). Before the first service start, our CLI hook writes a port distinct from opencode's `0xC0DE`. Proposed: `0xCAFE`, and `0x7CAF` on Windows.                                                                                                                                                                                                                                                                        |
| Kill switches                                                         | Our CLI hook sets these at import time, before any handler runs: `OPENCODE_DISABLE_MODELS_FETCH=1`, `OPENCODE_DISABLE_FREE_MODELS=1`, `OPENCODE_DISABLE_AUTOUPDATE=1`, `OPENCODE_FLAGS=-machines,-console_watches,-artifacts,-browser_stream_tunnel`. Upstream reads them at call time (`server-process.ts:121`, `core/src/model.ts:150`, `updater.ts:608`). The service process is spawned from the same binary (`cli/src/util/process.ts:5-11`) and runs the same hook. |
| Default model                                                         | The `model` field of our config document is set to `cavs/<id>` from the user's choice.                                                                                                                                                                                                                                                                                                                                                                                    |
| Bundle-time swaps                                                     | Our Bun plugins run **first** in the plugin list (H7). Verified with Bun 1.4.4: with two `onLoad` handlers on the same file, the first registered wins. That lets us replace `core/src/models-dev/bundled.ts` (empty catalog) and `tui/src/parsers-config.ts` (embedded grammars), and apply string rewrites.                                                                                                                                                             |

The kill switches also include `OPENCODE_DISABLE_CLAUDE_CODE=1`: CavCode never reads Claude Code's files (§3.5).

### 2.3 Bundle-time rewrites (brand and URLs)

There are about 80 user-visible `OpenCode` literals in the TUI and CLI
(30 files), and 91 in core, many of them in prompts ("You are OpenCode…").
Editing them in source would add about 60 conflict-prone files. Instead:

- `cavcode/build/rewrites.ts` runs in an `onLoad` plugin for `.ts`, `.tsx`,
  `.txt` and `.md` under `packages/{tui,cli,core,server}/src`.
- It replaces `\bOpenCode\b` only **inside string or template literals and
  JSX text**. Identifiers such as `OpenCode.make` and `OpenCodeTools` are left
  alone.
- It has an exclusion list for literals with protocol meaning: `X-OpenCode-*`
  headers, `@opencode/*`, `opencode.json`, plugin IDs, and the Basic username
  `opencode`.
- Explicit entries change specific URLs:
  - The MCP CIMD URL (`core/src/mcp/oauth.ts:38`) points to our hosted
    `client.json`.
  - The crash link (`tui/src/component/error-component.tsx:226`) points to our
    support page.
  - The webfetch UA (`core/src/tool/plugin/webfetch.ts:56-57`) becomes
    `CavCode/<v>`.
- Every replacement is written to `brand.lock` (file, before, after). The
  build fails when the set differs from the committed lock, so each sync shows
  the new literals for review.
- Rewrites apply to the compiled binary only. `bun run dev` still says
  OpenCode. Behaviour (dirs, providers, lock) comes from source hooks and
  plugins, so it is the same in dev, tests and the binary.

---

## 3. Only our runtime and models

### 3.1 Built-in plugin allowlist (`cavcode/src/lock/plugins.ts`)

`CavcodePlugins.pre/post` keep the upstream entries whose `id` is in the
allowlist, in upstream order, and append ours. **Unknown IDs are dropped.**

| Upstream built-ins (`internal.ts:226-305`)                                                                                                                                                                                                                                                                                                  | Decision                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ModelsDevPlugin`                                                                                                                                                                                                                                                                                                                           | **drop**. Every models.dev provider and integration, plus env-var auto-connect.                                                                                 |
| `...ProviderPlugins` (`core/src/plugin/provider.ts:41-79`, about 37 entries: Zen/Console `opencode`, ChatGPT, Copilot, GitLab, Google, xAI, Poe, Azure, Bedrock, Cloudflare, OpenRouter, Ollama, LM Studio, vLLM, claude-agent…)                                                                                                            | **drop all**. `cavs` replaces them.                                                                                                                             |
| `...WebSearchPlugins` (Exa, Firecrawl, Parallel, Tavily, TinyFish, Perplexity)                                                                                                                                                                                                                                                              | **drop**.                                                                                                                                                       |
| `ConfigProviderPlugin`, `GatewayDiscoveryPlugin`, `DynamicProviderPlugin` (post)                                                                                                                                                                                                                                                            | **drop**. They are user-configured providers, gateways, and runtime npm SDK installs.                                                                           |
| `WebSearchTool`, `ConfigObservers.websearch`                                                                                                                                                                                                                                                                                                | **drop**. There is no provider behind them.                                                                                                                     |
| `ImageGenerateTool`, `VideoGenerateTool`                                                                                                                                                                                                                                                                                                    | **drop**. They need cloud providers.                                                                                                                            |
| `MachineTools`                                                                                                                                                                                                                                                                                                                              | **drop**. iroh machines; the flag is off anyway.                                                                                                                |
| `BrowserPlugin`                                                                                                                                                                                                                                                                                                                             | keep only if it works headless. Verify in phase 2. Otherwise drop.                                                                                              |
| Everything else: tools (read, write, edit, patch, glob, grep, shell, todo, question, subagent, skill, webfetch, wait, cancel, classify, env-secret, MCP tools, cross-session, artifact and automation tools), agents, plan, commands, goal, skills, VCS, config observers, identity, MCP, policy (`ConfigPolicyPlugin`, must stay), warming | **keep**.                                                                                                                                                       |
| Ours                                                                                                                                                                                                                                                                                                                                        | `cavcode.provider.cavs`, `cavcode.account` (CavChat integration and policy document), `cavcode.models` (RPC), `cavcode.skills`, `cavcode.loop`, `cavcode.paths` |

`guarded` (`internal.ts:309`) still names `OpencodePlugin.id`. Since that plugin
is no longer in the list, the entry has no effect.

### 3.2 Policy document (from `cavcode.account`, always injected)

Within one document the later statement wins:

- deny `provider.use *`, then allow `provider.use cavs`
- deny `integration.connect *` and `integration.use *`, then allow `cavchat`
- deny `websearch.use *`
- deny `experimental.server.pair *` (upstream's OpenTunnel and QR pairing)
- deny `plugin.use *` (external npm, git and file plugins; see open question 6)
- `mcp.use` stays allowed (the user's own MCP servers)

The exact statement shape comes from `schema/src/config/policy.ts` and
`core/src/managed-policy.ts`. Phase 2 must check that `plugin.use` does not
cover built-ins.

### 3.3 The `cavs` provider (`cavcode/src/provider/`)

Modelled on `createLocalProviderPlugin` (`core/src/plugin/provider/local.ts:30`)
but with a dynamic endpoint:

- **Provider.** id `cavs`, name "CavCode", package
  `@opencode/ai/providers/openai-compatible`.
- **Settings.** `baseURL` = the live Mesh URL + `/v1` and `apiKey` = the Mesh
  token. Compatibility: `reasoningField: "reasoning_content"` (contract §1),
  `maxTokensField: "max_tokens"`.
- **Sampling** (`withSampling`, MODELS.md §2). A request gets the catalog
  entry's `temperature`, `top_p`, `top_k` and `min_p` where it sets none. The
  entry's penalties (`repetition_penalty`, `presence_penalty`,
  `frequency_penalty`, `repeat_last_n`, cavs-mesh 0.9.15) and thoughts' budget
  (`reasoning_budget`, 0.9.16) are left out: the runtime applies the entry's
  own where a request names none, as CavChat leaves them null. `max_tokens`
  is `limit.output`: a quarter of the context, at most 16 384, and since
  0.2.16 never below the entry's `sampling.max_tokens` (4096 for a model that
  thinks even when not asked; serve ignores that key), so such a model has
  room to answer after its thoughts (the runtime keeps a quarter of
  `max_tokens`, 256 to 1024, for the answer unless the entry gives a budget).
- **The whole message** (since 0.2.16, hook H23, `cavcode/src/hooks/stream.ts`).
  From cavs-mesh 0.9.15 a stream whose pieces were not the whole answer (a
  model that went on thinking after it closed its thoughts: those later
  thoughts went out as `content`) ends with the message as a whole on the
  chunk with the finish reason (`choices[0].message`: `content` and
  `reasoning_content`). The text block then ends with that content and the
  thoughts block with those thoughts (`text-end` / `reasoning-end` with
  `text`, which replaces what the deltas made), in the transcript shown and in
  the one sent back on the next turn; CavChat's `ChatAccumulator` does the
  same. Without it, the pieces stand.
- **Models.** Only _installed_ models CavCode can use, from `GET /v1/models`,
  merged with catalog metadata: `context_length` → `limit.context`;
  `capabilities` → `tools`, image input and reasoning; `name`; cost 0. A model
  is CavCode's when its `products` (on the runtime's entry, else the catalog
  entry) has `code`; older catalogs without `products` are all CavCode's.
  Since 0.2.1 CavChat's installed models that call tools (`capabilities.tools`,
  kind `chat`; Gemma 4 for one) are offered after them, named
  "<name> (chat model)".
  - The provider reads the cache file `<data>/models.json` and reloads when it
    changes (checked every 2 s; it is written by the CLI, the TUI and this
    plugin). It re-reads the runtime's list when the runtime's state file
    changes (a runtime started, by CavCode or CavChat).
  - Before the models are offered, the provider reads the list once, so
    `cavcode run -m cavs/<id>` and the interface's first pick see what the
    runtime has though this home never listed it (a new home, a model CavChat
    installed since). It reads the list from the running runtime. With none
    running, it starts the runtime only when this home has no list yet and
    the shared folder holds a store (`models/` or `installed.json`), never on
    a machine with no models. It waits at most 10 s; a slower runtime is left
    to the refresh that follows. Until 0.2.9 that read ran in the background,
    and a new home's first `run -m` said "Model unavailable".
  - While CavCode is in use (a model request in the last 10 minutes) the
    server also follows the runtime's `/v1/events` (below), so the list a
    remote device sees follows what CavChat installs or removes. It does not
    follow longer: an open events stream keeps the runtime from idle-exiting.
- **Runtime folder** (MODELS.md §1): `$XDG_DATA_HOME/cavchat/runtime`, else
  `~/.local/share/cavchat/runtime`; on Windows
  `%USERPROFILE%\.local\share\cavchat\runtime`. `CAVCHAT_RUNTIME_DIR` moves it
  (`CAVCODE_MODELS_DIR` is a deprecated alias; `CAVCHAT_RUNTIME_DIR` wins). It
  holds the store, `serve.json`, `serve.lock`, the optional `config.json`
  `{"catalog", "source"}`, `downloads/` (installs in progress, kept for a
  resume) and `serve.log` (appended by whichever app started serve). Only
  serve opens the store. `cavcode/src/paths.ts`: `Paths.runtime*`.
- **Migration** (MODELS.md §5, `Mesh.migrate`): on a start where the shared
  folder holds no store yet (no `models/` and no `installed.json`; a
  `config.json` written by a setup script does not count), `<data>/mesh`
  (CavCode 0.1.0's) exists and no variable moves the folder: a 0.1.0 runtime
  still running on it is stopped, and each entry of the old folder is renamed
  into the shared one, skipping names the shared folder already has (its
  `config.json`). If a rename fails, the entries already moved go back and
  CavCode starts with an empty store. Nothing is deleted; the old folder is
  removed only when it is left empty.
- **Mesh lifecycle (`mesh/ensure.ts`), shared by the service, the CLI and
  tests:**
  1. Read `<runtime>/serve.json` (`{pid,url,token,version,api,importer,features}`;
     no `api` counts as 0, no `features` as none). If `GET {url}/health`
     returns `ok`, apply the runtime rule (step 3).
  2. Otherwise spawn `cavs-mesh` from `dirname(process.execPath)`, detached,
     with the flags of MODELS.md §3, the same CavChat uses:
     `serve --source <source> --data-dir <runtime> --state-file <runtime>/serve.json --listen 127.0.0.1:0 --api-token <32 random bytes> --require "signed-by <pinned key>" --catalog-key cavchat/catalog.json --idle-exit 900 [--catalog <catalog>]`.
     `<source>` is `CAVCODE_HUB_URL` (tests), else `config.json`'s `source`,
     else `mesh.json`'s `hub`. `--catalog` is passed only when `config.json`
     has `catalog` (a URL, a path, or `hub` for the hub's v4 file catalog), as
     CavChat does; without it serve reads our backend's catalog v5
     (`https://cavchat-api.bitlakelab.com/v1/models/catalog`, built into
     serve, signature checked against the pinned hub key). Wait for a fresh
     healthy state file (60 s): a second `serve` may have found a live one and
     exited 0.
  3. **Runtime rule** (MODELS.md §3), replacing 0.1.0's version equality: the
     API level first, then the features, then the version. The live runtime
     has `api` > `mesh.json`'s `api`: use it whatever its features and version
     (never downgrade). Lower `api`, or the same `api` without one of
     `mesh.json`'s `features` (`sources`: a serve from before model sources,
     CavChat's or CavCode 0.2.5's), or the same `api`, every feature and an
     older `version` than `mesh.json`'s (compared as semver, a pre-release
     before its release; a version that does not parse is never older), and
     idle: stop it and spawn ours, so the engine fixes CavCode ships reach the
     user without waiting for an idle exit. The same or a newer version: use
     it, so an older CavCode uses a newer serve and two apps never take turns
     replacing it. Older and busy: use it for what it supports (its catalog,
     its phase names; no licence route), and check again after 30 s. The
     state file says it is older; its `/v1/status` (`api`, `features`,
     `version`) confirms it before it is stopped. Idle = `GET /v1/status` has
     no `pulls`, `loading` is null, and `streams` (api 1) is 0; events
     subscribers are not counted. The rule runs every time CavCode attaches to
     the runtime: at start and on every request (each goes through `ensure`);
     following the events never replaces it. If the runtime CavCode just
     spawned is older than `mesh.json` says (a wrong pin), that process stops
     replacing runtimes, so it never restarts them on every request.
  4. The signing key is **pinned in `mesh.json`** and never read from the
     catalog.
  5. Dev and test overrides: `CAVCODE_MESH_BIN`, `CAVCODE_MESH_URL` +
     `CAVCODE_MESH_TOKEN`, `CAVCHAT_RUNTIME_DIR`, `CAVCODE_HUB_URL`,
     `CAVCODE_MESH_IDLE_EXIT`; serve itself reads `CAVS_MESH_CATALOG`.
- **Events (`mesh/events.ts`, MODELS.md §4).** `MeshEvents.follow` never
  starts the runtime: with none running nothing can change the store, so it
  watches the state file (stat every second) and connects to `/v1/events` when
  a runtime is up. `installed` rewrites the cache file; `pull`, `pull_done` and
  `pull_error` of the models CavCode lists are passed on with their name;
  `catalog` re-reads the catalog. A stream silent for 45 s (serve sends a
  keep-alive every 15 s) or dropped is opened again with a backoff, and the
  snapshot on connect puts the cache back in step. An api 0 runtime (no
  events, `404`) is read once, then followed again when another runtime
  starts. Followers: the TUI process while the interface is open, and the
  server while in use (above).
- **Per request.** The `http.request` hook calls `ensure()`. This restarts a
  Mesh that idle-exited, and rewrites origin and token if they changed.
  `404 model_not_installed` (also what a request gets when CavChat removed the
  model meanwhile) becomes a session error that says "Download it with
  /download" and refreshes the cache. `400 context_length_exceeded` maps to
  `ContextOverflow` so compaction runs. `409 MESH-E-RECONVERT` (cavs-mesh 0.9.7
  onward: the installed copy was converted by an older importer than its entry
  accepts, SOURCES.md §6) is handled in the `http.response` hook with the same
  rule as CavChat: a copy kept as it is (`convert.type` `keep`, no Ollama
  per-tensor `layers.files`) is converted again from the store, nothing
  downloaded, with `POST /v1/models/pull {"model", "reconvert": true}`, and the
  request is sent again (requests that meet the same refusal wait for the same
  conversion). Any other would download the model again, and CavCode never
  downloads without being asked: the session error says so, with the size, and
  how to start it ("choose it in /download, or run: cavcode models pull <id>").
- **Stopping.** Only an idle runtime is stopped by `cavcode upgrade` and
  `cavcode uninstall` (`Mesh.stopIfIdle`); CavChat may be answering on it. The
  installers no longer kill it either: they swap the binaries by rename
  (Windows: rename the running exe to `*.old`), and a busy runtime stops by
  itself once idle.

### 3.4 Proof that nothing else is reachable

1. **`cavcode/test/lock.test.ts`.** Boots the server in process
   (`ServerFetch.make`) with a temp HOME.
   - The environment is hostile on purpose: `OPENAI_API_KEY`,
     `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `OPENROUTER_API_KEY`, and
     `OPENCODE_API_KEY` are all set.
   - The project `opencode.json` also configures openai and anthropic
     providers, a websearch provider, an npm plugin, and a custom
     OpenAI-compatible provider.
   - It asserts:
     - `GET /api/provider` returns only `[cavs]`.
     - Every `GET /api/model` entry has `providerID` `cavs`.
     - The only integration is `cavchat`.
     - Websearch is off.
     - The resolved built-in plugin IDs equal the allowlist.
2. **`cavcode/test/egress.test.ts`.**
   - The same boot plus a scripted session: login against a fake cloud, a
     model list, a prompt against a fake Mesh (`Bun.serve` that implements
     `/v1/models` and streaming `/v1/chat/completions` with tool calls), and
     the remote host against a fake relay.
   - `fetch`, `WebSocket` and `net.connect` are wrapped. The test asserts
     every destination is loopback or the fake cloud.
3. **`cavcode/script/egress-docker.sh`.** Runs the **compiled linux binary**
   in a container whose only resolver is a logging DNS sinkhole.
   - The script runs install, `cavcode login` (against staging), `models pull`
     of a tiny test model, and `cavcode run`.
   - The query log must stay within: `cavchat-api.bitlakelab.com`,
     `identitytoolkit.googleapis.com`, `securetoken.googleapis.com`,
     `cavchat-models.bitlakelab.com` (the Mesh), and the R2 download host.
   - `support.bitlakelab.com` is called only when the person sends a report
     (`cavcode issue`, `/issue`, §7.1), so the script never sees it.
4. **`hosts.lock`.** `strings` over the binary, keeping URL hosts. Some
   upstream code stays bundled but unreachable, for example the
   `opencode.ai/inference` strings in `ai/src/providers/opencode.ts`. So this
   is a reviewed baseline that fails on any _new_ host, not a proof of
   absence. The runtime tests (2 and 3) are the proof.

### 3.5 Claude Code's files and paths outside the project

Found in a live check of 0.2.0: a small model, run with `cavcode run --auto`,
overwrote the user's `~/.claude/CLAUDE.md`. Two upstream defaults combined.
opencode reads Claude Code's files for compatibility, so that file was in the
model's instructions. And upstream's agents allow every action
(`schema/src/agent.ts`: `* * allow`), so a write outside the project neither
asked nor was refused. Two fixes:

- **Claude Code's files are never read.** `hooks/env.ts` sets
  `OPENCODE_DISABLE_CLAUDE_CODE=1` when locked. Upstream then passes
  `claude: false` to both config and instruction discovery
  (`cli/src/server-process.ts`). That drops `~/.claude/CLAUDE.md`, the
  `CLAUDE.md` that stands in for a missing `AGENTS.md` in a project, and
  skills, agents and commands under `~/.claude` and project `.claude` folders.
  - The project `CLAUDE.md` fallback goes too. Upstream gates it with the same
    flag as the global file, and keeping it alone would need another hook.
    Projects use `AGENTS.md`.
  - The interface's editor connection read Claude Code's IDE lock files (with
    their auth tokens) in `~/.claude/ide`. H14 turns it off.
    `OPENCODE_EDITOR_SSE_PORT` still connects an editor.
- **A path outside the project waits for a person.**
  - The policy document's settings (`lock/policy.ts`, `permissions`) add
    `external_directory * ask`. Settings sit below global and project config,
    so a user's own rule for a folder wins. They come after every built-in
    agent's rules, so explore's `external_directory allow` is overridden too.
  - H13 marks such an ask `required: true` (`hooks/permission.ts`).
    - `cavcode run --auto` refuses a required request ("auto-rejecting"),
      like `cavcode run` without `--auto`.
    - The interface shows it even in auto-accept mode.
    - "Approve all" skips it.
    - An unattended run (automations) denies it unless its own rules allow it.
  - A folder allowed in `permissions` (`external_directory`, `<dir>/*`,
    `allow`) or approved before with "always" never asks.
- **Shell commands.** A second live check got past the above:
  - The write tool was refused. The model then ran
    `echo -n "outside" > ~/outside.txt` in the shell, and it went through.
  - Upstream's shell check asks for a directory outside the project only for
    `cd`-like commands. It reads no redirection and no file argument.
  - H15 adds what `shell/written.ts` finds. Each path resolves like a `cd`
    target, so one outside the project raises `external_directory`, which H13
    makes required. It reads every simple command again (upstream splits
    them):
    - Output redirections of any command: `>`, `>>`, `>|`, `&>`, `&>>`, `<>`
      and `>&file`. `/dev/null`, `/dev/std*` and descriptor copies are not
      writes. Here-document bodies are skipped.
    - The arguments of any program that may write, and `--opt=`/`key=`
      values. That is everything but a list of readers (`cat`, `ls`, `grep`,
      `head`, `echo`, `awk`, `jq`, …). `find` with `-delete` or `-exec`,
      `sed -i` and `sort -o` count as writers.
    - `~` and `$HOME` are expanded. `sh -c`/`bash -c`/`zsh -c` and `eval`
      are read through, up to three levels.
    - When it cannot tell, the request is `*`, which only a rule allowing
      every directory settles: `--auto` refuses, the interface asks. That
      covers a target or a writer's argument that starts with a variable or
      a command substitution (`> $DIR/x`, `"$f"`, `$(pwd)/y`), `~user`,
      `sh -c "$X"`, and `xargs` feeding a writer.
  - The choices it makes:
    - Reads stay as upstream has them: a reader's arguments and input
      redirections are not checked.
    - A writer's sources are checked like its destinations, so `cp` from
      outside into the project asks too.
    - A loop over `"$f"` asks.
    - PowerShell commands are left to upstream.
  - **Inline code.** A third live check ran
    `python3 -c "open('<home>/outside-py.txt','w').write('x')"`, which the
    shell reading let through.
    - The code given to `python* -c`, `node`/`bun`/`deno -e|--eval|-p`,
      `deno eval`, `perl`/`ruby -e`, `osascript -e` and `php -r` is now
      searched for string literals that name a path, or hold one. That is a
      literal that starts at `/`, a drive letter, `~` or `$HOME`, or climbs
      with `..`. It catches `open('/x')` and `os.system('echo > ~/x')`.
    - Code that builds its paths cannot be read, so the request is `*`. That
      means code using `expanduser`, `environ`, `getenv`, `homedir`,
      `process.env`, `ENV[`, `Dir.home`, temporary folders, `chdir` or
      `HOME`, or joining onto `"/"`. Code the shell expands (`"…$X…"`) is
      the same.
    - `python3 -c "print(1)"` and writes inside the project still go
      through.
  - **This is a heuristic, not a sandbox.** It reads what the command line
    names. A script file, a program, or code that assembles a path some other
    way can still write anywhere. The real fix for unattended runs is an OS
    sandbox around `--auto` (§11, question 13). Until then, run `--auto` only
    where a stray write does no harm.
- **Where to write, and loops** (found in the 0.2.6 checks: Qwen3.5 4B, asked
  to "create a file named hello.py", wrote `/hello.py` three times running).
  - The environment block named the working directory but not that file tools
    resolve relative paths against it. `plugins/paths.ts` adds that line to
    it ("File tools take paths relative to the working directory, such as
    hello.py or src/main.py"). Replaying the captured request, the model wrote
    `/hello.py` 5 times out of 5 without the line and `hello.py` 3 out of 3
    with it.
  - `cavcode run` answered a refused path outside the project with upstream's
    "cannot ask the user for permission … Continue without this action", and
    the model tried `/hello.py` again. H17 (`hooks/run.ts`) answers an
    `external_directory` refusal with the directory refused, the working
    directory, and that relative paths start there; the model then wrote
    `hello.py` (4 out of 4). Other refusals keep upstream's text.
  - The model then looped: about 130 identical `execute` calls over 3.5
    minutes. Upstream's `doom_loop` permission is a setting only in this
    version; nothing detects a loop. `plugins/loop.ts` counts the model's own
    calls per session, any tool including `execute` (not the calls a Code
    Mode program makes), and when one repeats with the same input 3 times in
    a row (`Tuning.limit`), it refuses that call with "CavCode stopped this
    turn: the model called <tool> with the same input 3 times in a row, which
    is a loop. …" and interrupts the session, in the interface and in
    `cavcode run`. Another call in between starts the count again. The
    interrupt is sent once the refusal is recorded, and the session can ask
    the model again before it lands; the plugin's `context` hook holds that
    request (up to 5 s) so the interrupt ends the turn first, and the model
    is never asked after the stop.
  - `test/loop.test.ts` covers the three.
- **Proof.**
  - `test/safety.test.ts`, in process: a write outside the project is
    required and refused, the write inside goes through, and a folder allowed
    in config is written without asking.
  - `script/check-safety.ts`, run by `check-build` on the compiled binary,
    runs `cavcode run --auto` in a temporary home holding
    `~/.claude/CLAUDE.md` and a `~/.claude` skill, against the fake runtime.
    The model writes outside, then inside. The check asserts:
    - the outside file is absent and the inside one present;
    - the run says it refused;
    - the project `AGENTS.md` reached the model;
    - neither Claude Code file did.
  - The unfixed 0.2.0 build fails it on all three counts. The build with H13
    and without H15 fails its shell cases: a redirection, `tee $HOME/…`,
    `cp … ~/…` and `sh -c '… > ~/…'`.
  - `test/shell-written.test.ts` covers the reader. `test/safety.test.ts`
    runs the same shell cases plus `> $VAR/…`, and a shell write inside the
    project that goes through.

---

## 4. Integrations: remove, keep or gate

| #   | Integration (upstream location)                                                                             | Default upstream                     | Decision                            | How                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | models.dev catalog fetch, every 5 min (`core/src/models-dev.ts:917`)                                        | on                                   | **remove**                          | env kill switch + drop `ModelsDevPlugin` + empty bundled catalog (override)                                      |
| 2   | OpenCode Zen free models (`core/src/plugin/provider/opencode.ts:498-509`)                                   | on, first prompt goes to opencode.ai | **remove**                          | provider plugins dropped + env + policy                                                                          |
| 3   | OpenCode Console (device login, remote config, skills, usage, artifacts, watches)                           | after login                          | **remove**                          | dropped with the provider plugins; flags off                                                                     |
| 4   | Update check (`cli/src/services/updater.ts:321-324,542`)                                                    | on (TUI, every 10 min)               | **replace**                         | our `Updater.Service` (H5)                                                                                       |
| 5   | Tree-sitter grammars from GitHub (`tui/src/parsers-config.ts`, 91 URLs)                                     | on (first code block per language)   | **replace**                         | build override: download once at build time (cached, sha-pinned), embed as file assets; fallback: host on our R2 |
| 6   | Env-var auto-connect of catalog providers (`core/src/integration.ts:456-459`)                               | on if the env var is set             | **remove**                          | gone with models.dev; policy                                                                                     |
| 7   | OAuth/subscription providers (ChatGPT, Copilot, GitLab, Google, xAI, Poe, DigitalOcean, Snowflake, LiteLLM) | user action                          | **remove**                          | provider plugins dropped                                                                                         |
| 7b  | API-key providers and gateways (Azure, Bedrock, Vertex, Cloudflare, OpenRouter, …)                          | when configured                      | **remove**                          | same + policy                                                                                                    |
| 7c  | `@opencode/ai` vendor protocols                                                                             | unreachable                          | **keep code**                       | it is a library; removing it would hurt merges                                                                   |
| 8   | Claude Agent provider (local `claude` binary)                                                               | if installed and connected           | **remove**                          | dropped                                                                                                          |
| 9   | Web search providers                                                                                        | on first use                         | **remove**                          | plugins and tool dropped; policy                                                                                 |
| 10  | webfetch tool                                                                                               | permission-gated                     | **keep**                            | core coding feature; UA rebranded                                                                                |
| 11  | npm registry: plugins, runtime provider SDKs                                                                | config                               | **remove** plugins and SDK installs | `plugin.use` deny; `DynamicProviderPlugin` dropped                                                               |
| 11b | npm: formatter auto-install (prettier, oxfmt, biome, `core/src/formatter/builtins.ts:78-113`)               | when the project depends on them     | **keep (v0.1)**                     | the user's own toolchain; see open question 7                                                                    |
| 12  | ripgrep download from GitHub                                                                                | dev builds only                      | keep                                | release binaries embed rg                                                                                        |
| 13  | LSP servers                                                                                                 | not in v2.6.4                        | —                                   | re-check on syncs (plugin/command ratchets)                                                                      |
| 14  | MCP OAuth CIMD `opencode.ai/oauth/opencode/client.json`                                                     | when adding an OAuth MCP server      | **replace**                         | rewrite to our hosted `client.json`                                                                              |
| 15  | MCP Code Mode defaults (PostHog, executor.sh)                                                               | only if configured                   | keep                                | harmless                                                                                                         |
| 16  | OpenTunnel remote access (`cli/src/services/remote-tunnel.ts`, `server-process.ts:212-231`)                 | user action                          | **remove**                          | `pair` and `service set remote` commands dropped; `experimental.server.pair` deny                                |
| 16b | QR pairing (`/api/pair`, `/auth/connect/:code`)                                                             | user action                          | **gate**                            | policy deny; our account-linked remote replaces it                                                               |
| 17  | Push notifications to a registered relay                                                                    | only after an app registers          | keep (unused)                       | phase 2+: could carry "permission needed" pushes for our apps                                                    |
| 18  | iroh machines (n0 relays)                                                                                   | flag off in releases                 | **remove**                          | flag forced off; `MachineTools` and `machine` command dropped                                                    |
| 19  | CORS trust `https://*.opencode.ai`                                                                          | always                               | **replace**                         | H9                                                                                                               |
| 20  | Local runtimes (Ollama, LM Studio, vLLM polling of loopback)                                                | on (loopback)                        | **remove**                          | dropped (`cavs` is our only local runtime)                                                                       |
| 21  | Generic OIDC identity                                                                                       | config                               | keep code, deny                     | not used; integration policy                                                                                     |
| 22  | `/.well-known/opencode` origins                                                                             | user action                          | **remove**                          | `auth` command dropped; integration deny                                                                         |
| 23  | Remote instructions, skills, references (git clone from github.com)                                         | config or user action                | keep                                | user-driven project features                                                                                     |
| 24  | Report skill and crash link to `anomalyco/opencode` issues                                                  | agent or user action                 | **replace**                         | skill transform removes `report`; crash link rewritten                                                           |
| 25  | `opencode` docs skill (opencode.ai/docs)                                                                    | agent action                         | **replace**                         | our `cavcode` docs skill (credits opencode)                                                                      |
| 26  | Doc links, `$schema` URLs, theme schema URLs                                                                | no traffic                           | keep                                | `$schema` keeps working                                                                                          |
| 27  | Integration pickers' "Popular" lists                                                                        | UI                                   | n/a                                 | only `cavchat` remains in the lists                                                                              |
| 28  | Telemetry (OTLP only if the env var is set)                                                                 | off                                  | keep                                | opt-in only                                                                                                      |
| 29  | Artifact plugins (`packages/plugins/*`)                                                                     | never bundled                        | **prune**                           | —                                                                                                                |
| 30  | Voice, image and video generation                                                                           | needs cloud providers                | **remove**                          | tools dropped; voice needs a provider                                                                            |
| 31  | ACP (editor agent protocol over stdio)                                                                      | local                                | keep                                | no network                                                                                                       |
| 32  | Browser plugin                                                                                              | local desktop                        | phase 2 check                       | see 3.1                                                                                                          |

**CLI commands** (allowlist in `CavcodeCli.commands`; unknown new upstream
commands are dropped and reported):

- Keep: `run`, `session`, `serve`, `service` (minus `set remote`), `reload`,
  `stats`, `mini`, `acp`, `api`, `debug`, `mcp`.
- Ours: `models`, `login`, `logout`, `whoami`, `remote`, `upgrade`,
  `uninstall`.
- Drop: `auth`, upstream `login`, `plugin`, `machine`, `pair`.

**TUI slash commands**:

- Upstream `/models` (`app.tsx:962`) stays as the picker. It now lists only
  installed `cavs` models.
- `/connect` (`app.tsx:1077`, aliases login and auth) shows only "CavChat".
- `/update` (`app.tsx:1120`) uses our updater.
- `/pair` (`app.tsx:1129`) is denied by policy. Hiding it needs either a TUI
  hook or the policy-driven `enabled`. Check in phase 2; acceptable if it
  shows "not allowed".
- Ours: `/download` (aliases `catalog`, `pull`) and `/remote`.

---

## 5. Branding

| Item                  | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Where                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Binary                | `cavcode` (`cavcode.exe`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | H7 `CavcodeBuild.binary`; root command name via the `OPENCODE_CLI_NAME` define   |
| Data dirs             | `~/.local/share/cavcode`, `~/.config/cavcode`, `~/.cache/cavcode`, `~/.local/state/cavcode` (XDG; `%APPDATA%`-style on Windows, as upstream)                                                                                                                                                                                                                                                                                                                                                                                      | H1                                                                               |
| Database              | `<data>/opencode.db` (internal name kept)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                                                                                |
| Service               | own `service.json` in our state dir; own default port (0xCAFE, 0x7CAF on Windows)                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ServiceConfig                                                                    |
| Version               | `OPENCODE_VERSION` = CavCode version (`0.1.0`), so the service version check and user agent stay consistent. The opencode version comes from `upstream.tag`. `--version` prints `0.1.0 (opencode 2.6.4)`                                                                                                                                                                                                                                                                                                                          | H5 `CavcodeCli.version`, H7 define                                               |
| Channel               | `OPENCODE_CHANNEL=latest` (release flags off)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | release script                                                                   |
| Logo and name         | The CavChat focus star (cavchat-cloud `brand/`): four curved blades in quadrant blocks around the focus frame in heavy box corners, in the mark's violet → cyan gradient, darker on light themes. Since 0.2.15 the welcome header (§5.1) draws it in 7 rows (left out under 50 columns or 20 rows); the large mark above the wordmark (H4, H16) draws it in 9 and stays for upstream's home and stats screens, which `CAVCODE_LOCK=off` restores, and the wordmark printed on exit; terminal title, help and dialogs via rewrites | H18, H4, H16 (`cavcode/src/tui/look/brand.tsx`, `cavcode/src/tui/mark.tsx`), 2.3 |
| Agent identity        | system prompts say CavCode (rewrites on prompt `.txt` files)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 2.3                                                                              |
| Our env vars          | `CAVCODE_API_URL` (dev/staging cloud), `CAVCODE_MESH_BIN`, `CAVCODE_MESH_URL`, `CAVCODE_MESH_TOKEN`, `CAVCHAT_RUNTIME_DIR` (`CAVCODE_MODELS_DIR` deprecated alias), `CAVCODE_HUB_URL` (tests), `CAVCODE_REMOTE=0` (force off)                                                                                                                                                                                                                                                                                                     | `cavcode/src`                                                                    |
| Upstream env vars     | `OPENCODE_*` keep working and are documented as advanced                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | —                                                                                |
| Our settings          | `~/.config/cavcode/cavcode.json`: `{ model, remote: {enabled, name} }`. Kept apart from the opencode config schema, so it never collides with it. The catalog and hub overrides are the runtime folder's `config.json` (MODELS.md §1), shared with CavChat                                                                                                                                                                                                                                                                        | `cavcode/src`                                                                    |
| Project files         | read as upstream: `opencode.json[c]`, `.opencode/`, `AGENTS.md` (and `.claude`/`.agents` compatibility). A project works with both tools                                                                                                                                                                                                                                                                                                                                                                                          | —                                                                                |
| System and MDM config | upstream locations (`/etc/opencode`, `ai.opencode.managed`, …) still apply. An admin's opencode policies also bind CavCode. Accepted                                                                                                                                                                                                                                                                                                                                                                                              | —                                                                                |
| LICENSE               | upstream MIT file **unchanged**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | —                                                                                |
| NOTICE (new, root)    | "CavCode is based on opencode (https://opencode.ai, https://github.com/anomalyco/opencode), Copyright (c) 2025 opencode, MIT License", plus the third-party notices of bundled npm packages (generated from the build metafile) and of `cavs-mesh`                                                                                                                                                                                                                                                                                | `cavcode/script/notice.ts`                                                       |
| README                | what CavCode is, install, "Built on opencode" credit with links                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | H12                                                                              |

### 5.1 Look (since 0.2.14)

The interface looks and behaves like Claude Code's, in CavCode's colours.
Everything is in `cavcode/src/tui/look/`; upstream's files reach it through
one object, `cavcodeLook` (`cavcode/src/hooks/look.ts`, H18–H21), which is
`on` in CavCode and `off` with `CAVCODE_LOCK=off`, where every part is a no-op
and upstream's interface and tests are untouched. The look's TUI plugin,
`cavcode.look`, registers `/context` and keeps its plugin context for the
parts the hooks render (`host.ts`): the keymap's shortcuts and commands reach
them only through it.

- **Welcome header** (home screen, and on top of a session's first message):
  the CavChat mark (7 rows, the text centred beside its frame), `CavCode
  v<version>`, the model (`Qwen 3.5 9B with high
effort` when a variant is chosen) and the account (`name@example.com`, or
  `not signed in`; `No model yet · /download` until a model is downloaded),
  and the folder (`~` for the home folder). In a session the header belongs
  to the first message's row, and shows only once the history is loaded from
  its beginning.
- **Prompt**: between two rules (coloured by the agent when it is not
  `build`, and in shell mode), behind `❯` (`!` in shell mode). Upstream's
  status row (agent · model), its bottom edge and its footer are hidden.
- **Footer**: `? for shortcuts` (`esc to exit shell mode` in shell mode;
  nothing while the model works) on the left; on the right, a download in
  progress, `⏸ <agent> mode (shift+tab to cycle)`, `⏵⏵ auto-accept on`,
  `25% context left · /compact` from 75% of the context, and remote access.
  Under 64 columns the left hint gives way to the right side. `?` in an empty
  prompt shows the shortcuts in place of the footer, with the keys of the
  person's own keymap.
- **Working line**, above the prompt while the model works: a twinkling
  star in the brand's gradient, a verb, then
  `(13s · ↓ 1.2k tokens · esc to interrupt)`; `esc again to interrupt` after
  the first Esc.
- **Transcript**: the person's messages behind `❯` on a raised background,
  answers behind `✦`, tools behind `●` (green when done, red when failed;
  thoughts and summaries keep `▸`/`▾`); block tools (commands, edits) have no
  panel. The line under each turn (agent · model · time) shows only when the
  turn was interrupted. The transcript is as tall as its rows, so the prompt
  follows the last message until the screen is full.
- **`/context`** (aliases `/tokens`, `/cost`): the figures the footer no longer
  shows: the model and its context window, a bar of how full it is, the
  tokens in context, input, output, reasoning, cache (and its share of the
  prompt), turns, working time, the speed of the last answer and the cost
  (nothing for local models). From 75% it suggests `/compact`.
- **Session tabs** are off unless the person turns them on (H22):
  `"tabs": { "mode": "auto" }` in `~/.config/cavcode/cli.json`.

Constraints found while building it:

- Nothing may sit among the transcript scroll box's children: upstream reads
  them as the rows, one for one (windowing, anchors, folding). A component
  that renders nothing still leaves a placeholder there, so the header lives
  inside the first row and the height fit (`flow`) is a `ref` on the wrapper.
- The transcript uses list layout, which lays a row out again only when it is
  created: the header recreates its rows when what they say changes.
- Upstream's TUI tests run with the lock off (`test-upstream.sh`). With the
  look on, the history tests of `session-home.test.tsx` expect rows three
  lines tall, so twenty of them overflow the screen; the look's rows are
  shorter. That is geometry, not behaviour: scrolling up near the top loads
  older history first, as upstream does.
- `cavcode/` does not import upstream's keymap or app modules: brought into
  this package's type check, `context/keymap.tsx` does not check (it does in
  `packages/tui`). The app test loads upstream's fixture by path for that
  reason.
- Tests: `cavcode/test/look.test.tsx` (helpers, the `off` look, the tabs
  default) and `cavcode/test/look-app.test.tsx` (the whole interface rendered
  without a terminal: home, `?`, a session, `/context`, the working line). The
  app test writes an account and an installed model in its temporary home:
  without them the first run starts a real sign-in, which opens the browser.

---

## 6. Models UX

- **Catalog.** The Mesh serves `GET /v1/catalog`. Since 0.2.6 it is our
  backend's signed catalog v5 (SOURCES.md §4), which serve fetches, verifies
  and keeps; when it cannot refresh it, it serves the last good copy with
  `offline: true`, and CavCode says "The model list could not be refreshed, so
  this is the last one received." (`cavcode models`, before a pull, and a
  toast and the dialog title in `/download`). A serve from before model
  sources (no `sources` feature) still serves the hub's v4 file catalog
  (`cavchat/catalog.json`, MODELS.md §2), and CavCode reads both.
  - Only the entries whose `products` has `code` are offered for download
    (catalogs without `products` are all CavCode's).
  - **Where it comes from.** Each v5 entry has `publisher` (`ollama`, `hf`,
    `cavsdb`; else the first `sources[].kind`): the CLI's `FROM` column and
    `/download` say "from Ollama" / "from Hugging Face"; our own hub's models
    say nothing (SOURCES.md §9).
  - **Retired** (`retired: true`): listed only while installed, as
    "retired: no longer offered, remove only"; it can be chosen (it keeps
    working) and removed, never installed or updated (`models pull` refuses
    it; serve answers `model_retired`).
  - **Needs a newer CavCode**: an entry whose `importer_min` is above the
    catalog's `importer` (the runtime's), or whose `requires` names a runtime
    feature the runtime lacks (`ollama-tensors` from cavs-mesh 0.9.4,
    `repetition-penalty` from 0.9.15, `reasoning-budget` from 0.9.16,
    SOURCES.md §6), is listed with `--all` and in its own `/download` group,
    "needs a newer CavCode (cavcode upgrade)", and not installed
    (`MESH-E-ENGINE-TOO-OLD`). The runtime's catalog carries its features
    beside its `importer`; for one that does not, `catalogInfo` adds those of
    its status (`serve.json`). With the features unknown nothing is marked,
    and a malformed `requires` is ignored: the runtime still refuses what it
    cannot install, and CavCode explains that refusal the same way. The
    catalog gates on features, not on architectures: an entry that a runtime
    older than its family cannot load names no feature for it.
  - **Convert again** (`reconvert: true`, SOURCES.md §6): an installed copy
    from an older importer. `cavcode models` and `/download` say "converts
    again when used (nothing to download)" for a copy kept as it is, else
    "convert again · downloads 575 MB": the runtime's `reconvert_bytes`
    (cavs-mesh 0.9.12 onward: what it downloads less what its downloads
    already hold, 0 for a conversion from the store), else the version's
    `download_bytes` ("it again" when the installed version is older than the
    catalog's).
    `cavcode models pull <id>` converts it again ("Converting <name> again
    (downloads 575 MB) from <publisher>"); in `/download` picking a row that
    downloads converts it. An update takes precedence: it converts as it
    installs. `--json` passes `reconvert` and gives `downloads_bytes` (0 for a
    conversion from the store).
  - CavChat's models live in the same store. Since 0.2.1 the ones installed
    are listed apart, as "Also installed (from CavChat)", in `cavcode models`
    and the `/download` dialog, so both apps show the same models: those that
    call tools can be chosen, with the note "chat model — less reliable for
    coding"; the others are listed with "can't use tools" and cannot be
    chosen. The cache file keeps them as `models[].chat` and `others`, and
    the catalog entries only CavChat offers as `shared`; the runtime's
    `installed` events keep both groups current.
  - Models whose `min_ram_gb` is above the machine's total RAM
    (`os.totalmem()`) are **not offered**.
  - The first-run tier is `recommended.code` (v4), or the single
    `recommended` value of older catalogs.
- **Install** (SOURCES.md §5, done by serve): resolve, download from the
  publisher (bytes), verify the digests, convert into the store, check the
  manifest id, clean up the download. The phases are shown in CavCode's words
  (`MeshClient.phaseLabel`): `preparing`, `downloading`, `verifying`,
  `converting`, `checking`, `cleaning up`; an older serve's `resolving`,
  `downloading`, `verifying`, `ready` read as `preparing`, `downloading`,
  `verifying`, `unpacking`. A bar and percentage show while a phase counts
  bytes, with the bytes while downloading.
- **Resume.** What a pull downloaded stays in `<runtime>/downloads` until the
  model is installed or removed, so pulling again goes on from there
  (`MESH-E-SOURCE-UNREACHABLE`, Ctrl-C, a closed CavCode, a pull nobody
  watched for 10 s). When the pull stream breaks (serve died or the connection
  dropped; no `done`, no `error`), `MeshClient.pull` calls `ensure()` (which
  starts serve again) and POSTs the pull again, up to 3 times
  (`Tuning.resumeAttempts`), telling the CLI ("The model runtime stopped
  answering; going on from where it stopped (n)") and the TUI footer
  ("resuming…").
- **Errors** (SOURCES.md §10). `MeshClient.explain` turns every code into
  plain words with the action: free N GB (`MESH-E-NO-SPACE`, from
  `bytes_needed` − `bytes_free`), check the connection and pull again
  (`MESH-E-SOURCE-UNREACHABLE`, naming the publisher), nothing to do
  (`MESH-E-SOURCE-GONE`), download again (`MESH-E-DIGEST`), update CavCode
  (`MESH-E-CONVERT-MISMATCH`, `MESH-E-FORMAT-NEWER`,
  `MESH-E-ENGINE-TOO-OLD`), try later (`MESH-E-CATALOG-SIGNATURE`,
  `MESH-E-CATALOG-ROLLBACK`), the reason (`MESH-E-UNSUPPORTED`), and
  `model_retired`, `model_not_found`, `cancelled`. A code written inside a
  broader one's message (`MESH-E-UNSUPPORTED: …`) is read too. The CLI says
  "run cavcode models pull <id>"; the TUI "pick it again in /download". A
  download CavChat cancelled is not reported as a failure.
- **Licence.** `GET /v1/models/{id}/license` (text/plain, the publisher's
  licence layer or file): `cavcode models license <id>` and ctrl+l in
  `/download` (a scrollable dialog). `404 license_not_found` (most Hugging
  Face repositories), or a serve without the route: the entry's `license` and
  `license_url` instead.
- **Shared with CavChat.** A download started in CavChat shows in the TUI
  footer and as `downloading N%` in `cavcode models`; a pull of the same model
  joins it. Removing a model asks for confirmation and says "CavChat uses it
  too" when its `products` has `chat` (every CavCode model has); `models rm`
  needs `--force` without a terminal. `DELETE` also deletes the model's
  downloads.
- **CLI** (talks to the Mesh directly through `mesh/ensure.ts`):
  - `cavcode models` / `models list`: id, name, size, context, from, and a
    state (installed / update · downloads <size> / retired / needs a newer
    CavCode / the install's phase). An update shows what it downloads on this
    computer: the runtime's `update_bytes` (cavs-mesh 0.9.2 onward, SOURCES.md
    §9), else the whole model (`download_bytes`, then `size_bytes`). `--json`
    adds `from`, `needs_update` and `downloads_bytes` (what `pull` downloads
    now); `update_bytes` passes through as the runtime gives it.
  - `cavcode models pull <id>`: "Installing <name> (<size>) from <publisher>",
    or for an update "Updating <name> (downloads <size>) from <publisher>",
    then a progress bar by phase (one line per phase without a terminal).
    Ctrl-C leaves the pull running in the Mesh for 10 s; the next pull joins
    it or resumes it.
  - `cavcode models rm <id>`.
  - `cavcode models use <id>`: sets the default model in our settings.
  - `cavcode models license <id>` (alias `licence`).
- **TUI** (plugin + RPC in the service, so progress survives closing the
  dialog and the apps can see it):
  - `/download` opens a select dialog (`tui/catalog-options.ts` builds its
    rows). Each row shows: name, size, context, "from Ollama", and a state
    (`installed`, `default`, `update · downloads 683 MB`, `installing`, `retired: …`,
    `needs a newer CavCode`, `recommended for small computers`). Groups:
    Installed, Available, Needs a newer CavCode, Too large for this computer
    (hidden), Also installed (from CavChat). Actions: Enter installs or
    selects, ctrl+d removes, ctrl+l shows the licence.
  - Progress shows in the footer (`↓ Qwen3 0.6B downloading 42%`, then
    `converting`, …) and as toasts. When it is done the provider refreshes and
    the model appears in the upstream `/models` picker.
- **First run.** If no model is installed after sign-in, a dialog proposes the
  catalog's recommended tier for CavCode that fits RAM:
  - the `large` model if its `min_ram_gb` ≤ RAM, else `medium`, else `small`.
  - One key starts the download. The prompt is usable once it is `ready`.
- **Headless.** `cavcode run` with no installed model fails with
  "No model installed. Run: cavcode models pull <recommended id>".

---

## 7. Account

- **Integration `cavchat`** (`cavcode/src/account/`). Upstream's integration
  API with an OAuth device-style method, modelled on the Console device flow
  in `core/src/plugin/provider/opencode.ts:104-197`.
  1. `authorize` calls `POST /v1/link/start` with
     `{product:"cavcode", client:"cli", device:{id, name: hostname, platform}}`
     and returns `{mode:"auto", url: verification_url_complete, instructions: "Code: WDJB-MJHT"}`.
     The device's `installation_id` is kept in `device.json` in the data
     folder; a new one is made from the computer (SHA-256 of the product,
     the machine id and the OS user, cavchat-cloud docs/API.md), so a new
     data folder on the same computer stays the same device, and random only
     without a machine id. On macOS the name is the Computer Name
     (`scutil --get ComputerName`), as the CavChat app names the Mac.
  2. `callback` polls `POST /v1/link/poll` every `interval` seconds, adding
     5 s on `slow_down`.
  3. On approval it exchanges `custom_token` via Identity Toolkit
     `signInWithCustomToken`. The web API key comes from `GET /v1/config`.
  4. It stores this as the credential value (SQLite `credential` table,
     database mode 0600 per `core/src/database/database.ts:90-94`):
     `{uid, email, name, idToken, idTokenExpiresAt, refreshToken, sessionId, deviceId}`.
  - `refresh` uses securetoken. Upstream's credential refresh is already
    locked across processes.
  - `revoke` calls `DELETE /v1/sessions/current`.
  - `deviceId` is a random install ID in our state dir.
  - Headers on every call: `Authorization: Bearer`, `X-CavChat-Session`,
    `X-CavChat-Client: cli`, `X-CavChat-Version`.
- **CLI.**
  - `cavcode login` runs the upstream login flow with the target fixed to
    `cavchat`. It prints the URL and code and opens the browser when there is
    a display.
  - `cavcode logout` revokes, then deletes the credential.
  - `cavcode whoami` calls `GET /v1/me`, falling back to the stored profile
    when offline.
- **TUI.**
  - `/connect` shows CavChat.
  - The status slot shows the account email.
  - The first run asks for sign-in before the model step.
- **Heartbeat** (service process): on start, then every hour, and whenever
  the remote socket opens.
  - `401 session_revoked` or `token_revoked`: delete the credential, stop the
    remote host, and emit an event. The TUI shows "Signed out: this session
    was ended from your account".
  - The relay's close code `4401` triggers the same path.
- **Proposal: sign-in required, once.**
  - The TUI first run and `cavcode run` require a stored credential.
  - After that, local work never needs the network. Offline, refresh failures
    are ignored (remote is off until the network returns), and an expired
    token does not block prompts.
  - Only an _online_ revocation signs the user out.

### 7.1 Reporting an issue (since 0.2.2)

`cavcode issue` and `/issue` send a ticket to Bit Lake Lab Support, the
company's ticket desk, through its widget endpoint
(`POST https://support.bitlakelab.com/api/widget/v1/tickets`, the desk's
`docs/INTEGRATION.md`). The user-facing surface is in [`cli.md`](cli.md)
("Reporting an issue").

- **Product key.** The product "CavCode" is registered in the desk with native
  clients and anonymous reports allowed. Only its public key (`pk_…`) is in the
  binary (`Brand.supportDesk`); it names the product and proves nothing. The
  server secret (`psk_…`) never goes into CavCode. An empty key turns
  reporting off with a message. `CAVCODE_SUPPORT_URL` and
  `CAVCODE_SUPPORT_KEY` point tests at a fake; a built binary ignores them.
- **Identity.** Signed in, the request carries `X-Firebase-Token` with a fresh
  ID token of the account (Firebase project `cavchat-2a2ed`) and the desk takes
  the reporter from it. The account's name and email always go in `reporter`
  too: an ID token may carry no email, and the desk then answers 400
  `reporter.email`. A token the desk refuses (401 `firebase.token_invalid`) is
  renewed once; when the renewed one is refused too, the person is told (a
  note in the CLI, the result toast in the TUI) and the report goes without a
  token. Signed out (or with the session ended), the report is anonymous with
  the name and email given, so a person who cannot sign in can still report.
  The ticket's `locale` is `es` for Spanish speakers and `en` for everyone
  else.
- **Details.** `context.appVersion`, `context.userAgent`
  (`CavCode/<version> (<os> <arch>)`) and twelve `metadata` entries (cli.md
  lists them). Nothing about the work: no prompts, chats, code, paths or
  project names. The log (`--log`, the dialog's switch) is the only free text
  CavCode adds: the last 200 lines, home folder as `~`, credentials, emails and
  long random strings redacted, at most 6000 characters, and it gives way
  first when the description would pass 8000.
- **Limits.** The desk's (subject 160, description 8000, at most 20 metadata
  entries with keys of 40 and values of 300 characters, app version 60, user
  agent 400, 5 images of 2 MB; CavCode sends PNG, JPEG or WebP) are checked
  before sending, so a refusal is a clear message. Images travel as
  `image-<n>.<ext>`, never under their own names. One report per 30 s per
  computer (`<state>/support.json`), across the CLI and the TUI; the desk
  itself takes 20 an hour per reporter and answers 429 past that.
- **Code.** `cavcode/src/support/` is one module both front ends use, in
  steps: `details` (what is sent about CavCode and the computer), `identity`
  (account or anonymous), `report` (builds and checks the ticket, and
  `preview` describes it for the confirmation and `--dry-run`), `client` (the
  request, JSON or multipart with a `ticket` part and `images` parts, timeouts
  of 30 s or 90 s with images, problem+json answers mapped to messages), and
  `guard`. The CLI is `cavcode/src/cli/issue.ts`; the TUI plugin
  `cavcode/src/tui/issue.tsx` builds its dialog from the plugin API's select
  and prompt dialogs, so it needs no hook.
- **Tests.** `test/support.test.ts` (limits, redaction, images, details,
  identity, the request, the messages) and `test/issue.test.ts` (the command
  run as a program against `test/fake/support.ts`, a stand-in for the desk).

---

## 8. Remote sessions

- **Host location.** The managed background service, `cavcode serve
--service`.
  - The TUI starts it on demand and every TUI shares it. It keeps running
    after the TUI exits, until `cavcode service stop` or reboot.
  - So remote works while the service runs. Starting it at login (launchd or
    systemd user unit) is open question 3.
- **Connection.**
  1. When remote is on and the user is signed in, `CavcodeService.start` (H6)
     opens `wss://cavchat-api.bitlakelab.com/v1/remote/host` (Bun
     `WebSocket` with headers).
  2. It registers `{name, project, app_version, public_key, protocol:"cavcode-remote/1"}`.
     It makes one P-256 key pair per registration.
  3. It reconnects with backoff (1 s → 60 s) and answers ping and pong.
- **Channels.** On `open`, derive the keys (contract §4) and keep one counter
  per direction. A bad counter closes the channel.
- **Tunnel.**
  - `req` becomes `fetch(http://127.0.0.1:<service port><path>)` with
    `Authorization: Basic opencode:<service password>`. This is the existing
    loopback listener, so **no new port opens**, and readiness gating still
    applies.
    - Loopback requests count as local for `RemoteAccess`
      (`server/src/remote-access.ts`), so the `experimental.server.pair` deny
      does not block them.
    - An in-process `HttpEffect.toWebHandlerWith` handle is possible through
      `start()`'s `transform` (`server/src/process.ts:153`). It is kept as an
      alternative because it needs one more hook line.
  - `sub` opens the SSE route and forwards each `data:` frame as `evt`.
  - Messages over 512 KiB are fragmented (`remote-api.md` §3).
- **Allowlist** (method + path patterns; everything else gets `403`):
  - info, projects, location;
  - sessions: list, create (only in a known project directory), get, rename,
    archive;
  - agent and model selection; messages, inbox and diff;
  - prompt and interrupt;
  - permissions: list and reply; forms/questions: list, get, reply, dismiss;
  - agents, models and the default model;
  - the global event stream and the durable session log.

  Not allowed: shell, PTY, file writes, config, credentials, integrations,
  pairing, RPC. See `remote-api.md`.

- **Controls.**
  - `cavcode remote on|off|status`, persisted in
    `~/.config/cavcode/cavcode.json` (`remote.enabled`, default `false`).
  - `/remote` in the TUI: status, toggle, connected devices, disconnect.
  - Status slot: "Remote on · 2 devices".
  - `CAVCODE_REMOTE=0` forces it off.
  - Turning remote on while signed out starts sign-in first.
- **Security notes.**
  - A remote client of the same account can make the agent run tools. The
    usual permission prompts apply, and the remote user answers them.
  - The relay hands out both public keys, so the relay is trusted.
    Fingerprints or TOFU are open question 9.
  - Remote is off by default and limited to the allowlist.

---

## 9. Upgrade and release

### 9.1 Pinning the Mesh (`cavcode/mesh.json`)

```json
{
  "version": "0.14.0",
  "commit": "<cavs-mesh commit>",
  "api": 1,
  "importer": 2,
  "features": [
    "sources",
    "range-install",
    "ollama-tensors",
    "ollama-quant",
    "repetition-penalty",
    "reasoning-budget",
    "delta-v2",
    "structured-output",
    "parallel-answers",
    "links"
  ],
  "hub": "https://cavchat-models.bitlakelab.com",
  "catalog_key": "cavchat/catalog.json",
  "signing_key": "<hub key id>",
  "targets": {
    "darwin-arm64": { "file": "darwin-arm64/cavs-mesh", "sha256": "…", "size": 0 },
    "darwin-x64": { "file": "darwin-x64/cavs-mesh", "sha256": "…", "size": 0 },
    "linux-x64": { "file": "linux-x64/cavs-mesh", "sha256": "…", "size": 0 },
    "linux-arm64": { "file": "linux-arm64/cavs-mesh", "sha256": "…", "size": 0 },
    "windows-x64": { "file": "windows-x64/cavs-mesh.exe", "sha256": "…", "size": 0 }
  }
}
```

`bun cavcode/script/bump-mesh.ts <commit>`:

- Reads `/Volumes/Data/cavcode-dist/mesh/<commit>/<target>/cavs-mesh[.exe]`
  (the Mesh agent builds them there).
- Hashes each binary, and checks it against the folder's `SHA256SUMS` when
  there is one.
- Runs `cavs-mesh --version` on the host target, and a short `serve` for its
  API level, importer and features (with `CAVS_MESH_CATALOG=hub`, so it
  reaches no network).
- Rewrites `mesh.json`.

The release reads only `mesh.json` and refuses mismatched hashes. `api` is the
API level the pinned binary serves (MODELS.md §3) and the lowest CavCode uses;
`features` (SOURCES.md §6) are what CavCode requires of a runtime of that level
before it uses it rather than replacing it when idle (§3.3); `version` is the
oldest engine CavCode uses at that level with those features (an older one is
replaced when idle, §3.3); `importer` is the pinned binary's importer version. `bump-mesh` reads the three from the ready
line of a short `serve` on an empty folder (no `api` means 0, no `features`
none). It keeps `hub`, `catalog_key` and `signing_key` as they are: the hub is
only for `--catalog hub` and `cavsdb` sources since catalog v5.

### 9.2 Build (`cavcode/script/release.ts <version>`, from this Mac)

1. **Preconditions.**
   - Clean `main`.
   - `cavcode/package.json` version equals the argument.
   - Tests green.
   - The `mesh.json` binaries are present and their hashes match.
2. **Cross-compile per target**, each into its own `--outdir`, because the
   build wipes its outdir:

   ```
   OPENCODE_VERSION=<v> OPENCODE_CHANNEL=latest OPENCODE_TARGET=<t> BUN_COMPILE_RELEASE=bun-v1.4.4 \
     nice bun packages/cli/script/build.ts --skip-web-ui --outdir=dist/cavcode/<t> [--skip-install after the first]
   ```

   - Targets: `darwin-arm64`, `darwin-x64`, `linux-x64-baseline`,
     `linux-arm64`, `windows-x64-baseline`, published as the contract's five
     names.
   - **x64 uses the `-baseline` Bun build** so CPUs without AVX2 still run.
     Upstream Desktop and Docker do the same.
   - Linux is glibc only (no musl) in v0.1.

3. **Sign.** darwin: `codesign --force --sign - --options runtime --entitlements cavcode/build/entitlements.plist` (ad-hoc) on both `cavcode` and
   `cavs-mesh`; `cavchat-p2p` gets
   `codesign --force --sign - --options runtime --identifier cavchat-p2p`
   (no entitlements), which leaves an engine already signed so unchanged,
   and every engine to ship must then still match `p2p.json`. Developer ID
   and notarization are open question 4. Windows is unsigned in v0.1.
4. **Checks on the host binary.** `--version` must equal
   `<v> (opencode <UPSTREAM>)`, then the `hosts.lock` and `brand.lock`
   ratchets, a smoke run against the fake Mesh, and `NativeArch.verify`
   (upstream already runs it).
5. **Package.** `cavcode-<v>-<os>-<arch>.tar.gz` (`.zip` on Windows), each
   with `cavcode`, `cavs-mesh`, `LICENSE` (ours), `LICENSE.opencode` (MIT) and
   `NOTICE` (with the third-party notices from `cavcode/script/notices.ts`).
   Plus `SHA256SUMS`, `install.sh` and `install.ps1`.
6. **Platform smoke** before promoting (section 10.3).
7. **Publish.** `cavchatctl cavcode publish <v> dist/cavcode/assets`, then
   `cavchatctl cavcode promote <v>`. Tag `cavcode-v<v>`.

### 9.3 Updater (`cavcode/src/updater.ts`, provided at H5)

As built, `upgrade` does not download in-process: it stops the Mesh if it is
idle (since 0.2.0; CavChat may be using it), fetches
the promoted `install.sh` / `install.ps1` from the API and runs it with
`--version <v> --no-modify-path`, so there is one install path to test. The
design below is kept for reference.

Implements upstream's `Updater.Interface` (`cli/src/services/updater.ts:111-125`):

- `check` and `latest` call `GET /v1/products/cavcode/releases/latest`.
- `method()` is `curl` when `process.execPath` is `~/.cavcode/bin/cavcode[.exe]`.
  Otherwise it returns undefined, and `upgrade` prints the install command.
- `upgrade(version)`:
  1. Fetch the release, pick `{os, arch}`, download (following the 302),
     check sha256, extract to a temp dir.
  2. Stop the Mesh if its binary will be replaced (pid from `serve.json`;
     on Windows this must happen first).
  3. Replace both binaries with an atomic rename. On Windows, rename the
     running exe to `*.old` first and sweep old copies on the next start.
     Upstream's `RetainedImage` and H8 cover the background service.
  - Upstream's service version check replaces the old service on the next
    launch (`default.ts:49-66`).
- `run()` is the periodic notify. The upstream `update` setting
  (`notify|auto|disable`) still applies.
- `uninstall` is our handler:
  - stop the service and the Mesh;
  - remove `~/.cavcode/bin`, the PATH lines (marker `.cavcode/bin`) and the
    installer's `cavcode` link (only a link to the binary being removed);
  - with `--purge`, also remove the data dirs (since 0.2.0 not the models:
    they are in the runtime folder shared with CavChat).

### 9.4 Install scripts (`cavcode/install/`, served at `/code/install` and `/code/install.ps1`)

- **`install.sh`** (bash, borrowing upstream `install` logic with credit):
  - detects OS and arch; Rosetta counts as arm64;
  - rejects musl with a clear message;
  - asks the API for `latest` (or `--version`), downloads the asset, checks
    sha256, and extracts into `~/.cavcode/bin`;
  - links `cavcode` into the first of `~/.local/bin`, `~/bin`,
    `/opt/homebrew/bin`, `/usr/local/bin` that is on the PATH it inherited and
    writable without sudo, never over a `cavcode` that is not its own, so the
    command works in the terminal that ran `curl … | bash` and in those
    already open (since 0.2.1); only without such a directory does it add the
    PATH line to the first matching rc file (fish, zsh, bash, sh); both are
    skipped with `--no-modify-path`;
  - prints "Run: cavcode".
- **`install.ps1`**: the same for Windows x64. It installs into
  `%USERPROFILE%\.cavcode\bin`, updates the user PATH through the registry and
  puts the folder first in the current session's `$env:Path` (`irm | iex` runs
  in that session; no installer can reach other open windows).
- As built, both scripts are release assets: the API serves the promoted
  release's copies at `/v1/products/cavcode/install.sh|install.ps1`, and the
  website rewrites `/code/install` and `/code/install.ps1` to them, so the two
  never drift.

---

## 10. Effort, risks and tests

### 10.1 Effort (phase 2, this repository only)

| Work                                                                                  | Estimate                            |
| ------------------------------------------------------------------------------------- | ----------------------------------- |
| Repo, prune, hooks, sync script + checks, NOTICE/README                               | 1 day                               |
| `cavs` provider, Mesh ensure, `models` CLI, `/download`, first run                    | 2 days                              |
| Account (integration, refresh, heartbeat, login/logout/whoami, TUI)                   | 1 day                               |
| Remote host (relay, crypto, tunnel, allowlist, fragmentation, controls) + test client | 2 days                              |
| Branding (rewrites engine + lock, logo, version)                                      | 0.5–1 day                           |
| Updater, install scripts, release script, 5-target build, signing, platform smoke     | 2 days                              |
| Leak proofs (lock, egress, Docker sinkhole, hosts ratchet)                            | 1 day                               |
| **Total**                                                                             | **about 9.5–10 days of agent work** |

These depend on pieces outside this repo:

- `cavs-mesh serve` with the routes in contract §1;
- the hub's `cavcode/catalog.json` and signed models;
- in cavchat-cloud: product `cavcode`, client `cli`, the relay and the
  releases API;
- the app's CavCode section;
- the website pages.

### 10.2 Risks

- **Model fit.** The agent loop sends a large system prompt plus about 30
  tool schemas, and depends on reliable tool calls.
  - Small local models may fail at it.
  - The catalog should offer only models that pass an agent smoke (tool calls,
    edit, shell) at a context length of **at least 32k (to be measured)**.
  - The first-run choice by RAM decides first impressions.
- **Mesh compatibility.** Tool-call streaming pieces, `reasoning_content`, and
  the error shape for `context_length_exceeded` must match what
  `ai/src/protocols/openai-chat.ts` expects. Test with the fake and with the
  real Mesh.
- **Sync breakage points.**
  - The `internal.ts` `list()` hook (about one upstream commit a day in that
    file).
  - The plugin and TUI-plugin APIs our code uses.
  - Server routes in the remote allowlist.
  - Bun version bumps.
  - The build script's plugin array.

  The checks in 1.5 catch each of these before the merge lands.

- **Cross-compilation.** OpenTUI, fff and pty native libraries per target,
  built from macOS. Upstream does the same from Linux, but our exact path is
  unverified until phase 2 runs all 5 targets.
- **Windows.** File locks during upgrade (`cavcode.exe` and `cavs-mesh.exe`),
  SmartScreen for unsigned binaries, PATH updates.
- **macOS.** Ad-hoc signatures are fine for curl installs, which set no
  quarantine flag. Notarization would be needed if we ship through a browser
  download.
- **Relay.** 1 MiB frames (handled by fragmentation). Mobile clients drop
  connections often, so resync on every reconnect is mandatory.
- **Security.** Remote control means remote tool execution under the user's
  account. Mitigations: off by default, the allowlist, permission prompts.
  The relay is trusted for keys.
- **Licences.** The binary bundles many npm packages, so NOTICE must carry
  their notices. `cavs-mesh` brings its own (llama.cpp and others).

### 10.3 What to test on each platform

| Platform    | Where                    | What                                                                                                                                                                      |
| ----------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS arm64 | this Mac                 | everything: install, sign-in, first run, pull, prompts with tools, `/download`, remote with the app (desktop and phone), revoke from the account page, upgrade, uninstall |
| macOS x64   | this Mac under Rosetta   | install, `--version`, `models list`, pull a tiny model, `run` (Mesh speed not judged)                                                                                     |
| Linux x64   | Docker amd64 (QEMU)      | install.sh, `--version`, `models list`, egress DNS-sinkhole test, `run` with a tiny model                                                                                 |
| Linux arm64 | Docker arm64 (native)    | the same as Linux x64                                                                                                                                                     |
| Windows x64 | the Windows laptop (SSH) | install.ps1, PATH, `--version`, pull, `run`, background service start and stop, upgrade with running binaries, uninstall                                                  |

### 10.4 Live checks never use the real home

A live check of CavCode (a real model, a real binary) runs only through
`cavcode/script/live.sh <binary> <arguments…>`:

- It runs in a throwaway home (or `CAVCODE_LIVE_HOME`, never the real one)
  and a scratch git project.
- Models go to a models folder of its own (`<home>/runtime`, or a scratch
  `CAVCHAT_RUNTIME_DIR`), never the one CavChat shares. It copies that
  folder's `config.json`, so downloads come from the same hub.
- It refuses `uninstall`.

Two live checks reached the real home before this rule:

- The install test put stub binaries in `~/.cavcode/bin` and a PATH line in
  `~/.zshrc`. `test/lib/home.ts` now moves HOME, USERPROFILE and ZDOTDIR for
  every test.
- A model overwrote `~/.claude/CLAUDE.md` (§3.5).

Also:

- Bun's `os.homedir()` ignores a HOME set at run time. Tests guard with
  `process.env.HOME`.
- `cavcode uninstall` removes the folder of the binary it runs from, whatever
  HOME says. Run it only on a copy outside `~/.cavcode`.

---

## 11. Open questions

1. **Sign-in policy.** Required once at first run (proposed), or optional
   with local-only use allowed?
2. **Remote default.** Off until `/remote` (proposed), or on as soon as the
   user is signed in? Should the host also approve each new device once?
3. **Service at login.** Install a launchd or systemd user unit so remote
   works after a reboot without opening the TUI? Not in v0.1 (proposed).
4. **Signing.** Is there an Apple Developer ID and a Windows Authenticode
   certificate for BitLake Lab? v0.1 ships ad-hoc and unsigned (proposed).
5. **Hub details.** The signing key ID to pin, whether
   `--cavs-token` is needed for any catalog model, and the R2 download host
   for the egress allowlist.
6. **External plugins.** Deny all, including local `.opencode/plugin/*.ts`
   files (proposed for v0.1), or allow local files only?
7. **Formatter auto-install from npm.** Keep (proposed for v0.1), or turn
   off?
8. **Project files.** Also read `cavcode.json` and `.cavcode/`? That needs a
   hook in `core/src/config/discovery.ts:13` (6 commits in 2 months). Not in
   v0.1 (proposed).
9. **Remote trust.** Show a key fingerprint on both sides, or pin the host
   key per device (TOFU)? v0.1 trusts the relay (proposed).
10. **Contract additions** for cavchat-cloud:
    - accept `client: "cli"` with `product: "cavcode"`;
    - make `project` in the relay `register` message optional, or allow
      updating it (the service is multi-project);
    - host our MCP CIMD `client.json` and the support link on the website.
11. **Licence of our own code** in `cavcode/`: MIT like upstream, or
    proprietary? The repository is private either way.
12. **Prune candidates** `packages/sdk`, `locale` and `nav-menus`: prune them
    only if turbo and Bun accept it (phase 2 decides).
13. **An OS sandbox for `--auto`** (future, not built). Unattended commands
    would run with writes limited to the project and a scratch folder:
    `sandbox-exec` profiles on macOS, Landlock or bubblewrap on Linux, a
    restricted token or AppContainer on Windows. That is the real fix that
    §3.5's shell reading only approximates.

---

## Appendix A. Upstream churn of files we touch or depend on

Commits on `upstream/dev` in the 2 months and the 1 month before 2026-12-18.

| File                                          | 2 mo | 1 mo |
| --------------------------------------------- | ---- | ---- |
| `packages/util/src/global.ts`                 | 0    | 0    |
| `packages/tui/src/logo.ts`                    | 0    | 0    |
| `packages/cli/src/services/retained-image.ts` | 0    | 0    |
| `packages/server/src/cors.ts`                 | 0    | 0    |
| `packages/cli/src/version.ts`                 | 0    | 0    |
| `packages/tui/src/parsers-config.ts`          | 1    | —    |
| `packages/tui/src/plugin/builtins.ts`         | 2    | 0    |
| `packages/cli/src/services/updater.ts`        | 2    | 0    |
| `packages/core/src/config/discovery.ts`       | 6    | 5    |
| `packages/cli/src/index.ts`                   | 9    | 5    |
| `packages/schema/src/config/flag.ts`          | 10   | 3    |
| `packages/cli/src/server-process.ts`          | 12   | 7    |
| `packages/cli/src/commands/commands.ts`       | 12   | 7    |
| `packages/core/src/plugin/provider.ts`        | 13   | 9    |
| `packages/cli/script/build.ts`                | 14   | 5    |
| `packages/tui/src/component/dialog-model.tsx` | 16   | 10   |
| `packages/server/src/process.ts`              | 18   | 10   |
| `packages/tui/src/app.tsx`                    | 23   | —    |
| `packages/core/src/mcp/oauth.ts`              | 25   | —    |
| `packages/ai/src/protocols/openai-chat.ts`    | 44   | 29   |
| `packages/cli/package.json`                   | 45   | 16   |
| `packages/core/src/models-dev.ts`             | 49   | 35   |
| `packages/core/src/plugin/internal.ts`        | 51   | 27   |
| `package.json` (root)                         | 122  | 27   |
| `bun.lock`                                    | 246  | 70   |

The files with the most churn (`models-dev.ts`, `app.tsx`, `dialog-model.tsx`,
`provider.ts`, `oauth.ts`) are deliberately **not** hooked. We change their
behaviour through plugins, policies, env and bundle-time overrides.
