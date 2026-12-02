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

Any edit breaks the Developer ID seal. The tool then signs the app ad-hoc. macOS treats that as a different app and forgets Accessibility, Screen Recording, and the other permissions you granted. Grant them again on the next launch.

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
