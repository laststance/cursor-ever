# Testing

Tests must prove observable behavior, including failure paths. Source coverage is a useful signal, not proof that every integration works.

## Commands

```sh
pnpm test              # Vitest
pnpm test:coverage     # Same run with V8 coverage (coverage/lcov.info, coverage/coverage-final.json)
pnpm check             # Complete local gate
```

## Test layers

| Layer      | Location                      | What it proves                                                                                                                                                                                                                                                                    |
| ---------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit       | `src/cursor-name.test.ts`     | Display text becomes `Cursor`, identifiers stay, a second apply does not re-sign, a cdhash signature is re-signed to the bundle id, restore returns the old text, a path outside the app is refused, and the ad-hoc entitlements would load Electron Framework team `VDXQ22DGB9`. |
| macOS sign | same file, skipped off Darwin | `codesign` embeds `com.apple.security.cs.disable-library-validation` on a fixture `.app`.                                                                                                                                                                                         |

CI runs the suite on Linux, Windows and macOS. Codecov receives one Linux report to avoid duplicate uploads. The upload passes the organization `CODECOV_TOKEN` and sets `fail_ci_if_error`; a fork PR cannot read that secret.

## Manual verification

1. Quit Cursor, run `pnpm start -- --dry-run`, then `pnpm start -- --yes` on a copy of the app, and confirm the menu name and `product.json` `nameDisplay` are `Cursor`.
2. Launch that copy and confirm it gets past dyld. `codesign --verify --deep --strict` is not enough, because it ignores the Team ID mismatch.
3. `pnpm security` lists path-traversal candidates for the file writes. They stay candidates. {@link assertInside} rejects `..` before those writes. Paid runtime coverage is not used.

## Regression expectations

Use `test`, observable names, literal expected values, and Arrange/Act/Assert. Assert what a user would notice rather than private fields. Await asynchronous work and dispose what the test creates.
