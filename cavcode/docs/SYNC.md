# Keeping CavCode in sync

CavCode follows opencode's releases. Merging a new one is one command plus a
review; this page is the procedure. Why it works this way is in
[`FORK.md`](FORK.md) §1.

## Once per machine

```bash
git remote add upstream https://github.com/anomalyco/opencode.git
git remote set-url --push upstream DISABLED   # never push to opencode
```

Bun must be the version in the root `package.json` (`packageManager`); the
script stops and prints the install command when it is not.

## Merging an opencode release

```bash
git switch main && git pull
cavcode/script/sync-upstream.sh            # newest vX.Y.Z tag, or: sync-upstream.sh v2.7.0
```

The script:

1. creates branch `sync/<tag>` and merges the tag;
2. deletes the pruned paths again (`cavcode/prune.txt`);
3. resolves every conflict by rule: our `README.md` and `NOTICE` win, files
   opencode deleted are deleted, files we never changed take opencode's
   version, and each hook file takes opencode's version with our small patch
   re-applied (`git apply -3`);
4. records the tag in `cavcode/package.json` (`upstream.tag`) and runs
   `bun install`;
5. runs the checks: `check-hooks`, `check-plugins`, typecheck of `cavcode`
   and the packages we hook, our tests, and a host build with the
   `brand.lock` / `hosts.lock` ratchets and a smoke run;
6. commits the merge.

Then push the branch and open a pull request. **Merge it with a merge commit,
never squash**: the next sync needs the merge base.

Options: `--full` also runs opencode's own test suites
(`cavcode/script/test-upstream.sh`, long; stop any dev background service
first, they share a port), `--no-build` skips the build check,
`--accept-locks` records ratchet changes after you reviewed them.

## When it stops

| Message                                              | What to do                                                                                                                                                                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONFLICT: <file>` / "hook file(s) need a person"    | opencode rewrote the code around one of our hooks. The script prints our change; re-apply it by hand on opencode's new version, keep the `// cavcode:` marker, `git add` the file, run `sync-upstream.sh --continue`.                          |
| `check-hooks: … differs … but is not a hook file`    | A file outside `cavcode/` changed that should not have. Usually a conflict resolved the wrong way: take opencode's version (`git checkout <tag> -- <file>`). If the change is a new hook on purpose, add it to `cavcode/build/hooks.manifest`. |
| `check-hooks: … has N hook lines, expected M`        | A hook was lost or duplicated in the merge. Fix the file, or update the count in the manifest if the change is intended.                                                                                                                       |
| `check-plugins: new upstream plugin …`               | opencode added a built-in plugin. It stays off. Read what it does: add it to `kept` in `cavcode/src/lock/plugins.ts` if CavCode needs it, otherwise to `dropped`.                                                                              |
| `check-plugins: upstream command "…" is not exposed` | A new top-level command. Add it to `keptCommands` or `droppedCommands` in `cavcode/src/hooks/cli.ts`.                                                                                                                                          |
| `brand.lock changed`                                 | opencode added or changed user-facing text that mentions OpenCode. Read the lines: if they read right as CavCode, accept with `--accept-locks`; if one must not be renamed, add it to the skip list in `cavcode/build/rewrites.ts`.            |
| `An explicit rewrite … matched 0 times`              | A URL or text we replace at build time moved. Find the new spot and update the entry in `cavcode/build/rewrites.ts`.                                                                                                                           |
| `hosts.lock changed`                                 | The binary contains a new URL host. Most are documentation links or provider code that the lock never lets run; accept them. A host CavCode would really call needs a look at `cavcode/src/lock/`.                                             |
| `parsers.lock` mismatch                              | opencode changed the syntax-highlighting grammars. Check the new URLs, then build once with `CAVCODE_ACCEPT_LOCKS=1`.                                                                                                                          |
| Typecheck or tests fail                              | opencode changed an API we use. Fix it in `cavcode/`, never in opencode's files.                                                                                                                                                               |
| `remote-routes` test fails                           | A route the CavChat apps use was renamed or removed. Update `cavcode/src/remote/allowlist.ts` and `cavcode/docs/remote-api.md`, and tell the app team.                                                                                         |

## Our own dependencies

| What                             | How to update                                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The model runtime (cavs-mesh)    | Put the release binaries in `/Volumes/Data/cavcode-dist/mesh/<commit>/<target>/`, run `bun cavcode/script/bump-mesh.ts <commit>`, commit `cavcode/mesh.json`. |
| The model hub or its signing key | `hub` and `signing_key` in `cavcode/mesh.json`.                                                                                                               |
| Account API, website, docs URLs  | `cavcode/src/brand.ts`.                                                                                                                                       |
| opencode                         | This page.                                                                                                                                                    |

## Releasing

```bash
# bump "version" in cavcode/package.json first, merge to main
bun cavcode/script/release.ts 0.1.1            # builds the five targets, signs, checks, packages
cavchatctl cavcode publish 0.1.1 dist/cavcode/assets --opencode-version <x.y.z> --mesh-version <x.y.z>
cavchatctl cavcode promote 0.1.1
git tag cavcode-v0.1.1 && git push origin cavcode-v0.1.1
```

Tags are always `cavcode-v*`: plain `v*` tags belong to opencode.
