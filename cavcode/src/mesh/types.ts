export interface Endpoint {
  readonly url: string
  readonly token: string
  readonly version?: string
  readonly pid?: number
}

export interface Capabilities {
  readonly tools?: boolean
  readonly vision?: boolean
  readonly reasoning?: boolean
}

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
  readonly description?: string
  readonly license?: string
  readonly size_bytes?: number
  readonly context_length?: number
  readonly capabilities?: Capabilities
  readonly min_ram_gb?: number
  readonly recommended?: "small" | "medium" | "large" | string | null
  readonly sampling?: Sampling
  readonly installed?: boolean
  readonly installed_version?: string | null
  readonly update_available?: boolean
}

/** An installed model (`GET /v1/models`). */
export interface InstalledModel {
  readonly id: string
  readonly context_length?: number
  readonly capabilities?: Capabilities | readonly string[]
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
