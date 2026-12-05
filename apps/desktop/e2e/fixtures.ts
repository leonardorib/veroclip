/** Seeds project folders so screens can be shown with realistic data (the index is rebuilt from them). */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { APP_DIR, REPO_ROOT } from './launch'

/** The fixture video's real transcript (Parakeet), so the Trim panel shows real sentences. */
const TALK = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, 'fixture-data', 'talk-en-words.json'), 'utf8'),
) as { duration: number; words: { text: string; start: number; end: number }[] }

interface SeedProject {
  id: string
  name: string
  /** Unknown for a link whose download failed. */
  durationSec?: number
  /** A link import instead of a file. */
  url?: string
  status: 'queued' | 'processing' | 'ready' | 'failed'
  stage?: string
  progress?: number
  errorCode?: string
  clips?: {
    start: number
    end: number
    title: string
    score: number
    hook: string
    reason: string
    favorite?: boolean
  }[]
}

const PROJECTS: SeedProject[] = [
  {
    id: '20261108-aaaa000001',
    name: 'Episódio 128 — Dinheiro, carreira e IA',
    durationSec: 9318.9,
    status: 'ready',
    clips: [
      {
        start: 912.4,
        end: 968.1,
        title: 'Por que ninguém te ensina a investir na escola',
        score: 94,
        hook: 'Ninguém na escola te explica o que são juros compostos.',
        reason: 'Um gancho forte nos primeiros segundos e uma conclusão clara; funciona sozinho.',
        favorite: true,
      },
      {
        start: 2410.0,
        end: 2471.5,
        title: 'O erro que quase quebrou a empresa',
        score: 88,
        hook: 'A gente tinha três meses de caixa e eu não sabia.',
        reason: 'História pessoal com tensão e virada; emoção alta.',
      },
      {
        start: 4022.3,
        end: 4061.9,
        title: 'A melhor pergunta para uma entrevista de emprego',
        score: 81,
        hook: 'Sempre faça essa pergunta no final.',
        reason: 'Dica prática e acionável, com duração ideal.',
      },
      {
        start: 6120.0,
        end: 6195.2,
        title: 'Como criar um hábito que dura',
        score: 76,
        hook: 'A resposta curta é: comece pequeno.',
        reason: 'Assunto do dia a dia; a fala tem começo e fim limpos.',
      },
      {
        start: 8001.0,
        end: 8032.4,
        title: 'Uma lição de humildade',
        score: 63,
        hook: 'Eu achava que sabia tudo.',
        reason: 'Momento curto e emotivo, mas com menos contexto.',
      },
    ],
  },
  {
    id: '20261108-aaaa000002',
    name: 'Interview with a startup founder (full episode)',
    durationSec: 3725.2,
    status: 'processing',
    stage: 'transcribe',
    progress: 0.46,
  },
  {
    id: '20261108-aaaa000003',
    name: 'Lecture — The history of the internet',
    durationSec: 5400,
    status: 'failed',
    stage: 'prepare',
    errorCode: 'noAudio',
  },
  {
    id: '20261108-aaaa000004',
    name: 'Painel: o futuro do trabalho remoto',
    durationSec: 4210,
    status: 'queued',
  },
  // A link import that a site change broke: the fix is one click (D-028).
  {
    id: '20261108-aaaa000006',
    name: 'https://example.com/watch?v=abc',
    url: 'https://example.com/watch?v=abc',
    status: 'failed',
    stage: 'download',
    errorCode: 'linkYtdlpOutdated',
  },
]

export const READY_PROJECT_ID = PROJECTS[0]!.id
export const PROCESSING_PROJECT_ID = PROJECTS[1]!.id
export const LINK_FAILED_PROJECT_ID = PROJECTS[4]!.id
export const FIRST_CLIP_ID = 'clip-0001'

/**
 * A ready project made from the real fixture video (`fixtures/talk-en-16x9.mp4`): its
 * transcript, three clips, a layout with single, split and fit segments, the preview
 * copy, the audio for the waveform and a thumbnail. The source is the fixture itself,
 * so this project can be edited, previewed and exported for real.
 */
export const VIDEO_PROJECT_ID = '20261108-aaaa000005'
const VIDEO_HASH = 'vch1-fixture-video'
const FIXTURE_VIDEO = path.join(REPO_ROOT, 'fixtures', 'talk-en-16x9.mp4')
const FFMPEG = path.join(
  APP_DIR,
  'resources',
  'bin',
  `${process.platform}-${process.arch}`,
  process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
)

const VIDEO_CLIPS = [
  {
    id: 'clip-0001',
    ranges: [[5.8, 21.2]],
    title: 'Success is not one big decision',
    score: 91,
    hook: 'Most people think success comes from one big decision. It does not.',
    reason: 'A contrarian hook, then a concrete trick; it stands on its own.',
    keywords: ['success', 'habits'],
  },
  {
    // Frame-aligned at 15 fps (21.4 × 15 = 321, 31.6 × 15 = 474): the parity check uses it.
    id: 'clip-0002',
    ranges: [[21.4, 31.6]],
    title: 'Two minutes a day is enough',
    score: 84,
    hook: 'Two minutes of reading. One glass of water. Ten push-ups.',
    reason: 'Specific, practical steps with a clear payoff.',
    keywords: ['minutes'],
  },
  {
    id: 'clip-0003',
    ranges: [[0.2, 9.5]],
    title: 'Small habits change everything',
    score: 72,
    hook: 'Today we talk about how small habits change everything.',
    reason: 'A clean opening line, but it promises more than it delivers.',
    keywords: [],
  },
]

