# Architecture

cursor-ever is one command-line program. {@link runPatch} plans text replacements, writes them inside the chosen `.app`, and {@link realResign} ad-hoc signs the outer bundle.

## Flow

1. {@link optionsFromArgv} reads `--app`, `--dry-run`, `--start`, `--restore`, and `--yes`. `--start` selects apply and sets `yes`.
2. {@link runPatch} scans `.strings`, `.json`, `.js`, `.cjs`, `.mjs`, `.html`, and `.plist` files for the exact text `Grok Build`.
3. Apply mode copies the original bytes into `~/Library/Application Support/cursor-name/backups/`, writes `Cursor`, then calls {@link realResign}. When no file still contains `Grok Build` and the designated requirement contains `cdhash`, apply still calls {@link realResign} and writes no backup.
4. {@link realResign} adds `com.apple.security.cs.disable-library-validation` and signs only the outer bundle. The designated requirement is `identifier "com.todesktop.230313mzl4w4u92"`, so ShipIt can accept the official update. It then compares the main Team ID with Electron Framework's Team ID.
5. Restore mode copies the newest backup for that app back and signs again. A backup path that leaves its directory is refused.
6. A dry run appends {@link dryRunGuidance}. {@link dryRunVerdict} returns `ready` when the sum of `replacements` is greater than 0, and `unsupported` when that sum is 0.

## Boundaries

The program edits files only under the chosen `.app` and its backup directory. It does not talk to the network. It does not re-sign nested frameworks with `--deep`. It does not change `grok-build` or `GrokBuild`. Paid Fallow runtime coverage is not part of the project checks. This repository is one package, not a monorepo.
