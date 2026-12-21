// CavCode's look in upstream's interface (FORK.md §5.1). Hooks: packages/tui/src/routes/home.tsx (H18),
// component/prompt/index.tsx (H19), routes/session/index.tsx (H20), routes/session/message-parts.tsx (H21).
// Its name starts with "cavcode", so every line that uses it is a counted hook line.
import { locked } from "../lock/switch"
import { off, on } from "../tui/look"

export const cavcodeLook = locked ? on : off
