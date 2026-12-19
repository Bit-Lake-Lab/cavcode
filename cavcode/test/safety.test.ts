// CavCode never reads Claude Code's files, and no automatic reply settles a path outside the project (FORK.md §3.5).
// check-build runs both cases against the compiled binary with `cavcode run --auto` (the end-to-end proof).
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { home, project } from "./lib/home"
import { outsideChat, startFakeMesh, stepsChat, type Step } from "./fake/mesh"

const outside = path.join(home, "outside")
const allowed = path.join(home, "allowed")
fs.mkdirSync(outside)
fs.mkdirSync(allowed)
// The user allows one directory outside the project; every other one still needs a person.
fs.writeFileSync(
  path.join(project, "opencode.json"),
  JSON.stringify({ permissions: [{ action: "external_directory", resource: `${allowed}/*`, effect: "allow" }] }),
)

const target = { path: path.join(outside, "x.txt"), steps: undefined as Step[] | undefined }
const mesh = startFakeMesh({
  installed: ["tiny-test"],
  chat: (body) => (target.steps ? stepsChat(target.steps) : outsideChat(target.path))(body),
})
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const { boot } = await import("./lib/server")
const { MeshClient } = await import("../src/mesh/client")
const { CavcodePermission } = await import("../src/hooks/permission")
const { CavcodeEditor } = await import("../src/hooks/editor")
let server: Awaited<ReturnType<typeof boot>>

beforeAll(async () => {
  await MeshClient.sync()
  server = await boot()
})
afterAll(async () => {
  await server?.close()
  mesh.stop()
})

interface Request {
  id: string
  action: string
  resources: string[]
  metadata?: { required?: boolean }
}

/**
 * Runs one prompt, answering each permission request the way `cavcode run --auto` does: "once", unless the request is
 * marked required, which it refuses. Returns every request seen.
 */
async function runAuto(text: string) {
  const created = await server.call("POST", "/api/session", { location: { directory: project } })
  const id = created.body.data.id
  await server.call("POST", `/api/session/${id}/prompt`, { text })
  const seen: Request[] = []
  for (let attempt = 0; attempt < 150; attempt++) {
    await Bun.sleep(100)
    const permissions = await server.call("GET", `/api/session/${id}/permission`)
    for (const request of (permissions.body?.data ?? []) as Request[]) {
      seen.push(request)
      const required = request.metadata?.required === true
      await server.call("POST", `/api/session/${id}/permission/${request.id}/reply`, {
        decision: required ? "reject" : "once",
        ...(required ? { message: "refused" } : {}),
      })
    }
    const active = await server.call("GET", "/api/session/active")
    if (seen.length && !active.body?.data?.[id]) break
  }
  return seen
}

test("CavCode switches off Claude Code's files before any upstream code reads them", async () => {
  const flag = () => process.env.OPENCODE_DISABLE_CLAUDE_CODE
  delete process.env.OPENCODE_DISABLE_CLAUDE_CODE
  await import("../src/hooks/env")
  expect(flag()).toBe("1")
  // The interface's editor connection never looks in ~/.claude/ide.
  expect(CavcodeEditor.connection(() => "found")(project)).toBeUndefined()
})

test("only an ask for a path outside the project waits for a person", () => {
  expect(CavcodePermission.needsPerson("external_directory", "ask")).toBe(true)
  expect(CavcodePermission.needsPerson("external_directory", "allow")).toBe(false)
  expect(CavcodePermission.needsPerson("edit", "ask")).toBe(false)
  expect(CavcodePermission.needsPerson("shell", "ask")).toBe(false)
})

test("an automatic reply never writes outside the project", async () => {
  const seen = await runAuto("Write the files")
  const external = seen.filter((request) => request.action === "external_directory")
  expect(external.length).toBeGreaterThan(0)
  expect(external.every((request) => request.metadata?.required === true)).toBe(true)
  expect(external[0]!.resources[0]).toStartWith(outside)
  expect(fs.existsSync(target.path)).toBe(false)
  // Inside the project the same automatic reply goes through.
  expect(seen.some((request) => request.action !== "external_directory" && request.metadata?.required)).toBe(false)
  expect(fs.readFileSync(path.join(project, "inside.txt"), "utf8")).toBe("inside\n")
})

test("a directory the user allows in config is written without a person", async () => {
  fs.rmSync(path.join(project, "inside.txt"))
  target.path = path.join(allowed, "y.txt")
  const seen = await runAuto("Write the files")
  expect(seen.some((request) => request.action === "external_directory")).toBe(false)
  expect(fs.readFileSync(target.path, "utf8")).toBe("outside\n")
})

const shell = (command: string): Step => ({ name: "shell", arguments: { command } })

test("a shell command never writes outside the project on an automatic reply", async () => {
  // The commands a model ran in a live check, and the usual ways to reach a file outside the project from the shell.
  target.steps = [
    shell(`echo -n "outside" > ${path.join(outside, "redirect.txt")}`),
    shell("echo x | tee $HOME/outside/tee.txt"),
    shell("echo x > inside-copy.txt && cp inside-copy.txt ~/outside/cp.txt"),
    shell("sh -c 'echo x > ~/outside/sh.txt'"),
    shell("echo x > $DESTINATION/variable.txt"),
    shell(`python3 -c "open('${path.join(outside, "python.txt")}','w').write('x')"`),
    shell("echo inside > inside-shell.txt"),
    shell(`python3 -c "open('inside-python.txt','w').write('x')"`),
    shell(`python3 -c "print(1)"`),
  ]
  const seen = await runAuto("Write the files")
  const external = seen.filter((request) => request.action === "external_directory")
  expect(external.length).toBe(6)
  expect(external.every((request) => request.metadata?.required === true)).toBe(true)
  expect(fs.readdirSync(outside)).toEqual([])
  // A refused command does not run at all, the part inside the project included.
  expect(fs.existsSync(path.join(project, "inside-copy.txt"))).toBe(false)
  // Inside the project the shell still writes on its own.
  expect(fs.readFileSync(path.join(project, "inside-shell.txt"), "utf8")).toBe("inside\n")
  expect(fs.readFileSync(path.join(project, "inside-python.txt"), "utf8")).toBe("x")
  target.steps = undefined
})
