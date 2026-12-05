/**
 * Link import with yt-dlp (D-015, D-028, PLAN.md §4 "Import from a link").
 *
 * yt-dlp runs as a separate executable (an "onedir" build) next to Deno, the JavaScript
 * runtime it needs for YouTube. Both come from the link-import add-on, downloaded on
 * demand into `<tools>/link-import/` (main/link-tools/). Everything that decides *what* to run is a pure function here, so it
 * is tested without the network; the `probeLink` / `downloadAudio` / `downloadVideo` functions
 * only spawn the process and translate its failures into `AppError` codes (`link*`).
 *
 * Nothing in this module logs a URL, a title or a file name (D-017).
 */
import fs from 'node:fs'
import path from 'node:path'
import { AppError, type ErrorCode } from '@shared/errors'
import { z } from 'zod'
import { exeName, pathApi } from '../paths'
import { CancelledError, runProcess } from './process'

// ─── Locating the tools ────────────────────────────────────────────────────────────

export interface YtdlpTools {
  ytdlp: string
  deno: string
  /** Folder that holds ffmpeg and ffprobe (yt-dlp's `--ffmpeg-location`). */
  ffmpegDir: string
  source: 'addon' | 'env' | 'path'
}

export interface LocateOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  exists?: (file: string) => boolean
}

/**
 * Uses the add-on in `<toolsRoot>/link-import/` (D-028). Development builds outside tests fall
 * back to `VEROCLIP_YTDLP` + `VEROCLIP_DENO`, then PATH; packaged builds and tests never do,
 * so they always see what users see. Returns null when not found.
 * `ffmpeg` is the path to the ffmpeg executable the media layer found.
 */
export function locateYtdlp(
  toolsRoot: string,
  isPackaged: boolean,
  ffmpeg: string,
  o: LocateOptions = {},
): YtdlpTools | null {
  const platform = o.platform ?? process.platform
  const env = o.env ?? process.env
  const exists = o.exists ?? fs.existsSync
  const p = pathApi(platform)
  const ffmpegDir = p.dirname(ffmpeg)
  const addon = p.join(toolsRoot, 'link-import')
  const installed = {
    ytdlp: p.join(addon, 'yt-dlp', exeName(platform, 'yt-dlp')),
    deno: p.join(addon, exeName(platform, 'deno')),
  }
  if (exists(installed.ytdlp) && exists(installed.deno))
    return { ...installed, ffmpegDir, source: 'addon' }
  if (isPackaged || env.VEROCLIP_TEST === '1') return null
  if (env.VEROCLIP_YTDLP && env.VEROCLIP_DENO)
    return { ytdlp: env.VEROCLIP_YTDLP, deno: env.VEROCLIP_DENO, ffmpegDir, source: 'env' }
  const onPath = (name: string): string | null => {
    const dirs = (env.PATH ?? env.Path ?? '').split(p.delimiter).filter(Boolean)
    for (const d of dirs) {
      const candidate = p.join(d, exeName(platform, name))
      if (exists(candidate)) return candidate
    }
    return null
  }
  const y = onPath('yt-dlp')
  const d = onPath('deno')
  return y && d ? { ytdlp: y, deno: d, ffmpegDir, source: 'path' } : null
}

// ─── Arguments ─────────────────────────────────────────────────────────────────────

/** Options used by every call: no user config, one video, only our JavaScript runtime. */
export function commonArgs(tools: YtdlpTools, o: { cacheDir?: string } = {}): string[] {
  return [
    '--no-config',
    '--ignore-config',
    '--no-playlist',
    // Never rely on PATH in packaged builds: forget the default (`deno` on PATH), use ours.
    '--no-js-runtimes',
    '--js-runtimes',
    `deno:${tools.deno}`,
    '--ffmpeg-location',
    tools.ffmpegDir,
    '--encoding',
    'utf-8',
    '--socket-timeout',
    '30',
    '--retries',
    '5',
    '--fragment-retries',
    '5',
    '--no-mtime',
    ...(o.cacheDir ? ['--cache-dir', o.cacheDir] : []),
  ]
}

export const DEFAULT_MAX_HEIGHT = 1080
/** The settings choices ("up to 4K"); anything else is rejected. */
export const MAX_HEIGHT_RANGE = { min: 144, max: 4320 } as const

