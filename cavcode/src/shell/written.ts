// The paths a shell command names for writing, so the shell tool can ask for them like a `cd` outside the project
// (FORK.md §3.5). Upstream's scanner splits the command and reports only the directories of `cd`-like commands; this
// reads each simple command again for its output redirections and the arguments of programs that may write.
//
// Inline code given to an interpreter (`python3 -c`, `node -e`, …) is searched for path literals too, a heuristic.
//
// It guards what the command line itself names. It is not a sandbox: a script or a program can still write anywhere.
import path from "path"
import { ShellScan } from "@opencode/core/shell/scan"
import { ShellSelect } from "@opencode/core/shell/select"

/** A word as the shell would read it. `dynamic`: an expansion other than `~` and `$HOME` makes its value unknowable. */
interface Word {
  readonly text: string
  /** The literal text before the first expansion. */
  readonly prefix: string
  readonly dynamic: boolean
}

interface Simple {
  readonly words: Word[]
  /** Targets of `>`, `>>`, `>|`, `&>`, `&>>`, `<>` and `>&file`. */
  readonly outputs: Word[]
}

// Programs and keywords whose arguments are never written. Reading outside the project stays as upstream has it.
const READS = new Set([
  ...["cat", "tac", "nl", "ls", "dir", "head", "tail", "less", "more", "grep", "egrep", "fgrep", "rg", "ag", "ack"],
  ...["fd", "stat", "wc", "file", "which", "whereis", "type", "du", "df", "tree", "readlink", "realpath", "basename"],
  ...["dirname", "echo", "printf", "pwd", "diff", "cmp", "comm", "md5", "md5sum", "shasum", "sha1sum", "sha256sum"],
  ...["cksum", "test", "[", "[[", "]]", "true", "false", "cut", "tr", "column", "jq", "yq", "xxd", "od", "hexdump"],
  ...["strings", "awk", "gawk", "date", "uname", "whoami", "id", "hostname", "ps", "lsof", "sleep", "kill", "cd"],
  ...["pushd", "popd", "source", ".", ":", "export", "local", "declare", "typeset", "readonly", "unset", "set"],
  ...["shift", "return", "exit", "break", "continue", "wait", "trap", "read", "hash", "ulimit", "umask", "let"],
  ...["for", "case", "select", "in", "function", "find", "sed", "sort"],
])
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish"])
// Words before the command that runs: precommands and the keywords that can lead a command.
const WRAPPERS = new Set([
  ...["sudo", "doas", "env", "nice", "nohup", "time", "command", "builtin", "exec", "stdbuf", "!"],
  ...["if", "then", "else", "elif", "fi", "while", "until", "do", "done", "esac", "{", "}"],
])
const DEVICES = /^\/dev\/(?:null|stdin|stdout|stderr|tty|fd\/\d+)$/
const MAX_DEPTH = 3

