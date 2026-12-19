// A stand-in for Bit Lake Lab Support's widget endpoint (support repository: app/api/widget/v1/tickets/route.ts and
// src/interface/schemas.ts), for tests: the same key check, limits, multipart shape and problem+json errors.

export interface ReceivedTicket {
  readonly headers: Record<string, string>
  readonly contentType: string
  readonly body: any
  readonly images: { readonly name: string; readonly type: string; readonly size: number }[]
  /** Who the desk recorded: from a verified Firebase token, or the anonymous reporter. */
  readonly reporter: { readonly kind: "verified" | "anonymous"; readonly name: string; readonly email: string }
}

export interface FakeSupport {
  readonly url: string
  readonly key: string
  readonly tickets: ReceivedTicket[]
  /** Firebase ID tokens the desk accepts, with the person each one proves. */
  readonly tokens: Map<string, { name: string; email: string }>
  /** Makes the next requests fail with this status (and code), once each. */
  fail(status: number, code?: string, retryAfter?: number): void
  anonymous: boolean
  stop(): void
}

const problem = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({ type: `https://support.example/problems/${code}`, title: "x", status, code, message, ...extra }),
    {
      status,
      headers: {
        "content-type": "application/problem+json",
        ...(extra.retryAfter ? { "retry-after": String(extra.retryAfter) } : {}),
      },
    },
  )

export function startFakeSupport(): FakeSupport {
  const key = "pk_test_fakeSupportKey0001"
  const tickets: ReceivedTicket[] = []
  const tokens = new Map<string, { name: string; email: string }>()
  const failures: { status: number; code: string; retryAfter?: number }[] = []
  let serial = 0
  const state = { anonymous: true }
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname !== "/api/widget/v1/tickets" || request.method !== "POST")
        return problem(404, "not_found", "Not found.")
      if (request.headers.get("x-support-key") !== key)
        return problem(401, "widget.key_invalid", "Unknown support key.")
      const failure = failures.shift()
      if (failure)
        return problem(failure.status, failure.code, "Refused by the test.", { retryAfter: failure.retryAfter })
      const token = request.headers.get("x-firebase-token")
      const verified = token ? tokens.get(token) : undefined
      if (token && !verified) return problem(401, "firebase.token_invalid", "The sign-in token is not valid.")
      const contentType = request.headers.get("content-type") ?? ""
      let body: any
      const images: ReceivedTicket["images"] = []
      if (contentType.startsWith("multipart/form-data")) {
        const form = await request.formData()
        body = JSON.parse(String(form.get("ticket")))
        for (const value of form.getAll("images"))
          if (typeof value !== "string") images.push({ name: value.name, type: value.type, size: value.size })
      } else body = JSON.parse(await request.text())
      const fields: Record<string, string[]> = {}
      if (typeof body.subject !== "string" || !body.subject.trim() || body.subject.length > 160)
        fields.subject = ["between 1 and 160 characters"]
      if (typeof body.description !== "string" || !body.description.trim() || body.description.length > 8000)
        fields.description = ["between 1 and 8000 characters"]
      if (!["problem", "bug", "feature", "change", "question", "feedback", "other"].includes(body.category))
        fields.category = ["unknown"]
      if (body.locale !== "es" && body.locale !== "en") fields.locale = ["es or en"]
      if (body.reporter && Object.keys(body.reporter).some((key) => key !== "name" && key !== "email"))
        fields.reporter = ["name and email only"]
      const context = body.context ?? {}
      if (Object.keys(context.metadata ?? {}).length > 20) fields["context.metadata"] = ["at most 20 keys"]
      if ((context.appVersion ?? "").length > 60) fields["context.appVersion"] = ["at most 60"]
      if ((context.userAgent ?? "").length > 400) fields["context.userAgent"] = ["at most 400"]
      for (const [name, value] of Object.entries(context.metadata ?? {}))
        if (name.length > 40 || typeof value !== "string" || value.length > 300)
          fields[`context.metadata.${name}`] = ["too long"]
      if (
        images.length > 5 ||
        images.some((image) => image.size > 2 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(image.type))
      )
        fields.images = ["at most 5 images of 2 MB"]
      if (Object.keys(fields).length) return problem(400, "ticket.invalid", "The ticket is not valid.", { fields })
      let reporter: ReceivedTicket["reporter"]
      if (verified) {
        // An ID token may carry no email: the desk then needs the one in `reporter`.
        const email = verified.email || body.reporter?.email
        if (!email)
          return problem(400, "ticket.invalid", "Tell us your email.", { fields: { "reporter.email": ["required"] } })
        reporter = { kind: "verified", name: verified.name || body.reporter?.name || email, email }
      } else {
        if (!state.anonymous)
          return problem(401, "widget.reporter_required", "Sign in to the product to report a problem.")
        if (!body.reporter?.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.reporter?.email ?? ""))
          return problem(400, "ticket.invalid", "Tell us your name and email.", {
            fields: { "reporter.email": ["required"] },
          })
        reporter = { kind: "anonymous", name: body.reporter.name, email: body.reporter.email }
      }
      tickets.push({ headers: Object.fromEntries(request.headers), contentType, body, images, reporter })
      const number = ++serial
      const id = `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`
      return Response.json(
        { id, number, reference: `CAV-${number}`, subject: body.subject, status: "open", ticketKey: `key-${number}` },
        { status: 201 },
      )
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    key,
    tickets,
    tokens,
    fail: (status, code = "failed", retryAfter) => void failures.push({ status, code, retryAfter }),
    get anonymous() {
      return state.anonymous
    },
    set anonymous(value: boolean) {
      state.anonymous = value
    },
    stop: () => server.stop(true),
  }
}
