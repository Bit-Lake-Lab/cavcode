// CavCode's changes to upstream behaviour are always on in a built binary. When the source runs (bun run, bun test),
// CAVCODE_LOCK=off turns them off, so upstream's own test suite can run unchanged against the fork
// (cavcode/script/test-upstream.sh). A built binary ignores the variable.
declare const CAVCODE_BUILD: boolean | undefined

export const locked = (typeof CAVCODE_BUILD === "boolean" && CAVCODE_BUILD) || process.env.CAVCODE_LOCK !== "off"