// Interpreters and the options whose next word is inline code. `deno eval <code>` is a subcommand.
const INLINE: readonly [RegExp, RegExp][] = [
  [/^python[0-9.]*$/, /^-[A-Za-z]*c$/],
  [/^(?:node|bun|deno)$/, /^(?:-e|--eval|-p|--print)$/],
  [/^(?:perl|ruby)$/, /^-[A-Za-z]*[eE]$/],
  [/^osascript$/, /^-e$/],
  [/^php$/, /^-r$/],
]
// Inline code that builds a path from the environment, the home folder, a temporary folder or another directory: where
// it writes cannot be read from the text.
const BUILT_PATH =
  /expanduser|expandvars|environ|getenv|Path\.home|homedir|process\.env|Deno\.env|ENV\[|\$ENV\{|Dir\.home|\$_SERVER|tempfile|mkdtemp|mkstemp|gettempdir|tmpdir|chdir|\bHOME\b/
const STRING = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g

/**
 * The paths `command` may write, as written (relative to its working directory) with `~` and `$HOME` expanded, or
 * `undefined` when it cannot tell: an output or a writing program's argument that starts with a variable or a command
 * substitution, `eval` or `sh -c` of something it cannot read, or `xargs` feeding a program that may write.
 * PowerShell commands are not read (an empty list).
 */
export function written(command: string, program: string, home: string | undefined, depth = 0): string[] | undefined {
  if (depth > MAX_DEPTH) return undefined
  if (ShellSelect.ps(program)) return []
  const name = ShellSelect.name(program)
  const scanned = ShellScan.scan(command, name === "bash" || name === "zsh" ? name : "posix")
  if (scanned.kind === "opaque") return depth === 0 ? [] : undefined
  const paths: string[] = []
  for (const item of scanned.commands) {
    const simple = read(item.resource, home)
    if (!simple) return undefined
    for (const output of simple.outputs) {
      const value = target(output)
      if (value === undefined) return undefined
      if (value) paths.push(value)
    }
    // A group's redirection (`{ …; } > file`): its commands are items of their own.
    if (item.redirectPrefixEnd !== undefined) continue
    const found = argumentsWritten(simple.words, program, home, depth)
    if (found === undefined) return undefined
    paths.push(...found)
  }
  return paths
}

function argumentsWritten(words: Word[], program: string, home: string | undefined, depth: number) {
  let index = 0
  const skipAssignments = () => {
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index]!.text)) index++
  }
  skipAssignments()
  while (index < words.length && WRAPPERS.has(path.basename(words[index]!.text))) {
    index++
    while (index < words.length && words[index]!.text.startsWith("-")) index++
    skipAssignments()
  }
  const head = words[index]
  if (!head) return []
  if (head.dynamic) return undefined
  const name = path.basename(head.text)
  const rest = words.slice(index + 1)
  if (SHELLS.has(name)) {
    const flag = rest.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word.text))
    if (flag === -1) return []
    const script = rest[flag + 1]
    if (!script || script.dynamic) return undefined
    return written(script.text, program, home, depth + 1)
  }
  if (name === "eval") {
    if (rest.some((word) => word.dynamic)) return undefined
    return written(rest.map((word) => word.text).join(" "), program, home, depth + 1)
  }
  if (name === "xargs") {
    let next = 0
    while (next < rest.length && rest[next]!.text.startsWith("-")) next++
    const fed = rest[next]
    return !fed || READS.has(path.basename(fed.text)) ? [] : undefined
  }
  if (READS.has(name) && !writes(name, rest)) return []
  const paths: string[] = []
  const code = inlineCode(name, rest)
  if (code !== null) {
    const found = code === undefined ? undefined : inlineWritten(code, home)
    if (found === undefined) return undefined
    paths.push(...found)
  }
  for (const word of rest) {
    const equals = word.text.indexOf("=")
    // `--output=FILE`, `of=FILE`: the value is a path too.
    if (equals > 0) {
      const value = target(slice(word, equals + 1))
      if (value === undefined) return undefined
      if (value) paths.push(value)
    }
    if (word.text.startsWith("-")) continue
    const value = target(word)
    if (value === undefined) return undefined
    if (value) paths.push(value)
  }
  return paths
}

/** The inline code given to an interpreter, `null` when there is none, `undefined` when the shell expands it. */
function inlineCode(name: string, args: Word[]): string | null | undefined {
  const option = INLINE.find(([program]) => program.test(name))?.[1]
  if (!option) return null
  const pieces: Word[] = []
  for (let index = 0; index < args.length; index++) {
    const text = args[index]!.text
    const attached = /^--(?:eval|print)=/.exec(text)
    if (attached && name !== "python") pieces.push(slice(args[index]!, attached[0].length))
    else if (option.test(text) && args[index + 1]) pieces.push(args[++index]!)
    else if (name === "deno" && text === "eval" && args[index + 1]) pieces.push(args[++index]!)
  }
  if (!pieces.length) return null
  if (pieces.some((piece) => piece.dynamic)) return undefined
  return pieces.map((piece) => piece.text).join("\n")
}

/**
 * The paths inline code names: string literals that are absolute, start at the home folder (`~`, `$HOME`) or climb with
 * `..`. `undefined` when the code builds its paths (from the environment, the home or a temporary folder, or by joining
 * onto "/"). A heuristic: code can always build a path this does not see.
 */
