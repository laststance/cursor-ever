[![Test](https://github.com/laststance/cursor-ever/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/laststance/cursor-ever/actions/workflows/test.yml)
[![Build](https://github.com/laststance/cursor-ever/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/laststance/cursor-ever/actions/workflows/build.yml)
[![TypeCheck](https://github.com/laststance/cursor-ever/actions/workflows/typecheck.yml/badge.svg?branch=main)](https://github.com/laststance/cursor-ever/actions/workflows/typecheck.yml)
[![Lint](https://github.com/laststance/cursor-ever/actions/workflows/lint.yml/badge.svg?branch=main)](https://github.com/laststance/cursor-ever/actions/workflows/lint.yml)
[![Format](https://github.com/laststance/cursor-ever/actions/workflows/format.yml/badge.svg?branch=main)](https://github.com/laststance/cursor-ever/actions/workflows/format.yml)
[![Fallow](https://github.com/laststance/cursor-ever/actions/workflows/fallow.yml/badge.svg?branch=main)](https://github.com/laststance/cursor-ever/actions/workflows/fallow.yml)
[![Security](https://github.com/laststance/cursor-ever/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/laststance/cursor-ever/actions/workflows/security.yml)
[![Socket](https://github.com/laststance/cursor-ever/actions/workflows/socket.yml/badge.svg?branch=main)](https://github.com/laststance/cursor-ever/actions/workflows/socket.yml)
[![Codecov](https://codecov.io/gh/laststance/cursor-ever/branch/main/graph/badge.svg)](https://codecov.io/gh/laststance/cursor-ever)
[![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/laststance/cursor-ever?label=openssf%20scorecard)](https://scorecard.dev/viewer/?uri=github.com/laststance/cursor-ever)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

# Cursor Ever

Cursor Ever puts the Cursor name back on the macOS app after the Grok Build rename.

The bundle on disk is still `Cursor.app`. Finder, the Dock, and the menu bar show Grok Build because `InfoPlist.strings` says so. The settings window and window title show Grok Build because `product.json` `nameDisplay` says so, and the same words are copied into the app's text files. This tool replaces the exact text `Grok Build` with `Cursor`. It does not change identifiers such as `grok-build` or `GrokBuild`.

## Requirements

macOS, Node.js 26.14.0, and the pnpm version pinned in `package.json`.

## Run

Quit Cursor before `--start`.

```sh
npx cursor-ever --dry-run
npx cursor-ever --start
```

`--dry-run` lists the files it would change. When the app contains `Grok Build`, the last line is `Next: npx cursor-ever --start`. When the app contains no `Grok Build` text, the last line is `cursor-ever does not support this version yet. Wait for an update.`

`--start` edits `/Applications/Cursor.app`. `--yes` allows that same path for `--restore` and for a run without `--start`. A copy in another folder does not need `--yes`. Pass `--app /path/to/Cursor.app` to choose a bundle.

Contributors clone the repository and run it from the checkout:

```sh
git clone https://github.com/laststance/cursor-ever.git
cd cursor-ever
pnpm install --frozen-lockfile
pnpm test
pnpm start -- --dry-run
```

Publish with `npm publish` from a clean tree after `pnpm install`. `prepublishOnly` builds `dist`.

## Signature

Any edit breaks the Developer ID seal. The tool then signs the outer app ad-hoc, and it does not pass `--deep`, so Electron Framework and the helpers stay on Cursor's Developer ID (`VDXQ22DGB9`). The main binary's Team ID is unset. Hardened Runtime aborts at launch (`different Team IDs`, `SIGABRT` from dyld) unless the ad-hoc signature includes `com.apple.security.cs.disable-library-validation`. The tool adds that entitlement and keeps the entitlements the app already had. `codesign --verify --deep --strict` still succeeds when this crash would happen, so after signing the tool compares the two Team IDs and fails the run if the entitlement is missing.

The same sign sets the designated requirement to `identifier "com.todesktop.230313mzl4w4u92"`. ShipIt copies that requirement and checks the downloaded update against it. A default ad-hoc requirement is this binary's cdhash, which the official build does not have, so Check for Updates leaves Downloading Update and never shows Restart To Update. Apply mode re-signs when `codesign -d -r-` still shows `cdhash`, including when the name is already Cursor.

macOS treats the ad-hoc app as a different app and forgets Accessibility, Screen Recording, and the other permissions you granted. Grant them again on the next launch.

Reinstall Cursor to get the original signature back. An update from the app also puts the Grok Build name back, so run this tool again after an update.

Restore the previous text with:

```sh
npx cursor-ever --restore --yes
```

Restore does not bring back the Developer ID signature.

Backups are stored in `~/Library/Application Support/cursor-name/backups/`.

## What it edits

Text files in the bundle whose names end in `.strings`, `.json`, `.js`, `.cjs`, `.mjs`, `.html`, or `.plist`. Files that contain a zero byte are skipped. Symlinks are skipped.

## Contribute and release

Read [CONTRIBUTING.md](CONTRIBUTING.md), [TESTING.md](TESTING.md), and [ARCHITECTURE.md](ARCHITECTURE.md). The local gate is `pnpm install --frozen-lockfile && pnpm check`.

Workflows on `main` and pull requests: Test, Build, TypeCheck, Lint, Format, Fallow, Security, Socket, and Scorecard. Socket uses the organization `SOCKET_SECURITY_API_TOKEN` and skips fork PRs. Codecov uses the organization `CODECOV_TOKEN`.

Report vulnerabilities through [SECURITY.md](SECURITY.md). Community expectations are in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

MIT. See [LICENSE](LICENSE).
