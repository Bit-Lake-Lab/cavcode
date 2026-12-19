// Every CavCode test runs in its own temporary home: XDG directories are read once, when the first upstream module
// loads, so this module must be imported before any other.
import fs from "fs"
import os from "os"
import path from "path"

export const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-test-")))
for (const name of ["DATA", "CONFIG", "STATE", "CACHE"])
  process.env[`XDG_${name}_HOME`] = path.join(home, name.toLowerCase())
delete process.env.CAVCODE_LOCK
delete process.env.CAVCODE_MESH_URL
delete process.env.CAVCODE_MESH_TOKEN
delete process.env.CAVCODE_API_URL

export const project = path.join(home, "project")
fs.mkdirSync(project, { recursive: true })
Bun.spawnSync(["git", "init", "-q"], { cwd: project })
