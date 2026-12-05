/** The bridge handlers: the main-process side of every channel in shared/ipc.ts. */
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import { defaultModelFor, MODEL_PRESETS } from '@veroclip/clip-finder'
import { LayoutFileSchema, TranscriptSchema } from '@veroclip/core'
import { app, type BrowserWindow, dialog, nativeTheme, shell } from 'electron'
import { ClipReplanner } from './analysis/replan'
import type { MainContext } from './context'
import {
  buildDiagnosticsZip,
  collectSystemInfo,
  diagnosticsFileName,
  freeDiskBytes,
} from './diagnostics'
import type { ExportManager } from './export/manager'
import type { Handlers } from './ipc/dispatch'
import { broadcast } from './ipc/register'
import { PENDING_HASH } from './jobs/app-stages'
import type { JobQueue } from './jobs/queue'
import type { LinkToolsService } from './link-tools/service'
import { wavePeaks } from './media/waveform'
import { normalizeLinkUrl } from './media/ytdlp'
import type { ModelsService } from './models-service'
import { runnerFromSettings } from './pipeline/find-clips-stage'
import { findMoreClips } from './pipeline/find-more'
import { importLocalFile } from './pipeline/import'
import { linkToolsAvailable } from './pipeline/import-link'
import { mediaTools } from './pipeline/media'
import { createSampleRunner } from './pipeline/sample-runner'
import { type CardCaptions, cardCaptions } from './render/clip-captions'
import { aiKeyName } from './secrets'
import { readJson } from './storage/atomic'
import { ClipEdits } from './storage/clip-edits'
import { FramingFileSchema, projectFile } from './storage/project-files'
import { newProjectId } from './storage/projects'
import { sttHandlers } from './stt-handlers'
import { translate } from './translate'

export const VIDEO_EXTENSIONS = [
  'mp4',
  'mov',
  'm4v',
  'mkv',
  'webm',
  'avi',
  'mts',
  'm2ts',
  'ts',
  'wmv',
  'flv',
  'mpg',
  'mpeg',
  '3gp',
  'mxf',
]

