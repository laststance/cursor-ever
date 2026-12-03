#!/usr/bin/env node

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Visible product string the Grok Build rename wrote into the macOS app. */
export const DISPLAY_FROM = 'Grok Build'

/** Name Cursor Ever writes back over {@link DISPLAY_FROM}. */
export const DISPLAY_TO = 'Cursor'

/** Installed app this CLI refuses to edit unless the user passes `--yes`. */
export const LIVE_APP_PATH = '/Applications/Cursor.app'

/** Bundle id kept on the ad-hoc signature so macOS still recognizes the app. */
export const BUNDLE_ID = 'com.todesktop.230313mzl4w4u92'

const TEXT_EXTENSIONS = new Set([
  '.strings',
  '.json',
  '.js',
  '.cjs',
  '.mjs',
  '.html',
  '.plist',
])

const BACKUP_MARKER = 'cursor-name-backup.json'

/**
 * What the command is doing on this run.
 * `dry-run` only reports. `apply` edits. `restore` copies the newest backup back.
 */
export type PatchMode = 'dry-run' | 'apply' | 'restore'

/** One file the scan would change, or did change. `path` is absolute. */
export type FileChange = {
  path: string
  replacements: number
}

/**
 * Result of {@link runPatch}.
 * `backupDir` is set only when this run wrote a backup.
 * `resigned` is true only when the re-sign command finished.
 */
export type PatchReport = {
  appPath: string
  mode: PatchMode
  backupDir: string | null
  changes: FileChange[]
  resigned: boolean
}

/**
 * Re-signs the outer app after a content edit.
 * Tests pass a fake. The CLI passes {@link realResign}.
 *
 * @param appPath - Absolute path of the `.app` bundle.
 */
export type Resign = (appPath: string) => Promise<void>

/** Inputs for {@link runPatch}. The CLI builds this with {@link optionsFromArgv}. */
export type RunOptions = {
  appPath: string
  mode: PatchMode
  yes: boolean
  /** When set, `apply` and `restore` throw unless `yes` is true and the resolved app path equals this path. */
  requireYesFor?: string
  /** Override for tests. The CLI uses `~/Library/Application Support/cursor-name/backups`. */
  backupRoot?: string
  resign?: Resign
}

type PlannedChange = FileChange & {
  next: Buffer
  previous: Buffer
}

type BackupMarker = {
  appPath: string
  files: string[]
}

/**
 * Default folder that holds one directory per successful backup.
 * The CLI uses this when {@link RunOptions.backupRoot} is omitted.
 *
 * @returns Absolute backup root for the current user.
 */
export function defaultBackupRoot(): string {
  return path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'cursor-name',
    'backups',
  )
}

/**
 * Reads CLI flags into {@link RunOptions}.
 * Called by {@link main} before {@link runPatch}.
 *
 * @param argv - Arguments after the node binary and script path.
 * @returns Options for one run. `requireYesFor` is always {@link LIVE_APP_PATH}.
 * @throws When a flag is unknown, `--app` has no path, or both mode flags are set.
 *
 * @example
 * ```ts
 * const options = optionsFromArgv(["--dry-run"])
 * ```
 */
export function optionsFromArgv(argv: string[]): RunOptions {
  let appPath = LIVE_APP_PATH
  let mode: PatchMode = 'apply'
  let yes = false
  let sawDryRun = false
  let sawRestore = false

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]

    // Mode flags are exclusive. A later check rejects both.
    if (argument === '--dry-run') {
      sawDryRun = true
      mode = 'dry-run'
      continue
    }
    if (argument === '--restore') {
      sawRestore = true
      mode = 'restore'
      continue
    }
    if (argument === '--yes') {
      yes = true
      continue
    }
    if (argument === '--help' || argument === '-h') {
      throw new Error('HELP')
    }
    if (argument === '--app') {
      const next = argv[index + 1]
      if (next === undefined || next.startsWith('--')) {
        throw new Error('--app needs a path')
      }
      appPath = next
      index += 1
      continue
    }

    throw new Error(`Unknown argument ${argument}`)
  }

  if (sawDryRun && sawRestore) {
    throw new Error('Use either --dry-run or --restore')
  }

  return {
    appPath,
    mode,
    yes,
    requireYesFor: LIVE_APP_PATH,
  }
}

