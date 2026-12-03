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

/**
 * Designated requirement embedded by {@link adHocSignArguments}.
 * ShipIt copies the running app's designated requirement and checks the downloaded
 * update with `SecStaticCodeCheckValidityWithErrors`. The official build uses this
 * same bundle id. A default ad-hoc requirement is this binary's cdhash, which that
 * update does not have, so the check fails and the menu returns to Check for Updates.
 */
const UPDATE_DESIGNATED_REQUIREMENT = `designated => identifier "${BUNDLE_ID}"`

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

/** Whether a dry run found the supported `Grok Build` rename. */
export type DryRunVerdict = 'ready' | 'unsupported'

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
 * @throws When a flag is unknown, `--app` has no path, or more than one mode flag is set.
 *
 * @example
 * ```ts
 * const options = optionsFromArgv(["--dry-run"])
 * ```
 */
type ArgvState = {
  appPath: string
  mode: PatchMode
  yes: boolean
  sawDryRun: boolean
  sawStart: boolean
  sawRestore: boolean
}

/**
 * Applies one CLI flag to {@link ArgvState}.
 * {@link optionsFromArgv} calls this once per argument.
 *
 * @param state - Flags collected so far. This function writes into it.
 * @param argv - The full argument list.
 * @param index - Index of the argument being read.
 * @returns The index of the last argument consumed.
 * @throws When the flag is unknown, or `--app` has no path.
 */
function applyArgument(
  state: ArgvState,
  argv: string[],
  index: number,
): number {
  const argument = argv[index]
  if (argument === '--dry-run') {
    state.sawDryRun = true
    state.mode = 'dry-run'
    return index
  }
  if (argument === '--start') {
    // --start is apply, and it confirms the live /Applications/Cursor.app path.
    state.sawStart = true
    state.mode = 'apply'
    state.yes = true
    return index
  }
  if (argument === '--restore') {
    state.sawRestore = true
    state.mode = 'restore'
    return index
  }
  if (argument === '--yes') {
    state.yes = true
    return index
  }
  if (argument === '--help' || argument === '-h') {
    throw new Error('HELP')
  }
  if (argument === '--app') {
    return readAppPath(state, argv, index)
  }
  throw new Error(`Unknown argument ${argument}`)
}

/**
 * Reads the path after `--app`.
 * {@link applyArgument} calls this when that flag is present.
 *
 * @param state - Receives the path.
 * @param argv - The full argument list.
 * @param index - Index of `--app`.
 * @returns The index of the path argument.
 * @throws When the next token is missing or is another flag.
 */
function readAppPath(state: ArgvState, argv: string[], index: number): number {
  const next = argv[index + 1]
  if (next === undefined || next.startsWith('--')) {
    throw new Error('--app needs a path')
  }
  state.appPath = next
  return index + 1
}

