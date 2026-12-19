// The report module behind `cavcode issue` and `/issue`: limits, redaction, images, details, identity, the request
// and the error messages, without a network.
import "./lib/home"
import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { home } from "./lib/home"

const { redact, logExcerpt } = await import("../src/support/redact")
const { build, describe: describeReport, preview, checkTitle } = await import("../src/support/report")
const { sniff, image, readImages } = await import("../src/support/images")
const { collect, locale } = await import("../src/support/details")
const { SupportIdentity } = await import("../src/support/identity")
const { SupportClient } = await import("../src/support/client")
const { SupportGuard } = await import("../src/support/guard")
const { Limits, SupportError } = await import("../src/support/types")
const { SignedOutError } = await import("../src/account/api")
const { Brand } = await import("../src/brand")

const png = (size = 64) => {
  const bytes = new Uint8Array(size)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return bytes
}
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const webp = () => new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2])

const probe = {
  platform: "darwin" as NodeJS.Platform,
  arch: "arm64",
  env: { TERM_PROGRAM: "iTerm.app", TERM_PROGRAM_VERSION: "3.6", SHELL: "/opt/homebrew/bin/fish", LANG: "es_ES.UTF-8" },
  osVersion: () => "15.2 (Darwin 24.2.0)",
  runtime: () => "cavs-mesh 0.7.0",
  remote: () => true,
}
const details = collect({ source: "cli", signedIn: false, model: "qwen3-coder-7b" }, probe)
const anonymous = SupportIdentity.anonymous({ name: "Ana", email: "ana@example.com" })
const draft = { type: "bug" as const, title: "The list is empty", message: "After the upgrade the list is empty." }

describe("redaction", () => {
  test("the home folder becomes ~ in every spelling, and only as a whole folder", () => {
    expect(redact(`open ${home}/project/a.ts`)).toBe("open ~/project/a.ts")
    expect(redact('{"dir":"C:\\\\Users\\\\Ana\\\\src"}', { home: "C:\\Users\\Ana" })).toBe('{"dir":"~\\\\src"}')
    expect(redact("cd /Users/ana/x and /Users/anabel/y", { home: "/Users/ana" })).toBe("cd ~/x and /Users/anabel/y")
    expect(redact("C:/Users/Ana/src", { home: "C:\\Users\\Ana" })).toBe("~/src")
  })

  test("credentials, emails and long random strings are replaced; counts stay", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"
    const line = [
      `authorization="Bearer ${jwt}"`,
      "token=abcd1234efgh5678",
      '"refreshToken":"AMf-vBxQ2c3d4e5f6g7h8i9j0"',
      "x-api-key: sk-proj-abcdefghijklmnop1234",
      "password=hunter2",
      "user ana@example.com",
      "sha=0123456789abcdef0123456789abcdef01234567",
      "id=Zx81mPq9Lr2Ts4Vw6Yb8Nc0Df3Gh5Jk7",
      "gh=ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "tokens=1234",
      "maxTokens=4096",
    ].join(" ")
    const result = redact(line)
    for (const secret of [
      jwt,
      "abcd1234efgh5678",
      "AMf-vBxQ2c3d4e5f6g7h8i9j0",
      "sk-proj-abcdefghijklmnop1234",
      "hunter2",
    ])
      expect(result).not.toContain(secret)
    for (const secret of [
      "ana@example.com",
      "0123456789abcdef0123456789abcdef01234567",
      "Zx81mPq9Lr2Ts4Vw6Yb8Nc0Df3Gh5Jk7",
    ])
      expect(result).not.toContain(secret)
    expect(result).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789")
    expect(result).toContain("tokens=1234")
    expect(result).toContain("maxTokens=4096")
    expect(result).toContain("[redacted-email]")
  })

  test("the log excerpt is the last 200 lines, redacted, at most 6000 characters, cut from the oldest end", () => {
    const directory = path.join(home, "logs-a")
    fs.mkdirSync(directory, { recursive: true })
    const file = path.join(directory, "opencode.log")
    fs.writeFileSync(
      file,
      Array.from({ length: 300 }, (_, i) => `${i} at ${home}/p token=secret${i}x`).join("\n") + "\n",
    )
    const short = logExcerpt({ file })!
    expect(short.lines).toBe(200)
    expect(short.text.split("\n")[0]).toBe("100 at ~/p token=[redacted]")
    expect(short.text.length).toBeLessThanOrEqual(Limits.logChars)
    expect(short.text).not.toContain(home)
    expect(short.text).not.toContain("secret1")
    fs.writeFileSync(file, Array.from({ length: 300 }, (_, i) => `${i} ${"x".repeat(80)}`).join("\n"))
    const long = logExcerpt({ file })!
    expect(long.text.length).toBeLessThanOrEqual(Limits.logChars)
    expect(long.text.split("\n").at(-1)).toStartWith("299 ")
    expect(long.lines).toBeLessThan(200)
    fs.writeFileSync(file, "y".repeat(10_000))
    expect(logExcerpt({ file })!.text.length).toBe(Limits.logChars)
  })

  test("no log yet means no excerpt", () => {
    expect(logExcerpt({ file: path.join(home, "missing.log") })).toBeUndefined()
  })
})

