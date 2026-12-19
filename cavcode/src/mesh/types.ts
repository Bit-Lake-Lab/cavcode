export interface Endpoint {
  readonly url: string
  readonly token: string
  readonly version?: string
  readonly pid?: number
  /** The runtime's API level (cavchat-cloud docs/MODELS.md §3); a runtime that reports none is level 0. */
  readonly api?: number
}

export interface Capabilities {
  readonly text?: boolean
  readonly tools?: boolean
  readonly vision?: boolean
  readonly audio?: boolean
  readonly reasoning?: boolean
}

/** Where a model is offered: `chat` (CavChat), `code` (CavCode). CavCode lists only the models that have `code`. */
export type Product = "chat" | "code" | (string & {})

/** The first-run tier by memory: one value (catalog v1–v3), or one per product (v4). */
export type Recommended = "small" | "medium" | "large" | (string & {})

/** Sampling defaults from the model card, sent with each request unless the request already sets them. */
export interface Sampling {
  readonly temperature?: number
  readonly top_p?: number
  readonly top_k?: number
  readonly min_p?: number
}

/** An entry of the hub's catalog as the runtime serves it (`GET /v1/catalog`). */
export interface CatalogModel {
  readonly id: string
  readonly ref?: string
  readonly name?: string
  readonly family?: string
  readonly kind?: "chat" | "speech_to_text" | "text_to_speech" | (string & {})
  readonly products?: readonly Product[]
  readonly description?: string
  readonly license?: string
  readonly size_bytes?: number
  readonly context_length?: number
  readonly capabilities?: Capabilities
  readonly min_ram_gb?: number
  readonly recommended?: Recommended | Partial<Record<Product, Recommended | null>> | null
  readonly sampling?: Sampling
  readonly installed?: boolean
  readonly installed_version?: string | null
  readonly update_available?: boolean
}

/** An installed model (`GET /v1/models`); the runtime copies `name` and `size_bytes` from the catalog. */
export interface InstalledModel {
  readonly id: string
  readonly name?: string
  readonly size_bytes?: number
  readonly context_length?: number
  readonly capabilities?: Capabilities | readonly string[]
  readonly kind?: string
  readonly products?: readonly Product[]
}

/** `GET /v1/status`. `loading` is the id of the model being loaded (a boolean on some older runtimes). */
export interface Status {
  readonly version?: string
  readonly api?: number
  readonly loaded_model?: string | null
  readonly resident?: readonly string[]
  readonly loading?: string | boolean | null
  readonly device?: string
  readonly streams?: number
  readonly pulls?: readonly { model?: string; phase?: string; bytes_done?: number; bytes_total?: number }[]
}

export interface PullProgress {
  readonly phase: "resolving" | "downloading" | "verifying" | "ready" | string
  readonly bytes_done?: number
  readonly bytes_total?: number
}

export class MeshError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "MeshError"
  }
}
