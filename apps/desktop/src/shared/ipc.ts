/**
 * The typed bridge between the renderer and the main process (D-019).
 *
 * Every channel declares a zod schema for its input. The main process validates every
 * message against it before running the handler; the renderer gets the types. The
 * renderer has no Node access: files, processes, network calls to AI providers and
 * secrets all live behind these channels.
 */
import {
  AspectIdSchema,
  CaptionSettingsSchema,
  type Clip,
  type ClipLayout,
  ClipLayoutSchema,
  type ClipsFile,
  FocusSchema,
  LayoutKindSchema,
  RangeSchema,
} from '@veroclip/core'
import { z } from 'zod'
import type { ClipPreviewsData, EditorData } from './editor'
import type { ErrorCode } from './errors'
import { AI_PROVIDERS, type Settings, SettingsPatchSchema } from './settings'

/** External pages the app may open (main: shell.openExternal); never a URL from the renderer. */
export const EXTERNAL_LINKS = {
  groqKeys: 'https://console.groq.com/keys',
  groqBilling: 'https://console.groq.com/docs/billing-faqs',
  groqData: 'https://console.groq.com/docs/your-data',
} as const
export type ExternalLink = keyof typeof EXTERNAL_LINKS

/** What a Groq key check learned (D-025). */
export interface SttKeyStatus {
  /** Audio seconds per hour, from Groq's headers (null if it didn't send them). */
  limitAudioSec: number | null
  freePlan: boolean | null
}

/** A transcription estimate before importing (D-025, main: transcription/estimate.ts). */
export interface TranscriptionEstimate {
  engine: 'local' | 'groq'
  seconds: number
  localSeconds: number
  /** With Groq: audio its allowance covers right now. */
  cloudNowSec: number | null
  limitAudioSec: number | null
  freePlan: boolean | null
}

/** Live detail of the transcription stage with Groq (D-025). */
export interface TranscribeDetail {
  cloudSec: number
  localSec: number
  totalSec: number
  notice:
    | {
        kind: 'waiting'
        /** Seconds until Groq resumes, from `at` (epoch ms). */
        seconds: number
        at: number
        limitAudioSec: number | null
        freePlan: boolean | null
      }
    | {
        kind: 'stopped'
        reason: 'unauthorized' | 'spend-cap' | 'daily-limit' | 'offline' | 'failed'
      }
    | null
}

export const ProjectStatusSchema = z.enum(['queued', 'processing', 'ready', 'failed'])
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>

export interface ProjectSummary {
  id: string
  name: string
  createdAt: string
  durationSec: number | null
  sourceKind: 'file' | 'link'
  status: ProjectStatus
  /** The running stage and its progress (0–1) while processing. */
  stage: string | null
  progress: number | null
  /** Error code (see errors.ts) when the status is `failed`. */
  errorCode: string | null
  clipCount: number
  /** A `veroclip-media:` URL, or null before the thumbnail exists. */
  thumbnailUrl: string | null
}

export interface AppInfo {
  version: string
  buildDate: string
  platform: string
  arch: string
  /** The UI language actually in use (after resolving `system`). */
  uiLanguage: 'en' | 'pt-BR'
  /** The OS's preferred language tag, for first-run defaults. */
  osLocale: string
  isPackaged: boolean
  isTest: boolean
  /** Where exports go until the user picks a folder (Videos/VeroClip). */
  defaultExportFolder: string
}

const Id = z.string().min(1).max(100)
const None = z.undefined()

