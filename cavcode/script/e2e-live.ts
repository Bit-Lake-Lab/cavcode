#!/usr/bin/env bun
// End-to-end check of an installed CavCode against the real services, with a throwaway CavChat user:
// sign-in through the device link, a model download from the hub, a coding task with tools, remote access over the
// relay (an app-side client lists sessions, prompts, approves a permission and follows the events), then remote off.
// The user and everything it created are deleted at the end. Never prints tokens.
//
//   CAVCODE_BIN=~/.cavcode/bin/cavcode SA_B64=<service account, base64> FIREBASE_API_KEY=<web api key> \
//     bun cavcode/script/e2e-live.ts [--model <id>]
//
// It runs CavCode with HOME (and XDG dirs) in a temp directory, so your own account and models are untouched; set
// E2E_HOME to reuse a home (and its downloaded model) between runs.
import { spawn } from "child_process"
import crypto from "crypto"
import fs from "fs"
import os from "os"
import path from "path"
import { connect, type RemoteClient } from "../test/fake/relay-client"
import { API, api, throwaway } from "./lib/throwaway"

const bin = process.env.CAVCODE_BIN ?? path.join(os.homedir(), ".cavcode", "bin", "cavcode")
const args = process.argv.slice(2)
const wanted = args.includes("--model") ? args[args.indexOf("--model") + 1] : undefined
const user = throwaway()
const uid = user.uid

