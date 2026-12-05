/**
 *   pnpm cli eval-prep [--ids a,b] [--limit n]
 *
 * Prepares the clip-finder eval's transcript cache (D-018): for each video in
 * local/eval/test-set.json (git-ignored; format in packages/clip-finder/eval/
 * test-set.example.json), downloads ONLY its audio with the bundled
 * yt-dlp, makes the 16 kHz WAV, transcribes it with Parakeet and writes
 * local/eval/<id>/transcript.json, which `pnpm eval` reads. Already-done videos are
 * skipped. Dev only: videos and transcripts stay in the git-ignored local/ folder.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { app } from 'electron'
import { runFfmpeg } from '../media/ffmpeg'
import { sourceHash } from '../media/hash'
import { audioArgs } from '../media/ingest'
import { downloadAudio } from '../media/ytdlp'
import { ytdlpTools } from '../pipeline/import-link'
import { mediaTools } from '../pipeline/media'
import { modelsInstalled } from '../pipeline/transcribe-stage'
import { transcribeFile } from '../transcription/run'
import { buildTranscript, writeTranscript } from '../transcription/transcript'
import { registerCliCommand } from './index'
import { progressPrinter } from './progress'

interface TestVideo {
  id: string
  url: string
  language: string
  title?: string
}

registerCliCommand('eval-prep', {
  summary: 'Download the eval test set’s audio and transcribe it into local/eval (dev only)',
  usage: 'eval-prep [--ids a,b] [--limit n]',
  async run(ctx, argv) {
    const { values } = parseArgs({
      args: argv,
      options: { ids: { type: 'string' }, limit: { type: 'string' } },
    })
    const repo = path.resolve(app.getAppPath(), '../..')
    const setFile = path.join(repo, 'local', 'eval', 'test-set.json')
    if (!fs.existsSync(setFile)) {
      console.error(
        'No test set at local/eval/test-set.json. Copy packages/clip-finder/eval/test-set.example.json there and list the videos to evaluate.',
      )
      return 1
    }
    const set = JSON.parse(fs.readFileSync(setFile, 'utf8')) as {
      videos: TestVideo[]
    }
    const wanted = values.ids ? new Set(values.ids.split(',')) : null
    let videos = set.videos.filter((v) => !wanted || wanted.has(v.id))
    if (values.limit) videos = videos.slice(0, Number(values.limit))
    if (!(await modelsInstalled(ctx))) {
      console.error('Speech models missing: run `pnpm cli models download` first.')
      return 1
    }
    const media = await mediaTools(ctx)
    const tools = await ytdlpTools(ctx)
    const p = progressPrinter()
    const results: { id: string; status: string; seconds?: number }[] = []
    for (const v of videos) {
      const dir = path.join(repo, 'local', 'eval', v.id)
      const out = path.join(dir, 'transcript.json')
      if (fs.existsSync(out)) {
        results.push({ id: v.id, status: 'cached' })
        continue
      }
      const t0 = Date.now()
      try {
        fs.mkdirSync(dir, { recursive: true })
        // Reuse a finished download instead of fetching it again.
        const existing = fs
          .readdirSync(dir)
          .find((f) => f.startsWith('audio.') && !/\.(wav|part|ytdl|tmp)$/.test(f))
        const audio = existing
          ? path.join(dir, existing)
          : await downloadAudio(tools, v.url, dir, {
              onProgress: (f) => p.update(`${v.id} download`, f),
            })
        p.done()
        // An audio-only download: its first (only) stream is the audio.
        const wav = path.join(dir, 'audio.wav')
        if (!fs.existsSync(wav)) {
          await runFfmpeg(media.ffmpeg, audioArgs(audio, 0, wav), {
            onProgress: (_f, t) => p.update(`${v.id} wav ${Math.round(t / 60)} min`, 0),
          })
          p.done()
        }
        const result = await transcribeFile(
          { wavPath: wav, language: v.language, modelsRoot: ctx.paths.modelsRoot },
          {
            onProgress: (x) => p.update(`${v.id} transcribe`, x),
            log: ctx.log.child('transcribe'),
          },
        )
        p.done()
        const { hash } = await sourceHash(audio)
        await writeTranscript(
          out,
          buildTranscript(result, { language: v.language, sourceHash: hash }),
        )
        fs.rmSync(wav, { force: true })
        results.push({ id: v.id, status: 'done', seconds: Math.round((Date.now() - t0) / 1000) })
      } catch (err) {
        p.done()
        console.error(`${v.id}: ${(err as Error).message}`)
        results.push({ id: v.id, status: `failed (${(err as { code?: string }).code ?? 'error'})` })
      }
    }
    console.log(JSON.stringify(results, null, 2))
    return results.some((r) => r.status.startsWith('failed')) ? 1 : 0
  },
})
