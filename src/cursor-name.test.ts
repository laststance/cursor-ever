import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import {
  DISPLAY_FROM,
  LIVE_APP_PATH,
  optionsFromArgv,
  runPatch,
  type Resign,
} from "./cursor-name.ts"

const STRINGS_RELATIVE = path.join("Contents", "Resources", "en.lproj", "InfoPlist.strings")
const PRODUCT_RELATIVE = path.join("Contents", "Resources", "app", "product.json")
const SCRIPT_RELATIVE = path.join("Contents", "Resources", "app", "out", "product-stub.js")
const BINARY_RELATIVE = path.join("Contents", "Resources", "app", "binary.bin")

const ORIGINAL_STRINGS = `"CFBundleDisplayName" = "${DISPLAY_FROM}";\n"CFBundleName" = "${DISPLAY_FROM}";\n`
const CURSOR_STRINGS = `"CFBundleDisplayName" = "Cursor";\n"CFBundleName" = "Cursor";\n`
const ORIGINAL_SCRIPT = `const name = "${DISPLAY_FROM}";\nconst id = "grok-build";\nconst artifact = "GrokBuild";\n`
const CURSOR_SCRIPT = `const name = "Cursor";\nconst id = "grok-build";\nconst artifact = "GrokBuild";\n`

type Fixture = {
  appPath: string
  backupRoot: string
  root: string
  binary: Buffer
}

