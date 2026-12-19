// Bundle-time rewrites (FORK.md §2.3): the compiled binary says CavCode where upstream says OpenCode, and the few
// upstream URLs that would send users to opencode's services point to ours. Sources stay untouched, so upstream syncs
// never conflict on these strings; `bun run` from source still says OpenCode.
//
// - Brand: "OpenCode" inside string literals, template text and JSX text (never identifiers, never `X-OpenCode-*`
//   headers), and "opencode <command>" hints, in packages/{tui,cli,core,server}/src.
// - Explicit: exact text replacements below. Each must match exactly once, or the build fails: an upstream change to
//   one of these lines then shows up on the next sync instead of silently shipping opencode's URL.
//
// Every change is recorded; release.ts compares the record with brand.lock.
import fs from "fs"
import path from "path"
import ts from "typescript"

export interface Explicit {
  readonly file: string
  readonly find: string
  readonly replace: string
  readonly why: string
}

const docs = "https://cavchat.bitlakelab.com/code/docs"
const support = "https://cavchat.bitlakelab.com/code/docs/support"

export const explicit: readonly Explicit[] = [
  {
    file: "packages/core/src/mcp/oauth.ts",
    find: `"https://opencode.ai/oauth/opencode/client.json"`,
    replace: `"https://cavchat.bitlakelab.com/code/oauth/client.json"`,
    why: "MCP OAuth client metadata document (CIMD) is ours",
  },
  {
    file: "packages/core/src/mcp/oauth.ts",
    find: `client_name: "opencode",`,
    replace: `client_name: "CavCode",`,
    why: "MCP OAuth dynamic client registration names CavCode",
  },
  {
    file: "packages/core/src/mcp/oauth.ts",
    find: `client_uri: "https://opencode.ai",`,
    replace: `client_uri: "https://cavchat.bitlakelab.com/code",`,
    why: "MCP OAuth dynamic client registration",
  },
  {
    file: "packages/core/src/mcp/oauth.ts",
    find: `logo_uri: "https://opencode.ai/web-app-manifest-512x512.png",`,
    replace: `logo_uri: "https://cavchat.bitlakelab.com/code/oauth/logo.png",`,
    why: "MCP OAuth dynamic client registration",
  },
  {
    file: "packages/core/src/oauth/page.ts",
    find: 'const WORDMARK = `<svg class="wordmark"',
    replace:
      'const WORDMARK = `<svg class="wordmark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 234 42" role="img" aria-label="CavCode">' +
      '<text x="0" y="34" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="38" font-weight="700" ' +
      'fill="var(--oc-icon-strong)">CavCode</text></svg>`\nconst UPSTREAM_WORDMARK = `<svg class="wordmark"',
    why: "the sign-in result page of MCP OAuth shows the CavCode name instead of opencode's wordmark",
  },
  {
    file: "packages/core/src/session/runner/model.ts",
    find: "return `No model is available for session ${this.sessionID}`",
    replace:
      "return `No model is installed. Download one with /download in CavCode, or: cavcode models pull <id> (list them with: cavcode models)`",
    why: "with only local models, a missing model means none is downloaded yet",
  },
  {
    file: "packages/core/src/tool/plugin/webfetch.ts",
    find: `compatible; OpenCode-User/1.0; +https://opencode.ai`,
    replace: `compatible; CavCode-User/1.0; +https://cavchat.bitlakelab.com/code`,
    why: "webfetch user agent names CavCode",
  },
  {
    file: "packages/tui/src/component/error-component.tsx",
    find: `new URL("https://github.com/anomalyco/opencode/issues/new?template=bug-report.yml")`,
    replace: `new URL(${JSON.stringify(support)})`,
    why: "crash reports go to CavCode support, not opencode's tracker",
  },
  {
    file: "packages/tui/src/app.tsx",
    find: `openUrl("https://opencode.ai/docs")`,
    replace: `openUrl(${JSON.stringify(docs)})`,
    why: "Open docs opens CavCode's docs",
  },
  {
    file: "packages/tui/src/app.tsx",
    find: `name: "provider.connect",`,
    replace: `name: "provider.connect",\n        enabled: false,`,
    why: "no integrations to connect: models come from /download, the account from /account",
  },
  {
    file: "packages/tui/src/app.tsx",
    find: `name: "usage.show",`,
    replace: `name: "usage.show",\n        enabled: false,`,
    why: "usage limits belong to opencode's hosted plans",
  },
  {
    file: "packages/tui/src/app.tsx",
    find: `name: "server.pair",`,
    replace: `name: "server.pair",\n        enabled: false,`,
    why: "pairing is replaced by account-linked remote access (/remote)",
  },
  {
    file: "packages/tui/src/context/local.tsx",
    find: `provider: "Connect a provider",`,
    replace: `provider: "/download a model",`,
    why: "the hint under the prompt when no model is selected",
  },
  {
    file: "packages/tui/src/context/local.tsx",
    find: `model: "No provider selected",`,
    replace: `model: "No model",`,
    why: "the hint under the prompt when no model is selected",
  },
  {
    file: "packages/tui/src/feature-plugins/system/stats.tsx",
    find: `opencode / stats`,
    replace: `cavcode / stats`,
    why: "stats poster title",
  },
  {
    file: "packages/tui/src/feature-plugins/system/stats.tsx",
    find: `>opencode.ai<`,
    replace: `>cavchat.bitlakelab.com/code<`,
    why: "stats poster footer",
  },
  {
    file: "packages/tui/src/util/usage-limits.ts",
    find: `return workspace ? \`https://opencode.ai/console/\${workspace}/go\` : "https://opencode.ai/console"`,
    replace: `return ${JSON.stringify(docs)}`,
    why: "no hosted console",
  },
  {
    file: "packages/tui/src/component/dialog-go-upsell.tsx",
    find: `export const GO_URL = "https://opencode.ai/go"`,
    replace: `export const GO_URL = ${JSON.stringify(docs)}`,
    why: "no hosted plans",
  },
]

