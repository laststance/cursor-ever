import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { test } from 'vitest'

import {
  DISABLE_LIBRARY_VALIDATION,
  DISPLAY_FROM,
  LIVE_APP_PATH,
  adHocSignArguments,
  designatedRequirementPinsThisBinary,
  dryRunGuidance,
  dryRunVerdict,
  entitlementsAllowingMismatchedTeams,
  entitlementsXmlFromCodesign,
  launchAbortsOnElectronFramework,
  main,
  optionsFromArgv,
  realResign,
  runPatch,
  teamIdFromCodesignDisplay,
  type Resign,
} from './cursor-name.js'

const execFileAsync = promisify(execFile)

const STRINGS_RELATIVE = path.join(
  'Contents',
  'Resources',
  'en.lproj',
  'InfoPlist.strings',
)
const PRODUCT_RELATIVE = path.join(
  'Contents',
  'Resources',
  'app',
  'product.json',
)
const SCRIPT_RELATIVE = path.join(
  'Contents',
  'Resources',
  'app',
  'out',
  'product-stub.js',
)
const BINARY_RELATIVE = path.join('Contents', 'Resources', 'app', 'binary.bin')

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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cursor-ever-'))
  const appPath = path.join(root, 'Example.app')
  const backupRoot = path.join(root, 'backups')
  const binary = Buffer.concat([Buffer.from(DISPLAY_FROM), Buffer.from([0])])

  await fs.mkdir(path.dirname(path.join(appPath, STRINGS_RELATIVE)), {
    recursive: true,
  })
  await fs.mkdir(path.dirname(path.join(appPath, SCRIPT_RELATIVE)), {
    recursive: true,
  })
  await fs.writeFile(
    path.join(appPath, 'Contents', 'Info.plist'),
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
      cliCommandName: 'grok-build',
      displayBrand: 'grok-build',
      nameShort: 'Cursor',
    })}\n`,
  )
  await fs.writeFile(path.join(appPath, SCRIPT_RELATIVE), ORIGINAL_SCRIPT)
  await fs.writeFile(path.join(appPath, BINARY_RELATIVE), binary)

  return { appPath, backupRoot, root, binary }
}

function recordingResign(): { resign: Resign; calls: string[] } {
  const calls: string[] = []
  const resign: Resign = async (appPath: string) => {
    calls.push(appPath)
  }
  return { resign, calls }
}

test('apply replaces the Dock name and the settings product name and leaves the cli id alone', async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()

  try {
    // Act
    const report = await runPatch({
      appPath: fixture.appPath,
      mode: 'apply',
      yes: false,
      backupRoot: fixture.backupRoot,
      resign: recorded.resign,
    })

    // Assert
    assert.equal(report.resigned, true)
    assert.deepEqual(recorded.calls, [fixture.appPath])
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), 'utf8'),
      CURSOR_STRINGS,
    )
    const product = JSON.parse(
      await fs.readFile(path.join(fixture.appPath, PRODUCT_RELATIVE), 'utf8'),
    ) as {
      nameDisplay: string
      darwinAppBundleName: string
      cliCommandName: string
      displayBrand: string
    }
    assert.equal(product.nameDisplay, 'Cursor')
    assert.equal(product.darwinAppBundleName, 'Cursor')
    assert.equal(product.cliCommandName, 'grok-build')
    assert.equal(product.displayBrand, 'grok-build')
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, SCRIPT_RELATIVE), 'utf8'),
      CURSOR_SCRIPT,
    )
    assert.deepEqual(
      await fs.readFile(path.join(fixture.appPath, BINARY_RELATIVE)),
      fixture.binary,
    )
    assert.equal(
      await fs.readFile(
        path.join(report.backupDir ?? '', STRINGS_RELATIVE),
        'utf8',
      ),
      ORIGINAL_STRINGS,
    )
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== 'darwin')(
  'apply re-signs a renamed app when its signature is pinned to its cdhash',
  async () => {
    // Arrange
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cursor-ever-signed-'))
    const appPath = path.join(root, 'Cursor.app')
    const executablePath = path.join(appPath, 'Contents', 'MacOS', 'Cursor')
    await fs.mkdir(path.dirname(executablePath), { recursive: true })
    await fs.copyFile('/bin/ls', executablePath)
    await fs.writeFile(
      path.join(appPath, 'Contents', 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Cursor</string>
<key>CFBundleIdentifier</key><string>com.todesktop.230313mzl4w4u92</string>
<key>CFBundleName</key><string>Cursor</string>
<key>CFBundleDisplayName</key><string>Cursor</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
    )
    await execFileAsync('codesign', [
      '--force',
      '--sign',
      '-',
      '--identifier',
      'com.todesktop.230313mzl4w4u92',
      appPath,
    ])

    try {
      // Act
      const report = await runPatch({
        appPath,
        mode: 'apply',
        yes: false,
        backupRoot: path.join(root, 'backups'),
      })
      const requirement = await execFileAsync(
        'codesign',
        ['-d', '-r-', appPath],
        {
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
        },
      )
      const requirementText = `${requirement.stdout}\n${requirement.stderr}`
      const recorded = recordingResign()
      const second = await runPatch({
        appPath,
        mode: 'apply',
        yes: false,
        backupRoot: path.join(root, 'backups'),
        resign: recorded.resign,
      })

      // Assert
      assert.equal(report.changes.length, 0)
      assert.equal(report.resigned, true)
      assert.equal(report.backupDir, null)
      assert.equal(
        requirementText.includes(
          'designated => identifier "com.todesktop.230313mzl4w4u92"',
        ),
        true,
      )
      assert.equal(requirementText.includes('cdhash'), false)
      assert.equal(second.resigned, false)
      assert.deepEqual(recorded.calls, [])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  },
)

test('a second apply changes nothing and does not re-sign', async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()
  await runPatch({
    appPath: fixture.appPath,
    mode: 'apply',
    yes: false,
    backupRoot: fixture.backupRoot,
    resign: recorded.resign,
  })

  try {
    // Act
    const report = await runPatch({
      appPath: fixture.appPath,
      mode: 'apply',
      yes: false,
      backupRoot: fixture.backupRoot,
      resign: recorded.resign,
    })

    // Assert
    assert.equal(report.changes.length, 0)
    assert.equal(report.resigned, false)
    assert.equal(report.backupDir, null)
    assert.deepEqual(recorded.calls, [fixture.appPath])
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), 'utf8'),
      CURSOR_STRINGS,
    )
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test('dry-run reports the Grok Build files and leaves them on disk', async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()

  try {
    // Act
    const report = await runPatch({
      appPath: fixture.appPath,
      mode: 'dry-run',
      yes: false,
      backupRoot: fixture.backupRoot,
      resign: recorded.resign,
    })

    // Assert
    assert.equal(report.resigned, false)
    assert.equal(report.backupDir, null)
    assert.deepEqual(recorded.calls, [])
    assert.equal(report.changes.length, 3)
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), 'utf8'),
      ORIGINAL_STRINGS,
    )
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, SCRIPT_RELATIVE), 'utf8'),
      ORIGINAL_SCRIPT,
    )
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test('restore puts the Dock name back and re-signs', async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()
  await runPatch({
    appPath: fixture.appPath,
    mode: 'apply',
    yes: false,
    backupRoot: fixture.backupRoot,
    resign: recorded.resign,
  })

  try {
    // Act
    const report = await runPatch({
      appPath: fixture.appPath,
      mode: 'restore',
      yes: false,
      backupRoot: fixture.backupRoot,
      resign: recorded.resign,
    })

    // Assert
    assert.equal(report.resigned, true)
    assert.deepEqual(recorded.calls, [fixture.appPath, fixture.appPath])
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), 'utf8'),
      ORIGINAL_STRINGS,
    )
    const product = JSON.parse(
      await fs.readFile(path.join(fixture.appPath, PRODUCT_RELATIVE), 'utf8'),
    ) as {
      nameDisplay: string
      cliCommandName: string
    }
    assert.equal(product.nameDisplay, 'Grok Build')
    assert.equal(product.cliCommandName, 'grok-build')
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test('apply refuses the guarded Cursor.app path without --yes and writes nothing', async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()

  try {
    // Act
    await assert.rejects(
      async () =>
        runPatch({
          appPath: fixture.appPath,
          mode: 'apply',
          yes: false,
          requireYesFor: fixture.appPath,
          backupRoot: fixture.backupRoot,
          resign: recorded.resign,
        }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : '',
          `Refusing to modify ${fixture.appPath} without --yes`,
        )
        return true
      },
    )

    // Assert
    assert.deepEqual(recorded.calls, [])
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), 'utf8'),
      ORIGINAL_STRINGS,
    )
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test('a failed re-sign puts the display text back', async () => {
  // Arrange
  const fixture = await buildFixture()
  const resign: Resign = async () => {
    throw new Error('codesign failed')
  }

  try {
    // Act
    await assert.rejects(
      async () =>
        runPatch({
          appPath: fixture.appPath,
          mode: 'apply',
          yes: false,
          backupRoot: fixture.backupRoot,
          resign,
        }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : '',
          'codesign failed',
        )
        return true
      },
    )

    // Assert
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), 'utf8'),
      ORIGINAL_STRINGS,
    )
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, SCRIPT_RELATIVE), 'utf8'),
      ORIGINAL_SCRIPT,
    )
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test('the CLI guards /Applications/Cursor.app unless --yes is present', () => {
  // Arrange
  const argv = ['--app', '/tmp/Example.app']

  // Act
  const guarded = optionsFromArgv([])
  const otherApp = optionsFromArgv(argv)
  const confirmed = optionsFromArgv(['--yes'])

  // Assert
  assert.equal(guarded.appPath, LIVE_APP_PATH)
  assert.equal(guarded.requireYesFor, '/Applications/Cursor.app')
  assert.equal(guarded.yes, false)
  assert.equal(guarded.mode, 'apply')
  assert.equal(otherApp.appPath, '/tmp/Example.app')
  assert.equal(otherApp.requireYesFor, '/Applications/Cursor.app')
  assert.equal(confirmed.yes, true)
})

test('re-sign keeps allow-jit and adds the entitlement that lets Electron Framework load', () => {
  // Arrange
  const original = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>`

  // Act
  const signed = entitlementsAllowingMismatchedTeams(original)
  const signedAgain = entitlementsAllowingMismatchedTeams(signed)

  // Assert
  assert.equal(signed.includes(DISABLE_LIBRARY_VALIDATION), true)
  assert.equal(signed.includes('com.apple.security.cs.allow-jit'), true)
  assert.equal(signedAgain, signed)
})

