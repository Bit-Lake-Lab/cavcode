// CavCode's changes to upstream behaviour are always on in a built binary. When the source runs (bun run, bun test),
// CAVCODE_LOCK=off turns them off, so upstream's own test suite can run unchanged against the fork
// (cavcode/script/test-upstream.sh); it also gives back opencode's directory names and hosted origins (the hooks in
// packages/util/src/global.ts and packages/server/src/cors.ts). A built binary defines the variable as "on".
declare const CAVCODE_BUILD: boolean | undefined

export const locked = (typeof CAVCODE_BUILD === "boolean" && CAVCODE_BUILD) || process.env.CAVCODE_LOCK !== "off"
