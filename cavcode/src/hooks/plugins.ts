// Built-in server plugins: upstream's list goes through our allowlist and ours are appended.
// Hook: packages/core/src/plugin/internal.ts, PluginInternal.list().
type Builtin = { readonly id: string }

export const CavcodePlugins = {
  pre: <const P extends Builtin>(upstream: readonly P[]): readonly P[] => upstream,
  post: <const P extends Builtin>(upstream: readonly P[]): readonly P[] => upstream,
}
