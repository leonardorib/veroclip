/**
 * Everything the main process needs, created once after `app` is ready. The app and
 * the dev CLI share it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pickUiLanguage, type UiLanguage } from '@veroclip/i18n'
import { app } from 'electron'
import { ConsoleSink, type Logger, LogHub, RotatingFileSink } from './logging/logger'
import { Scrubber } from './logging/scrub'
import { type AppPaths, resolveAppPaths } from './paths'
import { SecretStore } from './secrets'
import { SettingsStore } from './settings-store'
import { isDiskFullError, type OpenedDatabase, openDatabase } from './storage/db'
import { ProjectStore } from './storage/projects'

export interface MainContext {
  paths: AppPaths
  hub: LogHub
  log: Logger
  scrubber: Scrubber
  database: OpenedDatabase
  settings: SettingsStore
  secrets: SecretStore
  projects: ProjectStore
  isTest: boolean
  osLocale(): string
  uiLanguage(): Promise<UiLanguage>
}

export function isTestRun(): boolean {
  return process.env.VEROCLIP_TEST === '1'
}

/**
 * Must run before `app.whenReady()`: isolates Chromium's profile in tests. Resolved like
 * paths.ts resolves it: `app.setPath` throws on a relative path, and the app quit at start.
 */
export function preparePathsEarly(): void {
  const dir = process.env.VEROCLIP_DATA_DIR
  if (dir) app.setPath('userData', path.join(path.resolve(dir), 'chromium'))
}

export async function createContext(options: { console: boolean }): Promise<MainContext> {
  const paths = resolveAppPaths({
    platform: process.platform,
    arch: process.arch,
    env: process.env,
    userData: app.getPath('userData'),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  })
  for (const dir of [
    paths.dataRoot,
    paths.projectsRoot,
    paths.modelsRoot,
    paths.logsRoot,
    paths.tmpRoot,
  ]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const scrubber = new Scrubber(os.homedir())
  const hub = new LogHub(scrubber)
  hub.addSink(new RotatingFileSink(paths.logsRoot, 'main'))
  if (options.console || !app.isPackaged)
    hub.addSink(new ConsoleSink(options.console ? 'info' : 'warn'))
  const log = hub.logger('main')

  const database = openDatabase(paths.dbFile)
  const settings = new SettingsStore(database.db)
  const secrets = new SecretStore(path.join(paths.dataRoot, 'Secrets'))
  const projects = new ProjectStore(
    database.db,
    paths.projectsRoot,
    log.child('projects'),
    (id, rel) => `veroclip-media://project/${id}/${rel}`,
  )
  if (database.fresh) {
    const r = await projects.rebuildIndex()
    log.info('rebuilt the project index', r)
  }

  const osLocale = () =>
    process.env.VEROCLIP_OS_LOCALE ??
    app.getPreferredSystemLanguages()[0] ??
    app.getLocale() ??
    'en'
  const uiLanguage = async (): Promise<UiLanguage> => {
    const s = await settings.get()
    return s.uiLanguage === 'system' ? pickUiLanguage(osLocale()) : s.uiLanguage
  }

  return {
    paths,
    hub,
    log,
    scrubber,
    database,
    settings,
    secrets,
    projects,
    isTest: isTestRun(),
    osLocale,
    uiLanguage,
  }
}

/**
 * Why startup failed, as an error code for the user. A completely full disk often shows
 * up as "unable to open database file" (SQLite can't create its WAL files), so free
 * space on the data folder is checked too.
 */
export async function startupErrorCode(err: unknown): Promise<'diskFull' | 'generic'> {
  if (isDiskFullError(err)) return 'diskFull'
  try {
    const paths = resolveAppPaths({
      platform: process.platform,
      arch: process.arch,
      env: process.env,
      userData: app.getPath('userData'),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    })
    const st = await fs.promises.statfs(paths.dataRoot)
    if (Number(st.bavail) * Number(st.bsize) < 64 * 1024 * 1024) return 'diskFull'
  } catch {
    // Can't tell; fall through.
  }
  return 'generic'
}
