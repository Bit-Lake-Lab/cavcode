// Imported first by the CLI entry point, before any upstream module runs: switches off the upstream features that
// reach other platforms. Upstream reads these at call time, and the background service is the same binary, so it
// gets them too. See cavcode/docs/FORK.md §2.2.
import { locked } from "../lock/switch"

if (locked) {
  process.env.OPENCODE_DISABLE_MODELS_FETCH = "1"
  process.env.OPENCODE_DISABLE_FREE_MODELS = "1"
  process.env.OPENCODE_DISABLE_AUTOUPDATE = "1"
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

export {}
