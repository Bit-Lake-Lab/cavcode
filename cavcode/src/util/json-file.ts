import fs from "fs"
import path from "path"

export function readJson<T = unknown>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T
  } catch {
    return undefined
  }
}

/** Writes through a temporary file and a rename, so a reader never sees half a file. */
export function writeJson(file: string, value: unknown, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode })
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temp, file)
      break
    } catch (error) {
      // Windows refuses a rename over a file another process has open for a moment.
      if (attempt >= 20) {
        fs.rmSync(temp, { force: true })
        throw error
      }
      Bun.sleepSync(10)
    }
  }
  if (process.platform !== "win32") fs.chmodSync(file, mode)
}

export function removeFile(file: string) {
  fs.rmSync(file, { force: true })
}

export function mtime(file: string) {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return 0
  }
}