async function buildFixture(): Promise<Fixture> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cursor-ever-"))
  const appPath = path.join(root, "Example.app")
  const backupRoot = path.join(root, "backups")
  const binary = Buffer.concat([Buffer.from(DISPLAY_FROM), Buffer.from([0])])

  await fs.mkdir(path.dirname(path.join(appPath, STRINGS_RELATIVE)), { recursive: true })
  await fs.mkdir(path.dirname(path.join(appPath, SCRIPT_RELATIVE)), { recursive: true })
  await fs.writeFile(
    path.join(appPath, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.example.fixture</string>
<key>CFBundleDisplayName</key><string>Cursor</string>
</dict></plist>
`,
  )
  await fs.writeFile(path.join(appPath, STRINGS_RELATIVE), ORIGINAL_STRINGS)
  await fs.writeFile(
    path.join(appPath, PRODUCT_RELATIVE),
    `${JSON.stringify({
      nameDisplay: DISPLAY_FROM,
      darwinAppBundleName: DISPLAY_FROM,
      cliCommandName: "grok-build",
      displayBrand: "grok-build",
      nameShort: "Cursor",
    })}\n`,
  )
  await fs.writeFile(path.join(appPath, SCRIPT_RELATIVE), ORIGINAL_SCRIPT)
  await fs.writeFile(path.join(appPath, BINARY_RELATIVE), binary)

  return { appPath, backupRoot, root, binary }
}

function recordingResign(): { resign: Resign, calls: string[] } {
  const calls: string[] = []
  const resign: Resign = async (appPath: string) => {
    calls.push(appPath)
  }
  return { resign, calls }
}

test("apply replaces the Dock name and the settings product name and leaves the cli id alone", async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()

  try {
    // Act
    const report = await runPatch({
      appPath: fixture.appPath,
      mode: "apply",
      yes: false,
      backupRoot: fixture.backupRoot,
      resign: recorded.resign,
    })

    // Assert
    assert.equal(report.resigned, true)
    assert.deepEqual(recorded.calls, [fixture.appPath])
    assert.equal(await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), "utf8"), CURSOR_STRINGS)
    const product = JSON.parse(await fs.readFile(path.join(fixture.appPath, PRODUCT_RELATIVE), "utf8")) as {
      nameDisplay: string
      darwinAppBundleName: string
      cliCommandName: string
      displayBrand: string
    }
    assert.equal(product.nameDisplay, "Cursor")
    assert.equal(product.darwinAppBundleName, "Cursor")
    assert.equal(product.cliCommandName, "grok-build")
    assert.equal(product.displayBrand, "grok-build")
    assert.equal(await fs.readFile(path.join(fixture.appPath, SCRIPT_RELATIVE), "utf8"), CURSOR_SCRIPT)
    assert.deepEqual(await fs.readFile(path.join(fixture.appPath, BINARY_RELATIVE)), fixture.binary)
    assert.equal(
      await fs.readFile(path.join(report.backupDir ?? "", STRINGS_RELATIVE), "utf8"),
      ORIGINAL_STRINGS,
    )
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test("a second apply changes nothing and does not re-sign", async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()
  await runPatch({
    appPath: fixture.appPath,
    mode: "apply",
    yes: false,
    backupRoot: fixture.backupRoot,
    resign: recorded.resign,
  })

  try {
    // Act
    const report = await runPatch({
      appPath: fixture.appPath,
      mode: "apply",
      yes: false,
      backupRoot: fixture.backupRoot,
      resign: recorded.resign,
    })

    // Assert
    assert.equal(report.changes.length, 0)
    assert.equal(report.resigned, false)
    assert.equal(report.backupDir, null)
    assert.deepEqual(recorded.calls, [fixture.appPath])
    assert.equal(await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), "utf8"), CURSOR_STRINGS)
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test("dry-run reports the Grok Build files and leaves them on disk", async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()

  try {
    // Act
    const report = await runPatch({
      appPath: fixture.appPath,
      mode: "dry-run",
      yes: false,
      backupRoot: fixture.backupRoot,
      resign: recorded.resign,
    })

    // Assert
    assert.equal(report.resigned, false)
    assert.equal(report.backupDir, null)
    assert.deepEqual(recorded.calls, [])
    assert.equal(report.changes.length, 3)
    assert.equal(await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), "utf8"), ORIGINAL_STRINGS)
    assert.equal(await fs.readFile(path.join(fixture.appPath, SCRIPT_RELATIVE), "utf8"), ORIGINAL_SCRIPT)
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test("restore puts the Dock name back and re-signs", async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()
  await runPatch({
    appPath: fixture.appPath,
    mode: "apply",
    yes: false,
    backupRoot: fixture.backupRoot,
    resign: recorded.resign,
  })

  try {
    // Act
    const report = await runPatch({
      appPath: fixture.appPath,
      mode: "restore",
      yes: false,
      backupRoot: fixture.backupRoot,
      resign: recorded.resign,
    })

    // Assert
    assert.equal(report.resigned, true)
    assert.deepEqual(recorded.calls, [fixture.appPath, fixture.appPath])
    assert.equal(await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), "utf8"), ORIGINAL_STRINGS)
    const product = JSON.parse(await fs.readFile(path.join(fixture.appPath, PRODUCT_RELATIVE), "utf8")) as {
      nameDisplay: string
      cliCommandName: string
    }
    assert.equal(product.nameDisplay, "Grok Build")
    assert.equal(product.cliCommandName, "grok-build")
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test("apply refuses the guarded Cursor.app path without --yes and writes nothing", async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()

  try {
    // Act
    await assert.rejects(
      () => runPatch({
        appPath: fixture.appPath,
        mode: "apply",
        yes: false,
        requireYesFor: fixture.appPath,
        backupRoot: fixture.backupRoot,
        resign: recorded.resign,
      }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : "",
          `Refusing to modify ${fixture.appPath} without --yes`,
        )
        return true
      },
    )

    // Assert
    assert.deepEqual(recorded.calls, [])
    assert.equal(await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), "utf8"), ORIGINAL_STRINGS)
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test("a failed re-sign puts the display text back", async () => {
  // Arrange
  const fixture = await buildFixture()
  const resign: Resign = async () => {
    throw new Error("codesign failed")
  }

  try {
    // Act
    await assert.rejects(
      () => runPatch({
        appPath: fixture.appPath,
        mode: "apply",
        yes: false,
        backupRoot: fixture.backupRoot,
        resign,
      }),
      (error: unknown) => {
        assert.equal(error instanceof Error ? error.message : "", "codesign failed")
        return true
      },
    )

    // Assert
    assert.equal(await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), "utf8"), ORIGINAL_STRINGS)
    assert.equal(await fs.readFile(path.join(fixture.appPath, SCRIPT_RELATIVE), "utf8"), ORIGINAL_SCRIPT)
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test("the CLI guards /Applications/Cursor.app unless --yes is present", () => {
  // Arrange
  const argv = ["--app", "/tmp/Example.app"]

  // Act
  const guarded = optionsFromArgv([])
  const otherApp = optionsFromArgv(argv)
  const confirmed = optionsFromArgv(["--yes"])

  // Assert
  assert.equal(guarded.appPath, LIVE_APP_PATH)
  assert.equal(guarded.requireYesFor, "/Applications/Cursor.app")
  assert.equal(guarded.yes, false)
  assert.equal(guarded.mode, "apply")
  assert.equal(otherApp.appPath, "/tmp/Example.app")
  assert.equal(otherApp.requireYesFor, "/Applications/Cursor.app")
  assert.equal(confirmed.yes, true)
})