/**
 * Edits a bundle, reports a dry run, or restores a backup.
 * The CLI calls this once per process. Tests call it with a fake {@link Resign}.
 *
 * @param options - App path, mode, and optional test doubles.
 * @returns The files touched and whether the bundle was re-signed.
 * @throws When the path is not a bundle, `--yes` is missing for the guarded path, re-sign fails, or restore has no backup.
 *
 * @example
 * ```ts
 * await runPatch({ appPath: "/tmp/Example.app", mode: "dry-run", yes: false, resign: async () => {} })
 * ```
 */
export async function runPatch(options: RunOptions): Promise<PatchReport> {
  const appPath = path.resolve(options.appPath)
  await assertBundle(appPath)

  const resign = options.resign ?? realResign
  const backupRoot = options.backupRoot ?? defaultBackupRoot()

  if (options.mode === 'restore') {
    return restoreApp(appPath, options, backupRoot, resign)
  }

  const planned = await collectChanges(appPath)
  const changes = planned.map((change) => ({
    path: change.path,
    replacements: change.replacements,
  }))

  // A dry run and a bundle that already says Cursor both leave the signature alone.
  if (options.mode === 'dry-run' || planned.length === 0) {
    return {
      appPath,
      mode: options.mode,
      backupDir: null,
      changes,
      resigned: false,
    }
  }

  assertYes(appPath, options)
  const backupDir = await writeBackup(appPath, backupRoot, planned)
  await writeChanges(planned)

  try {
    await resign(appPath)
  } catch (error) {
    await writePrevious(planned)
    throw error
  }

  return {
    appPath,
    mode: 'apply',
    backupDir,
    changes,
    resigned: true,
  }
}

/** Hardened Runtime entitlement that allows a binary to load code signed by another team. */
export const DISABLE_LIBRARY_VALIDATION =
  'com.apple.security.cs.disable-library-validation'

/**
 * Puts {@link DISABLE_LIBRARY_VALIDATION} on the entitlements the app already has.
 * {@link realResign} calls this before the ad-hoc sign. The main binary's Team ID is unset
 * after that sign, and Electron Framework stays on Cursor's Developer ID. Hardened Runtime
 * aborts at launch with "different Team IDs" unless this entitlement is present.
 *
 * @param entitlementsXml - XML plist from `codesign -d --entitlements :-`. Empty when the app has none.
 * @returns Plist XML that includes {@link DISABLE_LIBRARY_VALIDATION} and the previous keys.
 *
 * @example
 * ```ts
 * const plist = entitlementsAllowingMismatchedTeams(
 *   `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>`,
 * )
 * ```
 */
export function entitlementsAllowingMismatchedTeams(
  entitlementsXml: string,
): string {
  const entry = `<key>${DISABLE_LIBRARY_VALIDATION}</key><true/>`
  // A present key whose value is false still aborts at launch. Flip that value.
  if (entitlementIsTrue(entitlementsXml, DISABLE_LIBRARY_VALIDATION)) {
    return entitlementsXml
  }
  const falseValue = new RegExp(
    `(<key>\\s*${escapeRegExp(DISABLE_LIBRARY_VALIDATION)}\\s*</key>\\s*)<false\\s*(?:/>|>\\s*</false>)`,
  )
  if (falseValue.test(entitlementsXml)) {
    return entitlementsXml.replace(falseValue, '$1<true/>')
  }

  const dictEnd = entitlementsXml.lastIndexOf('</dict>')
  const hasPlist =
    entitlementsXml.includes('<?xml') || entitlementsXml.includes('<plist')
  // codesign prints a full plist when the app already has entitlements. Insert before the root </dict>.
  if (dictEnd !== -1 && hasPlist) {
    return (
      entitlementsXml.slice(0, dictEnd) + entry + entitlementsXml.slice(dictEnd)
    )
  }

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0"><dict>${entry}</dict></plist>`,
    ``,
  ].join('\n')
}