const home = process.env.E2E_HOME ?? fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-e2e-"))
fs.mkdirSync(home, { recursive: true })
const env: Record<string, string> = {
  ...(process.env as Record<string, string>),
  HOME: home,
  XDG_CONFIG_HOME: path.join(home, ".config"),
  XDG_DATA_HOME: path.join(home, ".local", "share"),
  XDG_STATE_HOME: path.join(home, ".local", "state"),
  XDG_CACHE_HOME: path.join(home, ".cache"),
  NO_COLOR: "1",
}
delete env.SA_B64
delete env.FIREBASE_API_KEY
let failures = 0
const check = (name: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`)
  if (!ok) failures++
  return ok
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// --- Running CavCode.
function cavcode(command: string[], options: { cwd?: string; timeout?: number; onLine?: (line: string) => void } = {}) {
  return new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn(bin, command, { cwd: options.cwd ?? home, env, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    const take = (chunk: Buffer) => {
      const text = chunk.toString()
      output += text
      for (const line of text.split("\n")) if (line.trim()) options.onLine?.(line)
    }
    child.stdout.on("data", take)
    child.stderr.on("data", take)
    const timer = setTimeout(() => child.kill("SIGTERM"), options.timeout ?? 120_000)
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, output })
    })
  })
}

let client: RemoteClient | undefined
try {
  const version = await cavcode(["--version"])
  check("cavcode --version", version.code === 0 && /^cavcode v\d/.test(version.output.trim()), version.output.trim())

  // 1. Sign in: the CLI shows a code, the "browser" (this script, as the throwaway user) approves it.
  let approved = false
  const login = await cavcode(["login", "--no-browser"], {
    timeout: 120_000,
    onLine: (line) => {
      const code = line.match(/\b([B-DF-HJ-NP-TV-XZ2-9]{4}-[B-DF-HJ-NP-TV-XZ2-9]{4})\b/)?.[1]
      if (!code || approved) return
      approved = true
      void user
        .approve(code)
        .then((r) => check("approve the sign-in code in the browser", r.status === 200, `status ${r.status}`))
    },
  })
  check("cavcode login", login.code === 0 && approved, login.output.split("\n").slice(-3).join(" | "))
  const whoami = await cavcode(["whoami"])
  check("cavcode whoami", whoami.code === 0, whoami.output.trim().split("\n")[0])

  // 2. A model from the hub.
  const listed = await cavcode(["models", "--all"], { timeout: 180_000 })
  check(
    "models list (the runtime starts and reads the hub catalog)",
    listed.code === 0,
    listed.output.trim().split("\n").slice(0, 8).join(" | "),
  )
  const ids = [...listed.output.matchAll(/^\s+([a-z0-9][a-z0-9.-]+)\s{2,}/gm)]
    .map((match) => match[1]!)
    .filter((id) => id !== "ID")
  const model =
    wanted ??
    ids.find((id) => /recommended/.test(listed.output.split("\n").find((line) => line.includes(id)) ?? "")) ??
    ids[0]
  if (!check("a model to use", !!model, model ?? "none")) throw new Error("no model")
  const started = Date.now()
  const pull = await cavcode(["models", "pull", model!], { timeout: 4 * 3600_000 })
  check(
    `models pull ${model}`,
    pull.code === 0,
    `${Math.round((Date.now() - started) / 1000)} s; ${pull.output.trim().split("\n").slice(-1)[0]}`,
  )
  const use = await cavcode(["models", "use", model!])
  check(`models use ${model}`, use.code === 0, use.output.trim())

  // 3. A coding task with tools in a temp git repository.
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-e2e-repo-"))
  Bun.spawnSync(["git", "init", "-q", repo])
  fs.writeFileSync(path.join(repo, "README.md"), "# Demo\n")
  // Shell commands ask first in this project (opencode's permission config), so the remote client gets a permission
  // request to approve; `run --auto` below approves its own.
  fs.writeFileSync(path.join(repo, "opencode.json"), JSON.stringify({ permission: { bash: "ask", shell: "ask" } }))
  const task = await cavcode(
    [
      "run",
      "--auto",
      "Create a file named hello.py that prints the result of 21 * 2. Then run it with python3 and tell me what it printed.",
    ],
    { cwd: repo, timeout: 15 * 60_000 },
  )
  const created = fs.existsSync(path.join(repo, "hello.py"))
  const ran = created ? Bun.spawnSync(["python3", "hello.py"], { cwd: repo }).stdout.toString().trim() : ""
  check(
    "run: the agent wrote hello.py with its tools",
    task.code === 0 && created,
    task.output.trim().split("\n").slice(-2).join(" | "),
  )
  check("run: hello.py prints 42", ran === "42", ran)

  // 4. Remote access over the real relay.
  const on = await cavcode(["remote", "on"], { cwd: repo, timeout: 90_000 })
  check("remote on", on.code === 0 && /connected|on/i.test(on.output), on.output.trim().split("\n").join(" | "))
  const status = await cavcode(["remote", "status"])
  const fingerprint = status.output.match(/[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}/)?.[0]
  check("remote status shows the key fingerprint", !!fingerprint, fingerprint ?? status.output.trim())

  const app = await user.signIn()
  const appSession = await api("POST", "/v1/sessions", {
    id: app,
    body: { client: "android", device: { installation_id: `android-${uid}`, platform: "android", name: "E2E Pixel" } },
  })
  const sessionId = appSession.json?.session?.id as string
  const hosts = await api("GET", "/v1/remote/hosts", { id: app, session: sessionId })
  const host = hosts.json?.hosts?.[0]
  check("the app lists this computer", hosts.status === 200 && !!host, `${hosts.status} ${host?.device_name ?? ""}`)
  const hostKey = Buffer.from(host.public_key, "base64url")
  // As the CavChat apps render it: four lowercase groups joined by spaces.
  const shown = crypto.createHash("sha256").update(hostKey).digest("hex").slice(0, 16).match(/.{4}/g)!.join(" ")
  check("the app's fingerprint matches the CLI's", shown === fingerprint, shown)

  client = await connect({ api: API, hostID: host.id, hostPublicKey: host.public_key, idToken: app, sessionId })
  const sessions = await client.request("GET", "/api/session", { limit: "10" })
  check(
    "remote: list sessions",
    sessions.status === 200 && Array.isArray(sessions.body?.data ?? sessions.body),
    `status ${sessions.status}`,
  )
  const projects = await client.request("GET", "/api/project")
  const project = (projects.body?.data ?? projects.body ?? []).find(
    (item: any) => fs.realpathSync(repo) === item.canonical || repo === item.canonical,
  )
  check("remote: the project is listed", projects.status === 200 && !!project, `status ${projects.status}`)
  const directory = project?.canonical ?? fs.realpathSync(repo)
  const forbidden = await client.request("GET", "/api/config")
  check("remote: routes outside the allowlist are refused", forbidden.status === 403, `status ${forbidden.status}`)

  const created2 = await client.request("POST", "/api/session", undefined, {
    location: { directory },
    title: "From the phone",
  })
  const sid = created2.body?.data?.id as string
  check("remote: create a session", created2.status === 200 && !!sid, `status ${created2.status}`)
  const events: any[] = []
  let asked: any
  let idle: any
  const stream = await client.subscribe("/api/event", { "location[directory]": directory }, (event) => {
    events.push(event)
    if (event?.type === "permission.asked" && event.data?.sessionID === sid) asked ??= event.data
    if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(event?.type) && event.data?.sessionID === sid)
      idle = event
  })
  const prompt = await client.request("POST", `/api/session/${sid}/prompt`, undefined, {
    text: "Run the shell command `python3 hello.py` and tell me its output. Use the shell tool.",
  })
  check("remote: send a prompt", prompt.status === 200, `status ${prompt.status}`)
  for (let i = 0; i < 600 && !asked && !idle; i++) await sleep(1000)
  if (
    check(
      "remote: a permission request arrives as an event",
      !!asked,
      asked ? `${asked.action} ${asked.resources?.join(" ")}` : "",
    )
  ) {
    const reply = await client.request("POST", `/api/session/${sid}/permission/${asked.id}/reply`, undefined, {
      decision: "once",
    })
    check("remote: approve it", reply.status === 204 || reply.status === 200, `status ${reply.status}`)
  }
  // The model may run more than one command; approve each request that follows, once, until the turn ends.
  const replied = new Set(asked ? [asked.id] : [])
  for (let i = 0; i < 900 && !idle; i++) {
    for (const event of events)
      if (event?.type === "permission.asked" && event.data?.sessionID === sid && !replied.has(event.data.id)) {
        replied.add(event.data.id)
        await client.request("POST", `/api/session/${sid}/permission/${event.data.id}/reply`, undefined, {
          decision: "once",
        })
      }
    await sleep(1000)
  }
  check("remote: the turn finishes", idle?.type === "session.execution.succeeded", idle?.type ?? "no end event")
  const kinds = new Set(events.map((event) => event?.type))
  check(
    "remote: followed the events",
    kinds.has("session.tool.success") || kinds.has("session.text.delta"),
    [...kinds].slice(0, 12).join(","),
  )
  const messages = await client.request("GET", `/api/session/${sid}/message`, { limit: "50" })
  check(
    "remote: read the messages",
    messages.status === 200 && JSON.stringify(messages.body).includes("42"),
    `status ${messages.status}`,
  )
  client.unsubscribe(stream.id)

  const devices = await cavcode(["remote", "status"])
  check(
    "remote status lists the phone",
    devices.output.includes("E2E Pixel"),
    devices.output.trim().split("\n").join(" | "),
  )
  const closed = client.closed
  const off = await cavcode(["remote", "off"])
  check("remote off", off.code === 0, off.output.trim())
  const end = await Promise.race([closed, sleep(20_000).then(() => undefined)])
  check("remote off disconnects the phone", !!end, end ? `close ${end.code}` : "still open")
  client = undefined

  const logout = await cavcode(["logout"])
  check("logout", logout.code === 0, logout.output.trim())
} catch (error) {
  check("no exception", false, String((error as Error)?.stack ?? error))
} finally {
  client?.close()
  await cavcode(["remote", "off"]).catch(() => undefined)
  await cavcode(["service", "stop"]).catch(() => undefined)
  // Delete the throwaway user: the account API removes its data and the Firebase user.
  try {
    const deleted = await user.remove()
    check("delete the throwaway user", deleted.status === 204, `status ${deleted.status}`)
  } catch (error) {
    check("delete the throwaway user", false, String(error))
  }
  console.log(`home: ${home}`)
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED")
  process.exit(failures ? 1 : 0)
}
