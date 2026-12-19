// `cavcode issue` end to end against a fake Bit Lake Lab Support: the command run as a program (anonymous, signed in,
// --json, --dry-run, images, the log, the 30 s guard, refusals) and the token fallback of the client.
import "./lib/home"
import { afterAll, beforeEach, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { home } from "./lib/home"
import { startFakeSupport } from "./fake/support"

const desk = startFakeSupport()
process.env.CAVCODE_SUPPORT_URL = desk.url
process.env.CAVCODE_SUPPORT_KEY = desk.key
// A refused token is refreshed once: here Firebase cannot be reached, so the refresh fails and nothing leaves the
// computer but the reports to the fake desk.
process.env.CAVCODE_SECURETOKEN_URL = "http://127.0.0.1:9"
process.env.CAVCODE_IDENTITY_URL = "http://127.0.0.1:9"

const { Paths } = await import("../src/paths")
const { Support } = await import("../src/support")
const { AccountStore } = await import("../src/account/store")

afterAll(() => desk.stop())

const cli = path.resolve(import.meta.dir, "..", "..", "packages", "cli")

async function issue(args: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, "run", "src/index.ts", "issue", ...args], {
    cwd: cli,
    env: { ...process.env, NO_COLOR: "1", ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, code }
}

const anonymous = ["--name", "Ana Tester", "--email", "ana@example.com"]
const what = ["--title", "Models list is empty", "--message", "After upgrading, cavcode models shows nothing."]

function signIn(token: string) {
  AccountStore.write({
    uid: "uid-7",
    email: "pat@example.com",
    name: "Pat",
    idToken: token,
    idTokenExpiresAt: Date.now() + 3_600_000,
    refreshToken: "refresh-7",
    sessionId: "ses_7",
    apiKey: "web-key",
    signedInAt: Date.now(),
  })
}

beforeEach(() => {
  fs.rmSync(Paths.supportState, { force: true })
  AccountStore.clear()
  desk.anonymous = true
})

test("signed out, --yes sends an anonymous report and prints the ticket and its private link", async () => {
  const result = await issue([...what, ...anonymous, "--type", "problem", "--yes"])
  expect(result.stderr).toBe("")
  expect(result.code).toBe(0)
  const ticket = desk.tickets.at(-1)!
  expect(result.stdout).toContain("opened ticket CAV-")
  expect(result.stdout).toContain(`${desk.url}/t/00000000-0000-4000-8000-`)
  expect(ticket.reporter).toEqual({ kind: "anonymous", name: "Ana Tester", email: "ana@example.com" })
  expect(ticket.headers["x-firebase-token"]).toBeUndefined()
  expect(ticket.body).toMatchObject({
    subject: "Models list is empty",
    description: "After upgrading, cavcode models shows nothing.",
    category: "problem",
    context: { metadata: { source: "cli", signed_in: "false" } },
  })
  expect(ticket.body.context.userAgent).toMatch(/^CavCode\/\S+ \((macos|linux|windows) (arm64|x64)\)$/)
  expect(ticket.headers["user-agent"]).toBe(ticket.body.context.userAgent)
})

test("a second report within 30 s is refused before it reaches the desk", async () => {
  const count = desk.tickets.length
  expect((await issue([...what, ...anonymous, "--yes"])).code).toBe(0)
  const again = await issue([...what, ...anonymous, "--yes"])
  expect(again.code).toBe(1)
  expect(again.stderr).toContain("Wait")
  expect(desk.tickets.length).toBe(count + 1)
})

test("signed in, the Firebase ID token names the reporter and --json prints the receipt", async () => {
  desk.tokens.set("id-token-pat", { name: "Pat Verified", email: "pat@example.com" })
  signIn("id-token-pat")
  const result = await issue([...what, "--name", "Ignored", "--json", "--yes"])
  expect(result.code).toBe(0)
  const receipt = JSON.parse(result.stdout)
  expect(receipt.link).toBe(`${desk.url}/t/${receipt.id}?k=key-${receipt.number}`)
  expect(receipt.reference).toBe(`CAV-${receipt.number}`)
  const ticket = desk.tickets.at(-1)!
  expect(ticket.headers["x-firebase-token"]).toBe("id-token-pat")
  expect(ticket.reporter.kind).toBe("verified")
  expect(ticket.body.reporter).toMatchObject({ name: "Pat", email: "pat@example.com" })
  expect(ticket.body.context.metadata.signed_in).toBe("true")
})

test("--dry-run prints the exact request and sends nothing", async () => {
  const count = desk.tickets.length
  const result = await issue([...what, ...anonymous, "--dry-run"])
  expect(result.code).toBe(0)
  expect(result.stdout).toContain(`POST ${desk.url}/api/widget/v1/tickets`)
  expect(result.stdout).toContain(`x-support-key: ${desk.key}`)
  expect(result.stdout).toContain('"subject": "Models list is empty"')
  const json = JSON.parse((await issue([...what, ...anonymous, "--dry-run", "--json"])).stdout)
  expect(json).toMatchObject({ dry_run: true, ticket: { subject: "Models list is empty" }, images: [] })
  expect(desk.tickets.length).toBe(count)
  expect(fs.existsSync(Paths.supportState)).toBe(false)
})

test("--image sends the screenshots as multipart parts; --log appends the redacted log", async () => {
  const shot = path.join(home, "secret-project-screenshot.png")
  const bytes = new Uint8Array(2048)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  fs.writeFileSync(shot, bytes)
  fs.mkdirSync(Paths.log, { recursive: true })
  fs.writeFileSync(
    path.join(Paths.log, "opencode.log"),
    `level=INFO message=start directory=${home}/work\nlevel=ERROR message=failed authorization="Bearer abcdefghijklmnop1234"\n`,
  )
  const result = await issue([...what, ...anonymous, "--image", shot, "--log", "--yes"])
  expect(result.code).toBe(0)
  const ticket = desk.tickets.at(-1)!
  expect(ticket.contentType).toStartWith("multipart/form-data")
  expect(ticket.images).toEqual([{ name: "image-1.png", type: "image/png", size: 2048 }])
  expect(ticket.body.description).toContain("--- Log: last 2 lines of CavCode's log")
  expect(ticket.body.description).toContain("directory=~/work")
  expect(ticket.body.description).not.toContain(home)
  expect(ticket.body.description).not.toContain("abcdefghijklmnop1234")
  expect(JSON.stringify(ticket.body)).not.toContain("secret-project")
})

test("without a terminal it needs a title, a message and --yes, and says so", async () => {
  const count = desk.tickets.length
  const missing = await issue(["--title", "Only a title", ...anonymous, "--yes"])
  expect(missing.code).toBe(1)
  expect(missing.stderr).toContain("--message")
  const unconfirmed = await issue([...what, ...anonymous])
  expect(unconfirmed.code).toBe(1)
  expect(unconfirmed.stderr).toContain("--yes")
  const nobody = await issue([...what, "--yes"])
  expect(nobody.code).toBe(1)
  expect(nobody.stderr).toContain("--name and --email")
  const badEmail = await issue([...what, "--name", "Ana", "--email", "not-an-email", "--yes"])
  expect(badEmail.stderr).toContain("not an email address")
  const json = await issue([...what, ...anonymous, "--json"])
  expect(json.code).toBe(1)
  expect(JSON.parse(json.stdout).error.message).toContain("--yes")
  expect(desk.tickets.length).toBe(count)
})

test("the desk's refusals are explained: too many reports, sign-in required, reporting off", async () => {
  desk.fail(429, "rate_limited", 300)
  const limited = await issue([...what, ...anonymous, "--yes"])
  expect(limited.code).toBe(1)
  expect(limited.stderr).toContain("Too many reports")
  expect(limited.stderr).toContain("in 5 minutes")
  desk.anonymous = false
  const closed = await issue([...what, ...anonymous, "--yes"])
  expect(closed.stderr).toContain("cavcode login")
  const off = await issue([...what, ...anonymous, "--yes"], { CAVCODE_SUPPORT_KEY: "" })
  expect(off.code).toBe(1)
  expect(off.stderr).toContain("not available")
})

test("a refused token is refreshed once; when that fails too, the person is told and the report goes unverified", async () => {
  signIn("id-token-stale")
  desk.tokens.set("id-token-renewed", { name: "", email: "" })
  const identity = (await Support.SupportIdentity.account())!
  const report = Support.build(
    { type: "feedback", title: "Token check", message: "The first token is stale." },
    Support.details({ source: "tui", signedIn: true }),
    identity,
  )
  let told = 0
  const renewed = await Support.submit(report, {
    refresh: async () => "id-token-renewed",
    onUnverified: () => void told++,
  })
  expect(renewed.reference).toMatch(/^CAV-\d+$/)
  let ticket = desk.tickets.at(-1)!
  expect(ticket.headers["x-firebase-token"]).toBe("id-token-renewed")
  // The token carried no email: the account's, always sent, names the reporter.
  expect(ticket.reporter).toEqual({ kind: "verified", name: "Pat", email: "pat@example.com" })
  expect(told).toBe(0)

  fs.rmSync(Paths.supportState, { force: true })
  await Support.submit(report, { onUnverified: () => void told++ })
  ticket = desk.tickets.at(-1)!
  expect(told).toBe(1)
  expect(ticket.headers["x-firebase-token"]).toBeUndefined()
  expect(ticket.reporter).toEqual({ kind: "anonymous", name: "Pat", email: "pat@example.com" })
  expect(ticket.body.context.metadata.source).toBe("tui")
})

test("the CLI says so when the sign-in cannot be verified", async () => {
  signIn("id-token-unknown")
  const result = await issue([...what, "--yes"])
  expect(result.code).toBe(0)
  expect(result.stderr).toContain("could not verify your CavCode sign-in")
  expect(desk.tickets.at(-1)!.reporter).toEqual({ kind: "anonymous", name: "Pat", email: "pat@example.com" })
  // A desk that takes no anonymous reports: sign in again, not "sign in".
  fs.rmSync(Paths.supportState, { force: true })
  desk.anonymous = false
  const refused = await issue([...what, "--yes"])
  expect(refused.code).toBe(1)
  expect(refused.stderr).toContain("cavcode logout, then cavcode login")
})