export function inlineWritten(code: string, home: string | undefined): string[] | undefined {
  if (BUILT_PATH.test(code)) return undefined
  const paths: string[] = []
  for (const match of code.matchAll(STRING)) {
    const value = match[2]!.replace(/\\(.)/g, "$1")
    if (value === "/" || value === "\\") {
      if (/join|resolve|Path\(/.test(code)) return undefined
      continue
    }
    // A literal may be a path or hold one, as a shell command for os.system or osascript's `do shell script` does.
    for (const token of value.split(/[\s;|&<>()]+/)) {
      if (!token || DEVICES.test(token)) continue
      if (token === "~" || token.startsWith("~/")) {
        if (home === undefined) return undefined
        paths.push(home + token.slice(1))
      } else if (/^\/[^\s/]/.test(token) || /^[A-Za-z]:[\\/]/.test(token)) paths.push(token)
      else if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(token)) paths.push(token)
    }
  }
  return paths
}

/** Readers that write with some options: `find -delete`/`-exec`, `sed -i`, `sort -o`. */
function writes(name: string, args: Word[]) {
  const texts = args.map((word) => word.text)
  if (name === "find")
    return texts.some((text) => /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(text))
  if (name === "sed") return texts.some((text) => text === "--in-place" || /^-[a-zA-Z]*i/.test(text))
  if (name === "sort") return texts.some((text) => text === "-o" || text.startsWith("--output"))
  return false
}

/** The path a word names: "" for nothing to check (a device), `undefined` when it cannot tell. */
function target(word: Word) {
  if (!word.dynamic) return DEVICES.test(word.text) ? "" : word.text
  if (!word.prefix) return undefined
  // The literal prefix fixes the directory: `/tmp/$NAME` is under /tmp, `src/$NAME` under src.
  const slash = word.prefix.lastIndexOf("/")
  return slash === -1 ? "" : word.prefix.slice(0, slash + 1)
}

/** The word from `start` on. After an expansion nothing is known, so the rest of a dynamic word has no prefix. */
function slice(word: Word, start: number): Word {
  const text = word.text.slice(start)
  if (!word.dynamic) return { text, prefix: text, dynamic: false }
  return { text, prefix: word.prefix.length > start ? word.prefix.slice(start) : "", dynamic: true }
}

