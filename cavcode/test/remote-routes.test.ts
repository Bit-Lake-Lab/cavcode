// Every route a remote client may call must still exist upstream with the same method (FORK.md §1.5): a renamed or
// removed route after a sync fails here, and remote-api.md and the apps need updating.
import { expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { requests, streams } from "../src/remote/allowlist"

const spec = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, "..", "..", "packages", "protocol", "openapi.json"), "utf8"),
) as {
  paths: Record<string, Record<string, unknown>>
}
// The spec's routes as a sample path each ({sessionID} → abc) with their methods.
const routes = Object.entries(spec.paths).map(([route, methods]) => ({
  route,
  sample: route.replace(/\{[^}]+\}/g, "abc"),
  methods: Object.keys(methods).map((method) => method.toUpperCase()),
}))

test("every allowlisted request route exists in the upstream API with its method", () => {
  const missing = requests.filter(
    (rule) => !routes.some((route) => route.methods.includes(rule.method) && rule.pattern.test(route.sample)),
  )
  expect(missing.map((rule) => `${rule.method} ${rule.pattern.source}`)).toEqual([])
})

test("every allowlisted stream exists in the upstream API", () => {
  const missing = streams.filter(
    (pattern) => !routes.some((route) => route.methods.includes("GET") && pattern.test(route.sample)),
  )
  expect(missing.map((pattern) => pattern.source)).toEqual([])
})