export function createHandlers(
  ctx: MainContext,
  getWindow: () => BrowserWindow | null,
  queue: JobQueue,
  exports: ExportManager,
  models: ModelsService,
  linkTools: LinkToolsService,
): Handlers {
  const rendererLog = ctx.hub.logger('renderer')
  const clipEdits = new ClipEdits(ctx.projects)
  const replanner = new ClipReplanner(ctx)
  // Every settings change reaches the renderer, including the app's own records (D-025).
  ctx.settings.onChange((next) => broadcast('settings:changed', next))
  return {
    ...sttHandlers(ctx),
    'app:info': async () => ({
      version: __APP_VERSION__,
      buildDate: __BUILD_DATE__,
      platform: process.platform,
      arch: process.arch,
      uiLanguage: await ctx.uiLanguage(),
      osLocale: ctx.osLocale(),
      isPackaged: app.isPackaged,
      isTest: ctx.isTest,
      defaultExportFolder: path.join(app.getPath('videos'), 'VeroClip'),
    }),
    'app:openNotices': async () => {
      const file = ctx.paths.noticesFile
      if (!fs.existsSync(file)) return false
      // Tests check the file is there without opening an editor on the machine.
      return ctx.isTest || (await shell.openPath(file)) === ''
    },
    'settings:get': () => ctx.settings.get(),
    'settings:update': async (patch) => {
      const next = await ctx.settings.update(patch)
      nativeTheme.themeSource = next.theme
      return next
    },
    'projects:list': () => ctx.projects.list(),
    'projects:get': ({ id }) => ctx.projects.get(id),
    'projects:clips': ({ id }) => ctx.projects.clips(id),
    'projects:importFile': async ({ path: file, language, range }) => {
      const { id } = await importLocalFile(ctx, { file, language, range: range ?? null })
      await ctx.settings.update({ defaultVideoLanguage: language })
      await queue.enqueue(id)
      broadcast('projects:changed', undefined)
      const summary = await ctx.projects.get(id)
      if (!summary) throw new Error('import did not index the project')
      return summary
    },
    'projects:importLink': async ({ url, language }) => {
      const settings = await ctx.settings.get()
      if (!settings.linkRightsConfirmed)
        throw new AppError('notAllowed', 'link rights not confirmed')
      const normalized = normalizeLinkUrl(url)
      // Before any project exists: the renderer offers the add-on and tries again (D-028).
      if (!(await linkToolsAvailable(ctx))) throw new AppError('linkToolsMissing')
      const id = newProjectId()
      // A placeholder until the download finishes; the download stage writes the real manifest.
      await ctx.projects.create({
        schemaVersion: 1,
        id,
        name: normalized,
        createdAt: new Date().toISOString(),
        language,
        source: { kind: 'link', path: '', url: normalized, hash: PENDING_HASH, sizeBytes: 0 },
      })
      await ctx.settings.update({ defaultVideoLanguage: language })
      await queue.enqueue(id)
      broadcast('projects:changed', undefined)
      const summary = await ctx.projects.get(id)
      if (!summary) throw new Error('link import did not index the project')
      return summary
    },
    'projects:findMore': async ({ id }) => {
      const runner =
        ctx.isTest && process.env.VEROCLIP_SAMPLE_AI === '1'
          ? createSampleRunner()
          : await runnerFromSettings(ctx, ctx.secrets)
      const added = await findMoreClips(ctx, clipEdits, id, runner)
      broadcast('projects:changed', undefined)
      return added
    },
    'projects:cancel': async ({ id }) => {
      await queue.cancel(id)
      broadcast('projects:changed', undefined)
    },
    'projects:retry': async ({ id }) => {
      await queue.enqueue(id)
      broadcast('projects:changed', undefined)
    },
    'projects:rename': async ({ id, name }) => {
      const s = await ctx.projects.rename(id, name)
      broadcast('projects:changed', undefined)
      return s
    },
    'projects:delete': async ({ id }) => {
      await queue.cancel(id)
      await ctx.projects.delete(id)
      broadcast('projects:changed', undefined)
    },
    'projects:showInFolder': async ({ id }) => {
      shell.showItemInFolder(projectFile(ctx.projects.folderOf(id), 'manifest'))
    },
    'clips:editorData': ({ projectId, clipId }) => clipEdits.editorData(projectId, clipId),
    'clips:update': ({ projectId, clipId, patch }) =>
      clipEdits.updateClip(projectId, clipId, patch),
    'clips:setLayout': async ({ projectId, clipId, layout }) => {
      await clipEdits.setLayout(projectId, clipId, layout)
    },
    'clips:replan': (req) => replanner.replan(req),
    // Both change the clip count: re-index so the Clips screen refetches.
    'clips:duplicate': async ({ projectId, clipId, title }) => {
      const copy = await clipEdits.duplicateClip(projectId, clipId, title)
      await ctx.projects.index(projectId)
      broadcast('projects:changed', undefined)
      return copy
    },
    'clips:delete': async ({ projectId, clipId }) => {
      await clipEdits.deleteClip(projectId, clipId)
      await ctx.projects.index(projectId)
      broadcast('projects:changed', undefined)
    },
    'clips:wordOffset': async ({ projectId, clipId }) => {
      // EditorData.words is a window of the transcript; text edits are keyed by the full
      // transcript's word index, so the editor needs where that window starts.
      const data = await clipEdits.editorData(projectId, clipId)
      const first = data.words[0]
      if (!first) return 0
      const file = projectFile(ctx.projects.folderOf(projectId), 'transcript')
      const transcript = await readJson(file, TranscriptSchema).catch(() => null)
      const i =
        transcript?.words.findIndex(
          (w) => w.start === first.start && w.end === first.end && w.text === first.text,
        ) ?? -1
      return Math.max(0, i)
    },
    'projects:clipPreviews': async ({ id }) => {
      const manifest = await ctx.projects.manifest(id)
      const file = projectFile(ctx.projects.folderOf(id), 'layout')
      const layouts = await readJson(file, LayoutFileSchema).catch(() => null)
      const m = manifest.media
      // The card's transcript: every kept word of each clip (it shows a few lines, and
      // "Show more" shows the rest).
      const folder = ctx.projects.folderOf(id)
      const transcript = await readJson(projectFile(folder, 'transcript'), TranscriptSchema).catch(
        () => null,
      )
      const clips = await ctx.projects.clips(id)
      const texts: Record<string, string> = {}
      // The captions the export will burn in, in the clip's format.
      const captions: Record<string, CardCaptions> = {}
      if (transcript && clips) {
        for (const c of clips.clips) {
          const kept = transcript.words.filter((w) =>
            c.ranges.some(([s, e]) => w.start >= s && w.start < e),
          )
          texts[c.id] = kept.map((w) => w.text.trim()).join(' ')
          const aspect = layouts?.clips[c.id]?.aspect ?? '9:16'
          const cc = cardCaptions(c, transcript.words, aspect)
          if (cc) captions[c.id] = cc
        }
      }
      const framingFile = await readJson(projectFile(folder, 'framing'), FramingFileSchema).catch(
        () => null,
      )
      const exists = new Set(clips?.clips.map((c) => c.id) ?? [])
      const framing = {
        tooSlow: framingFile?.tooSlow.filter((id) => exists.has(id)).length ?? 0,
        failed: framingFile?.failed.filter((id) => exists.has(id)).length ?? 0,
      }
      return {
        media: m ? { width: m.width, height: m.height, fps: m.fps } : null,
        layouts: layouts?.clips ?? {},
        texts,
        captions,
        framing,
      }
    },
    'media:waveform': async ({ projectId, start, end, buckets }) => {
      const wav = projectFile(ctx.projects.folderOf(projectId), 'audio')
      if (!fs.existsSync(wav)) return new Array<number>(buckets).fill(0)
      return wavePeaks(wav, start, end, buckets)
    },
    'ai:setKey': async ({ provider, key }) => {
      await ctx.secrets.set(aiKeyName(provider), key)
      ctx.log.info('AI key saved', { provider })
    },
    'ai:hasKey': ({ provider }) => ctx.secrets.has(aiKeyName(provider)),
    'ai:clearKey': async ({ provider }) => {
      await ctx.secrets.delete(aiKeyName(provider))
    },
    'ai:presets': ({ provider }) => {
      if (provider === 'openrouter') {
        return MODEL_PRESETS.filter((p) => p.openRouterModel).map((p) => ({
          tier: p.tier,
          model: p.openRouterModel!,
        }))
      }
      const fallback = defaultModelFor(provider)
      return MODEL_PRESETS.filter((p) => p.provider === provider).map((p) => ({
        tier: p.tier,
        model: p.model,
        ...(p.model === fallback ? { default: true } : {}),
      }))
    },
    'system:encoder': async () => {
      try {
        const tools = await mediaTools(ctx)
        return { encoder: tools.encoder, ffmpeg: tools.source, problem: null }
      } catch (err) {
        const code = err instanceof AppError ? err.code : null
        const problem = code === 'noEncoder' || code === 'mediaFeaturePackMissing' ? code : null
        return { encoder: null, ffmpeg: null, problem }
      }
    },
    'models:status': () => models.status(),
    'models:download': () => {
      void models.download().catch(() => {})
      return undefined
    },
    'models:cancel': () => {
      models.cancel()
      return undefined
    },
    // The link-import add-on (D-028). Progress arrives as `linkTools:changed` events; each
    // call resolves when its operation ends, or rejects with an actionable error code.
    'linkTools:status': () => linkTools.status(),
    'linkTools:install': async () => {
      await linkTools.install()
    },
    'linkTools:update': () => linkTools.update(),
    'linkTools:remove': async () => {
      await linkTools.remove()
    },
    'linkTools:cancel': () => {
      linkTools.cancel()
      return undefined
    },
    'export:start': async (req) => {
      await ctx.settings.update({ exportFolder: req.folder, exportQuality: req.quality })
      return exports.start(req)
    },
    'export:cancel': ({ id }) => {
      exports.cancel(id)
      return undefined
    },
    'export:showFile': ({ path: file }) => {
      // Only files this session exported can be revealed.
      if (exports.isExportedFile(file)) shell.showItemInFolder(file)
      return undefined
    },
    'dialog:pickVideo': async () => {
      // End-to-end tests can't click native dialogs; in test runs the "picked" file comes from the environment.
      if (ctx.isTest && process.env.VEROCLIP_E2E_PICK_FILE)
        return process.env.VEROCLIP_E2E_PICK_FILE
      const lang = await ctx.uiLanguage()
      const win = getWindow()
      const options: Electron.OpenDialogOptions = {
        title: translate(lang, 'library.chooseFile'),
        properties: ['openFile'],
        filters: [{ name: 'Video', extensions: VIDEO_EXTENSIONS }],
      }
      const r = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    'dialog:pickFolder': async ({ defaultPath }) => {
      if (ctx.isTest && process.env.VEROCLIP_E2E_PICK_FOLDER)
        return process.env.VEROCLIP_E2E_PICK_FOLDER
      const win = getWindow()
      const options: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : undefined,
      }
      const r = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    'diagnostics:export': async () => {
      const settings = await ctx.settings.get()
      await ctx.hub.flush()
      const info = collectSystemInfo({
        app: {
          version: __APP_VERSION__,
          buildDate: __BUILD_DATE__,
          electron: process.versions.electron ?? '',
          chrome: process.versions.chrome ?? '',
          node: process.versions.node,
        },
        installId: settings.installId,
        locale: ctx.osLocale(),
      })
      info.disk = { dataRootFreeBytes: await freeDiskBytes(ctx.paths.dataRoot) }
      info.gpu = await app.getGPUInfo('basic').catch(() => null)
      const zip = await buildDiagnosticsZip(ctx.paths.logsRoot, info)
      const name = diagnosticsFileName()
      let target: string | null
      if (process.env.VEROCLIP_DIAGNOSTICS_DIR) {
        target = path.join(process.env.VEROCLIP_DIAGNOSTICS_DIR, name)
      } else {
        const win = getWindow()
        const options = { defaultPath: path.join(app.getPath('downloads'), name) }
        const r = win
          ? await dialog.showSaveDialog(win, options)
          : await dialog.showSaveDialog(options)
        target = r.canceled ? null : (r.filePath ?? null)
      }
      if (!target) return null
      await fs.promises.writeFile(target, zip)
      ctx.log.info('diagnostics exported')
      if (!ctx.isTest) shell.showItemInFolder(target)
      return target
    },
    'log:renderer': ({ level, message, fields }) => {
      if (level === 'error') rendererLog.error(message, undefined, fields)
      else rendererLog[level](message, fields)
    },
  }
}