test('a false library-validation entitlement is turned on before the ad-hoc sign', () => {
  // Arrange
  const original = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/><key>com.apple.security.cs.disable-library-validation</key><false/></dict></plist>`

  // Act
  const signed = entitlementsAllowingMismatchedTeams(original)

  // Assert
  assert.equal(
    signed,
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/><key>com.apple.security.cs.disable-library-validation</key><true/></dict></plist>`,
  )
})

test('the recorded Team ID mismatch aborts launch until library validation is disabled', () => {
  // Arrange
  const allowJitOnly = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>`
  const mainTeamId = teamIdFromCodesignDisplay('TeamIdentifier=not set\n')
  const frameworkTeamId = teamIdFromCodesignDisplay(
    'TeamIdentifier=VDXQ22DGB9\n',
  )

  // Act
  const aborts = launchAbortsOnElectronFramework(
    mainTeamId,
    frameworkTeamId,
    allowJitOnly,
  )
  const loads = launchAbortsOnElectronFramework(
    mainTeamId,
    frameworkTeamId,
    entitlementsAllowingMismatchedTeams(allowJitOnly),
  )
  const originalApp = launchAbortsOnElectronFramework(
    'VDXQ22DGB9',
    'VDXQ22DGB9',
    allowJitOnly,
  )

  // Assert
  assert.equal(mainTeamId, '')
  assert.equal(frameworkTeamId, 'VDXQ22DGB9')
  assert.equal(aborts, true)
  assert.equal(loads, false)
  assert.equal(originalApp, false)
})

test('a cdhash designated requirement is the pin that rejects an official update', () => {
  // Arrange
  const pinned =
    '# designated => cdhash H"4847a42f52429aad44a10fe2ddcbb46d03454cca" or cdhash H"ac5577060b00b601a45c9821cb0028aa42c5d3c9"'
  const open = 'designated => identifier "com.todesktop.230313mzl4w4u92"'
  const developerId =
    'designated => anchor apple generic and certificate leaf[subject.OU] = VDXQ22DGB9'

  // Act
  const pinnedResult = designatedRequirementPinsThisBinary(pinned)
  const openResult = designatedRequirementPinsThisBinary(open)
  const developerIdResult = designatedRequirementPinsThisBinary(developerId)

  // Assert
  assert.equal(pinnedResult, true)
  assert.equal(openResult, false)
  assert.equal(developerIdResult, false)
})

test('the ad-hoc sign does not re-sign Electron Framework with --deep', () => {
  // Arrange
  const appPath = '/tmp/Example.app'
  const entitlementsPath = '/tmp/entitlements.plist'

  // Act
  const args = adHocSignArguments(appPath, entitlementsPath)

  // Assert
  assert.equal(args.includes('--deep'), false)
  assert.equal(args.includes('--options'), true)
  assert.equal(args.includes('runtime'), true)
  assert.equal(args.includes('--entitlements'), true)
  assert.equal(args.includes(entitlementsPath), true)
  assert.equal(args[args.length - 1], appPath)
  // ShipIt checks the downloaded update against this requirement. A cdhash pin fails that check.
  assert.equal(
    args[args.indexOf('--requirements') + 1],
    '=designated => identifier "com.todesktop.230313mzl4w4u92"',
  )
})

test('codesign entitlements are taken from stdout when it contains a plist', () => {
  // Arrange
  const plist =
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict></dict></plist>'

  // Act
  const xml = entitlementsXmlFromCodesign({
    stdout: plist,
    stderr: 'Executable=/tmp/Example.app',
  })

  // Assert
  assert.equal(xml, plist)
})

test('codesign entitlements are taken from stderr when stdout has no plist', () => {
  // Arrange
  const plist =
    '<?xml version="1.0"?><plist version="1.0"><dict></dict></plist>'

  // Act
  const xml = entitlementsXmlFromCodesign({ stdout: '', stderr: plist })

  // Assert
  assert.equal(xml, plist)
})

test('codesign entitlements stay on stdout when neither stream has a plist', () => {
  // Arrange
  const stdout = 'no plist here'

  // Act
  const xml = entitlementsXmlFromCodesign({
    stdout,
    stderr: 'Executable=/tmp/Example.app',
  })

  // Assert
  assert.equal(xml, 'no plist here')
})

test('re-sign adds the Electron Framework entitlement when the app has none', () => {
  // Arrange
  const original = ''

  // Act
  const signed = entitlementsAllowingMismatchedTeams(original)

  // Assert
  assert.equal(signed.includes(DISABLE_LIBRARY_VALIDATION), true)
  assert.equal(signed.includes('<plist'), true)
})

test.skipIf(process.platform !== 'darwin')(
  'ad-hoc re-sign embeds the entitlement that lets a Developer ID Electron Framework load',
  async () => {
    // Arrange
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cursor-ever-resign-'))
    const appPath = path.join(root, 'Example.app')
    const executablePath = path.join(appPath, 'Contents', 'MacOS', 'Example')
    const entitlementsPath = path.join(root, 'entitlements.plist')
    await fs.mkdir(path.dirname(executablePath), { recursive: true })
    await fs.copyFile('/bin/ls', executablePath)
    await fs.writeFile(
      path.join(appPath, 'Contents', 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Example</string>
<key>CFBundleIdentifier</key><string>com.example.fixture</string>
<key>CFBundleName</key><string>Example</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
    )
    await fs.writeFile(
      entitlementsPath,
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>`,
    )
    await execFileAsync('codesign', [
      '--force',
      '--sign',
      '-',
      '--identifier',
      'com.example.fixture',
      '--entitlements',
      entitlementsPath,
      appPath,
    ])

    try {
      // Act
      await realResign(appPath)

      // Assert
      const listed = await execFileAsync(
        'codesign',
        ['-d', '--entitlements', ':-', appPath],
        {
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
        },
      )
      const display = await execFileAsync('codesign', ['-dv', appPath], {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      })
      const mainTeamId = teamIdFromCodesignDisplay(
        `${display.stdout}\n${display.stderr}`,
      )
      assert.equal(listed.stdout.includes(DISABLE_LIBRARY_VALIDATION), true)
      assert.equal(
        listed.stdout.includes('com.apple.security.cs.allow-jit'),
        true,
      )
      assert.equal(mainTeamId, '')
      // The crash's Electron Framework team, paired with this ad-hoc main binary.
      assert.equal(
        launchAbortsOnElectronFramework(
          mainTeamId,
          'VDXQ22DGB9',
          listed.stdout,
        ),
        false,
      )
      const requirement = await execFileAsync(
        'codesign',
        ['-d', '-r-', appPath],
        {
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
        },
      )
      const requirementText = `${requirement.stdout}\n${requirement.stderr}`
      assert.equal(
        requirementText.includes(
          'designated => identifier "com.todesktop.230313mzl4w4u92"',
        ),
        true,
      )
      assert.equal(requirementText.includes('cdhash'), false)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  },
)

