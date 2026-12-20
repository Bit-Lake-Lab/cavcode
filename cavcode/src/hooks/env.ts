// Imported first by the CLI entry point, before any upstream module runs: switches off the upstream features that
// reach other platforms. Upstream reads these at call time, and the background service is the same binary, so it
// gets them too. See cavcode/docs/FORK.md §2.2.
import fs from "fs"
import path from "path"
import { locked } from "../lock/switch"

if (locked) {
  process.env.OPENCODE_DISABLE_MODELS_FETCH = "1"
  process.env.OPENCODE_DISABLE_FREE_MODELS = "1"
  // Claude Code's files are never read: no ~/.claude/CLAUDE.md, no CLAUDE.md in place of AGENTS.md, no .claude skills.
  process.env.OPENCODE_DISABLE_CLAUDE_CODE = "1"
  delete process.env.OPENCODE_MODELS_URL
  delete process.env.OPENCODE_MODELS_PATH
  // A leading "-" turns a flag off, and a later entry wins, so ours go last.
  process.env.OPENCODE_FLAGS = [
    process.env.OPENCODE_FLAGS,
    "-machines,-console_watches,-artifacts,-browser_stream_tunnel",
  ]
    .filter(Boolean)
    .join(",")
}

// Windows cannot overwrite a running exe, so the installer renames the old one to *.old; delete those once nothing runs
// them any more (a copy still running keeps its file, and the next start tries again).
if (locked && process.platform === "win32") {
  for (const name of ["cavcode.exe.old", "cavs-mesh.exe.old", "cavchat-p2p.exe.old"]) {
    try {
      fs.rmSync(path.join(path.dirname(process.execPath), name), { force: true })
    } catch {}
  }
}

export {}
