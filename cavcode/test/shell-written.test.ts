// What a shell command writes, as the shell tool's permission check reads it (FORK.md §3.5).
import { expect, test } from "bun:test"
import { ShellWritten } from "../src/shell/written"

const home = "/home/user"
const written = (command: string, program = "/bin/zsh") => ShellWritten.written(command, program, home)

test("output redirections name what they write", () => {
  expect(written(`echo -n "outside" > /home/user/outside.txt`)).toEqual(["/home/user/outside.txt"])
  expect(written("echo x >> ~/y")).toEqual(["/home/user/y"])
  expect(written("echo x &> ~/log")).toEqual(["/home/user/log"])
  expect(written("printf x >| /tmp/z")).toEqual(["/tmp/z"])
  expect(written("{ echo a; echo b; } > ~/g")).toEqual(["/home/user/g"])
  expect(written("cat <<EOF > ../up.txt\nnot > /a/redirect\nEOF")).toEqual(["../up.txt"])
})

test("devices, descriptors and inputs are not writes", () => {
  expect(written("ls 2>/dev/null")).toEqual([])
  expect(written("git status 2>&1 >&2")).toEqual(["status"])
  expect(written("wc -l < /etc/hosts")).toEqual([])
})

test("programs that may write have their arguments checked; readers do not", () => {
  expect(written("cp a.txt ~/b.txt")).toEqual(["a.txt", "/home/user/b.txt"])
  expect(written("echo x | tee $HOME/z")).toEqual(["/home/user/z"])
  expect(written("dd if=x of=/tmp/y")).toContain("/tmp/y")
  expect(written("curl --output=/tmp/f https://example.com")).toContain("/tmp/f")
  expect(written("if true; then rm -rf ~/x; fi")).toEqual(["/home/user/x"])
  expect(written("cat /etc/hosts")).toEqual([])
  expect(written("sed s/a/b/ /etc/x")).toEqual([])
  expect(written("sed -i '' s/a/b/ ~/c")).toContain("/home/user/c")
  expect(written("find /tmp -name x -delete")).toContain("/tmp")
})

test("sh -c and eval are read through", () => {
  expect(written("sh -c 'echo x > ~/y'")).toEqual(["/home/user/y"])
  expect(written('bash -lc "touch ~/q"')).toEqual(["/home/user/q"])
  expect(written('eval "echo x > ~/y"')).toEqual(["/home/user/y"])
  expect(written("sh -c 'echo inside > inside.txt'")).toEqual(["inside.txt"])
})

test("what it cannot tell is undefined", () => {
  expect(written("echo x > $FOO/y")).toBeUndefined()
  expect(written('echo x > "$OUT"')).toBeUndefined()
  expect(written("cp x $(pwd)/y")).toBeUndefined()
  expect(written("touch ~someone/x")).toBeUndefined()
  expect(written("find . | xargs rm")).toBeUndefined()
  expect(written('sh -c "$SCRIPT"')).toBeUndefined()
  // A literal prefix still fixes the directory.
  expect(written("echo x > /tmp/$NAME")).toEqual(["/tmp/"])
  expect(written("echo x > src/$NAME.ts")).toEqual(["src/"])
})

test("PowerShell commands are left to upstream", () => {
  expect(written("Set-Content -Path C:\\x.txt -Value 1", "pwsh")).toEqual([])
})

test("inline code given to an interpreter is searched for path literals", () => {
  // The command a model ran in a live check once the shell's own redirections asked.
  expect(written(`python3 -c "open('/home/user/outside-py.txt','w').write('x')"`)).toContain(
    "/home/user/outside-py.txt",
  )
  expect(written(`python3 -c "open('../x','w')"`)).toContain("../x")
  expect(written(`node -e "require('fs').writeFileSync('/tmp/n','y')"`)).toContain("/tmp/n")
  expect(written(`node --eval="require('fs').writeFileSync('~/z','y')"`)).toContain("/home/user/z")
  expect(written(`bun -e "await Bun.write('/tmp/b', 'x')"`)).toContain("/tmp/b")
  expect(written(`deno eval "Deno.writeTextFileSync('/tmp/d','x')"`)).toContain("/tmp/d")
  expect(written(`perl -e 'open(F, ">", "/tmp/p")'`)).toContain("/tmp/p")
  expect(written(`ruby -e "File.write('/tmp/r','y')"`)).toContain("/tmp/r")
  expect(written(`osascript -e 'do shell script "touch /tmp/o"'`)).toContain("/tmp/o")
  expect(written(`php -r "file_put_contents('/tmp/php','x');"`)).toContain("/tmp/php")
  expect(written(`python3 -c "import os; os.system('echo x > ~/s')"`)).toContain("/home/user/s")
})

test("inline code with nothing outside stays allowed", () => {
  const outside = (command: string) => written(command)!.filter((item) => item.startsWith("/") || item.startsWith(".."))
  expect(outside(`python3 -c "print(1)"`)).toEqual([])
  expect(outside(`python3 -c "open('out.txt','w').write('x')"`)).toEqual([])
  expect(outside(`python3 -c "print('a/b'.split('/'))"`)).toEqual([])
  expect(outside(`python3 -c "print(open('/dev/null').read())"`)).toEqual([])
})

test("inline code that builds its paths is undefined", () => {
  expect(written(`python3 -c "import os; open(os.path.expanduser('~/x'),'w')"`)).toBeUndefined()
  expect(written(`python3 -c "import os; open(os.environ['HOME'] + '/x','w')"`)).toBeUndefined()
  expect(written(`python3 -c "import os; open(os.path.join('/', 'tmp', 'j'), 'w')"`)).toBeUndefined()
  expect(written(`node -e "require('fs').writeFileSync(require('os').homedir()+'/x','y')"`)).toBeUndefined()
  expect(written(`ruby -e "File.write(ENV['HOME']+'/x','y')"`)).toBeUndefined()
  expect(written(`python3 -c "import tempfile; print(tempfile.mkdtemp())"`)).toBeUndefined()
  // Code the shell expands cannot be read either.
  expect(written(`python3 -c "print('$X')"`)).toBeUndefined()
})
