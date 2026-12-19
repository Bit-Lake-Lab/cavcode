// Syntax-highlighting grammars: upstream downloads them from GitHub the first time a language shows up
// (packages/tui/src/parsers-config.ts). CavCode downloads them once at build time and embeds them in the binary, so
// highlighting needs no network and talks to no other platform (FORK.md §4, row 5). parsers.lock pins their hashes.
import { createHash } from "crypto"
import fs from "fs"
import path from "path"
import ts from "typescript"
import { root } from "./rewrites"

export const configFile = /packages[/\\]tui[/\\]src[/\\]parsers-config\.ts$/
const cache = path.join(root, "cavcode", ".cache", "parsers")
export const lockFile = path.join(root, "cavcode", "build", "parsers.lock")

/** The https string literals of the config, by position (commented-out URLs are not literals). */
function urlLiterals(source: string) {
  const tree = ts.createSourceFile("parsers-config.ts", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const found: { start: number; end: number; url: string }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) && node.text.startsWith("https://"))
      found.push({ start: node.getStart(tree), end: node.end, url: node.text })
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

function cacheName(url: string) {
  const extension = path.extname(new URL(url).pathname) || ".bin"
  return createHash("sha256").update(url).digest("hex").slice(0, 24) + extension
}

async function fetchOnce(url: string) {
  const file = path.join(cache, cacheName(url))
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (!bytes.length) throw new Error("empty")
      fs.mkdirSync(cache, { recursive: true })
      fs.writeFileSync(file + ".tmp", bytes)
      fs.renameSync(file + ".tmp", file)
      return file
    } catch (error) {
      if (attempt >= 3) throw new Error(`cavcode parsers: could not download ${url}: ${error}`)
      await Bun.sleep(1000 * attempt)
    }
  }
}

let generated: Promise<string> | undefined

/** The parsers config with every URL replaced by an embedded file. */
export function module(source: string) {
  generated ??= (async () => {
    const literals = urlLiterals(source)
    const urls = [...new Set(literals.map((literal) => literal.url))]
    const files = new Map<string, string>()
    for (const url of urls) files.set(url, await fetchOnce(url))
    const hashes = urls
      .map(
        (url) =>
          `${createHash("sha256")
            .update(fs.readFileSync(files.get(url)!))
            .digest("hex")}  ${url}`,
      )
      .sort()
      .join("\n")
    const previous = fs.existsSync(lockFile) ? fs.readFileSync(lockFile, "utf8").trim() : undefined
    if (previous !== hashes) {
      if (previous !== undefined && process.env.CAVCODE_ACCEPT_LOCKS !== "1")
        throw new Error(
          `cavcode parsers: the grammars differ from cavcode/build/parsers.lock (upstream changed them, or the cache was ` +
            `refreshed). Review, then rebuild with CAVCODE_ACCEPT_LOCKS=1.`,
        )
      fs.writeFileSync(lockFile, hashes + "\n")
    }
    const imports = urls.map(
      (url, index) =>
        `import __parser${index} from ${JSON.stringify(files.get(url)!.replaceAll("\\", "/"))} with { type: "file" }`,
    )
    let body = ""
    let last = 0
    for (const literal of literals) {
      body += source.slice(last, literal.start) + `__parser${urls.indexOf(literal.url)}`
      last = literal.end
    }
    body += source.slice(last)
    return `${imports.join("\n")}\n${body}`
  })()
  return generated
}