export function optionsFromArgv(argv: string[]): RunOptions {
  const state: ArgvState = {
    appPath: LIVE_APP_PATH,
    mode: 'apply',
    yes: false,
    sawDryRun: false,
    sawStart: false,
    sawRestore: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    index = applyArgument(state, argv, index)
  }

  const modeCount = [state.sawDryRun, state.sawStart, state.sawRestore].filter(
    (selected) => selected,
  ).length
  // Mode flags are exclusive. The loop records each one before this check.
  if (modeCount > 1) {
    throw new Error('Use only one of --dry-run, --start, or --restore')
  }

  return {
    appPath: state.appPath,
    mode: state.mode,
    yes: state.yes,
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

  if (options.mode === 'dry-run') {
    return {
      appPath,
      mode: options.mode,
      backupDir: null,
      changes,
      resigned: false,
    }
  }

  // The visible name can already be Cursor while ShipIt is still pinned to this binary.
  if (planned.length === 0) {
    return resignWhenUpdateIsPinned(appPath, options, resign)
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
 * `--requirements` replaces the implicit cdhash pin with {@link UPDATE_DESIGNATED_REQUIREMENT}.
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
    '--requirements',
    `=${UPDATE_DESIGNATED_REQUIREMENT}`,
    '--entitlements',
    entitlementsPath,
    appPath,
  ]
}

/**
 * True when `codesign -d -r-` would make ShipIt reject the official update.
 * {@link resignWhenUpdateIsPinned} uses this. The implicit ad-hoc requirement
 * line starts with `# designated => cdhash`.
 *
 * @param codesignOutput - Combined stdout and stderr from `codesign -d -r-`.
 * @returns Whether the designated requirement names `cdhash`.
 *
 * @example
 * ```ts
 * designatedRequirementPinsThisBinary(
 *   '# designated => cdhash H"4847a42f52429aad44a10fe2ddcbb46d03454cca"',
 * )
 * ```
 */
export function designatedRequirementPinsThisBinary(
  codesignOutput: string,
): boolean {
  for (const rawLine of codesignOutput.split('\n')) {
    const line = rawLine.replace(/^#\s*/, '').trim()
    // codesign prints one designated requirement. Later lines are other rules.
    if (!line.startsWith('designated =>')) {
      continue
    }
    return line.includes('cdhash')
  }
  return false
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
/**
 * Team ID of Electron Framework, or null when the bundle does not contain it.
 * {@link assertElectronFrameworkWillLoad} uses null to skip the mismatch check.
 *
 * @param appPath - Absolute `.app` path.
 * @returns The framework team, or null when the framework file is absent.
 */
async function readElectronFrameworkTeam(
  appPath: string,
): Promise<string | null> {
  const frameworkPath = path.join(appPath, ELECTRON_FRAMEWORK)
  try {
    await fs.stat(frameworkPath)
  } catch (error) {
    // A fixture without the framework cannot hit the Cursor launch crash.
    if (nodeErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }
  return readTeamId(frameworkPath)
}

async function assertElectronFrameworkWillLoad(appPath: string): Promise<void> {
  const listed = await execFileAsync(
    'codesign',
    ['-d', '--entitlements', ':-', appPath],
    {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    },
  )
  const frameworkTeamId = await readElectronFrameworkTeam(appPath)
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
  console.log(formatReport(report, stdoutUsesColor()))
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
    const backupFile = path.join(found.directory, relativePath)
    assertInside(appPath, target)
    assertInside(found.directory, backupFile)
    const previous = await fs.readFile(target)
    const next = await fs.readFile(backupFile)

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

    assertInside(appPath, filePath)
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
    const backupFile = path.join(backupDir, relativePath)
    assertInside(backupDir, backupFile)
    assertInside(appPath, change.path)
    await writeAtomic(backupFile, change.previous)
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

/**
 * Rejects a path that can leave its root through `..`.
 * File writes call this before `node:fs` so a backup entry cannot escape the app or backup directory.
 *
 * @param root - Directory the path must stay inside.
 * @param candidate - Path about to be read or written.
 * @throws When the resolved path is outside `root`.
 */
function assertInside(root: string, candidate: string): void {
  const relativePath = path.relative(
    path.resolve(root),
    path.resolve(candidate),
  )
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error(`Refusing a path outside ${root}`)
  }
}

async function writeAtomic(target: string, data: Buffer): Promise<void> {
  if (target.split(path.sep).includes('..')) {
    throw new Error('Refusing a path that contains ..')
  }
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

/**
 * Re-signs when the designated requirement is a cdhash and there is no text left to edit.
 * {@link runPatch} calls this on the second apply. A bundle that is not signed stays unchanged.
 *
 * @param appPath - Absolute `.app` path whose display text is already Cursor.
 * @param options - Same options as {@link runPatch}. `--yes` is still required for the live app.
 * @param resign - Ad-hoc sign. Tests pass a fake.
 * @returns A report with `resigned` true only when the cdhash pin was replaced.
 */
async function resignWhenUpdateIsPinned(
  appPath: string,
  options: RunOptions,
  resign: Resign,
): Promise<PatchReport> {
  const pinned = await designatedRequirementPinsOfficialUpdate(appPath)
  if (!pinned) {
    return {
      appPath,
      mode: 'apply',
      backupDir: null,
      changes: [],
      resigned: false,
    }
  }

  assertYes(appPath, options)
  await resign(appPath)
  return {
    appPath,
    mode: 'apply',
    backupDir: null,
    changes: [],
    resigned: true,
  }
}

/**
 * Reads the designated requirement and reports the ShipIt cdhash pin.
 * {@link resignWhenUpdateIsPinned} calls this. Unsigned fixtures return false.
 *
 * @param appPath - Absolute `.app` path.
 * @returns Whether {@link designatedRequirementPinsThisBinary} matches `codesign -d -r-`.
 * @throws When `codesign` fails for a reason other than a missing binary or an unsigned bundle.
 */
async function designatedRequirementPinsOfficialUpdate(
  appPath: string,
): Promise<boolean> {
  try {
    const listed = await execFileAsync('codesign', ['-d', '-r-', appPath], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    })
    return designatedRequirementPinsThisBinary(
      `${listed.stdout}\n${listed.stderr}`,
    )
  } catch (error) {
    // Linux and Windows have no codesign. An unsigned macOS fixture says "not signed".
    const detail =
      error instanceof Error
        ? `${error.message}\n${'stderr' in error ? String(error.stderr ?? '') : ''}`
        : ''
    if (nodeErrorCode(error) === 'ENOENT' || detail.includes('not signed')) {
      return false
    }
    throw error
  }
}

function nodeErrorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) {
    return undefined
  }
  return String(error.code)
}

/**
 * Reads one backup marker when it belongs to this app.
 * {@link newestBackup} calls this for every directory under the backup root.
 *
 * @param directory - One timestamp directory.
 * @param appPath - App the restore is for.
 * @returns The marker, or null when the directory is unfinished or for another app.
 */
async function readBackupMarker(
  directory: string,
  appPath: string,
): Promise<BackupMarker | null> {
  try {
    const raw = await fs.readFile(path.join(directory, BACKUP_MARKER), 'utf8')
    const marker = JSON.parse(raw) as BackupMarker
    if (marker.appPath !== appPath) {
      return null
    }
    return marker
  } catch (error) {
    // A directory without a marker is an unfinished backup.
    if (nodeErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function newestBackup(
  backupRoot: string,
  appPath: string,
): Promise<{ directory: string; marker: BackupMarker } | null> {
  let names: string[]
  try {
    names = await fs.readdir(backupRoot)
  } catch (error) {
    if (nodeErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }

  const matches: { directory: string; marker: BackupMarker }[] = []
  for (const name of names) {
    const directory = path.join(backupRoot, name)
    const marker = await readBackupMarker(directory, appPath)
    if (marker === null) {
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
    'npx cursor-ever --dry-run',
    'npx cursor-ever --start',
    '',
    'Replaces the display text Grok Build with Cursor inside a macOS app bundle.',
    'Quit Cursor before --start. Then grant permissions again on the next launch.',
    'The default app is /Applications/Cursor.app. --start allows that path.',
    '--yes allows it too. --app <path> chooses a bundle. --restore copies the newest backup back.',
  ].join('\n')
}

/** Next command when a dry run found `Grok Build`. */
export const READY_NEXT_STEP = 'Next: npx cursor-ever --start'

/** Sentence when a dry run found no `Grok Build` text. */
export const UNSUPPORTED_VERSION =
  'cursor-ever does not support this version yet. Wait for an update.'

/**
 * Decides whether this dry run found the supported rename.
 * The dry-run report calls this before {@link dryRunGuidance}.
 *
 * @param changes - Files the scan would edit. Only `replacements` is read.
 * @returns `ready` when the sum of `replacements` is greater than 0, otherwise `unsupported`.
 *
 * @example
 * ```ts
 * dryRunVerdict([{ replacements: 2 }])
 * ```
 */
export function dryRunVerdict(
  changes: { replacements: number }[],
): DryRunVerdict {
  let replacements = 0
  for (const change of changes) {
    replacements += change.replacements
  }
  // No Grok Build text means this Cursor version is outside the rename.
  if (replacements > 0) {
    return 'ready'
  }
  return 'unsupported'
}

/**
 * Returns the one line a dry run shows under the file list.
 * {@link main} appends it. Tests call this directly so they do not need a terminal.
 *
 * @param verdict - Result of {@link dryRunVerdict}.
 * @param color - When true, wrap the line in ANSI green or red.
 * @returns {@link READY_NEXT_STEP} or {@link UNSUPPORTED_VERSION}. ANSI codes are present only when `color` is true.
 *
 * @example
 * ```ts
 * dryRunGuidance("ready", false)
 * ```
 */
export function dryRunGuidance(verdict: DryRunVerdict, color: boolean): string {
  const sentence = verdict === 'ready' ? READY_NEXT_STEP : UNSUPPORTED_VERSION
  if (!color) {
    return sentence
  }
  // Green is the next command. Red is the unsupported version.
  const open = verdict === 'ready' ? '\x1b[32m' : '\x1b[31m'
  return `${open}${sentence}\x1b[0m`
}

function stdoutUsesColor(): boolean {
  // An empty NO_COLOR is still set, so color stays off.
  return process.stdout.isTTY === true && process.env.NO_COLOR === undefined
}

function formatReport(report: PatchReport, color: boolean): string {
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
  // Apply and restore keep their previous report. Only a dry run adds the next step.
  if (report.mode === 'dry-run') {
    lines.push(dryRunGuidance(dryRunVerdict(report.changes), color))
  }
  return lines.join('\n')
}
