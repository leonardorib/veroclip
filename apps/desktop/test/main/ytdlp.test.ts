import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ERROR_CODES } from '@shared/errors'
import { resources } from '@veroclip/i18n'
import { afterEach, describe, expect, it } from 'vitest'
import { assertAllowedEncoders, FORBIDDEN_ENCODERS } from '../../src/main/media/encoders'
import {
  buildAudioArgs,
  buildProbeArgs,
  buildVideoArgs,
  classifyYtdlpFailure,
  commonArgs,
  estimateDownloadBytes,
  failureDetail,
  findDownloaded,
  locateYtdlp,
  normalizeLinkUrl,
  ProgressTracker,
  parseLinkMetadata,
  parseProgressLine,
  requiredFreeBytes,
  videoFormat,
  type YtdlpTools,
} from '../../src/main/media/ytdlp'

const tools: YtdlpTools = {
  ytdlp: '/tools/link-import/yt-dlp/yt-dlp',
  deno: '/tools/link-import/deno',
  ffmpegDir: '/bin',
  source: 'addon',
}

describe('locateYtdlp', () => {
  it('finds the add-on (onedir yt-dlp and Deno) in the tools folder on macOS', () => {
    const present = new Set([
      '/data/Tools/link-import/yt-dlp/yt-dlp',
      '/data/Tools/link-import/deno',
    ])
    const t = locateYtdlp('/data/Tools', true, '/app/bin/ffmpeg', {
      platform: 'darwin',
      exists: (f) => present.has(f),
    })
    expect(t).toEqual({
      ytdlp: '/data/Tools/link-import/yt-dlp/yt-dlp',
      deno: '/data/Tools/link-import/deno',
      ffmpegDir: '/app/bin',
      source: 'addon',
    })
  })

  it('uses .exe names and backslashes on Windows, with accents and spaces', () => {
    const root = 'C:\\Users\\João Silva\\AppData\\Local\\VeroClip\\Tools'
    const bin = 'C:\\Program Files\\VeroClip\\resources\\bin'
    const present = new Set([
      `${root}\\link-import\\yt-dlp\\yt-dlp.exe`,
      `${root}\\link-import\\deno.exe`,
    ])
    const t = locateYtdlp(root, true, `${bin}\\ffmpeg.exe`, {
      platform: 'win32',
      exists: (f) => present.has(f),
    })
    expect(t?.ytdlp).toBe(`${root}\\link-import\\yt-dlp\\yt-dlp.exe`)
    expect(t?.deno).toBe(`${root}\\link-import\\deno.exe`)
    expect(t?.ffmpegDir).toBe(bin)
  })

  it('needs both tools', () => {
    const t = locateYtdlp('/t', true, '/b/ffmpeg', {
      platform: 'darwin',
      exists: (f) => f === '/t/link-import/yt-dlp/yt-dlp',
    })
    expect(t).toBeNull()
  })

  it('never falls back to PATH or env in a packaged build or in tests', () => {
    const env = { PATH: '/usr/bin', VEROCLIP_YTDLP: '/x/yt-dlp', VEROCLIP_DENO: '/x/deno' }
    for (const [isPackaged, extra] of [
      [true, {}],
      [false, { VEROCLIP_TEST: '1' }],
    ] as const)
      expect(
        locateYtdlp('/t', isPackaged, '/b/ffmpeg', {
          platform: 'darwin',
          env: { ...env, ...extra },
          exists: () => false,
        }),
      ).toBeNull()
  })

  it('falls back to env, then PATH, in development', () => {
    const none = () => false
    const viaEnv = locateYtdlp('/b', false, '/b/ffmpeg', {
      platform: 'darwin',
      env: { VEROCLIP_YTDLP: '/x/yt-dlp', VEROCLIP_DENO: '/x/deno' },
      exists: none,
    })
    expect(viaEnv?.source).toBe('env')
    const present = new Set(['/usr/local/bin/yt-dlp', '/opt/deno/deno'])
    const viaPath = locateYtdlp('/b', false, '/b/ffmpeg', {
      platform: 'darwin',
      env: { PATH: '/usr/local/bin:/opt/deno' },
      exists: (f) => present.has(f),
    })
    expect(viaPath).toMatchObject({
      source: 'path',
      ytdlp: '/usr/local/bin/yt-dlp',
      deno: '/opt/deno/deno',
    })
  })
})