test('restore refuses a backup entry that leaves the app directory', async () => {
  // Arrange
  const fixture = await buildFixture()
  const recorded = recordingResign()
  const applied = await runPatch({
    appPath: fixture.appPath,
    mode: 'apply',
    yes: false,
    backupRoot: fixture.backupRoot,
    resign: recorded.resign,
  })
  const markerPath = path.join(
    applied.backupDir ?? '',
    'cursor-name-backup.json',
  )
  const marker = JSON.parse(await fs.readFile(markerPath, 'utf8')) as {
    files: string[]
  }
  marker.files.unshift('../outside.txt')
  await fs.writeFile(markerPath, `${JSON.stringify(marker)}\n`)

  try {
    // Act
    await assert.rejects(
      async () =>
        runPatch({
          appPath: fixture.appPath,
          mode: 'restore',
          yes: false,
          backupRoot: fixture.backupRoot,
          resign: recorded.resign,
        }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : '',
          `Refusing a path outside ${fixture.appPath}`,
        )
        return true
      },
    )

    // Assert
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), 'utf8'),
      CURSOR_STRINGS,
    )
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test('help prints usage and leaves the exit code unset', async () => {
  // Arrange
  const lines: string[] = []
  const log = console.log
  console.log = (message?: unknown): void => {
    lines.push(String(message))
  }
  process.exitCode = undefined

  try {
    // Act
    await main(['--help'])

    // Assert
    assert.equal(
      lines.join('\n'),
      'npx cursor-ever --dry-run\nnpx cursor-ever --start\n\nReplaces the display text Grok Build with Cursor inside a macOS app bundle.\nQuit Cursor before --start. Then grant permissions again on the next launch.\nThe default app is /Applications/Cursor.app. --start allows that path.\n--yes allows it too. --app <path> chooses a bundle. --restore copies the newest backup back.',
    )
    assert.equal(process.exitCode, undefined)
  } finally {
    console.log = log
  }
})