const VIDEO_LAYOUTS = {
  'clip-0001': {
    aspect: '9:16',
    focus: 'everyone',
    allowed: ['single', 'split', 'fit'],
    segments: [
      {
        start: 5.8,
        end: 11.3,
        layout: 'single',
        crops: [{ cx: 0.36, cy: 0.5 }],
        source: 'auto',
        shot: 0,
      },
      {
        start: 11.3,
        end: 16.4,
        layout: 'split',
        crops: [
          { cx: 0.22, cy: 0.5 },
          { cx: 0.78, cy: 0.5 },
        ],
        source: 'auto',
        shot: 1,
      },
      { start: 16.4, end: 21.2, layout: 'fit', crops: [], source: 'auto', shot: 2 },
    ],
  },
}

function seedVideoProject(root: string, createdAt: string): void {
  const dir = path.join(root, VIDEO_PROJECT_ID)
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true })
  const write = (name: string, data: unknown) =>
    fs.writeFileSync(path.join(dir, name), JSON.stringify(data))
  write('project.json', {
    schemaVersion: 1,
    id: VIDEO_PROJECT_ID,
    name: 'Small habits, big results (talk)',
    createdAt,
    language: 'en',
    source: { kind: 'file', path: FIXTURE_VIDEO, hash: VIDEO_HASH, sizeBytes: 1000 },
    media: {
      durationSec: 38.2,
      width: 640,
      height: 360,
      fps: 15,
      rotation: 0,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioChannels: 1,
      audioStreams: 1,
      variableFrameRate: false,
    },
  })
  write('state.json', {
    status: 'ready',
    stage: null,
    progress: null,
    errorCode: null,
    updatedAt: createdAt,
  })
  write('transcript.json', {
    version: 1,
    language: 'en',
    engine: { name: 'fixture', model: 'fixture' },
    sourceHash: VIDEO_HASH,
    duration: TALK.duration,
    speech: [],
    words: TALK.words,
  })
  write('clips.json', {
    version: 1,
    sourceHash: VIDEO_HASH,
    finder: { provider: 'fixture', model: 'fixture', promptVersion: 'fixture' },
    clips: VIDEO_CLIPS.map((c) => ({ ...c, favorite: false, origin: 'ai' })),
  })
  write('layout.json', { version: 1, sourceHash: VIDEO_HASH, clips: VIDEO_LAYOUTS })
  write('shots.json', {
    version: 1,
    sourceHash: VIDEO_HASH,
    analyzed: [[0, 38.2]],
    cuts: [11.3, 16.4],
  })
  // The fixture is already a small H.264 file: it stands in for the 360p preview copy.
  fs.copyFileSync(FIXTURE_VIDEO, path.join(dir, 'media', 'preview.mp4'))
  if (fs.existsSync(FFMPEG)) {
    const ff = (args: string[]) => execFileSync(FFMPEG, ['-v', 'error', '-y', ...args])
    ff([
      '-i',
      FIXTURE_VIDEO,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      path.join(dir, 'media', 'audio.wav'),
    ])
    ff([
      '-ss',
      '6',
      '-i',
      FIXTURE_VIDEO,
      '-frames:v',
      '1',
      '-q:v',
      '4',
      path.join(dir, 'media', 'thumb.jpg'),
    ])
  }
}

export function seedProjects(dataDir: string): void {
  const root = path.join(dataDir, 'Projects')
  seedVideoProject(root, new Date(Date.UTC(2026, 10, 8, 11, 0)).toISOString())
  PROJECTS.forEach((p, i) => {
    const dir = path.join(root, p.id)
    fs.mkdirSync(dir, { recursive: true })
    const createdAt = new Date(Date.UTC(2026, 10, 8, 12, i)).toISOString()
    const hash = `vch1-fixture-${i}`
    fs.writeFileSync(
      path.join(dir, 'project.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: p.id,
        name: p.name,
        createdAt,
        language: 'pt',
        source: p.url
          ? { kind: 'link', path: 'source.mp4', url: p.url, hash, sizeBytes: 0 }
          : { kind: 'file', path: `/fixtures/${p.id}.mp4`, hash, sizeBytes: 1000 },
        media:
          p.durationSec == null
            ? undefined
            : {
                durationSec: p.durationSec,
                width: 1920,
                height: 1080,
                fps: 30,
                rotation: 0,
                videoCodec: 'h264',
                audioCodec: 'aac',
                audioChannels: 2,
                audioStreams: 1,
                variableFrameRate: false,
              },
      }),
    )
    fs.writeFileSync(
      path.join(dir, 'state.json'),
      JSON.stringify({
        status: p.status,
        stage: p.stage ?? null,
        progress: p.progress ?? null,
        errorCode: p.errorCode ?? null,
        updatedAt: createdAt,
      }),
    )
    if (p.clips) {
      fs.writeFileSync(
        path.join(dir, 'clips.json'),
        JSON.stringify({
          version: 1,
          sourceHash: hash,
          finder: { provider: 'fixture', model: 'fixture', promptVersion: 'fixture' },
          clips: p.clips.map((c, n) => ({
            id: `clip-${String(n + 1).padStart(4, '0')}`,
            ranges: [[c.start, c.end]],
            title: c.title,
            score: c.score,
            hook: c.hook,
            reason: c.reason,
            keywords: [],
            favorite: c.favorite ?? false,
            origin: 'ai',
          })),
        }),
      )
      // The first ready project: face analysis ran out of time on two clips here, so its
      // Clips screen shows the note about centered framing.
      if (i === 0 && p.clips.length >= 2) {
        fs.writeFileSync(
          path.join(dir, 'framing.json'),
          JSON.stringify({
            tooSlow: ['clip-0001', 'clip-0002'],
            failed: [],
            updatedAt: createdAt,
          }),
        )
      }
    }
  })
}
