// The whole message on the finish chunk (cavs-mesh 0.9.15 onward, hook H23): a model that went on thinking after it
// closed its thoughts had those thoughts streamed as text; the message the runtime sends with the finish reason stands
// in for the pieces, on screen and in the conversation sent back on the next turn.
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { project } from "./lib/home"
import { startFakeMesh } from "./fake/mesh"
import { CavcodeStream } from "../src/hooks/stream"

const thoughts = "The user asks 17 + 25. That is 42."
const leaked = "42 \\boxed{42} Wait, let me check once more: 17 + 25 = 42. </think>"
const answer = "17 + 25 = 42."

const mesh = startFakeMesh({
  installed: ["tiny-test"],
  chat: (body) => {
    const last = [...body.messages].reverse().find((message) => message.role === "user")
    const text = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "")
    if (text.includes("17 + 25"))
      return {
        reasoning: thoughts,
        content: `${leaked} ${answer}`,
        whole: { content: answer, reasoning: `${thoughts}\n\n${leaked.replace(" </think>", "")}` },
      }
    if (text.includes("plain")) return { content: "Plain answer." }
    return { content: "84." }
  },
})
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const { boot } = await import("./lib/server")
const { MeshClient } = await import("../src/mesh/client")
let server: Awaited<ReturnType<typeof boot>>

beforeAll(async () => {
  await MeshClient.sync()
  server = await boot()
})
afterAll(async () => {
  await server?.close()
  mesh.stop()
})

/** Sends a prompt in the session and returns its messages once it is idle. */
async function prompt(id: string, text: string) {
  await server.call("POST", `/api/session/${id}/prompt`, { text })
  for (let attempt = 0; attempt < 150; attempt++) {
    await Bun.sleep(100)
    const active = await server.call("GET", "/api/session/active")
    if (!active.body?.data?.[id] && attempt > 3) break
  }
  return (await server.call("GET", `/api/session/${id}/message?order=asc`)).body.data as any[]
}

const parts = (message: any, type: string) =>
  (message.content as any[]).filter((part) => part.type === type).map((part) => part.text as string)

test("a choice's whole message is read: content, and thoughts unless they are null", () => {
  expect(CavcodeStream.whole({ index: 0, delta: {}, finish_reason: "stop" })).toBeUndefined()
  expect(CavcodeStream.whole(undefined)).toBeUndefined()
  expect(CavcodeStream.whole({ message: { role: "assistant", content: null } })).toBeUndefined()
  expect(CavcodeStream.whole({ message: { content: "42", reasoning_content: "17 + 25" } })).toEqual({
    content: "42",
    reasoning: "17 + 25",
  })
  expect(CavcodeStream.whole({ message: { content: "", reasoning_content: null } })).toEqual({ content: "" })
})

test("the ending events take the whole message's text; thoughts it does not give stay as streamed", () => {
  const events: { type: string; id?: string; reason?: string; text?: string }[] = [
    { type: "reasoning-end", id: "reasoning-0" },
    { type: "text-end", id: "text-0" },
    { type: "finish", reason: "stop" },
  ]
  expect(CavcodeStream.ended(events, undefined)).toBe(events)
  expect(CavcodeStream.ended(events, { content: "42", reasoning: "thoughts" })).toEqual([
    { type: "reasoning-end", id: "reasoning-0", text: "thoughts" },
    { type: "text-end", id: "text-0", text: "42" },
    { type: "finish", reason: "stop" },
  ])
  expect(CavcodeStream.ended(events, { content: "" })).toEqual([
    { type: "reasoning-end", id: "reasoning-0" },
    { type: "text-end", id: "text-0", text: "" },
    { type: "finish", reason: "stop" },
  ])
})

test("the whole message replaces the streamed text and thoughts, and is what the next turn sends back", async () => {
  const created = await server.call("POST", "/api/session", { location: { directory: project } })
  const id = created.body.data.id
  await server.call("POST", `/api/session/${id}/model`, { model: { providerID: "cavs", id: "tiny-test" } })
  const first = await prompt(id, "What is 17 + 25?")
  const reply = first.filter((message) => message.type === "assistant").at(-1)
  expect(parts(reply, "text")).toEqual([answer])
  expect(parts(reply, "reasoning")).toEqual([`${thoughts}\n\n${leaked.replace(" </think>", "")}`])
  expect(JSON.stringify(reply)).not.toContain("</think>")

  await prompt(id, "And doubled?")
  const chats = mesh.requests.filter(
    (request) => request.path === "/v1/chat/completions" && JSON.stringify(request.body).includes("And doubled?"),
  )
  const sent = chats.at(-1)!.body.messages as any[]
  const back = sent.find((message) => message.role === "assistant")
  expect(back.content).toBe(answer)
  expect(back.reasoning_content).toBe(`${thoughts}\n\n${leaked.replace(" </think>", "")}`)
})

test("a stream without the whole message keeps its pieces", async () => {
  const created = await server.call("POST", "/api/session", { location: { directory: project } })
  const id = created.body.data.id
  await server.call("POST", `/api/session/${id}/model`, { model: { providerID: "cavs", id: "tiny-test" } })
  const messages = await prompt(id, "Answer plain")
  expect(parts(messages.filter((message) => message.type === "assistant").at(-1), "text")).toEqual(["Plain answer."])
})
