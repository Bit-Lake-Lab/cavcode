// "Add a model from a link" (/download, /add-model) driven through its dialogs by a scripted user, with the fake
// runtime run as a program: each step's dialog, the refusals, the choice between files, and the install it starts.
import "./lib/home"
import { afterAll, beforeEach, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { home } from "./lib/home"

const wrapper = path.join(home, "cavs-mesh")
fs.writeFileSync(
  wrapper,
  `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dir, "fake", "mesh.ts")}" "$@"\n`,
  { mode: 0o755 },
)
process.env.CAVCODE_MESH_BIN = wrapper
process.env.FAKE_MESH_PULL_STEP_MS = "10"
process.env.FAKE_MESH_FEATURES = "sources,links"

const { Mesh } = await import("../src/mesh/ensure")
const { MeshClient } = await import("../src/mesh/client")
const { Settings } = await import("../src/settings")
const { addFromLink } = await import("../src/tui/models")

afterAll(async () => {
  delete process.env.FAKE_MESH_FEATURES
  await Mesh.stop()
})
beforeEach(async () => {
  for (const model of await MeshClient.installed()) await MeshClient.remove(model.id)
  await MeshClient.sync()
})

/** The interface with a user who pastes `link` and answers each select with the next of `answers` (a title's start). */
function scripted(link: string | undefined, answers: string[] = []) {
  const said: string[] = []
  const toasts: string[] = []
  let ready: (message: string) => void
  const finished = new Promise<string>((resolve) => (ready = resolve))
  const context = {
    theme: { text: { base: "#fff", muted: "#888" } },
    attention: { notify: async () => undefined },
    ui: {
      toast: {
        show: (toast: { title?: string; message: string }) => {
          toasts.push([toast.title, toast.message].filter(Boolean).join(": "))
          if (/is ready|not installed/.test(toasts.at(-1)!)) ready(toasts.at(-1)!)
        },
      },
      dialog: {
        show: () => undefined,
        clear: () => undefined,
        prompt: async () => link,
        alert: async (options: { title: string; message: string }) =>
          void said.push(`${options.title}: ${options.message}`),
        select: async (options: {
          title: string
          options: { title: string; value: unknown; description?: string }[]
        }) => {
          said.push(options.title, ...options.options.map((item) => `${item.title} | ${item.description ?? ""}`))
          const answer = answers.shift()
          return answer === undefined ? undefined : options.options.find((item) => item.title.startsWith(answer))?.value
        },
      },
    },
  }
  return { context: context as never, said, toasts, finished }
}

test("a link is checked, confirmed and installed, and becomes the default", async () => {
  Settings.update(({ model: _model, ...rest }) => rest)
  const user = scripted("huggingface.co/acme/coder", ["Install"])
  await addFromLink(user.context)
  expect(user.said).toContain("Install | downloads 5.0 MB · 40k context · licence apache-2.0 · from acme/coder")
  expect(await user.finished).toBe("coder is ready and is the default model")
  expect(user.toasts[0]).toBe("Installing coder (5.0 MB) from Hugging Face")
  // The same link again: it is installed, so it is only chosen.
  const again = scripted("https://huggingface.co/acme/coder", ["Use it"])
  await addFromLink(again.context)
  expect(again.toasts).toEqual(["coder is the default model"])
})

test("nothing is installed when the user closes a step", async () => {
  for (const user of [scripted(undefined), scripted("  "), scripted("https://huggingface.co/acme/coder", ["Cancel"])]) {
    await addFromLink(user.context)
    expect(user.toasts).toEqual([])
  }
  expect(await MeshClient.installed()).toEqual([])
})

test("an unsupported model says why", async () => {
  const user = scripted("https://huggingface.co/acme/old")
  await addFromLink(user.context)
  expect(user.said).toEqual([
    "This model cannot be added: This model is not supported: model_type 'bart' is not one this version runs.",
  ])
  const wrong = scripted("nota")
  await addFromLink(wrong.context)
  expect(wrong.said[0]).toStartWith("The link could not be used: This is not a link to a model")
})

test("several models: one is chosen first", async () => {
  const user = scripted("https://huggingface.co/acme/several", ["a-Q8_0.gguf", "Install"])
  await addFromLink(user.context)
  expect(await user.finished).toContain("several is ready")
  expect((await MeshClient.installed()).map((model) => model.id)).toEqual(["hf--acme--several--q8_0"])
})

test("a repository of code offers the models its page links to", async () => {
  const user = scripted("https://github.com/acme/code", ["https://huggingface.co/acme/coder", "Install"])
  await addFromLink(user.context)
  expect(await user.finished).toContain("coder is ready")
})
