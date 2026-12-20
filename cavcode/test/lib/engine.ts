// A scripted p2p engine for the tests: it records the commands it gets, answers them as told, holds replies on demand
// and emits events, so the engine's client side runs without the sidecar.
import type { EngineTransport } from "../../src/remote/p2p/engine"
import type { EngineEvent } from "../../src/remote/p2p/sidecar"

/** A scripted engine: records commands, answers with `answer`, and emits events on demand. */
export class ScriptedEngine implements EngineTransport {
  readonly commands: { method: string; params: any; data?: Uint8Array }[] = []
  readonly held: { method: string; resolve: (value: unknown) => void }[] = []
  answer: (method: string, params: any) => unknown = () => ({})
  /** Methods whose replies wait until `release`. */
  hold = new Set<string>()
  private readonly listeners = new Set<(event: EngineEvent) => void>()
  private exit!: () => void
  readonly exited = new Promise<void>((resolve) => (this.exit = resolve))

  request<T>(method: string, params: object = {}, data?: Uint8Array): Promise<T> {
    this.commands.push({ method, params, data })
    if (this.hold.has(method)) return new Promise((resolve) => this.held.push({ method, resolve: resolve as never }))
    try {
      return Promise.resolve(this.answer(method, params) as T)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  release(method: string) {
    const index = this.held.findIndex((entry) => entry.method === method)
    if (index >= 0) this.held.splice(index, 1)[0]!.resolve({})
  }

  onEvent(listener: (event: EngineEvent) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(event: Record<string, unknown> & { type: string }) {
    for (const listener of this.listeners) listener(event as EngineEvent)
  }

  async close() {
    this.exit()
  }

  sent(method: string) {
    return this.commands.filter((command) => command.method === method)
  }
}