/** Input schemas, by channel. Output types are in `ChannelOutputs`. */
export const channels = {
  'app:info': None,
  'settings:get': None,
  'settings:update': SettingsPatchSchema,
  'projects:list': None,
  'projects:get': z.object({ id: Id }),
  'projects:clips': z.object({ id: Id }),
  'projects:importFile': z.object({
    path: z.string().min(1).max(4096),
    language: z.string().min(2).max(10),
    /** Only this part of the video (D-025). */
    range: z.tuple([z.number().nonnegative(), z.number().nonnegative()]).optional(),
  }),
  /** The duration of a video file, for the estimate before importing (null if unreadable). */
  'media:duration': z.object({ path: z.string().min(1).max(4096) }),
  'transcription:estimate': z.object({ durationSec: z.number().nonnegative().max(1e6) }),
  'projects:importLink': z.object({
    url: z.string().trim().min(4).max(2048),
    language: z.string().min(2).max(10),
  }),
  'projects:cancel': z.object({ id: Id }),
  'projects:findMore': z.object({ id: Id }),
  'projects:retry': z.object({ id: Id }),
  'projects:rename': z.object({ id: Id, name: z.string().trim().min(1).max(200) }),
  'projects:delete': z.object({ id: Id }),
  'projects:showInFolder': z.object({ id: Id }),
  'clips:editorData': z.object({ projectId: Id, clipId: Id }),
  'clips:update': z.object({
    projectId: Id,
    clipId: Id,
    patch: z.object({
      title: z.string().max(300).optional(),
      favorite: z.boolean().optional(),
      ranges: z.array(RangeSchema).min(1).max(500).optional(),
      captions: CaptionSettingsSchema.optional(),
    }),
  }),
  'media:waveform': z.object({
    projectId: Id,
    start: z.number().nonnegative(),
    end: z.number().nonnegative(),
    buckets: z.number().int().min(1).max(20000),
  }),
  'clips:setLayout': z.object({ projectId: Id, clipId: Id, layout: ClipLayoutSchema }),
  /**
   * A fresh automatic layout for a clip's current ranges and settings (D-026): the editor
   * calls it when Focus or the allowed layouts change, and merges it with the user's
   * segments. Speaker analyzes the clip with MediaPipe first, which can take a minute.
   */
  'clips:replan': z.object({
    projectId: Id,
    clipId: Id,
    ranges: z.array(RangeSchema).min(1).max(500),
    focus: FocusSchema,
    aspect: AspectIdSchema,
    allowed: z.array(LayoutKindSchema).min(1),
  }),
  /** The renderer names the copy, in the UI language. */
  'clips:duplicate': z.object({ projectId: Id, clipId: Id, title: z.string().max(300) }),
  'clips:delete': z.object({ projectId: Id, clipId: Id }),
  /** Index in the full transcript of `EditorData.words[0]` (caption text edits are keyed by it). */
  'clips:wordOffset': z.object({ projectId: Id, clipId: Id }),
  /** What the Clips screen's live previews need: the source size and every clip's layout. */
  'projects:clipPreviews': z.object({ id: Id }),
  'ai:setKey': z.object({ provider: z.enum(AI_PROVIDERS), key: z.string().trim().min(8).max(500) }),
  'ai:hasKey': z.object({ provider: z.enum(AI_PROVIDERS) }),
  'ai:clearKey': z.object({ provider: z.enum(AI_PROVIDERS) }),
  'ai:presets': z.object({ provider: z.enum(AI_PROVIDERS) }),
  /** The Groq key (D-025): saved only if Groq accepts it. Never sent back. */
  'stt:setKey': z.object({ key: z.string().trim().min(8).max(500) }),
  'stt:hasKey': None,
  'stt:clearKey': None,
  /** Sends 10 s of silence (billed as 10 s) to check the key and read the plan's limit. */
  'stt:test': None,
  /** Opens THIRD_PARTY_NOTICES.txt in the system's text viewer. */
  'app:openNotices': None,
  'app:openExternal': z.object({
    link: z.enum(Object.keys(EXTERNAL_LINKS) as [ExternalLink, ...ExternalLink[]]),
  }),
  'system:encoder': None,
  'models:status': None,
  'models:download': None,
  'models:cancel': None,
  'linkTools:status': None,
  'linkTools:install': None,
  'linkTools:update': None,
  'linkTools:remove': None,
  'linkTools:cancel': None,
  'export:start': z.object({
    projectId: Id,
    clipIds: z.array(Id).min(1).max(200),
    aspects: z.array(z.enum(['9:16', '1:1', '4:5'])).min(1),
    quality: z.enum(['high', 'standard']),
    folder: z.string().min(1).max(4096),
  }),
  'export:cancel': z.object({ id: Id }),
  'export:showFile': z.object({ path: z.string().min(1).max(4096) }),
  'dialog:pickVideo': None,
  'dialog:pickFolder': z.object({ defaultPath: z.string().optional() }),
  'diagnostics:export': None,
  'log:renderer': z.object({
    level: z.enum(['debug', 'info', 'warn', 'error']),
    message: z.string().max(2000),
    fields: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .optional(),
  }),
} as const

export type Channel = keyof typeof channels

