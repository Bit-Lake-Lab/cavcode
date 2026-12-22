// The whole answer at the end of a stream (FORK.md §3.3). Hook: packages/ai/src/protocols/openai-chat.ts. From
// cavs-mesh 0.9.15, `serve` streams a model's thoughts as `reasoning_content` and its answer as `content`, but a model
// that goes on thinking after it closed its thoughts (LFM2.5 Thinking does) has those later thoughts streamed as text.
// The engine reads the whole answer as what follows the last closing marker, and when that is not what the pieces made,
// the chunk with the finish reason carries the message as a whole (`choices[0].message`: `content` and
// `reasoning_content`). It stands in for the pieces: the text block ends with the message's content and the thoughts
// block with its thoughts, the way CavChat's ChatAccumulator takes them. A `text-end` or `reasoning-end` with `text`
// replaces what its deltas made, in the session and in the transcript sent back on the next turn.
//
// No import from opencode here: OpenAI Chat's parser imports this module, so it only reads raw chunks and its events'
// `type`.

/** The message `serve` sends with the finish reason. */
export interface Whole {
  readonly content: string
  /** Undefined when the message has no thoughts (`null`): the streamed ones are kept. */
  readonly reasoning?: string
}

export const CavcodeStream = {
  /** The whole message a choice of a chunk carries (the finish chunk, from `serve` 0.9.15 on), else undefined. */
  whole(choice: unknown): Whole | undefined {
    if (!choice || typeof choice !== "object") return undefined
    const message = (choice as { readonly message?: unknown }).message
    if (!message || typeof message !== "object") return undefined
    const { content, reasoning_content: reasoning } = message as { content?: unknown; reasoning_content?: unknown }
    if (typeof content !== "string") return undefined
    return { content, ...(typeof reasoning === "string" ? { reasoning } : {}) }
  },

  /**
   * The events that end the stream, with the whole message's content as the text block's value and its thoughts as the
   * thoughts block's. Without a whole message they are returned as they are.
   */
  ended<Event extends { readonly type: string }>(events: Event[], whole: Whole | undefined): Event[] {
    if (!whole) return events
    return events.map((event) => {
      if (event.type === "text-end") return { ...event, text: whole.content }
      if (event.type === "reasoning-end" && whole.reasoning !== undefined) return { ...event, text: whole.reasoning }
      return event
    })
  },
}