export function videoFormat(maxHeight: number): string {
  if (
    !Number.isInteger(maxHeight) ||
    maxHeight < MAX_HEIGHT_RANGE.min ||
    maxHeight > MAX_HEIGHT_RANGE.max
  )
    throw new AppError('generic', 'invalid max height')
  return `bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}]`
}

/** Only plain web links: yt-dlp would also accept `file:` URLs and `ytsearch:` queries. */
export function normalizeLinkUrl(input: string): string {
  const text = input.trim()
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new AppError('linkInvalid')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new AppError('linkInvalid')
  if (!url.hostname.includes('.')) throw new AppError('linkInvalid')
  return url.toString()
}

export function buildProbeArgs(
  tools: YtdlpTools,
  url: string,
  o: { cacheDir?: string } = {},
): string[] {
  return [...commonArgs(tools, o), '--no-warnings', '--dump-single-json', '--', url]
}

const PROGRESS_PREFIX = 'VCP'
const PROGRESS_TEMPLATE = `download:${PROGRESS_PREFIX}|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.filename)s`

function downloadArgs(
  tools: YtdlpTools,
  url: string,
  dir: string,
  stem: string,
  format: string[],
  o: { cacheDir?: string },
): string[] {
  return [
    ...commonArgs(tools, o),
    ...format,
    '--continue',
    '--newline',
    '--progress',
    '--progress-template',
    PROGRESS_TEMPLATE,
    '--concurrent-fragments',
    '4',
    // `-P` plus a plain file name, so a `%` in the project path can't be read as a template.
    '-P',
    dir,
    '-o',
    `${stem}.%(ext)s`,
    '--',
    url,
  ]
}

/** Best audio only (small, so transcription can start while the video is still coming). */
export function buildAudioArgs(
  tools: YtdlpTools,
  url: string,
  dir: string,
  o: { cacheDir?: string } = {},
): string[] {
  return downloadArgs(tools, url, dir, 'audio', ['-f', 'ba/b'], o)
}

/**
 * The video up to `maxHeight`, merged with the audio into one file. The sort prefers H.264
 * (cheap to decode on an 8 GB laptop) over VP9 and AV1 at the same resolution, since ingest and
 * face tracking decode every frame; the merge is a stream copy (no encoder involved, D-012).
 */
export function buildVideoArgs(
  tools: YtdlpTools,
  url: string,
  dir: string,
  maxHeight: number,
  o: { cacheDir?: string } = {},
): string[] {
  return downloadArgs(
    tools,
    url,
    dir,
    'video',
    ['-f', videoFormat(maxHeight), '-S', 'res,vcodec:h264,fps', '--merge-output-format', 'mp4/mkv'],
    o,
  )
}

// ─── Progress ──────────────────────────────────────────────────────────────────────

export interface ProgressSample {
  status: string
  downloadedBytes: number
  totalBytes: number | null
  filename: string
}