test('an unknown flag prints the error and sets the exit code', async () => {
  // Arrange
  const errors: string[] = []
  const error = console.error
  console.error = (message?: unknown): void => {
    errors.push(String(message))
  }
  process.exitCode = undefined

  try {
    // Act
    await main(['--nope'])

    // Assert
    assert.equal(errors[0], 'Unknown argument --nope')
    assert.equal(process.exitCode, 1)
  } finally {
    console.error = error
    process.exitCode = undefined
  }
})

test('dry-run from the CLI reports the fixture and leaves Grok Build on disk', async () => {
  // Arrange
  const fixture = await buildFixture()
  const lines: string[] = []
  const log = console.log
  console.log = (message?: unknown): void => {
    lines.push(String(message))
  }

  try {
    // Act
    await main(['--app', fixture.appPath, '--dry-run'])

    // Assert
    assert.equal(
      lines
        .join('\n')
        .includes('dry-run: 3 files, 5 replacements, resigned false'),
      true,
    )
    assert.equal(
      await fs.readFile(path.join(fixture.appPath, STRINGS_RELATIVE), 'utf8'),
      ORIGINAL_STRINGS,
    )
  } finally {
    console.log = log
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test('--start yields mode apply and yes true', () => {
  // Arrange
  const argv = ['--start']

  // Act
  const options = optionsFromArgv(argv)

  // Assert
  assert.equal(options.mode, 'apply')
  assert.equal(options.yes, true)
  assert.equal(options.appPath, '/Applications/Cursor.app')
})

test('--start with --dry-run throws', () => {
  // Arrange
  const argv = ['--start', '--dry-run']

  // Act
  const read = () => optionsFromArgv(argv)

  // Assert
  assert.throws(read, {
    message: 'Use only one of --dry-run, --start, or --restore',
  })
})

test('a change list with replacements is ready', () => {
  // Arrange
  const changes = [{ replacements: 1 }, { replacements: 2 }]

  // Act
  const verdict = dryRunVerdict(changes)

  // Assert
  assert.equal(verdict, 'ready')
})

test('an empty change list is unsupported', () => {
  // Arrange
  const empty: { replacements: number }[] = []
  const zeros = [{ replacements: 0 }]

  // Act
  const emptyVerdict = dryRunVerdict(empty)
  const zeroVerdict = dryRunVerdict(zeros)

  // Assert
  assert.equal(emptyVerdict, 'unsupported')
  assert.equal(zeroVerdict, 'unsupported')
})

test('colored guidance contains the sentence and the ANSI code', () => {
  // Arrange
  const ready = 'ready' as const
  const unsupported = 'unsupported' as const

  // Act
  const readyLine = dryRunGuidance(ready, true)
  const unsupportedLine = dryRunGuidance(unsupported, true)

  // Assert
  assert.equal(readyLine, '\x1b[32mNext: npx cursor-ever --start\x1b[0m')
  assert.equal(
    unsupportedLine,
    '\x1b[31mcursor-ever does not support this version yet. Wait for an update.\x1b[0m',
  )
})

test('plain guidance does not contain an escape', () => {
  // Arrange
  const ready = 'ready' as const
  const unsupported = 'unsupported' as const

  // Act
  const readyLine = dryRunGuidance(ready, false)
  const unsupportedLine = dryRunGuidance(unsupported, false)

  // Assert
  assert.equal(readyLine, 'Next: npx cursor-ever --start')
  assert.equal(
    unsupportedLine,
    'cursor-ever does not support this version yet. Wait for an update.',
  )
  assert.equal(readyLine.includes('\x1b'), false)
  assert.equal(unsupportedLine.includes('\x1b'), false)
})

test('a dry-run report ends with the next command when there are replacements', async () => {
  // Arrange
  const fixture = await buildFixture()
  const lines: string[] = []
  const log = console.log
  console.log = (message?: unknown): void => {
    lines.push(String(message))
  }
  const previousNoColor = process.env.NO_COLOR
  process.env.NO_COLOR = '1'

  try {
    // Act
    await main(['--app', fixture.appPath, '--dry-run'])

    // Assert
    assert.equal(
      lines.join('\n').endsWith('Next: npx cursor-ever --start'),
      true,
    )
  } finally {
    console.log = log
    if (previousNoColor === undefined) {
      delete process.env.NO_COLOR
    } else {
      process.env.NO_COLOR = previousNoColor
    }
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

test('a dry-run report ends with the unsupported sentence when there are none', async () => {
  // Arrange
  const fixture = await buildFixture()
  await fs.writeFile(
    path.join(fixture.appPath, STRINGS_RELATIVE),
    CURSOR_STRINGS,
  )
  await fs.writeFile(
    path.join(fixture.appPath, PRODUCT_RELATIVE),
    '{"nameShort":"Cursor"}\n',
  )
  await fs.writeFile(path.join(fixture.appPath, SCRIPT_RELATIVE), CURSOR_SCRIPT)
  const lines: string[] = []
  const log = console.log
  console.log = (message?: unknown): void => {
    lines.push(String(message))
  }
  const previousNoColor = process.env.NO_COLOR
  process.env.NO_COLOR = '1'

  try {
    // Act
    await main(['--app', fixture.appPath, '--dry-run'])

    // Assert
    assert.equal(
      lines
        .join('\n')
        .endsWith(
          'cursor-ever does not support this version yet. Wait for an update.',
        ),
      true,
    )
  } finally {
    console.log = log
    if (previousNoColor === undefined) {
      delete process.env.NO_COLOR
    } else {
      process.env.NO_COLOR = previousNoColor
    }
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})