/**
 * Arguments for the outer-bundle ad-hoc sign.
 * {@link realResign} uses this. There is no `--deep` flag, so Electron Framework keeps its Developer ID.
 *
 * @param appPath - Absolute `.app` path.
 * @param entitlementsPath - Plist that already includes {@link DISABLE_LIBRARY_VALIDATION}.
 * @returns The `codesign` argument list, excluding the `codesign` binary itself.
 */
export function adHocSignArguments(
  appPath: string,
  entitlementsPath: string,
): string[] {
  return [
    '--force',
    '--sign',
    '-',
    '--options',
    'runtime',
    '--identifier',
    BUNDLE_ID,
    '--entitlements',
    entitlementsPath,
    appPath,
  ]
}

/**
 * Team ID printed by `codesign -dv`. `not set` is the empty team of an ad-hoc signature.
 * {@link launchAbortsOnElectronFramework} compares the result with Electron Framework's team.
 *
 * @param display - Combined `codesign -dv` text.
 * @returns The team id, or an empty string when the signature has none.
 *
 * @example
 * ```ts
 * teamIdFromCodesignDisplay("TeamIdentifier=not set")
 * ```
 */
export function teamIdFromCodesignDisplay(display: string): string {
  const match = display.match(/^TeamIdentifier=(.*)$/m)
  if (match === null) {
    return ''
  }
  const value = match[1].trim()
  // Ad-hoc signatures print this exact phrase. It is not a team.
  if (value === 'not set') {
    return ''
  }
  return value
}

/**
 * Whether dyld will SIGABRT while loading Electron Framework.
 * Called after {@link realResign}. `codesign --verify --deep --strict` stays green for this crash,
 * because the framework signature is valid and only the Team IDs differ.
 *
 * @param mainTeamId - Team of `Contents/MacOS/Cursor` after the ad-hoc sign. Empty for ad-hoc.
 * @param frameworkTeamId - Team of Electron Framework, or null when that framework is not in the bundle.
 * @param entitlementsXml - Entitlements embedded in the main executable.
 * @returns True when launch hits `different Team IDs` and the library-validation entitlement is not true.
 */
export function launchAbortsOnElectronFramework(
  mainTeamId: string,
  frameworkTeamId: string | null,
  entitlementsXml: string,
): boolean {
  // No Electron Framework means this launch path cannot hit the mismatch.
  if (frameworkTeamId === null) {
    return false
  }
  // The original Developer ID app loads the framework because both teams match.
  if (mainTeamId === frameworkTeamId) {
    return false
  }
  return !entitlementIsTrue(entitlementsXml, DISABLE_LIBRARY_VALIDATION)
}

/**
 * True when `key` is followed by a true boolean in an entitlements plist.
 * {@link entitlementsAllowingMismatchedTeams} and {@link launchAbortsOnElectronFramework} both use this.
 *
 * @param xml - Entitlements plist text.
 * @param key - Entitlement key, such as {@link DISABLE_LIBRARY_VALIDATION}.
 * @returns Whether that key's value is true.
 */
export function entitlementIsTrue(xml: string, key: string): boolean {
  const pattern = new RegExp(
    `<key>\\s*${escapeRegExp(key)}\\s*</key>\\s*<true\\s*(?:/>|>\\s*</true>)`,
  )
  return pattern.test(xml)
}

/** Escapes a literal entitlement key for the plist matchers above. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Re-signs the outer bundle ad-hoc and allows Cursor's Developer ID frameworks to load.
 * Called only from {@link runPatch} when the CLI does not inject a fake.
 *
 * @param appPath - Absolute `.app` path whose resources were just edited.
 * @throws When entitlements cannot be read, signing fails, verify fails, or the Team ID mismatch would still abort launch.
 *
 * @example
 * ```ts
 * await realResign("/Applications/Cursor.app")
 * ```
 */