describe("the ticket", () => {
  test("the title is 1 to 160 characters, on one line", () => {
    expect(checkTitle("  a\nb  ")).toBe("a b")
    expect(checkTitle("t".repeat(160))).toHaveLength(160)
    expect(() => checkTitle("t".repeat(161))).toThrow("at most 160")
    expect(() => checkTitle("   ")).toThrow("title")
  })

  test("the description holds the message, then the log under its heading; the log gives way first", () => {
    const log = Array.from({ length: 50 }, (_, i) => `log line ${i}`).join("\n")
    const fits = describeReport("Message.", log)
    expect(fits.logLines).toBe(50)
    expect(fits.text).toStartWith("Message.\n\n--- Log: last 50 lines")
    const tight = describeReport("m".repeat(Limits.description - 200), log)
    expect(tight.text.length).toBeLessThanOrEqual(Limits.description)
    expect(tight.logLines).toBeGreaterThan(0)
    expect(tight.logLines).toBeLessThan(50)
    expect(tight.text.endsWith("log line 49")).toBe(true)
    expect(describeReport("m".repeat(Limits.description), log)).toEqual({
      text: "m".repeat(Limits.description),
      logLines: 0,
    })
    expect(() => build({ ...draft, message: "m".repeat(Limits.description + 1) }, details, anonymous)).toThrow("8000")
    expect(() => build({ ...draft, message: " " }, details, anonymous)).toThrow("Describe")
  })

  test("an anonymous report carries the reporter, the type and every detail within the desk's limits", () => {
    const report = build({ ...draft, type: "feature" }, details, anonymous)
    expect(report.body).toMatchObject({
      subject: draft.title,
      description: draft.message,
      category: "feature",
      context: { appVersion: Brand.version, userAgent: `CavCode/${Brand.version} (macos arm64)` },
    })
    // The desk takes only a name and an email in `reporter`, and `es` or `en` as the ticket's language.
    expect(report.body.reporter).toEqual({ name: "Ana", email: "ana@example.com" })
    expect(["es", "en"]).toContain(report.body.locale)
    expect(report.identity.kind).toBe("anonymous")
    expect(() => build(draft, details, SupportIdentity.anonymous({ name: "Ana", email: "nope" }))).toThrow(
      "not an email address",
    )
    expect(() => build(draft, details, SupportIdentity.anonymous({ name: " ", email: "a@b.co" }))).toThrow("name")
    expect(() => build({ ...draft, type: "spam" as never }, details, anonymous)).toThrow("type")
  })

  test("metadata keys and values, the app version and the user agent are clipped to the desk's limits", () => {
    const wide = {
      appVersion: "9".repeat(100),
      userAgent: "u".repeat(1000),
      metadata: { ["k".repeat(60)]: "v".repeat(1000), short: "ok" },
    }
    const { context } = build(draft, wide, anonymous).body
    expect(context.appVersion).toHaveLength(Limits.appVersion)
    expect(context.userAgent).toHaveLength(Limits.userAgent)
    for (const [key, value] of Object.entries(context.metadata)) {
      expect(key.length).toBeLessThanOrEqual(Limits.metadataKey)
      expect(value.length).toBeLessThanOrEqual(Limits.metadataValue)
    }
  })

  test("the preview names everything that is sent and sums the log up", () => {
    const report = build({ ...draft, log: "a\nb\nc" }, details, anonymous)
    const lines = preview(report).join("\n")
    expect(lines).toContain("Title:       The list is empty")
    expect(lines).toContain("Ana <ana@example.com>, not signed in")
    expect(lines).toContain("the last 3 lines of CavCode's log")
    expect(lines).not.toContain("--- Log")
    expect(preview(report, { log: "full" }).join("\n")).toContain("--- Log: last 3 lines")
    for (const key of Object.keys(details.metadata)) expect(lines).toContain(key)
  })
})