describe('arguments', () => {
  const url = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'
  const all = [
    buildProbeArgs(tools, url),
    buildAudioArgs(tools, url, '/p/source'),
    buildVideoArgs(tools, url, '/p/source', 1080),
  ]

  it('never reads user config, never downloads a playlist, ends with `-- <url>`', () => {
    for (const a of all) {
      expect(a).toContain('--no-config')
      expect(a).toContain('--ignore-config')
      expect(a).toContain('--no-playlist')
      expect(a.slice(-2)).toEqual(['--', url])
    }
  })

  it("passes the add-on's Deno explicitly after clearing the default runtimes", () => {
    const a = commonArgs(tools)
    const i = a.indexOf('--no-js-runtimes')
    expect(i).toBeGreaterThanOrEqual(0)
    expect(a.slice(i + 1, i + 3)).toEqual(['--js-runtimes', 'deno:/tools/link-import/deno'])
    expect(a).toContain('--ffmpeg-location')
    expect(a[a.indexOf('--ffmpeg-location') + 1]).toBe('/bin')
  })

  it('downloads audio only for the audio call and 1080p video by default', () => {
    const audio = buildAudioArgs(tools, url, '/p/source')
    expect(audio[audio.indexOf('-f') + 1]).toBe('ba/b')
    expect(audio).toContain('--continue')
    const video = buildVideoArgs(tools, url, '/p/source', 1080)
    expect(video[video.indexOf('-f') + 1]).toBe('bv*[height<=1080]+ba/b[height<=1080]')
  })

  it('puts the folder in -P and keeps the -o template free of the path', () => {
    const dir = 'C:\\Users\\João\\Área de Trabalho\\100%\\source'
    const a = buildVideoArgs(tools, url, dir, 720)
    expect(a[a.indexOf('-P') + 1]).toBe(dir)
    expect(a[a.indexOf('-o') + 1]).toBe('video.%(ext)s')
  })

  it('rejects a bad max height', () => {
    expect(videoFormat(2160)).toBe('bv*[height<=2160]+ba/b[height<=2160]')
    for (const h of [0, 100, 1080.5, Number.NaN, 99999]) expect(() => videoFormat(h)).toThrow()
  })

  it('never contains a GPL or non-free encoder (D-012)', () => {
    for (const a of all) {
      expect(() => assertAllowedEncoders(a)).not.toThrow()
      const joined = a.join(' ')
      for (const bad of FORBIDDEN_ENCODERS) expect(joined).not.toContain(bad)
    }
  })

  it('uses a progress template that parseProgressLine understands', () => {
    const a = buildAudioArgs(tools, url, '/p')
    const template = a[a.indexOf('--progress-template') + 1] ?? ''
    expect(template).toContain('VCP|')
  })
})

describe('normalizeLinkUrl', () => {
  it('accepts web links and trims', () => {
    expect(normalizeLinkUrl('  https://youtu.be/jNQXAC9IVRw  ')).toBe(
      'https://youtu.be/jNQXAC9IVRw',
    )
    expect(normalizeLinkUrl('http://vimeo.com/1234')).toBe('http://vimeo.com/1234')
  })
  it('refuses everything yt-dlp would take that is not a web link', () => {
    for (const bad of [
      '',
      'hello world',
      'file:///etc/passwd',
      'ytsearch:funny cats',
      'javascript:alert(1)',
      '--exec rm -rf',
      'https://localhost/x',
    ])
      expect(() => normalizeLinkUrl(bad), bad).toThrow(
        expect.objectContaining({ code: 'linkInvalid' }),
      )
  })
})