export async function realResign(appPath: string): Promise<void> {
  const listed = await execFileAsync(
    'codesign',
    ['-d', '--entitlements', ':-', appPath],
    {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    },
  )
  // Ad-hoc main binary has no Team ID. Electron Framework keeps team VDXQ22DGB9.
  const entitlements = entitlementsAllowingMismatchedTeams(
    entitlementsXmlFromCodesign(listed),
  )
  const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'cursor-ever-entitlements-'),
  )

  try {
    const entitlementsPath = path.join(temporaryDirectory, 'entitlements.plist')
    await fs.writeFile(entitlementsPath, entitlements)
    await execFileAsync(
      'codesign',
      adHocSignArguments(appPath, entitlementsPath),
      {
        maxBuffer: 10 * 1024 * 1024,
      },
    )
    // The seal can be valid while dyld still aborts on the Team ID mismatch.
    await execFileAsync('codesign', ['--verify', '--strict', appPath], {
      maxBuffer: 10 * 1024 * 1024,
    })
    await assertElectronFrameworkWillLoad(appPath)
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true })
  }
}

/**
 * Plist text from `codesign -d --entitlements :-`.
 * Some codesign builds write the plist to stderr. {@link realResign} uses whichever stream has it.
 *
 * @param result - stdout and stderr from codesign.
 * @returns The plist text, or stdout when neither stream has one.
 */
export function entitlementsXmlFromCodesign(result: {
  stdout: string
  stderr: string
}): string {
  if (result.stdout.includes('<plist') || result.stdout.includes('<?xml')) {
    return result.stdout
  }
  if (result.stderr.includes('<plist') || result.stderr.includes('<?xml')) {
    return result.stderr
  }
  return result.stdout
}

const ELECTRON_FRAMEWORK = path.join(
  'Contents',
  'Frameworks',
  'Electron Framework.framework',
)

/**
 * Throws when the signed bundle would still SIGABRT loading Electron Framework.
 * {@link realResign} calls this after `codesign --verify`, which does not compare Team IDs.
 *
 * @param appPath - Bundle that was just ad-hoc signed.
 * @throws When the main team and Electron Framework's team differ and library validation is still on.
 */
async function assertElectronFrameworkWillLoad(appPath: string): Promise<void> {
  const listed = await execFileAsync(
    'codesign',
    ['-d', '--entitlements', ':-', appPath],
    {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    },
  )
  const frameworkPath = path.join(appPath, ELECTRON_FRAMEWORK)
  let frameworkTeamId: string | null = null
  try {
    await fs.stat(frameworkPath)
    frameworkTeamId = await readTeamId(frameworkPath)
  } catch (error) {
    const code =
      error instanceof Error && 'code' in error ? error.code : undefined
    // A fixture without the framework cannot hit the Cursor launch crash.
    if (code !== 'ENOENT') {
      throw error
    }
  }

  const mainTeamId = await readTeamId(appPath)
  const entitlementsXml = entitlementsXmlFromCodesign(listed)
  if (
    !launchAbortsOnElectronFramework(
      mainTeamId,
      frameworkTeamId,
      entitlementsXml,
    )
  ) {
    return
  }

  throw new Error(
    `Refusing the ad-hoc signature. Electron Framework team ${frameworkTeamId} does not match the main binary, and ${DISABLE_LIBRARY_VALIDATION} is not set. codesign --verify does not catch this, and launch aborts with SIGABRT.`,
  )
}

/**
 * Team ID of a signed path. `codesign -dv` writes it to stderr.
 * {@link assertElectronFrameworkWillLoad} calls this for the app and for Electron Framework.
 *
 * @param target - Executable, framework, or `.app` bundle.
 * @returns Team ID, or an empty string for an ad-hoc signature.
 */