/** Reads one simple command (upstream's item) into words and output targets, skipping here-document bodies. */
function read(text: string, home: string | undefined): Simple | undefined {
  const words: Word[] = []
  const outputs: Word[] = []
  const heredocs: { delimiter: string; tabs: boolean }[] = []
  let index = 0
  const at = (offset = 0) => text[index + offset] ?? ""

  const skipBalanced = (open: string, close: string) => {
    // index sits on `open`; returns false when unbalanced.
    let depth = 0
    let quote = ""
    for (; index < text.length; index++) {
      const char = text[index]
      if (quote) {
        if (char === "\\" && quote === '"') index++
        else if (char === quote) quote = ""
        continue
      }
      if (char === "\\") {
        index++
        continue
      }
      if (char === "'" || char === '"' || char === "`") {
        quote = char
        continue
      }
      if (char === open) depth++
      if (char === close && --depth === 0) {
        index++
        return true
      }
    }
    return false
  }

  const readWord = (): Word | undefined => {
    let cooked = ""
    let prefix = ""
    let dynamic = false
    let quote = ""
    const literal = (value: string) => {
      cooked += value
      if (!dynamic) prefix += value
    }
    const expansion = () => {
      dynamic = true
    }
    const homeHere = () => cooked === "" && !dynamic && home !== undefined
    while (index < text.length) {
      const char = at()
      if (!quote) {
        if (" \t\n;&|()<>".includes(char)) {
          // Process substitution `<(…)` and `>(…)` is part of the word.
          if ((char === "<" || char === ">") && at(1) === "(") {
            if (!skipBalanced("(", ")")) return undefined
            expansion()
            continue
          }
          break
        }
        if (char === "'") {
          const end = text.indexOf("'", index + 1)
          if (end === -1) return undefined
          literal(text.slice(index + 1, end))
          index = end + 1
          continue
        }
        if (char === "$" && at(1) === "'") {
          let end = index + 2
          while (end < text.length && text[end] !== "'") end += text[end] === "\\" ? 2 : 1
          if (end >= text.length) return undefined
          literal(text.slice(index + 2, end).replace(/\\(.)/g, "$1"))
          index = end + 1
          continue
        }
        if (char === '"') {
          quote = '"'
          index++
          continue
        }
        if (
          char === "~" &&
          cooked === "" &&
          !dynamic &&
          (at(1) === "/" || at(1) === "" || " \t\n;&|()<>".includes(at(1)))
        ) {
          if (home === undefined) expansion()
          else literal(home)
          index++
          continue
        }
        if (char === "~" && cooked === "" && !dynamic) {
          // `~user`: someone else's home.
          expansion()
          index++
          while (index < text.length && /[A-Za-z0-9._-]/.test(at())) index++
          continue
        }
      } else if (char === '"') {
        quote = ""
        index++
        continue
      }
      if (char === "\\") {
        const next = at(1)
        if (next === "\n") {
          index += 2
          continue
        }
        if (!quote || '"\\$`'.includes(next)) {
          literal(next)
          index += 2
          continue
        }
        literal(char)
        index++
        continue
      }
      if (char === "`") {
        const end = text.indexOf("`", index + 1)
        if (end === -1) return undefined
        expansion()
        index = end + 1
        continue
      }
      if (char === "$") {
        const next = at(1)
        if (next === "(") {
          index++
          if (!skipBalanced("(", ")")) return undefined
          expansion()
          continue
        }
        if (next === "{") {
          const end = text.indexOf("}", index + 2)
          if (end === -1) return undefined
          const name = text.slice(index + 2, end)
          if (name === "HOME" && homeHere()) literal(home!)
          else expansion()
          index = end + 1
          continue
        }
        const name = /^[A-Za-z_][A-Za-z0-9_]*|^[0-9?#@*!$-]/.exec(text.slice(index + 1))?.[0]
        if (name) {
          if (name === "HOME" && homeHere()) literal(home!)
          else expansion()
          index += 1 + name.length
          continue
        }
      }
      literal(char)
      index++
    }
    if (quote) return undefined
    return { text: cooked, prefix, dynamic }
  }

  const skipHeredocs = () => {
    // index sits just after a newline.
    while (heredocs.length) {
      const { delimiter, tabs } = heredocs.shift()!
      while (index < text.length) {
        const end = text.indexOf("\n", index)
        const line = text.slice(index, end === -1 ? text.length : end)
        index = end === -1 ? text.length : end + 1
        if ((tabs ? line.replace(/^\t+/, "") : line) === delimiter) break
      }
    }
  }

  while (index < text.length) {
    const char = at()
    if (char === "\n") {
      index++
      skipHeredocs()
      continue
    }
    if (" \t;&|(){}".includes(char) && !(char === "&" && at(1) === ">")) {
      index++
      continue
    }
    if (char === "#") {
      const end = text.indexOf("\n", index)
      index = end === -1 ? text.length : end
      continue
    }
    // A redirection, with an optional file descriptor before it.
    const operator = /^(?:[0-9]+|\{[A-Za-z_][A-Za-z0-9_]*\})?(&>>|&>|>>|>\||>&|<>|<<<|<<-|<<|<&|>|<)/.exec(
      text.slice(index),
    )
    if (operator && !(operator[1] === ">" || operator[1] === "<" ? at(operator[0].length) === "(" : false)) {
      index += operator[0].length
      while (at() === " " || at() === "\t") index++
      const word = readWord()
      if (!word) return undefined
      const kind = operator[1]!
      if (kind === "<<" || kind === "<<-") heredocs.push({ delimiter: word.text, tabs: kind === "<<-" })
      else if (kind === ">&" || kind === "<&") {
        if (kind === ">&" && !/^(?:[0-9]+-?|-)$/.test(word.text)) outputs.push(word)
      } else if (kind !== "<" && kind !== "<<<") outputs.push(word)
      continue
    }
    const start = index
    const word = readWord()
    if (!word) return undefined
    if (word.text || word.dynamic) words.push(word)
    if (index === start) index++
  }
  return { words, outputs }
}

export * as ShellWritten from "./written"