describe('progress', () => {
  it('parses template lines and ignores everything else', () => {
    expect(parseProgressLine('VCP|downloading|1048576|14400537|NA|audio.f251.webm')).toEqual({
      status: 'downloading',
      downloadedBytes: 1048576,
      totalBytes: 14400537,
      filename: 'audio.f251.webm',
    })
    expect(parseProgressLine('VCP|downloading|500|NA|2000|a|b.mp4')).toMatchObject({
      totalBytes: 2000,
      filename: 'a|b.mp4',
    })
    expect(parseProgressLine('[download] Destination: audio.webm')).toBeNull()
    expect(parseProgressLine('VCP|broken')).toBeNull()
  })

  it('spans two files using the expected size, and never goes backwards', () => {
    const t = new ProgressTracker(100, 2)
    const f = (name: string, done: number, total: number, status = 'downloading') =>
      t.update({ status, downloadedBytes: done, totalBytes: total, filename: name })
    expect(f('v.f137.mp4', 30, 80)).toBeCloseTo(0.3)
    expect(f('v.f137.mp4', 80, 80, 'finished')).toBeCloseTo(0.8)
    expect(f('v.f140.m4a', 10, 20)).toBeCloseTo(0.9)
    expect(f('v.f140.m4a', 20, 20, 'finished')).toBeCloseTo(0.99) // capped until the process exits
    expect(f('v.f140.m4a', 1, 20)).toBeCloseTo(0.99)
  })

  it('falls back to per-file fractions when no size is known', () => {
    const t = new ProgressTracker(null, 2)
    const s = (name: string, done: number, total: number) =>
      t.update({ status: 'downloading', downloadedBytes: done, totalBytes: total, filename: name })
    expect(s('a', 50, 100)).toBeCloseTo(0.25)
    expect(s('a', 100, 100)).toBeCloseTo(0.5)
    expect(s('b', 50, 100)).toBeCloseTo(0.75)
  })
})

// A trimmed copy of `yt-dlp -J` for a public 15-minute video (captured 2026-11-08).
const FORMATS = [
  { format_id: 'sb0', vcodec: 'none', acodec: 'none', height: 180, protocol: 'mhtml' },
  {
    format_id: '251',
    vcodec: 'none',
    acodec: 'opus',
    filesize: 14400537,
    abr: 129.7,
    protocol: 'https',
  },
  {
    format_id: '139',
    vcodec: 'none',
    acodec: 'mp4a.40.5',
    filesize: 5416691,
    abr: 48.8,
    protocol: 'https',
  },
  {
    format_id: '603',
    vcodec: 'vp09.00.10',
    acodec: 'none',
    height: 128,
    tbr: 167,
    protocol: 'm3u8_native',
  },
  {
    format_id: '160',
    vcodec: 'avc1.4D400C',
    acodec: 'none',
    height: 128,
    filesize: 4865643,
    tbr: 43.8,
    protocol: 'https',
  },
  {
    format_id: '137',
    vcodec: 'avc1.640028',
    acodec: 'none',
    height: 818,
    filesize: 170210373,
    tbr: 1533,
    protocol: 'https',
  },
  {
    format_id: '400',
    vcodec: 'av01.0.12M.08',
    acodec: 'none',
    height: 872,
    filesize: 174187342,
    tbr: 1569,
    protocol: 'https',
  },
  {
    format_id: '18',
    vcodec: 'avc1.42001E',
    acodec: 'mp4a.40.2',
    height: 272,
    filesize_approx: 33685256,
    tbr: 303,
    protocol: 'https',
  },
]

describe('metadata', () => {
  const base = { id: 'eRsGyueVLvQ', title: 'Sintel', duration: 888, formats: FORMATS }

  it('estimates video up to the chosen height plus audio, from plain https formats', () => {
    expect(estimateDownloadBytes(FORMATS, 888, 144)).toBe(4865643 + 14400537)
    expect(estimateDownloadBytes(FORMATS, 888, 1080)).toBe(174187342 + 14400537)
    expect(estimateDownloadBytes(FORMATS, 888, 100)).toBeNull()
  })

  it('falls back to bitrate times duration', () => {
    const f = [
      { format_id: 'x', vcodec: 'avc1', acodec: 'none', height: 360, tbr: 800, protocol: 'https' },
    ]
    expect(estimateDownloadBytes(f, 100, 1080)).toBe(800 * 125 * 100)
  })

  it('reads a public video', () => {
    const m = parseLinkMetadata(
      { ...base, availability: 'public', live_status: 'not_live', extractor_key: 'Youtube' },
      1080,
    )
    expect(m).toMatchObject({
      id: 'eRsGyueVLvQ',
      title: 'Sintel',
      durationSec: 888,
      extractor: 'Youtube',
    })
    expect(m.estimatedBytes).toBeGreaterThan(100e6)
  })

  it.each([
    [{ live_status: 'is_live' }, 'linkLiveNotFinished'],
    [{ live_status: 'is_upcoming' }, 'linkLiveNotFinished'],
    [{ live_status: 'post_live' }, 'linkLiveNotFinished'],
    [{ availability: 'private' }, 'linkPrivate'],
    [{ availability: 'needs_auth' }, 'linkSignIn'],
    [{ availability: 'subscriber_only' }, 'linkSignIn'],
    [{ availability: 'premium_only' }, 'linkSignIn'],
    [{ _type: 'playlist' }, 'linkUnsupported'],
  ])('refuses %j with %s', (extra, code) => {
    expect(() => parseLinkMetadata({ ...base, ...extra })).toThrow(
      expect.objectContaining({ code }),
    )
  })

  it('refuses output that is not metadata', () => {
    expect(() => parseLinkMetadata({ nope: true })).toThrow(
      expect.objectContaining({ code: 'linkDownloadFailed' }),
    )
  })
})

