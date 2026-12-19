// The CavChat mark above the home wordmark. Hook: packages/tui/src/component/logo.tsx (H16).
import { locked } from "../lock/switch"
import { Mark } from "../tui/mark"

export const CavcodeLogo = {
  Mark: locked ? Mark : () => null,
}