const num = (s: string | undefined): number | null => {
  if (!s || s === 'NA' || s === 'None') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/** Parses one line printed through PROGRESS_TEMPLATE; null for every other line. */
export function parseProgressLine(line: string): ProgressSample | null {
  if (!line.startsWith(`${PROGRESS_PREFIX}|`)) return null
  const parts = line.split('|')
  if (parts.length < 6) return null
  return {
    status: parts[1] ?? '',
    downloadedBytes: num(parts[2]) ?? 0,
    totalBytes: num(parts[3]) ?? num(parts[4]),
    // The file name is last; rejoin in case it contained a `|`.
    filename: parts.slice(5).join('|'),
  }
}

/**
 * Turns per-file progress into one 0–1 fraction for a call that downloads several files (video
 * and audio). Uses the sizes from the metadata probe when known, so the bar doesn't restart for
 * the second file; never moves backwards and stays below 1 until the process exits.
 */
export class ProgressTracker {
  private readonly files = new Map<string, { done: number; total: number | null }>()
  private last = 0

  constructor(
    private readonly expectedBytes: number | null,
    private readonly expectedFiles: number,
  ) {}

  update(s: ProgressSample): number {
    const total = s.status === 'finished' ? s.downloadedBytes : s.totalBytes
    this.files.set(s.filename, { done: s.downloadedBytes, total })
    let fraction: number
    if (this.expectedBytes && this.expectedBytes > 0) {
      let done = 0
      for (const f of this.files.values()) done += f.done
      fraction = done / this.expectedBytes
    } else {
      let sum = 0
      for (const f of this.files.values()) sum += f.total ? Math.min(1, f.done / f.total) : 0
      fraction = sum / Math.max(this.expectedFiles, this.files.size)
    }
    this.last = Math.max(this.last, Math.min(0.99, Math.max(0, fraction)))
    return this.last
  }
}

// ─── Metadata ──────────────────────────────────────────────────────────────────────

const FormatSchema = z
  .object({
    format_id: z.string().optional(),
    vcodec: z.string().nullish(),
    acodec: z.string().nullish(),
    height: z.number().nullish(),
    filesize: z.number().nullish(),
    filesize_approx: z.number().nullish(),
    tbr: z.number().nullish(),
    abr: z.number().nullish(),
    protocol: z.string().nullish(),
  })
  .passthrough()
type Format = z.infer<typeof FormatSchema>

const InfoSchema = z
  .object({
    _type: z.string().optional(),
    id: z.string(),
    title: z.string().nullish(),
    duration: z.number().nullish(),
    availability: z.string().nullish(),
    live_status: z.string().nullish(),
    extractor_key: z.string().nullish(),
    webpage_url: z.string().nullish(),
    formats: z.array(FormatSchema).default([]),
  })
  .passthrough()

export interface LinkMetadata {
  id: string
  title: string
  durationSec: number | null
  extractor: string
  availability: string | null
  liveStatus: string | null
  /** Download size estimate (video up to the chosen height plus audio), bytes; null when unknown. */
  estimatedBytes: number | null
}

const hasVideo = (f: Format) => !!f.vcodec && f.vcodec !== 'none'
const hasAudio = (f: Format) => !!f.acodec && f.acodec !== 'none'

function formatBytes(f: Format, durationSec: number | null): number | null {
  const size = f.filesize ?? f.filesize_approx
  if (size) return size
  const kbps = f.tbr ?? f.abr
  return kbps && durationSec ? Math.round(kbps * 125 * durationSec) : null
}

/** Mirrors what the download selects: best video up to `maxHeight`, plus the best audio. */
export function estimateDownloadBytes(
  formats: readonly Format[],
  durationSec: number | null,
  maxHeight: number,
): number | null {
  const pick = (list: Format[], key: (f: Format) => number): Format | undefined =>
    list.reduce<Format | undefined>(
      (best, f) => (!best || key(f) > key(best) ? f : best),
      undefined,
    )
  // yt-dlp prefers plain https formats over HLS ones, which carry only a bitrate guess.
  const direct = (list: Format[]) => {
    const plain = list.filter((f) => !/m3u8|mhtml/.test(f.protocol ?? ''))
    return plain.length ? plain : list
  }
  const videos = direct(
    formats.filter((f) => hasVideo(f) && (f.height ?? 0) > 0 && (f.height ?? 0) <= maxHeight),
  )
  const audios = direct(formats.filter((f) => hasAudio(f) && !hasVideo(f)))
  const video = pick(videos, (f) => (f.height ?? 0) * 1e6 + (f.tbr ?? 0))
  const audio = pick(audios, (f) => f.abr ?? f.tbr ?? 0)
  if (!video) return null
  const v = formatBytes(video, durationSec)
  if (v === null) return null
  const a = audio ? (formatBytes(audio, durationSec) ?? 0) : 0
  return v + a
}

/** Validates `yt-dlp -J` output and refuses what can't be imported (live, private, sign-in). */
export function parseLinkMetadata(json: unknown, maxHeight = DEFAULT_MAX_HEIGHT): LinkMetadata {
  const parsed = InfoSchema.safeParse(json)
  if (!parsed.success) throw new AppError('linkDownloadFailed', 'unreadable metadata')
  const info = parsed.data
  // Channels, playlists and search pages come back as a playlist even with --no-playlist.
  if (info._type && info._type !== 'video')
    throw new AppError('linkUnsupported', 'not a single video')
  const liveStatus = info.live_status ?? null
  if (liveStatus === 'is_live' || liveStatus === 'is_upcoming' || liveStatus === 'post_live')
    throw new AppError('linkLiveNotFinished', liveStatus)
  const availability = info.availability ?? null
  if (availability === 'private') throw new AppError('linkPrivate')
  if (
    availability === 'needs_auth' ||
    availability === 'subscriber_only' ||
    availability === 'premium_only'
  )
    throw new AppError('linkSignIn', availability)
  return {
    id: info.id,
    title: info.title?.trim() || 'Video',
    durationSec: info.duration ?? null,
    extractor: info.extractor_key ?? 'unknown',
    availability,
    liveStatus,
    estimatedBytes: estimateDownloadBytes(info.formats, info.duration ?? null, maxHeight),
  }
}

// ─── Classifying failures ──────────────────────────────────────────────────────────

/**
 * Maps yt-dlp's stderr to one of our error codes. Messages come from yt-dlp itself and from
 * YouTube's own "reason" text; samples live in test/main/ytdlp.test.ts. Order matters: the
 * specific causes (private, live, region, sign-in) come before the generic ones.
 */
export function classifyYtdlpFailure(stderr: string): ErrorCode {
  const errorLines = stderr.split(/\r?\n/).filter((l) => /^ERROR:/i.test(l.trim()))
  const text = errorLines.length ? errorLines.join('\n') : stderr
  const has = (re: RegExp) => re.test(text)

  if (has(/private video/i)) return 'linkPrivate'
  if (
    has(
      /live (stream recording is not available|event will begin)|premieres? in |this video is live|\blive stream\b.*(not|hasn't)/i,
    )
  )
    return 'linkLiveNotFinished'
  if (
    has(
      /not made this video available in your country|geo.?restrict|not available (in|from) your (country|location)/i,
    )
  )
    return 'linkGeoBlocked'
  if (
    has(
      /private (playlist|channel)|sign in|log ?in (is )?required|confirm your age|age.?restricted|members-only|join this channel|--cookies|requires? (a )?(login|authentication)/i,
    )
  )
    return 'linkSignIn'
  if (has(/is not a valid URL/i)) return 'linkInvalid'
  if (has(/unsupported url/i)) return 'linkUnsupported'
  if (has(/no space left on device|errno 28|not enough space on the disk|ENOSPC/i))
    return 'diskFull'
  if (
    has(
      /failed to resolve|getaddrinfo failed|name or service not known|nodename nor servname|temporary failure in name resolution|network is unreachable|no route to host|timed out|connection (reset|refused|aborted)|unable to connect to proxy|max retries exceeded|transporterror|urlopen error|remote end closed|ssl.*(eof|handshake)|incomplete read/i,
    )
  )
    return 'linkOffline'
  if (
    has(
      /video unavailable|is unavailable|has been removed|no longer available|account.*terminated|does not exist|http error (404|410)|violating|copyright|deleted/i,
    )
  )
    return 'linkUnavailable'
  if (
    has(
      /please report this issue|unable to extract|nsig|failed to extract|unable to download (api|json) |requested format is not available|http error 403|player response|challenge|signature extraction/i,
    )
  )
    return 'linkYtdlpOutdated'
  return 'linkDownloadFailed'
}

/** A short detail for logs: the first ERROR line without the extractor tag, video id or URL. */
export function failureDetail(stderr: string): string {
  const line =
    stderr.split(/\r?\n/).find((l) => /^ERROR:/i.test(l.trim())) ??
    stderr.split(/\r?\n/).pop() ??
    ''
  return line
    .replace(/^ERROR:\s*/i, '')
    .replace(/^\[[^\]]+\]\s*\S+:\s*/, '')
    .replace(/https?:\/\/\S+/g, '<url>')
    .slice(0, 200)
}

// ─── Disk space ────────────────────────────────────────────────────────────────────

const MiB = 1024 * 1024

/**
 * Free space needed to download: the parts and the merged file coexist for a moment (about
 * twice the download), plus some headroom for the project's own files. Without a size from the
 * metadata, assume 1 MB per second of video.
 */
export function requiredFreeBytes(
  estimatedBytes: number | null,
  durationSec: number | null,
): number {
  const base = estimatedBytes ?? (durationSec ?? 600) * 1_000_000
  return Math.ceil(base * 2.2) + 200 * MiB
}

export async function freeBytes(dir: string): Promise<number> {
  const s = await fs.promises.statfs(dir)
  return Number(s.bavail) * Number(s.bsize)
}

export async function ensureFreeSpace(dir: string, required: number): Promise<void> {
  if ((await freeBytes(dir)) < required) throw new AppError('diskFull', `needs ${required} bytes`)
}

// ─── Running yt-dlp ────────────────────────────────────────────────────────────────

export interface CallOptions {
  signal?: AbortSignal
  cacheDir?: string
}

/** Runs yt-dlp and turns a failure into an AppError. Returns stdout. */
async function run(
  tools: YtdlpTools,
  args: string[],
  o: CallOptions & { onLine?(line: string): void },
): Promise<string> {
  let result: Awaited<ReturnType<typeof runProcess>>
  try {
    result = await runProcess(tools.ytdlp, args, {
      signal: o.signal,
      onStdoutLine: o.onLine,
      onStderrLine: o.onLine,
      stderrTailBytes: 16_000,
    })
  } catch (err) {
    if (err instanceof CancelledError) throw err
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError('linkToolsMissing')
    throw err
  }
  if (result.code !== 0) {
    throw new AppError(
      classifyYtdlpFailure(result.stderrTail),
      `yt-dlp exit ${result.code}: ${failureDetail(result.stderrTail)}`,
    )
  }
  return result.stdout
}

export async function ytdlpVersion(tools: YtdlpTools): Promise<string> {
  return (await run(tools, ['--version'], {})).trim()
}

/** Reads the video's metadata and refuses what can't be imported. */
export async function probeLink(
  tools: YtdlpTools,
  url: string,
  o: CallOptions & { maxHeight?: number } = {},
): Promise<LinkMetadata> {
  const out = await run(tools, buildProbeArgs(tools, normalizeLinkUrl(url), o), o)
  let json: unknown
  try {
    json = JSON.parse(out)
  } catch {
    throw new AppError('linkDownloadFailed', 'metadata was not JSON')
  }
  return parseLinkMetadata(json, o.maxHeight)
}

/** The finished file for `stem` in `dir` (not a `.part`, `.ytdl` or per-format leftover). */
export async function findDownloaded(dir: string, stem: string): Promise<string | null> {
  let best: { file: string; size: number } | null = null
  for (const name of await fs.promises.readdir(dir)) {
    if (!name.startsWith(`${stem}.`)) continue
    if (/\.(part|ytdl|temp|tmp)$/i.test(name) || /\.f[\w-]+\.\w+$/i.test(name)) continue
    const file = path.join(dir, name)
    const size = (await fs.promises.stat(file)).size
    if (!best || size > best.size) best = { file, size }
  }
  return best?.file ?? null
}

export interface DownloadOptions extends CallOptions {
  onProgress?(fraction: number): void
  /** From the probe: lets progress span both files of a merged download. */
  expectedBytes?: number | null
}

async function download(
  tools: YtdlpTools,
  args: string[],
  dir: string,
  stem: string,
  expectedFiles: number,
  o: DownloadOptions,
): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true })
  const tracker = new ProgressTracker(o.expectedBytes ?? null, expectedFiles)
  await run(tools, args, {
    ...o,
    onLine: (line) => {
      const sample = parseProgressLine(line)
      if (sample) o.onProgress?.(tracker.update(sample))
    },
  })
  const file = await findDownloaded(dir, stem)
  if (!file) throw new AppError('linkDownloadFailed', 'no output file')
  o.onProgress?.(1)
  return file
}

/** Downloads the best audio-only stream to `<dir>/audio.<ext>`. Resumable. */
export function downloadAudio(
  tools: YtdlpTools,
  url: string,
  dir: string,
  o: DownloadOptions = {},
): Promise<string> {
  return download(tools, buildAudioArgs(tools, normalizeLinkUrl(url), dir, o), dir, 'audio', 1, o)
}

/** Downloads video (up to `maxHeight`) merged with audio to `<dir>/video.<ext>`. Resumable. */
export function downloadVideo(
  tools: YtdlpTools,
  url: string,
  dir: string,
  o: DownloadOptions & { maxHeight?: number } = {},
): Promise<string> {
  const args = buildVideoArgs(
    tools,
    normalizeLinkUrl(url),
    dir,
    o.maxHeight ?? DEFAULT_MAX_HEIGHT,
    o,
  )
  return download(tools, args, dir, 'video', 2, o)
}