async function readTeamId(target: string): Promise<string> {
  const display = await execFileAsync('codesign', ['-dv', target], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  })
  return teamIdFromCodesignDisplay(`${display.stdout}\n${display.stderr}`)
}

/**
 * Prints usage, or runs one patch and prints the report.
 * The process entry calls this. Tests do not.
 *
 * @param argv - CLI arguments, without `node` or the script path.
 */
export async function main(argv: string[]): Promise<void> {
  let options: RunOptions
  try {
    options = optionsFromArgv(argv)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message === 'HELP') {
      console.log(usageText())
      return
    }
    console.error(message)
    console.error(usageText())
    process.exitCode = 1
    return
  }

  if (options.mode !== 'dry-run') {
    console.log(signatureWarning())
  }

  const report = await runPatch(options)
  console.log(formatReport(report))
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isMain) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}

async function restoreApp(
  appPath: string,
  options: RunOptions,
  backupRoot: string,
  resign: Resign,
): Promise<PatchReport> {
  const found = await newestBackup(backupRoot, appPath)
  if (found === null) {
    throw new Error(`No backup for ${appPath}`)
  }

  const planned: PlannedChange[] = []
  for (const relativePath of found.marker.files) {
    const target = path.join(appPath, relativePath)
    const previous = await fs.readFile(target)
    const next = await fs.readFile(path.join(found.directory, relativePath))

    // A second restore sees the backup bytes already in place and does no work.
    if (previous.equals(next)) {
      continue
    }

    planned.push({
      path: target,
      replacements: 0,
      previous,
      next,
    })
  }

  if (planned.length === 0) {
    return {
      appPath,
      mode: 'restore',
      backupDir: found.directory,
      changes: [],
      resigned: false,
    }
  }

  assertYes(appPath, options)
  await writeChanges(planned)

  try {
    await resign(appPath)
  } catch (error) {
    await writePrevious(planned)
    throw error
  }

  return {
    appPath,
    mode: 'restore',
    backupDir: found.directory,
    changes: planned.map((change) => ({
      path: change.path,
      replacements: change.replacements,
    })),
    resigned: true,
  }
}

async function collectChanges(appPath: string): Promise<PlannedChange[]> {
  const planned: PlannedChange[] = []

  for await (const filePath of walkFiles(appPath)) {
    const extension = path.extname(filePath)
    if (!TEXT_EXTENSIONS.has(extension)) {
      continue
    }

    const previous = await fs.readFile(filePath)

    // A NUL means the file is binary. The display string in those files is left alone.
    if (previous.includes(0)) {
      continue
    }

    const text = previous.toString('utf8')
    const replacements = text.split(DISPLAY_FROM).length - 1
    if (replacements === 0) {
      continue
    }

    planned.push({
      path: filePath,
      replacements,
      previous,
      next: Buffer.from(text.replaceAll(DISPLAY_FROM, DISPLAY_TO)),
    })
  }

  return planned
}

async function* walkFiles(appPath: string): AsyncGenerator<string> {
  const pending = [appPath]

  while (pending.length > 0) {
    const directory = pending.pop()
    if (directory === undefined) {
      continue
    }

    const entries = await fs.readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name)

      // A symlink can point outside the bundle. Skip every symlink so the walk stays inside.
      if (entry.isSymbolicLink()) {
        continue
      }
      if (entry.isDirectory()) {
        pending.push(fullPath)
        continue
      }
      if (entry.isFile()) {
        yield fullPath
      }
    }
  }
}

async function writeBackup(
  appPath: string,
  backupRoot: string,
  planned: PlannedChange[],
): Promise<string> {
  const backupDir = path.join(backupRoot, backupTimestamp())
  const relativePaths: string[] = []

  for (const change of planned) {
    const relativePath = path.relative(appPath, change.path)
    relativePaths.push(relativePath)
    await writeAtomic(path.join(backupDir, relativePath), change.previous)
  }

  const marker: BackupMarker = {
    appPath,
    files: relativePaths,
  }

  // The marker is last. A crash before this line leaves a directory restore will ignore.
  await writeAtomic(
    path.join(backupDir, BACKUP_MARKER),
    Buffer.from(`${JSON.stringify(marker)}\n`),
  )
  return backupDir
}

