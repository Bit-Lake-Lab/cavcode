// Every CavCode test runs in its own temporary home: XDG directories are read once, when the first upstream module
// loads, so this module must be imported before any other. HOME and ZDOTDIR move too, so nothing a test runs (the
// install script, the shared model runtime folder) can reach the real home.
import fs from "fs"
import os from "os"
import path from "path"

export const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-test-")))
for (const name of ["DATA", "CONFIG", "STATE", "CACHE"])
  process.env[`XDG_${name}_HOME`] = path.join(home, name.toLowerCase())
process.env.HOME = home
process.env.USERPROFILE = home
process.env.ZDOTDIR = home
delete process.env.CAVCHAT_RUNTIME_DIR
delete process.env.CAVCODE_MODELS_DIR
delete process.env.CAVCODE_HUB_URL
delete process.env.CAVCODE_INSTALL_DIR
delete process.env.CAVCODE_LOCK
delete process.env.CAVCODE_MESH_URL
delete process.env.CAVCODE_MESH_TOKEN
delete process.env.CAVCODE_API_URL

export const project = path.join(home, "project")
fs.mkdirSync(project, { recursive: true })
/** Whether git is on PATH; without it the scratch project is a plain folder (spawning a missing git would throw). */
export const hasGit = Bun.which("git") !== null
if (hasGit) Bun.spawnSync(["git", "init", "-q"], { cwd: project })
