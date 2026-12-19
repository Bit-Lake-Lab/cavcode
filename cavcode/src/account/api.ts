// The CavChat account API (cavchat-cloud docs/API.md).
import { Brand } from "../brand"

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

/** The CavChat session ended (signed out, revoked, replaced) or the account's tokens were revoked. */
export class SignedOutError extends Error {
  constructor(message = "You were signed out of CavCode. Sign in again with: cavcode login") {
    super(message)
    this.name = "SignedOutError"
  }
}

export interface Credentials {
  readonly idToken: string
  readonly sessionId: string
}

export function headers(credentials?: Credentials): Record<string, string> {
  return {
    "x-cavchat-client": "cli",
    "x-cavchat-version": Brand.version,
    ...(credentials
      ? { authorization: `Bearer ${credentials.idToken}`, "x-cavchat-session": credentials.sessionId }
      : {}),
  }
}

export async function request<T>(
  route: string,
  options: { method?: string; body?: unknown; credentials?: Credentials; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetch(`${Brand.api}${route}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...headers(options.credentials),
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal ?? AbortSignal.timeout(30_000),
  })
  if (response.status === 204) return undefined as T
  const text = await response.text()
  if (response.ok) return (text ? JSON.parse(text) : undefined) as T
  let code = "internal"
  let message = text || response.statusText
  try {
    const body = JSON.parse(text) as { error?: { code?: string; message?: string } }
    code = body.error?.code ?? code
    message = body.error?.message ?? message
  } catch {}
  const retry = Number(response.headers.get("retry-after"))
  throw new ApiError(response.status, code, message, Number.isFinite(retry) ? retry : undefined)
}

export interface PublicConfig {
  readonly firebase: { readonly api_key: string; readonly project_id?: string }
  readonly web_url?: string
  readonly link_url?: string
}

export const config = () => request<PublicConfig>("/v1/config")
