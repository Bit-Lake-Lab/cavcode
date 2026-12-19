#!/usr/bin/env bun
// Signs a fresh throwaway user into a CavCode data directory, for checks on machines where nobody can approve the
// sign-in in a browser (Docker, the Windows laptop):
//   SA_B64=… FIREBASE_API_KEY=… bun cavcode/script/login-throwaway.ts <dir>     → <dir>/account.json, <dir>/device.json
//   SA_B64=… FIREBASE_API_KEY=… bun cavcode/script/login-throwaway.ts --delete <uid>
// Copy the two files into the target's CavCode data directory (~/.local/share/cavcode, %USERPROFILE%\.local\share\cavcode).
import fs from "fs"
import os from "os"
import path from "path"
import { throwaway } from "./lib/throwaway"

const args = process.argv.slice(2)
if (args[0] === "--delete") {
  const result = await throwaway(args[1]).remove()
  console.log(result.status === 204 ? `deleted ${args[1]}` : `delete failed: ${result.status}`)
  process.exit(result.status === 204 ? 0 : 1)
}
const target = args[0]
if (!target) throw new Error("usage: login-throwaway.ts <dir> | --delete <uid>")

// CavCode's own modules write the account into XDG_DATA_HOME/cavcode: point it at a scratch home first.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-login-"))
process.env.XDG_DATA_HOME = path.join(home, "data")
const { start, wait } = await import("../src/account/link")
const user = throwaway()
const link = await start()
const approved = await user.approve(link.user_code)
if (approved.status !== 200) throw new Error(`approve failed: ${approved.status}`)
const account = await wait(link)
fs.mkdirSync(target, { recursive: true })
for (const file of ["account.json", "device.json"])
  fs.copyFileSync(path.join(home, "data", "cavcode", file), path.join(target, file))
fs.rmSync(home, { recursive: true, force: true })
console.log(`signed in ${account.uid} into ${target}`)
console.log(`delete afterwards: bun cavcode/script/login-throwaway.ts --delete ${account.uid}`)