export interface ChannelOutputs {
  'app:info': AppInfo
  'settings:get': Settings
  'settings:update': Settings
  'projects:list': ProjectSummary[]
  'projects:get': ProjectSummary | null
  'projects:clips': ClipsFile | null
  'projects:importFile': ProjectSummary
  'projects:importLink': ProjectSummary
  'projects:cancel': undefined
  'projects:findMore': number
  'projects:retry': undefined
  'projects:rename': ProjectSummary
  'projects:delete': undefined
  'projects:showInFolder': undefined
  'clips:editorData': EditorData
  'clips:update': Clip
  'clips:setLayout': undefined
  'clips:replan': ClipLayout
  'clips:duplicate': Clip
  'clips:delete': undefined
  'clips:wordOffset': number
  'projects:clipPreviews': ClipPreviewsData
  'media:waveform': number[]
  'ai:setKey': undefined
  'ai:hasKey': boolean
  'ai:clearKey': undefined
  /** `default`: the model used when the model field is left empty. */
  'ai:presets': { tier: 'recommended' | 'budget' | 'local'; model: string; default?: boolean }[]
  'stt:setKey': SttKeyStatus
  'stt:hasKey': boolean
  'stt:clearKey': undefined
  'stt:test': SttKeyStatus
  'app:openExternal': undefined
  /** False when the file isn't there (a development build that wasn't packaged). */
  'app:openNotices': boolean
  'media:duration': number | null
  'transcription:estimate': TranscriptionEstimate
  'system:encoder': {
    encoder: string | null
    ffmpeg: 'bundled' | 'env' | 'path' | null
    /** Why no encoder works (D-012), when that's the reason there's none. */
    problem: Extract<ErrorCode, 'noEncoder' | 'mediaFeaturePackMissing'> | null
  }
  'models:status': ModelsStatus
  'models:download': undefined
  'models:cancel': undefined
  'linkTools:status': LinkToolsStatus
  'linkTools:install': undefined
  'linkTools:update': LinkToolsUpdateResult
  'linkTools:remove': undefined
  'linkTools:cancel': undefined
  'export:start': ExportJobView
  'export:cancel': undefined
  'export:showFile': undefined
  'dialog:pickVideo': string | null
  'dialog:pickFolder': string | null
  'diagnostics:export': string | null
  'log:renderer': undefined
}

export type ChannelInput<C extends Channel> = z.input<(typeof channels)[C]>
export type ChannelOutput<C extends Channel> = ChannelOutputs[C]

/** Events pushed from main to the renderer. */
export interface JobProgressEvent {
  projectId: string
  stage: string
  progress: number
  etaSec: number | null
  /** Transcription with Groq: which engine did what, and why Groq waits or stopped. */
  detail?: TranscribeDetail | null
}

/** An export job as the renderer sees it (main: export/manager.ts). */
export interface ExportJobView {
  id: string
  projectId: string
  folder: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  items: {
    clipId: string
    aspect: '9:16' | '1:1' | '4:5'
    status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
    progress: number
    outFile: string | null
    errorCode: string | null
  }[]
}

export interface ModelsStatus {
  installed: boolean
  totalBytes: number
  downloading: boolean
  progress: number | null
  error: string | null
}

/** The link-import add-on: yt-dlp and Deno, downloaded on demand (D-028). */
export interface LinkToolsStatus {
  /** `unsupported`: no builds for this OS and processor. */
  state: 'missing' | 'installed' | 'damaged' | 'unsupported'
  ytdlpVersion: string | null
  denoVersion: string | null
  /** What a fresh install downloads, in bytes. */
  downloadBytes: number
  busy: 'install' | 'update' | 'remove' | null
  phase: 'download' | 'extract' | 'verify' | null
  /** 0–1 while downloading; null in the other phases. */
  progress: number | null
  /** The last failed operation's error code, until the next attempt. */
  error: ErrorCode | null
  /** The newest yt-dlp seen by the last update check. */
  latestVersion: string | null
}

export interface LinkToolsUpdateResult {
  updated: boolean
  /** The yt-dlp version installed now. */
  ytdlpVersion: string
}

export interface EventPayloads {
  'projects:changed': undefined
  'settings:changed': Settings
  'jobs:progress': JobProgressEvent
  'export:update': ExportJobView
  'models:changed': ModelsStatus
  'linkTools:changed': LinkToolsStatus
}
export type EventName = keyof EventPayloads

export const CHANNEL_NAMES = Object.keys(channels) as Channel[]
export const EVENT_NAMES: EventName[] = [
  'projects:changed',
  'settings:changed',
  'jobs:progress',
  'export:update',
]