async function writeChanges(planned: PlannedChange[]): Promise<void> {
  for (const change of planned) {
    await writeAtomic(change.path, change.next)
  }
}

async function writePrevious(planned: PlannedChange[]): Promise<void> {
  for (const change of planned) {
    await writeAtomic(change.path, change.previous)
  }
}

async function writeAtomic(target: string, data: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.cursor-ever.tmp`
  const handle = await fs.open(temporary, 'w')

  try {
    await handle.write(data)
    await handle.sync()
  } catch (error) {
    await handle.close()
    await fs.rm(temporary, { force: true })
    throw error
  }

  await handle.close()
  await fs.rename(temporary, target)
}

async function newestBackup(
  backupRoot: string,
  appPath: string,
): Promise<{ directory: string; marker: BackupMarker } | null> {
  let names: string[]
  try {
    names = await fs.readdir(backupRoot)
  } catch (error) {
    const code =
      error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') {
      return null
    }
    throw error
  }

  const matches: { directory: string; marker: BackupMarker }[] = []
  for (const name of names) {
    const directory = path.join(backupRoot, name)
    const markerPath = path.join(directory, BACKUP_MARKER)

    let raw: string
    try {
      raw = await fs.readFile(markerPath, 'utf8')
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error ? error.code : undefined
      // A directory without a marker is an unfinished backup.
      if (code === 'ENOENT') {
        continue
      }
      throw error
    }

    const marker = JSON.parse(raw) as BackupMarker
    if (marker.appPath !== appPath) {
      continue
    }
    matches.push({ directory, marker })
  }

  matches.sort((left, right) => right.directory.localeCompare(left.directory))
  return matches[0] ?? null
}

function backupTimestamp(): string {
  return new Date().toISOString().replaceAll(':', '-')
}

async function assertBundle(appPath: string): Promise<void> {
  try {
    const info = await fs.stat(path.join(appPath, 'Contents', 'Info.plist'))
    if (!info.isFile()) {
      throw new Error(`Not an app bundle: ${appPath}`)
    }
  } catch (error) {
    const code =
      error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') {
      throw new Error(`Not an app bundle: ${appPath}`)
    }
    throw error
  }
}

function assertYes(appPath: string, options: RunOptions): void {
  if (options.requireYesFor === undefined) {
    return
  }
  if (path.resolve(options.requireYesFor) !== appPath) {
    return
  }
  if (options.yes) {
    return
  }
  throw new Error(`Refusing to modify ${appPath} without --yes`)
}

function signatureWarning(): string {
  return [
    'This replaces the Developer ID signature with an ad-hoc signature.',
    'macOS will forget Accessibility and other permissions for this app.',
    'The original signature comes back only if you reinstall Cursor.',
  ].join('\n')
}

function usageText(): string {
  return [
    'Usage: node src/cursor-name.ts [--app <path>] [--dry-run | --restore] [--yes]',
    '',
    'Replaces the display text Grok Build with Cursor inside a macOS app bundle.',
    'The default app is /Applications/Cursor.app and that path requires --yes.',
    'Quit Cursor before an apply. Then grant permissions again on the next launch.',
  ].join('\n')
}

function formatReport(report: PatchReport): string {
  const replacements = report.changes.reduce(
    (sum, change) => sum + change.replacements,
    0,
  )
  const lines = [
    `${report.mode}: ${report.changes.length} files, ${replacements} replacements, resigned ${report.resigned}`,
  ]

  for (const change of report.changes) {
    lines.push(`${change.replacements}\t${change.path}`)
  }
  if (report.backupDir !== null) {
    lines.push(`backup\t${report.backupDir}`)
  }
  return lines.join('\n')
}