describe('classifyYtdlpFailure', () => {
  // [where the sample comes from, stderr, expected code]
  // "captured": printed by the pinned yt-dlp 2026.10.26 on 2026-11-08.
  // "documented": the text yt-dlp or YouTube produce according to yt-dlp's source and issue
  // tracker; the case could not be reproduced on demand (a private video, a region block, a
  // live stream in progress).
  const samples: [string, string, string][] = [
    [
      'captured: unavailable id',
      'ERROR: [youtube] aaaaaaaaaaa: This video is unavailable',
      'linkUnavailable',
    ],
    [
      'captured: age gate',
      'ERROR: [youtube] Tq92D6wQ1mg: Sign in to confirm your age. This video may be inappropriate for some users. Use --cookies-from-browser or --cookies for the authentication. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies.',
      'linkSignIn',
    ],
    [
      'captured: unsupported site',
      'WARNING: [generic] Falling back on generic information extractor\nERROR: Unsupported URL: https://example.com/',
      'linkUnsupported',
    ],
    ['captured: not a url', "ERROR: [generic] 'hello world' is not a valid URL", 'linkInvalid'],
    [
      'captured: no DNS',
      "ERROR: [generic] watch?v=jNQXAC9IVRw: Unable to download webpage: HTTPSConnection(host='www.youtube.invalid', port=443): Failed to resolve 'www.youtube.invalid' ([Errno 8] nodename nor servname provided, or not known) (caused by TransportError(\"...\"))",
      'linkOffline',
    ],
    [
      'captured: proxy refused',
      "WARNING: [youtube] ('Unable to connect to proxy', NewConnectionError(\"HTTPSConnection(host='127.0.0.1', port=9): Failed to establish a new connection: [Errno 61] Connection refused\")). Retrying (3/3)...\nERROR: [youtube] jNQXAC9IVRw: Unable to download API page: ('Unable to connect to proxy', ...)",
      'linkOffline',
    ],
    [
      'captured: vimeo 404',
      'ERROR: [vimeo] 1: Unable to download webpage: HTTP Error 404: Not Found (caused by <HTTPError 404: Not Found>)',
      'linkUnavailable',
    ],
    [
      'documented: private',
      "ERROR: [youtube] i1Ko8UG-Tdo: Private video. Sign in if you've been granted access to this video",
      'linkPrivate',
    ],
    [
      'documented: region',
      'ERROR: [youtube] abcdefghijk: The uploader has not made this video available in your country',
      'linkGeoBlocked',
    ],
    [
      'documented: region (generic)',
      'ERROR: [generic] x: This video is not available from your location due to geo restriction',
      'linkGeoBlocked',
    ],
    [
      'documented: bot check',
      "ERROR: [youtube] abcdefghijk: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.",
      'linkSignIn',
    ],
    [
      'documented: members only',
      'ERROR: [youtube] abcdefghijk: Join this channel to get access to members-only content like this video, and other exclusive perks.',
      'linkSignIn',
    ],
    [
      'documented: live upcoming',
      'ERROR: [youtube] abcdefghijk: This live event will begin in 2 hours.',
      'linkLiveNotFinished',
    ],
    [
      'documented: premiere',
      'ERROR: [youtube] abcdefghijk: Premieres in 3 days',
      'linkLiveNotFinished',
    ],
    [
      'captured: live recording not ready',
      'ERROR: [youtube] jfKfPfyJRdk: This live stream recording is not available.',
      'linkLiveNotFinished',
    ],
    [
      'documented: removed',
      'ERROR: [youtube] abcdefghijk: Video unavailable. This video has been removed by the uploader',
      'linkUnavailable',
    ],
    [
      'documented: terminated account',
      'ERROR: [youtube] abcdefghijk: Video unavailable. This video is no longer available because the YouTube account associated with this video has been terminated.',
      'linkUnavailable',
    ],
    [
      'documented: YouTube changed (extraction)',
      'ERROR: [youtube] abcdefghijk: Unable to extract initial player response; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template.',
      'linkYtdlpOutdated',
    ],
    [
      'documented: YouTube changed (nsig)',
      'WARNING: [youtube] abcdefghijk: nsig extraction failed: Some formats may be missing\nERROR: [youtube] abcdefghijk: Requested format is not available. Use --list-formats for a list of available formats',
      'linkYtdlpOutdated',
    ],
    [
      'documented: YouTube changed (403)',
      'ERROR: unable to download video data: HTTP Error 403: Forbidden',
      'linkYtdlpOutdated',
    ],
    [
      'documented: disk full',
      'ERROR: unable to write data: [Errno 28] No space left on device',
      'diskFull',
    ],
    [
      'documented: getaddrinfo on Windows',
      'ERROR: [youtube] abcdefghijk: Unable to download API page: <urllib3.connection.HTTPSConnection object>: Failed to resolve (getaddrinfo failed) [Errno 11001]',
      'linkOffline',
    ],
    ['unknown message', 'ERROR: something we have never seen', 'linkDownloadFailed'],
    ['empty stderr', '', 'linkDownloadFailed'],
  ]
  it.each(samples)('%s', (_from, stderr, code) => {
    expect(classifyYtdlpFailure(stderr)).toBe(code)
  })

  it('looks at ERROR lines first, so a harmless warning does not decide', () => {
    expect(
      classifyYtdlpFailure(
        "WARNING: [youtube] abc: nsig extraction failed\nERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video",
      ),
    ).toBe('linkPrivate')
  })

  it('writes log details without ids or URLs', () => {
    const d = failureDetail(
      'WARNING: x\nERROR: [youtube] jNQXAC9IVRw: Sign in to confirm your age. See https://github.com/yt-dlp/yt-dlp/wiki/FAQ for details',
    )
    expect(d).toBe('Sign in to confirm your age. See <url> for details')
    expect(d).not.toContain('jNQXAC9IVRw')
  })
})

