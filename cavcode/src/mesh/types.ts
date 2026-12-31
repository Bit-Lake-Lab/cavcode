export interface Endpoint {
  readonly url: string
  readonly token: string
  readonly version?: string
  readonly pid?: number
  /** The runtime's API level (cavchat-cloud docs/MODELS.md §3); a runtime that reports none is level 0. */
  readonly api?: number
  /**
   * What the runtime does beyond its level (SOURCES.md §6): `sources` (catalog v5, models installed from their
   * publishers). A runtime that reports none has none.
   */
  readonly features?: readonly string[]
  /** The version of the importer the runtime converts models with (`cavchat.importer`). */
  readonly importer?: number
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

/**
 * A catalog entry's sampling (cavchat-cloud docs/MODELS.md §2). `temperature`, `top_p`, `top_k` and `min_p` are sent
 * with each request unless the request already sets them. The runtime applies the penalties (cavs-mesh 0.9.15,
 * feature `repetition-penalty`) and the thoughts' budget (0.9.16, `reasoning-budget`) itself where a request names
 * none, so CavCode leaves them out. `max_tokens` is the answer length the model needs: the runtime ignores it, and
 * CavCode asks for at least that much.
 */
export interface Sampling {
  readonly temperature?: number
  readonly top_p?: number
  readonly top_k?: number
  readonly min_p?: number
  readonly max_tokens?: number
  readonly repetition_penalty?: number
  readonly presence_penalty?: number
  readonly frequency_penalty?: number
  readonly repeat_last_n?: number
  readonly reasoning_budget?: number
}

/** Who publishes a catalog v5 model's files (SOURCES.md §3): Ollama's registry, Hugging Face, or a CAVS DB hub. */
export type Publisher = "ollama" | "hf" | "cavsdb" | "github" | "url" | (string & {})

/**
 * An entry of the catalog as the runtime serves it (`GET /v1/catalog`): a hub's (v4, with `ref`) or our backend's
 * (v5, SOURCES.md §4, with `version` and `sources`).
 */
export interface CatalogModel {
  readonly id: string
  readonly ref?: string
  /** Catalog v5: the model's version in the catalog. */
  readonly version?: number
  readonly name?: string
  readonly family?: string
  readonly kind?: "chat" | "speech_to_text" | "text_to_speech" | (string & {})
  readonly products?: readonly Product[]
  readonly description?: string
  readonly license?: string
  readonly license_url?: string
  /** The model's size once installed. */
  readonly size_bytes?: number
  /** Catalog v5: what an install downloads (more than `size_bytes` when the model is converted on the computer). */
  readonly download_bytes?: number
  readonly context_length?: number
  readonly capabilities?: Capabilities
  readonly min_ram_gb?: number
  readonly recommended?: Recommended | Partial<Record<Product, Recommended | null>> | null
  readonly sampling?: Sampling
  readonly installed?: boolean
  /** The version installed: an integer for catalog v5, `vN` for a hub's catalog. */
  readonly installed_version?: number | string | null
  readonly update_available?: boolean
  /**
   * Runtime 0.9.2 onward, with `update_available`: what the update downloads on this computer (the parts it lacks, by
   * the version's index; else every file), SOURCES.md §9. Absent while the catalog is offline.
   */
  readonly update_bytes?: number
  /** Catalog v5: no longer offered. An installed copy keeps working and can be removed; it cannot be installed. */
  readonly retired?: boolean
  /** Catalog v5: where the files come from, as the runtime reads the entry's first source. */
  readonly publisher?: Publisher
  /** Catalog v5: the oldest importer whose conversion this version accepts (a runtime with an older one cannot). */
  readonly importer_min?: number
  /**
   * Catalog v5: the runtime features this version needs, as `["ollama-tensors"]` (SOURCES.md §6). A runtime that lacks
   * one refuses the install with `MESH-E-ENGINE-TOO-OLD`.
   */
  readonly requires?: readonly string[]
  readonly sources?: readonly {
    readonly kind?: Publisher
    /** Ollama's one file per tensor (SOURCES.md §3): the files to download, instead of one model file. */
    readonly layers?: { readonly files?: readonly unknown[] }
  }[]
  /** Catalog v5: how the runtime converts the download (`keep`: the model file as it is; else a quantization). */
  readonly convert?: { readonly type?: string }
  /**
   * Runtime 0.9.7 onward: the installed copy was converted by an importer older than this version accepts. It does not
   * load (`MESH-E-RECONVERT`) until it is converted again (SOURCES.md §6).
   */
  readonly reconvert?: boolean
  /**
   * Runtime 0.9.12 onward, with `reconvert: true`: what converting it again downloads on this computer, `0` when it is
   * converted again from the store (a model file kept as it is) or the downloads already hold every file.
   */
  readonly reconvert_bytes?: number
  /** Not a catalog entry: a model installed from a link the user gave (mesh/links.ts makes its entry). */
  readonly link?: LinkSource
}

/** Where a model installed from a link came from, as `GET /v1/models` lists it (runtime 0.14.0). */
export interface LinkSource {
  readonly url: string
  readonly publisher?: Publisher
  readonly repo?: string | null
  readonly revision?: string | null
  readonly page?: string | null
  readonly file?: string | null
}

/** What the runtime is asked about a link: the link, and which of its files, or which quantization, when chosen. */
export interface LinkAsk {
  readonly url: string
  readonly file?: string
  readonly type?: string
}

/** One of the models a link holds: a file of a repository that has several. */
export interface LinkVariant {
  readonly file: string
  readonly format?: string
  readonly type?: string
  readonly size_bytes?: number
  readonly default?: boolean
}

/** What a link holds and whether the runtime runs it (`POST /v1/models/resolve`), before anything is downloaded. */
export interface LinkReport {
  readonly id: string
  readonly url: string
  readonly name: string
  readonly publisher?: Publisher
  readonly repo?: string | null
  readonly page?: string | null
  readonly license?: string | null
  readonly supported: boolean
  /** Why not: `MESH-E-UNSUPPORTED`, or `MESH-E-CHOOSE` when one of `variants` has to be named. */
  readonly code?: string
  /** Why not, as a sentence. */
  readonly reason?: string
  /** False when the weights' headers could not be read before the download. */
  readonly checked?: boolean
  readonly installed?: boolean
  readonly kind?: string | null
  readonly context_length?: number | null
  readonly capabilities?: Capabilities
  readonly file?: string | null
  readonly type?: string | null
  readonly variants: readonly LinkVariant[]
  readonly size_bytes?: number | null
  readonly installed_bytes?: number | null
  readonly bytes_needed?: number | null
  readonly bytes_free?: number | null
  readonly notes?: readonly string[]
  /** Links to models found in the page of a repository that holds none: offered, never followed. */
  readonly suggestions?: readonly string[]
}

/** `GET /v1/catalog`: the entries, and what the runtime says about the catalog it serves. */
export interface Catalog {
  readonly models: readonly CatalogModel[]
  /** 5 for our backend's catalog; a hub's catalog says 1 to 4. */
  readonly version?: number
  readonly serial?: number
  /** The catalog could not be fetched or verified: this is the last one the runtime received. */
  readonly offline?: boolean
  /** The runtime's importer (catalog v5). */
  readonly importer?: number
  /** The runtime's features: its catalog does not say them, so `catalogInfo` adds those of its status. */
  readonly features?: readonly string[]
}

/**
 * The chat template a resident model is answered with (runtime 0.9.12 onward): its kind (`jinja`, `chatml`, `plain`,
 * `text`), or `fallback` when the model's own does not compile, with the error in `template_error`.
 */
export interface TemplateInfo {
  readonly template?: "jinja" | "chatml" | "plain" | "text" | "fallback" | (string & {})
  readonly template_error?: string
}

/** A model the runtime holds in memory (`GET /v1/status` `resident[]`). */
export interface Resident extends TemplateInfo {
  readonly model: string
  readonly device?: string
  readonly memory_bytes?: number
  readonly peak_bytes?: number
  readonly in_use?: boolean
  readonly idle_s?: number
}

/** An installed model (`GET /v1/models`); the runtime copies `name` and `size_bytes` from the catalog. */
export interface InstalledModel extends TemplateInfo {
  readonly id: string
  /** Runtime 0.9.7 onward: the importer that converted it (`null` for a hub's model). */
  readonly importer?: number | null
  readonly name?: string
  readonly size_bytes?: number
  readonly context_length?: number
  readonly capabilities?: Capabilities | readonly string[]
  readonly kind?: string
  readonly products?: readonly Product[]
  /** Installed from a link: no catalog lists it. */
  readonly link?: LinkSource
}

/** `GET /v1/status`. `loading` is the id of the model being loaded (a boolean on some older runtimes). */
export interface Status {
  readonly version?: string
  readonly api?: number
  readonly loaded_model?: string | null
  readonly resident?: readonly Resident[]
  readonly loading?: string | boolean | null
  readonly device?: string
  readonly streams?: number
  readonly pulls?: readonly { model?: string; phase?: string; bytes_done?: number; bytes_total?: number }[]
  readonly importer?: number
  readonly features?: readonly string[]
  /** The catalog the runtime reads (a URL or a path, or `hub`). */
  readonly catalog?: string
}

/**
 * A pull's phase. A runtime with model sources says `resolve`, `download`, `verify`, `convert`, `check`, `cleanup`
 * (SOURCES.md §5); older ones `resolving`, `downloading`, `verifying`, `ready`.
 */
export interface PullProgress {
  readonly phase: string
  readonly bytes_done?: number
  readonly bytes_total?: number
}

/** What a runtime's error says beyond its code and message (SOURCES.md §10). */
export interface ErrorDetails {
  /** `MESH-E-NO-SPACE`: the free space the install needs, and what is free. */
  readonly bytes_needed?: number
  readonly bytes_free?: number
  /** `MESH-E-UNSUPPORTED`: why the engine refuses the model. */
  readonly reason?: string
}

export class MeshError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
    readonly details: ErrorDetails = {},
  ) {
    super(message)
    this.name = "MeshError"
  }
}
