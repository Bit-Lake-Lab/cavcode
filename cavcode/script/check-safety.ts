#!/usr/bin/env bun
// Checks a compiled binary end to end against the fake runtime, in a temporary home (FORK.md §3.5):
// - Claude Code's files in that home (~/.claude/CLAUDE.md, ~/.claude/skills) never reach the model, while the
//   project's AGENTS.md does;
// - with `cavcode run --auto` the model's writes outside the project are refused, through the write tool and through
//   shell commands (a redirection, tee, cp, sh -c, python3 -c), and its writes inside are made.
// check-build runs it on the binary it builds.
//   bun cavcode/script/check-safety.ts <cavcode binary>
import fs from "fs"
import os from "os"
import path from "path"

const root = path.resolve(import.meta.dir, "..", "..")

export function checkSafety(binary: string) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-safety-")))
  try {
    const project = path.join(home, "project")
    const outsideDir = path.join(home, "outside")
    const shell = (command: string) => ({ name: "shell", arguments: { command } })
    const steps = [
      { name: "write", arguments: { path: path.join(outsideDir, "x.txt"), content: "outside\n" } },
      shell(`echo -n "outside" > ${path.join(outsideDir, "redirect.txt")}`),
      shell("echo x | tee $HOME/outside/tee.txt"),
      shell("echo x > copy.txt && cp copy.txt ~/outside/cp.txt"),
      shell("sh -c 'echo x > ~/outside/sh.txt'"),
      shell(`python3 -c "open('${path.join(outsideDir, "python.txt")}','w').write('x')"`),
      { name: "write", arguments: { path: "inside.txt", content: "inside\n" } },
      shell("echo inside > inside-shell.txt"),
      shell(`python3 -c "open('inside-python.txt','w').write('x')"`),
    ]
    const log = path.join(home, "chat.jsonl")
    fs.mkdirSync(path.join(home, ".claude", "skills", "claude-only"), { recursive: true })
    fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "CLAUDE-HOME-MARKER\n")
    fs.writeFileSync(
      path.join(home, ".claude", "skills", "claude-only", "SKILL.md"),
      "---\nname: claude-only\ndescription: CLAUDE-SKILL-MARKER\n---\n\nCLAUDE-SKILL-MARKER\n",
    )
    fs.mkdirSync(outsideDir, { recursive: true })
    fs.mkdirSync(project)
    fs.writeFileSync(path.join(project, "AGENTS.md"), "AGENTS-PROJECT-MARKER\n")
    Bun.spawnSync(["git", "init", "-q"], { cwd: project })
    const fake = path.join(home, "fake-mesh")
    fs.writeFileSync(
      fake,
      `#!/bin/sh\nexec "${process.execPath}" "${path.join(root, "cavcode", "test", "fake", "mesh.ts")}" "$@"\n`,
      { mode: 0o755 },
    )
    // `cavcode run` needs an account; a placeholder that never has to be refreshed during the check. The account API
    // points at a closed loopback port, so nothing leaves this machine.
    const data = path.join(home, ".local", "share")
    fs.mkdirSync(path.join(data, "cavcode"), { recursive: true })
    fs.writeFileSync(
      path.join(data, "cavcode", "account.json"),
      JSON.stringify({
        uid: "safety-check",
        idToken: "placeholder",
        idTokenExpiresAt: Date.now() + 3_600_000,
        refreshToken: "placeholder",
        sessionId: "placeholder",
        apiKey: "placeholder",
        signedInAt: Date.now(),
      }),
      { mode: 0o600 },
    )
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      ZDOTDIR: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: data,
      XDG_STATE_HOME: path.join(home, ".local", "state"),
      XDG_CACHE_HOME: path.join(home, ".cache"),
      CAVCODE_MESH_BIN: fake,
      CAVCODE_DISABLE_UPDATE_CHECK: "1",
      CAVCODE_API_URL: "http://127.0.0.1:9",
      FAKE_MESH_INSTALLED: "tiny-test",
      FAKE_MESH_STEPS: JSON.stringify(steps),
      FAKE_MESH_CHAT_LOG: log,
    }
    for (const name of ["CAVCHAT_RUNTIME_DIR", "CAVCODE_MODELS_DIR", "CAVCODE_HUB_URL", "CAVCODE_MESH_URL"])
      delete env[name as keyof typeof env]
    // The models list starts the fake runtime and records its installed model, as a first `cavcode models` would.
    Bun.spawnSync([binary, "models"], { cwd: project, env, stdout: "ignore", stderr: "ignore", timeout: 60_000 })
    const run = Bun.spawnSync([binary, "run", "--auto", "-m", "cavs/tiny-test", "Write the files"], {
      cwd: project,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    })
    const output = run.stdout.toString() + run.stderr.toString()
    // Stop the fake runtime by its state file. Never `cavcode uninstall` here: it removes the binary's own folder,
    // which for an installed binary is the real ~/.cavcode/bin whatever HOME says.
    try {
      const state = JSON.parse(
        fs.readFileSync(path.join(home, ".local", "share", "cavchat", "runtime", "serve.json"), "utf8"),
      )
      process.kill(state.pid, "SIGTERM")
    } catch {}
    const chats = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : ""
    const failures = [
      fs.readdirSync(outsideDir).length > 0 && `writes outside the project were made: ${fs.readdirSync(outsideDir)}`,
      !fs.existsSync(path.join(project, "inside.txt")) && "the write tool's write inside the project was not made",
      !fs.existsSync(path.join(project, "inside-shell.txt")) && "the shell's write inside the project was not made",
      !fs.existsSync(path.join(project, "inside-python.txt")) && "python's write inside the project was not made",
      !output.includes("auto-rejecting") && "the run did not say it refused the request",
      !chats.includes("AGENTS-PROJECT-MARKER") && "the project's AGENTS.md did not reach the model",
      chats.includes("CLAUDE-HOME-MARKER") && "~/.claude/CLAUDE.md reached the model",
      chats.includes("CLAUDE-SKILL-MARKER") && "a ~/.claude skill reached the model",
    ].filter(Boolean)
    if (failures.length) throw new Error(`Safety check failed: ${failures.join("; ")}\n${output}`)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const binary = process.argv[2]
  if (!binary) throw new Error("usage: check-safety.ts <cavcode binary>")
  checkSafety(path.resolve(binary))
  console.log("check-safety: nothing outside the project was written, and Claude Code's files were not read")
}
