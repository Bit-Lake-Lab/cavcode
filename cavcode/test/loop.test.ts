// A model stuck calling one tool with the same input has its turn stopped; a model told where relative paths start,
// and told where to write when a path outside the project is refused, writes inside it (FORK.md §3.5).
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { project } from "./lib/home"
import { startFakeMesh, stepsChat, type Step } from "./fake/mesh"

const script = { steps: [] as Step[] }
const systems: string[] = []
const mesh = startFakeMesh({
  installed: ["tiny-test"],
  chat: (body) => {
    const system = body.messages.find((message) => message.role === "system")
    if (system) systems.push(typeof system.content === "string" ? system.content : JSON.stringify(system.content))
    return stepsChat(script.steps)(body)
  },
})
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const { boot } = await import("./lib/server")
const { MeshClient } = await import("../src/mesh/client")
const { Tuning, counter, signature, stoppedMessage } = await import("../src/plugins/loop")
const { pathsLine, withPathsLine } = await import("../src/plugins/paths")
const { CavcodeRun, directories } = await import("../src/hooks/run")
let server: Awaited<ReturnType<typeof boot>>

beforeAll(async () => {
  await MeshClient.sync()
  server = await boot()
})
afterAll(async () => {
  await server?.close()
  mesh.stop()
})

/** Runs one prompt to the end, approving every request, and returns the session's tool calls and its last text. */
async function run(steps: Step[]) {
  script.steps = steps
  // The agent's requests: the title request offers no tools.
  const chats = () =>
    mesh.requests.filter((request) => request.path === "/v1/chat/completions" && request.body?.tools?.length).length
  const before = chats()
  const created = await server.call("POST", "/api/session", { location: { directory: project } })
  const id = created.body.data.id
  await server.call("POST", `/api/session/${id}/prompt`, { text: "Do it" })
  for (let attempt = 0; attempt < 200; attempt++) {
    await Bun.sleep(100)
    const permissions = await server.call("GET", `/api/session/${id}/permission`)
    for (const request of permissions.body?.data ?? [])
      await server.call("POST", `/api/session/${id}/permission/${request.id}/reply`, { decision: "once" })
    const active = await server.call("GET", "/api/session/active")
    if (attempt > 3 && !active.body?.data?.[id]) break
  }
  const messages = (await server.call("GET", `/api/session/${id}/message?order=asc`)).body.data as any[]
  const tools = messages.filter((message) => message.type === "tool" || message.type === "assistant")
  return { messages, tools, chats: chats() - before, text: JSON.stringify(messages) }
}

test("the same input in any key order is the same call; another tool or input is not", () => {
  expect(signature("read", { path: "a", limit: 2 })).toBe(signature("read", { limit: 2, path: "a" }))
  expect(signature("read", { path: "a" })).not.toBe(signature("read", { path: "b" }))
  expect(signature("read", { path: "a" })).not.toBe(signature("glob", { path: "a" }))
  const calls = counter()
  expect([1, 2, 3].map(() => calls.call("s", "execute", { code: "x" }))).toEqual([1, 2, 3])
  // Another call in between starts the count again; sessions count apart.
  expect(calls.call("s", "read", { path: "a" })).toBe(1)
  expect(calls.call("s", "execute", { code: "x" })).toBe(1)
  expect(calls.call("t", "execute", { code: "x" })).toBe(1)
})

test("a turn that repeats one call is stopped at the third, with a message saying why", async () => {
  const code = 'const f = require("fs");\nf.writeFileSync("/hello.py", "print(21 * 2)\\n");'
  const result = await run(Array.from({ length: 8 }, () => ({ name: "execute", arguments: { code } })))
  // Three calls reach the model's turn and the third is refused; the model is not asked again after the stop.
  expect(result.chats).toBe(Tuning.limit)
  expect(result.text).toContain(stoppedMessage("execute", Tuning.limit))
  expect(result.text).not.toContain('"Done."')
})

test("calls that change are not a loop", async () => {
  fs.writeFileSync(path.join(project, "a.txt"), "a\n")
  fs.writeFileSync(path.join(project, "b.txt"), "b\n")
  const result = await run([
    { name: "read", arguments: { path: "a.txt" } },
    { name: "read", arguments: { path: "b.txt" } },
    { name: "read", arguments: { path: "a.txt" } },
    { name: "read", arguments: { path: "b.txt" } },
  ])
  expect(result.text).not.toContain("CavCode stopped this turn")
  expect(result.text).toContain('"Done."')
})

test("the environment block says where relative paths start", async () => {
  systems.length = 0
  await run([])
  const system = systems.at(-1) ?? ""
  expect(system).toContain(`Working directory: ${project}`)
  expect(system).toContain(pathsLine.trim())
  expect(system.indexOf(pathsLine.trim())).toBeLessThan(system.indexOf("</env>"))
  // Once only, and nothing without an environment block.
  expect(withPathsLine(withPathsLine("<env>\n  x\n</env>"))).toBe(`<env>\n  x\n${pathsLine}\n</env>`)
  expect(withPathsLine("no block")).toBe("no block")
})

test("a refused path outside the project tells the model where to write", () => {
  expect(directories(["/*"])).toEqual(["/"])
  expect(directories(["/a/b/*", "/a/b/**", "/c/*"])).toEqual(["/a/b", "/c"])
  const reply = CavcodeRun.refusal({ action: "external_directory", resources: ["/*"] }, "/work/project")
  expect(reply).toBe(
    "Refused: / is outside the working directory /work/project, and this run may only use files inside it. " +
      "Relative paths start in the working directory: give the path relative to it (for a new file, just its name).",
  )
  expect(CavcodeRun.refusal({ action: "external_directory", resources: ["/a/*", "/b/*"] }, "/p")).toStartWith(
    "Refused: /a, /b are outside",
  )
  // Other refusals keep upstream's reply.
  expect(CavcodeRun.refusal({ action: "shell", resources: ["*"] }, "/p")).toBeUndefined()
})