describe("details", () => {
  test("exactly the agreed keys, and nothing that names the work", () => {
    expect(Object.keys(details.metadata).sort()).toEqual(
      [
        "arch",
        "cavcode_version",
        "locale",
        "model",
        "os",
        "os_version",
        "remote",
        "runtime",
        "shell",
        "signed_in",
        "source",
        "terminal",
      ].sort(),
    )
    expect(details.metadata).toMatchObject({
      os: "macos",
      os_version: "15.2 (Darwin 24.2.0)",
      arch: "arm64",
      runtime: "cavs-mesh 0.7.0",
      model: "qwen3-coder-7b",
      terminal: "iTerm.app 3.6",
      shell: "fish",
      locale: "es-ES",
      remote: "on",
      signed_in: "false",
      source: "cli",
    })
    expect(details.userAgent).toBe(`CavCode/${Brand.version} (macos arm64)`)
    for (const value of Object.values(details.metadata)) expect(value).not.toContain("/")
  })

  test("Windows, no model, the interface", () => {
    const windows = collect(
      { source: "tui", signedIn: true },
      {
        ...probe,
        platform: "win32",
        arch: "x64",
        env: { WT_SESSION: "1", PSModulePath: "C:\\x", ComSpec: "C:\\Windows\\system32\\cmd.exe" },
        remote: () => false,
      },
    )
    expect(windows.metadata).toMatchObject({
      os: "windows",
      model: "none",
      terminal: "Windows Terminal",
      shell: "powershell",
      remote: "off",
      signed_in: "true",
      source: "tui",
    })
    expect(windows.userAgent).toBe(`CavCode/${Brand.version} (windows x64)`)
  })

  test("the locale comes from LC_ALL, LC_MESSAGES or LANG; replies come in Spanish or English", () => {
    expect(locale({ LC_ALL: "pt_BR.UTF-8", LANG: "en_US.UTF-8" })).toBe("pt-BR")
    expect(locale({ LANG: "C", LC_MESSAGES: "fr_FR" })).toBe("fr-FR")
    expect(SupportIdentity.language("es-MX")).toBe("es")
    expect(SupportIdentity.language("en-US")).toBe("en")
    expect(SupportIdentity.language("pt-BR")).toBe("en")
  })
})

describe("images", () => {
  test("PNG, JPEG and WebP are recognised by their bytes and travel under a generic name", () => {
    expect(sniff(png())).toBe("image/png")
    expect(sniff(jpeg())).toBe("image/jpeg")
    expect(sniff(webp())).toBe("image/webp")
    expect(sniff(new TextEncoder().encode("GIF89a........"))).toBeUndefined()
    expect(image(webp(), 3, "/secret/project/shot.webp").name).toBe("image-3.webp")
  })

  test("files are read and checked: type, size, count", () => {
    const directory = path.join(home, "shots")
    fs.mkdirSync(directory, { recursive: true })
    const file = (name: string, bytes: Uint8Array) => {
      const target = path.join(directory, name)
      fs.writeFileSync(target, bytes)
      return target
    }
    const ok = file("my-project-screen.png", png())
    const read = readImages([ok, file("b.jpg", jpeg())])
    expect(read.map((item) => [item.name, item.type])).toEqual([
      ["image-1.png", "image/png"],
      ["image-2.jpg", "image/jpeg"],
    ])
    expect(() => readImages([file("big.png", png(Limits.imageBytes + 1))])).toThrow("at most 2.0 MB")
    expect(() => readImages([file("fake.png", new TextEncoder().encode("not an image"))])).toThrow("not a PNG")
    expect(() => readImages(Array(6).fill(ok))).toThrow("at most 5 images")
    expect(() => readImages([path.join(directory, "missing.png")])).toThrow("Cannot read the image")
    expect(() => build({ ...draft, images: Array(6).fill(read[0]) }, details, anonymous)).toThrow("at most 5")
  })
})

