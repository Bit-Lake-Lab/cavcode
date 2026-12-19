// Time for the direct paths, injected so tests can move it by hand.

export interface Timer {
  cancel(): void
}

export interface Clock {
  now(): number
  /** Runs `run` once after `ms`; the timer never keeps the process alive. */
  after(ms: number, run: () => void): Timer
}

export const systemClock: Clock = {
  now: () => Date.now(),
  after(ms, run) {
    const handle = setTimeout(run, ms)
    ;(handle as { unref?: () => void }).unref?.()
    return { cancel: () => clearTimeout(handle) }
  },
}