/** Files other build plugins load themselves; the brand pass leaves them to those plugins. */
const reserved = [
  /models-dev[/\\](bundled\.[jt]s|snapshot\.txt)$/,
  /ripgrep[/\\]bundled\.ts$/,
  /pty-binding\.ts$/,
  /watcher-binding\.ts$/,
  /iroh-binding\.ts$/,
  /runtime-modules\.ts$/,
  /[/\\]storybook[/\\]/,
  /\.test\.tsx?$/,
]

export const scope = /packages[/\\](tui|cli|core|server)[/\\]src[/\\].+\.(ts|tsx|txt|md)$/

const brand = /(?<![\w-])OpenCode(?![\w-])/g
const commands =
  /(?<![\w./@$-])opencode (upgrade|service|run|serve|models|login|logout|auth|mcp|session|stats|debug|uninstall|acp|mini|reload|api|pair|web|plugin|export|import)\b/g

function brandText(text: string) {
  return text.replace(brand, "CavCode").replace(commands, "cavcode $1")
}

/** The ranges of string literals, template text and JSX text in a TS/TSX source. */
function literalRanges(file: string, source: string) {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, kind)
  const ranges: [number, number][] = []
  const visit = (node: ts.Node) => {
    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.TemplateHead:
      case ts.SyntaxKind.TemplateMiddle:
      case ts.SyntaxKind.TemplateTail:
      case ts.SyntaxKind.JsxText:
        ranges.push([node.getStart(tree), node.end])
        return
      // import/export specifiers and property names quoted as strings are protocol, not prose
      case ts.SyntaxKind.ImportDeclaration:
      case ts.SyntaxKind.ExportDeclaration:
      case ts.SyntaxKind.ImportType:
        return
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return ranges
}

export interface Change {
  readonly file: string
  readonly before: string
  readonly after: string
}

/** Applies the brand pass to one file. Returns the new text and what changed, or undefined when nothing did. */
export function brandFile(file: string, source: string): { text: string; changes: Change[] } | undefined {
  if (!scope.test(file) || reserved.some((pattern) => pattern.test(file))) return undefined
  if (!source.includes("OpenCode") && !/opencode [a-z]/.test(source)) return undefined
  const relative = path.relative(root, file).replaceAll("\\", "/")
  const changes: Change[] = []
  if (file.endsWith(".txt") || file.endsWith(".md")) {
    const text = brandText(source)
    if (text === source) return undefined
    const before = new Set(source.match(brand) ?? []).size + new Set(source.match(commands) ?? []).size
    changes.push({ file: relative, before: `${before} kind(s) of mention in text`, after: "CavCode" })
    return { text, changes }
  }
  let text = ""
  let last = 0
  for (const [start, end] of literalRanges(file, source)) {
    const literal = source.slice(start, end)
    const branded = brandText(literal)
    if (branded === literal) continue
    text += source.slice(last, start) + branded
    last = end
    changes.push({ file: relative, before: literal.trim().slice(0, 140), after: branded.trim().slice(0, 140) })
  }
  if (!changes.length) return undefined
  return { text: text + source.slice(last), changes }
}

export const root = path.resolve(import.meta.dirname, "..", "..")

/** Applies the explicit replacements to one file, failing when one no longer matches exactly once. */
export function explicitFile(file: string, source: string): { text: string; changes: Change[] } | undefined {
  const relative = path.relative(root, file).replaceAll("\\", "/")
  const entries = explicit.filter((entry) => entry.file === relative)
  if (!entries.length) return undefined
  let text = source
  const changes: Change[] = []
  for (const entry of entries) {
    const count = text.split(entry.find).length - 1
    if (count !== 1)
      throw new Error(
        `cavcode rewrite: expected exactly one ${JSON.stringify(entry.find)} in ${relative}, found ${count}. ` +
          `Upstream changed this line; update cavcode/build/rewrites.ts (${entry.why}).`,
      )
    text = text.replace(entry.find, entry.replace)
    changes.push({ file: relative, before: entry.find, after: entry.replace })
  }
  return { text, changes }
}

/** Every change made during this build, for brand.lock. */
export const recorded = new Map<string, Change[]>()

export function lockText() {
  return (
    [...recorded.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([, changes]) => changes.map((change) => `${change.file}\t${change.before}\t=>\t${change.after}`))
      .map((line) => line.replaceAll("\n", "\\n"))
      .join("\n") + "\n"
  )
}

export function flushLock(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lockText())
}
