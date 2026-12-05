/**
 * Main process entry. With `--cli`, runs the dev CLI headless and exits; otherwise
 * starts the app.
 */
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_TEMPLATE_ID } from '@veroclip/captions'
import { pickUiLanguage } from '@veroclip/i18n'
import { app, BrowserWindow, dialog, nativeTheme, powerSaveBlocker } from 'electron'
import { runCli } from './cli'
import './cli/link-commands'
import './cli/pipeline-commands'
import './cli/ai-commands'
import './cli/render-commands'
import './cli/transcription'
import './cli/analysis-commands'
import './cli/eval-commands'
import './cli/link-tools-commands'
import { createContext, isTestRun, preparePathsEarly, startupErrorCode } from './context'
import { ExportManager } from './export/manager'
import { createHandlers } from './handlers'
import { serializeError } from './ipc/dispatch'
import { broadcast, registerIpc } from './ipc/register'
import { analyzeFacesStage } from './jobs/analyze-stage'
import { createStagesFor, type StageHooks } from './jobs/app-stages'
import { HeavyLock } from './jobs/heavy-lock'
import { JobQueue } from './jobs/queue'
import { LinkToolsService, linkToolsConfig } from './link-tools/service'
import { registerMediaProtocol } from './media-protocol'
import { ModelsService } from './models-service'
import { forgetYtdlpTools } from './pipeline/import-link'
import { mediaTools } from './pipeline/media'
import { handleAppProtocol, registerPrivilegedSchemes } from './protocols'
import { renderProjectClip } from './render/project'
import { sweepJobFolders } from './storage/projects'
import { translate } from './translate'
import { createMainWindow, isTrustedRendererUrl, rendererDir } from './window'

const cliIndex = process.argv.indexOf('--cli')
const isCli = cliIndex >= 0

preparePathsEarly()
registerPrivilegedSchemes()

/** The dev CLI (never the app) reads dev keys from the repo's git-ignored .env.local (D-024). */
function loadDevEnv(): void {
  if (app.isPackaged) return
  const file = path.resolve(app.getAppPath(), '../../.env.local')
  if (fs.existsSync(file)) process.loadEnvFile(file)
}

async function startCli(): Promise<void> {
  app.dock?.hide()
  loadDevEnv()
  await app.whenReady()
  handleAppProtocol(rendererDir())
  let ctx: Awaited<ReturnType<typeof createContext>>
  try {
    ctx = await createContext({ console: true })
  } catch (err) {
    console.error(`VeroClip could not start: ${String(err)}`)
    console.error(`error-code: ${await startupErrorCode(err)}`)
    app.exit(1)
    return
  }
  await registerMediaProtocol(ctx.paths.projectsRoot)
  let code = 1
  try {
    code = await runCli(ctx, process.argv.slice(cliIndex + 1))
  } catch (err) {
    ctx.log.error('cli command failed', err)
    // A machine-readable line for scripts (scripts/robustness/run.mjs); the log above has the detail.
    const errorCode = serializeError(err).code
    console.error(`error-code: ${errorCode}`)
    if (errorCode === 'linkToolsMissing')
      console.error('Link import needs its add-on: run `pnpm cli link-tools install` (D-028).')
  } finally {
    await ctx.hub.flush()
    ctx.database.close()
  }
  // app.exit() doesn't wait for pending stdout writes (a pipe is asynchronous): a
  // command's JSON report was once lost after a long run.
  await new Promise<void>((resolve) => process.stdout.write('', () => resolve()))
  await new Promise<void>((resolve) => process.stderr.write('', () => resolve()))
  app.exit(code)
}

async function startApp(): Promise<void> {
  if (!isTestRun() && !app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  let mainWindow: BrowserWindow | null = null
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })
  await app.whenReady()
  handleAppProtocol(rendererDir())
  let ctx: Awaited<ReturnType<typeof createContext>>
  try {
    ctx = await createContext({ console: false })
  } catch (err) {
    // No window can open without the data folder: say what happened and what to do
    // next (CLAUDE.md), then quit, instead of hanging with nothing on screen.
    const lang = pickUiLanguage(
      process.env.VEROCLIP_OS_LOCALE ?? app.getPreferredSystemLanguages()[0] ?? app.getLocale(),
    )
    console.error('VeroClip could not start', err)
    dialog.showErrorBox('VeroClip', translate(lang, `errors.${await startupErrorCode(err)}`))
    app.exit(1)
    return
  }
  await registerMediaProtocol(ctx.paths.projectsRoot)
  const settings = await ctx.settings.get()
  nativeTheme.themeSource = settings.theme
  ctx.log.info('app started', {
    version: __APP_VERSION__,
    platform: process.platform,
    arch: process.arch,
  })

  process.on('uncaughtException', (err) => ctx.log.error('uncaught exception', err))
  process.on('unhandledRejection', (err) => ctx.log.error('unhandled rejection', err))

  // Filled in by the transcription, analysis and link-import modules.
  const hooks: StageHooks = { analyzeFaces: analyzeFacesStage(ctx) }
  const lock = new HeavyLock()
  const queue = new JobQueue({
    lock,
    projects: ctx.projects,
    log: ctx.log.child('jobs'),
    stagesFor: createStagesFor(ctx, hooks),
    onProgress: (p) => broadcast('jobs:progress', p),
    onChanged: () => broadcast('projects:changed', undefined),
    keepAwake: () => {
      // Sleep or hibernation mid-job is on the robustness checklist (v0.md §6).
      const blocker = powerSaveBlocker.start('prevent-app-suspension')
      return () => powerSaveBlocker.stop(blocker)
    },
  })

  const models = new ModelsService(ctx, (status) => broadcast('models:changed', status))
  const linkTools = new LinkToolsService(
    { ...linkToolsConfig(ctx.paths.toolsRoot, ctx.isTest), onToolsChanged: forgetYtdlpTools },
    ctx.log.child('link-tools'),
    (status) => broadcast('linkTools:changed', status),
  )
  // Leftovers of a crash mid-install (an interrupted swap, half-built copies).
  void linkTools.init()
  const exports = new ExportManager({
    projects: ctx.projects,
    lock,
    log: ctx.log.child('export'),
    render: (r) => renderProjectClip(ctx, r),
    onUpdate: (job) => broadcast('export:update', job),
    // The same default the editor and the Clips screen's cards use.
    defaultTemplateId: DEFAULT_TEMPLATE_ID,
  })

  registerIpc(
    createHandlers(ctx, () => mainWindow, queue, exports, models, linkTools),
    ctx.log.child('ipc'),
    isTrustedRendererUrl,
  )
  mainWindow = createMainWindow()
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  // Leftovers of a hard kill mid-render (robustness checklist): nothing runs yet.
  void sweepJobFolders(ctx.paths.projectsRoot).catch(() => {})
  // Detect the hardware encoder silently in the background (design.md, First run).
  void mediaTools(ctx).catch((err) => ctx.log.warn('encoder detection failed', {}, err))
  // Screenshot runs show seeded "processing" projects as they are: resuming them would
  // fail at once (their videos don't exist) and show the failed state instead.
  if (!(isTestRun() && process.env.VEROCLIP_TEST_NO_RESUME === '1')) {
    void queue
      .resume()
      .then((ids) => ids.length && ctx.log.info('resumed jobs', { count: ids.length }))
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || isTestRun()) app.quit()
  })
  app.on('before-quit', () => {
    void ctx.hub.flush()
  })
}

void (isCli ? startCli() : startApp())
