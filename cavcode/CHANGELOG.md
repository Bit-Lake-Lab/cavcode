# CavCode releases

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