describe('every link error has a message to show', () => {
  it('has EN and PT-BR text, with something to do next', () => {
    const codes = ERROR_CODES.filter((c) => c.startsWith('link'))
    expect(codes.length).toBeGreaterThanOrEqual(10)
    for (const lang of ['en', 'pt-BR'] as const) {
      const errors = resources[lang].translation.errors as Record<string, string>
      for (const c of codes) expect(errors[c]?.length, `${lang} ${c}`).toBeGreaterThan(40)
    }
  })
})

describe('disk space', () => {
  it('asks for about twice the download plus headroom', () => {
    expect(requiredFreeBytes(1_000_000_000, 600)).toBe(Math.ceil(2.2e9) + 200 * 1024 * 1024)
    expect(requiredFreeBytes(null, 100)).toBe(Math.ceil(100 * 1_000_000 * 2.2) + 200 * 1024 * 1024)
  })
})

describe('findDownloaded', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  it('returns the finished file, not parts or per-format leftovers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-ytdlp-'))
    dirs.push(dir)
    const write = (name: string, bytes: number) =>
      fs.writeFileSync(path.join(dir, name), Buffer.alloc(bytes))
    write('audio.webm', 10)
    write('video.mp4.part', 999)
    write('video.mp4.ytdl', 5)
    write('video.f137.mp4', 500)
    write('video.f251.webm', 200)
    expect(await findDownloaded(dir, 'video')).toBeNull()
    write('video.mkv', 300)
    expect(path.basename((await findDownloaded(dir, 'video')) ?? '')).toBe('video.mkv')
    expect(path.basename((await findDownloaded(dir, 'audio')) ?? '')).toBe('audio.webm')
  })
})