describe("identity", () => {
  const account = {
    uid: "uid-1",
    email: "ana@example.com",
    name: "Ana",
    idToken: "old-token",
    idTokenExpiresAt: 0,
    refreshToken: "r",
    sessionId: "s",
    apiKey: "k",
    signedInAt: 0,
  }

  test("signed in: a fresh ID token, and the account as the fallback reporter", async () => {
    const identity = await SupportIdentity.account({
      read: () => account,
      fresh: async () => ({ ...account, idToken: "fresh-token" }),
    })
    expect(identity).toMatchObject({
      kind: "account",
      token: "fresh-token",
      reporter: { name: "Ana", email: "ana@example.com" },
    })
  })

  test("offline: no token, still the account; a session ended meanwhile: anonymous", async () => {
    const offline = await SupportIdentity.account({
      read: () => ({ ...account, name: undefined }),
      fresh: async () => {
        throw new TypeError("fetch failed")
      },
    })
    expect(offline).toEqual({
      kind: "account",
      reporter: { name: "ana", email: "ana@example.com", locale: expect.any(String) },
    })
    const ended = await SupportIdentity.account({
      read: () => account,
      fresh: async () => {
        throw new SignedOutError()
      },
    })
    expect(ended).toBeUndefined()
    expect(await SupportIdentity.account({ read: () => undefined, fresh: async () => account })).toBeUndefined()
  })
})

describe("the request", () => {
  const desk = { url: "https://support.example", key: "pk_test_fakeSupportKey0001" }

  test("JSON without images, multipart with them; the ID token only for an account", async () => {
    const plain = SupportClient.request(build(draft, details, anonymous), desk)
    expect(plain.url).toBe("https://support.example/api/widget/v1/tickets")
    expect(plain.headers).toMatchObject({ "x-support-key": desk.key, "content-type": "application/json" })
    expect(plain.headers["x-firebase-token"]).toBeUndefined()
    expect(JSON.parse(plain.body as string).subject).toBe(draft.title)

    const identity = {
      kind: "account" as const,
      token: "id-token",
      reporter: { name: "Ana", email: "ana@example.com" },
    }
    const withImages = SupportClient.request(build({ ...draft, images: [image(png(), 1)] }, details, identity), desk)
    expect(withImages.headers["x-firebase-token"]).toBe("id-token")
    expect(withImages.headers["content-type"]).toBeUndefined()
    const form = withImages.body as FormData
    expect(JSON.parse(String(form.get("ticket"))).reporter.email).toBe("ana@example.com")
    const part = form.get("images") as File
    expect([part.name, part.type, part.size]).toEqual(["image-1.png", "image/png", 64])
    const anonymousRequest = SupportClient.request(build(draft, details, identity), desk, { token: false })
    expect(anonymousRequest.headers["x-firebase-token"]).toBeUndefined()
    const refreshed = SupportClient.request(build(draft, details, identity), desk, { token: "id-token-2" })
    expect(refreshed.headers["x-firebase-token"]).toBe("id-token-2")
  })

  test("the desk's refusals become messages a person can act on", () => {
    expect(SupportClient.failure(429, {}, 120).message).toContain("20 an hour")
    expect(SupportClient.failure(429, {}, 120)).toMatchObject({
      code: "rate_limited",
      message: expect.stringContaining("in 2 minutes"),
    })
    expect(SupportClient.failure(401, { code: "widget.key_invalid" }).code).toBe("unavailable")
    expect(SupportClient.failure(401, { code: "widget.reporter_required" })).toMatchObject({
      code: "sign_in_required",
      message: expect.stringContaining("cavcode login"),
    })
    expect(
      SupportClient.failure(400, {
        code: "ticket.invalid",
        message: "Tell us your name and email.",
        fields: { "reporter.email": ["required"] },
      }),
    ).toMatchObject({ code: "invalid", options: { field: "reporter.email" } })
    expect(SupportClient.failure(503, {})).toMatchObject({ code: "server", message: expect.stringContaining("503") })
    expect(SupportClient.failure(403, {}).code).toBe("refused")
  })

  test("an unreachable desk is a network error, not a crash", async () => {
    const error = await SupportClient.send(build(draft, details, anonymous), {
      desk: { url: "http://127.0.0.1:9", key: desk.key },
      timeoutMs: 5_000,
    }).catch((caught) => caught)
    expect(error).toBeInstanceOf(SupportError)
    expect(["network", "timeout"]).toContain(error.code)
  })
})

describe("the guard", () => {
  test("one report per 30 s from this computer", () => {
    const file = path.join(home, "state", "guard-test.json")
    const now = 1_800_000_000_000
    SupportGuard.check(now, file)
    SupportGuard.record(now, file)
    expect(() => SupportGuard.check(now + 10_000, file)).toThrow("Wait 20 seconds")
    expect(() => SupportGuard.check(now + 29_500, file)).toThrow("Wait 1 second:")
    SupportGuard.check(now + Limits.interval, file)
  })
})
