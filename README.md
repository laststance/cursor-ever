# Cursor Ever

Cursor Ever puts the Cursor name back on the macOS app after the Grok Build rename.

The bundle on disk is still `Cursor.app`. Finder, the Dock, and the menu bar show Grok Build because `InfoPlist.strings` says so. The settings window and window title show Grok Build because `product.json` `nameDisplay` says so, and the same words are copied into the app's text files. This tool replaces the exact text `Grok Build` with `Cursor`. It does not change identifiers such as `grok-build` or `GrokBuild`.

## Requirements

macOS, and Node.js 24 or newer.

## Run

```sh
git clone https://github.com/laststance/cursor-ever.git
cd cursor-ever
node --test src/cursor-name.test.ts
node src/cursor-name.ts --dry-run
```

Quit Cursor, then apply the change to the installed app:

```sh
node src/cursor-name.ts --yes
```

`--yes` is required only for `/Applications/Cursor.app`. A copy in another folder does not need it. Pass `--app /path/to/Cursor.app` to choose a bundle.

## Signature

Any edit breaks the Developer ID seal. The tool then signs the outer app ad-hoc, and it does not pass `--deep`, so Electron Framework and the helpers stay on Cursor's Developer ID (`VDXQ22DGB9`). The main binary's Team ID is unset. Hardened Runtime aborts at launch (`different Team IDs`, `SIGABRT` from dyld) unless the ad-hoc signature includes `com.apple.security.cs.disable-library-validation`. The tool adds that entitlement and keeps the entitlements the app already had. `codesign --verify --deep --strict` still succeeds when this crash would happen, so after signing the tool compares the two Team IDs and fails the run if the entitlement is missing.

macOS treats the ad-hoc app as a different app and forgets Accessibility, Screen Recording, and the other permissions you granted. Grant them again on the next launch.

Reinstall Cursor to get the original signature back. An update from the app also puts the Grok Build name back, so run this tool again after an update.

Restore the previous text with:

```sh
node src/cursor-name.ts --restore --yes
```

Restore does not bring back the Developer ID signature.

Backups are stored in `~/Library/Application Support/cursor-name/backups/`.

## What it edits

Text files in the bundle whose names end in `.strings`, `.json`, `.js`, `.cjs`, `.mjs`, `.html`, or `.plist`. Files that contain a zero byte are skipped. Symlinks are skipped.

## License

MIT. See [LICENSE](LICENSE).
