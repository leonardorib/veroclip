#!/usr/bin/env node
// Generates the small synthetic test fixtures in fixtures/ (v0.md §1: "a few seconds
// each, generated with ffmpeg"). The speech comes from two openly licensed voices run
// with sherpa-onnx (already a dependency), the video from ffmpeg test sources encoded
// with VideoToolbox (never libx264, D-012). macOS only, for VideoToolbox; the outputs
// are committed, so CI never runs this.
//
// The voices are downloaded once into a cache folder (VEROCLIP_TTS_CACHE, or
// ~/Library/Caches/veroclip-tts) and checked against pinned SHA-256s. Both are Piper voices:
// - English: "en_US-ljspeech-high", trained from scratch on the LJ Speech dataset (public
//   domain), as packaged by sherpa-onnx.
// - Portuguese: "pt_BR-cadu-medium", trained on the cadu dataset (CC0), starting from the
//   rdh base voice (CC0), from Piper's voice repository. sherpa-onnx can't load it as
//   published, so the script adds the settings sherpa-onnx reads from a model's metadata
//   and writes its token table (see piperVoiceDir).
//
// `pnpm fixtures` regenerates them all; `pnpm fixtures talk-en-16x9` only the ones named.
//
// sherpa-onnx 2 has no built-in phonemizer, so every line carries its phonemes, as Piper
// makes them: espeak-ng's IPA for each clause, then the clause's punctuation, with a space
// after , : and ;, decomposed (NFD). To change a line, make its phonemes the same way:
// - English: `espeak-ng -q --ipa -v en "Here is the trick"` for each clause (the voice was
//   trained with voice "en" and an espeak-ng 1.52 of 2023);
// - Portuguese: Piper 1.5's own phonemizer (piper-tts 1.5.0 from PyPI, in a throwaway
//   virtualenv), whose newer espeak-ng rules the voice was trained with:
//   `EspeakPhonemizer().phonemize('pt-br', text)` from `piper.phonemize_espeak`.
// Checked on 2026-12-02: for the same phonemes, this script's token IDs and audio match
// Piper's own, apart from the silence sherpa-onnx trims at both ends.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'fixtures')
const ffmpeg = path.join(
  root,
  'apps/desktop/resources/bin',
  `${process.platform}-${process.arch}`,
  'ffmpeg',
)
if (process.platform !== 'darwin')
  throw new Error('make-fixtures runs on macOS only (it encodes with VideoToolbox)')
if (!fs.existsSync(ffmpeg)) throw new Error(`Build the LGPL ffmpeg first: ${ffmpeg}`)
const sherpa = createRequire(path.join(root, 'apps/desktop/package.json'))('sherpa-onnx-node')
const cache =
  process.env.VEROCLIP_TTS_CACHE ?? path.join(os.homedir(), 'Library', 'Caches', 'veroclip-tts')
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(cache, { recursive: true })
const NAMES = ['talk-en-16x9', 'talk-ptbr-16x9', 'vertical-9x16', 'no-audio']
const only = process.argv.slice(2)
for (const name of only) if (!NAMES.includes(name)) throw new Error(`No fixture named ${name}`)
const wanted = (name) => only.length === 0 || only.includes(name)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-fixtures-'))

const SHERPA_RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models'
const PIPER_VOICES =
  'https://huggingface.co/rhasspy/piper-voices/resolve/cf910fb59f1d79ab3b625a63993a108751c6c25d'
const VOICES = {
  en: {
    name: 'vits-piper-en_US-ljspeech-high',
    // sherpa-onnx's package: the voice with its metadata and token table already added.
    archiveSha256: '00c6408d2409050312193b0d40ae07fde28af7d3d45a56efcc55440db516b935',
    model: 'en_US-ljspeech-high.onnx',
    config: 'en_US-ljspeech-high.onnx.json',
    // The voice's own settings (its .onnx.json), with less noise than its 0.667: steadier
    // speech, which the recognizer transcribes more reliably.
    settings: { noiseScale: 0.5, noiseScaleW: 0.333, lengthScale: 1 },
  },
  pt: {
    name: 'piper-pt_BR-cadu-medium',
    url: `${PIPER_VOICES}/pt/pt_BR/cadu/medium/pt_BR-cadu-medium`,
    onnxSha256: 'd5a662e3f606d5a49dd29ba9ce90c304ae45dd9543f8b0c773bcb0de282499de',
    configSha256: '9fa837b7c1237ea5978bcd7be38c130798e8faa064f754873bb4ce5fc498bd88',
    // The voice's own settings (its .onnx.json).
    settings: { noiseScale: 0.5, noiseScaleW: 0.333, lengthScale: 1 },
  },
}

// Each English line starts at a fixed time, a little after a clip boundary the e2e tests
// use (e2e/fixtures.ts: 0.2, 5.8, 21.4…), so their ranges keep pointing at the same
// sentences whenever the fixture is regenerated. A little after, because the recognizer
// puts a line's first word up to 0.3 s before its sound starts.
const EN = {
  durationSec: 38.2,
  lines: [
    {
      at: 0.55,
      text: 'Welcome to the show. Today we talk about how small habits change everything.',
      phonemes: [
        'wˈɛlkʌm tə ðə ʃˈəʊ.',
        'tədˈeɪ wiː tˈɔːk ɐbˌaʊt hˌaʊ smˈɔːl hˈabɪts tʃˈeɪndʒ ˈɛvɹɪθˌɪŋ.',
      ],
    },
    {
      at: 6.15,
      text: 'Most people think success comes from one big decision. It does not.',
      phonemes: ['mˈəʊst pˈiːpəl θˈɪŋk səksˈɛs kˈʌmz fɹɒm wˈɒn bˈɪɡ dɪsˈɪʒən.', 'ɪt dʌznˈɒt.'],
    },
    {
      at: 11.65,
      text: 'It comes from what you do every single morning, when nobody is watching.',
      phonemes: ['ɪt kˈʌmz fɹɒm wɒt juː dˈuː ˈɛvɹɪ sˈɪŋɡəl mˈɔːnɪŋ, wˌɛn nˈəʊbɒdi ɪz wˈɒtʃɪŋ.'],
    },
    {
      at: 16.75,
      text: 'Here is the trick. Start so small that it feels almost silly.',
      phonemes: ['hˈiəɹ ɪz ðə tɹˈɪk.', 'stˈɑːt sˌəʊ smˈɔːl ðˌatɪt fˈiːlz ˈɔːlməʊst sˈɪli.'],
    },
    {
      at: 21.85,
      text: 'Two minutes of reading. One glass of water. Ten push ups.',
      phonemes: ['tˈuː mˈɪnɪts ɒv ɹˈiːdɪŋ.', 'wˈɒn ɡlˈas ɒv wˈɔːtə.', 'tˈɛn pˈʊʃ ˈʌps.'],
    },
    {
      at: 27.15,
      text: 'After a month, those tiny wins add up, and you become a different person.',
      phonemes: ['ˈaftəɹ ɐ mˈʌnθ, ðəʊz tˈaɪni wˈɪnz ˈad ˈʌp, and juː bɪkˌʌm ɐ dˈɪfɹənt pˈɜːsən.'],
    },
    {
      at: 32.65,
      text: 'So my advice is simple. Pick one habit tonight, and start tomorrow.',
      phonemes: ['sˌəʊ maɪ ɐdvˈaɪs ɪz sˈɪmpəl.', 'pˈɪk wˈɒn hˈabɪt tənˈaɪt, and stˈɑːt təmˈɒɹəʊ.'],
    },
  ],
}

const PT = {
  lines: [
    {
      text: 'Bem-vindos ao programa. Hoje a gente vai falar sobre dinheiro e escolhas.',
      phonemes: [
        'bˈeɪnvˈĩndʊz aʊ pɾˌoɡɾˈɐ̃mɐ.',
        'ˈoʒj a ʒˈẽntʃɪ vaɪ falˈaɾ sˈobɾɪ dʒˌiɲˈeɪɾʊ iʲ ˌeskˈoʎɐs.',
      ],
    },
    {
      text: 'Ninguém na escola te explica o que são juros compostos.',
      phonemes: ['nĩŋɡˈeɪn na ˌeskˈɔlɐ tʃj ˌesplˈikɐ ʊ kɪ sɐ̃ʊ̃ ʒˈuɾʊs kˌõmpˈɔstʊs.'],
    },
    {
      text: 'E isso faz uma diferença enorme na vida de qualquer pessoa.',
      phonemes: ['iʲ ˈisʊ faz ˌumɐ dʒˌifeɾˈẽnsɐ ˌenˈɔɾmɪ na vˈidɐ dʒɪ kwaʊkˈɛɾ pˌesˈoɐ.'],
    },
    {
      text: 'Se você guardar um pouco todo mês, o tempo trabalha a seu favor.',
      phonemes: ['sˈɪ vosˈe ɡwaɾdˈaɾ ũm pˈoʊkʊ tˈodʊ mˈes, ʊ tˈẽmpʊ tɾˌabˈaʎɐ a seʊ favˈoɾ.'],
    },
    {
      text: 'O segredo não é ganhar muito. É começar cedo e não parar.',
      phonemes: ['ʊ sˌeɡɾˈedʊ nɐ̃ʊ̃ ɛ ɡɐ̃ɲˈaɾ mˈũɪ̃tʊ.', 'ɛ kˌomesˈaɾ sˈedʊ i nɐ̃ʊ̃ paɾˈaɾ.'],
    },
    {
      text: 'Então anota aí: comece pequeno, mas comece hoje.',
      phonemes: ['ẽntˈɐ̃ʊ̃ ˌɐnˈɔtɐ aˈi: kˌomˈɛsɪ pˌekˈenʊ, mas kˌomˈɛsɪʲ ˈoʒɪ.'],
    },
  ],
}

/** The pause between lines that don't set their own start time. */
const GAP_SEC = 0.6
/** The talks' frame rate. */
const FPS = 15

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** Downloads `url` to `file` unless it's already there with the pinned SHA-256. */
async function download(url, file, expected) {
  if (fs.existsSync(file) && sha256(file) === expected) return
  console.log(`Downloading ${path.basename(file)}…`)
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${url}`)
  const partial = `${file}.partial`
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(partial))
  const got = sha256(partial)
  if (got !== expected) {
    fs.rmSync(partial, { force: true })
    throw new Error(`${url}: SHA-256 ${got}, expected ${expected}`)
  }
  fs.renameSync(partial, file)
}

/** A voice packaged by sherpa-onnx: download and unpack its archive the first time. */
async function archiveVoiceDir(voice) {
  const dir = path.join(cache, voice.name)
  const marker = path.join(dir, '.sha256')
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === voice.archiveSha256) return dir
  const archive = path.join(cache, `${voice.name}.tar.bz2`)
  await download(`${SHERPA_RELEASES}/${voice.name}.tar.bz2`, archive, voice.archiveSha256)
  fs.rmSync(dir, { recursive: true, force: true })
  execFileSync('tar', ['-xjf', archive, '-C', cache])
  fs.writeFileSync(marker, voice.archiveSha256)
  return dir
}

/**
 * Piper 1.5 voices merge some diphthongs into one token ("aɪ"). sherpa-onnx takes one
 * character per token, so each of them gets a private-use character in the token table.
 */
function vowelClusters(config) {
  const clusters = config.vowel_clusters ?? []
  // codepoints() merges pairs only.
  if (clusters.some((c) => c.length !== 2))
    throw new Error('Expected vowel clusters of two phonemes')
  return new Map(clusters.map((c, i) => [c.join(''), String.fromCodePoint(0xe000 + i)]))
}

/** One entry of an ONNX model's metadata: ModelProto field 14, a key (1) and a value (2). */
function onnxMetadata(key, value) {
  const field = (tag, bytes) => {
    const len = []
    for (let n = bytes.length; ; n >>>= 7) {
      if (n < 128) {
        len.push(n)
        break
      }
      len.push((n & 127) | 128)
    }
    return Buffer.concat([Buffer.from([tag, ...len]), bytes])
  }
  const entry = Buffer.concat([
    field(0x0a, Buffer.from(key, 'utf8')),
    field(0x12, Buffer.from(String(value), 'utf8')),
  ])
  return field(0x72, entry)
}

/**
 * A voice from Piper's repository, made loadable by sherpa-onnx the first time: the model
 * gets the metadata sherpa-onnx reads (appending a field to a protobuf message adds to it),
 * and a tokens.txt is written from the voice's phoneme map.
 */
async function piperVoiceDir(voice) {
  const dir = path.join(cache, voice.name)
  const marker = path.join(dir, '.prepared')
  const stamp = `${voice.onnxSha256} ${voice.configSha256}`
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === stamp) return dir
  fs.mkdirSync(dir, { recursive: true })
  const onnx = path.join(dir, 'voice.onnx')
  await download(`${voice.url}.onnx`, onnx, voice.onnxSha256)
  await download(`${voice.url}.onnx.json`, path.join(dir, 'voice.onnx.json'), voice.configSha256)
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'voice.onnx.json'), 'utf8'))
  const metadata = {
    model_type: 'vits',
    comment: 'piper',
    language: config.language.name_english,
    voice: config.espeak.voice,
    version: 1,
    has_espeak: 1,
    n_speakers: config.num_speakers,
    sample_rate: config.audio.sample_rate,
  }
  fs.writeFileSync(
    path.join(dir, 'model.onnx'),
    Buffer.concat([
      fs.readFileSync(onnx),
      ...Object.entries(metadata).map(([k, v]) => onnxMetadata(k, v)),
    ]),
  )
  const clusters = vowelClusters(config)
  const tokens = Object.entries(config.phoneme_id_map).map(
    ([phoneme, [id]]) => `${clusters.get(phoneme) ?? phoneme} ${id}`,
  )
  fs.writeFileSync(path.join(dir, 'tokens.txt'), `${tokens.join('\n')}\n`)
  fs.writeFileSync(marker, stamp)
  return dir
}

async function loadVoice(voice) {
  const archived = Boolean(voice.archiveSha256)
  const dir = archived ? await archiveVoiceDir(voice) : await piperVoiceDir(voice)
  const config = path.join(dir, archived ? voice.config : 'voice.onnx.json')
  const tts = new sherpa.OfflineTts({
    model: {
      vits: {
        model: path.join(dir, archived ? voice.model : 'model.onnx'),
        tokens: path.join(dir, 'tokens.txt'),
        ...voice.settings,
      },
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    maxNumSentences: 1,
  })
  return { tts, clusters: vowelClusters(JSON.parse(fs.readFileSync(config, 'utf8'))) }
}

/** A sentence's phonemes as sherpa-onnx's characters, diphthongs merged as Piper does. */
function codepoints(phonemes, clusters) {
  const chars = Array.from(phonemes.normalize('NFD'))
  const out = []
  for (let i = 0; i < chars.length; ) {
    const pair = clusters.get(chars[i] + (chars[i + 1] ?? ''))
    out.push((pair ?? chars[i]).codePointAt(0))
    i += pair ? 2 : 1
  }
  return out
}

function speak(voice, line) {
  const phonemeCodepoints = line.phonemes.map((s) => codepoints(s, voice.clusters))
  return voice.tts.generate({
    text: line.text,
    sid: 0,
    speed: 1,
    generationConfig: { sid: 0, speed: 1, phonemeCodepoints },
  }).samples
}

/**
 * Speaks every line onto one track and writes it as a WAV file. Returns the track's
 * length in seconds, a whole number of video frames.
 */
function speakTrack(voice, talk, file) {
  const rate = voice.tts.sampleRate
  const pieces = []
  let end = 0
  for (const line of talk.lines) {
    const at = line.at ?? (pieces.length ? end + GAP_SEC : 0)
    if (at < end) throw new Error(`"${line.text}" starts before the line before it ends`)
    const samples = speak(voice, line)
    pieces.push({ offset: Math.round(at * rate), samples })
    end = at + samples.length / rate
  }
  const duration = talk.durationSec ?? Math.ceil(end * FPS) / FPS
  if (end > duration) throw new Error(`The speech runs past ${duration} s`)
  const track = new Float32Array(Math.round(duration * rate))
  for (const { offset, samples } of pieces) track.set(samples, offset)
  sherpa.writeWave(file, { samples: track, sampleRate: rate })
  return duration
}

function ff(args) {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
}

const VIDEO = ['-c:v', 'h264_videotoolbox', '-b:v', '120k', '-pix_fmt', 'yuv420p', '-g', '8']
const AUDIO = ['-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-ar', '44100']

async function talk(name, voice, script, size) {
  if (!wanted(name)) return
  const wav = path.join(tmp, `${name}.wav`)
  const duration = speakTrack(await loadVoice(voice), script, wav)
  // The picture is exactly as long as the speech (`-shortest` overshoots by up to a second).
  ff([
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${size}:rate=${FPS}:duration=${duration}`,
    '-i',
    wav,
    ...VIDEO,
    ...AUDIO,
    '-movflags',
    '+faststart',
    path.join(out, `${name}.mp4`),
  ])
}

await talk('talk-en-16x9', VOICES.en, EN, '640x360')
await talk('talk-ptbr-16x9', VOICES.pt, PT, '640x360')
// A vertical source (robustness: already vertical, skip or adapt the reframing).
if (wanted('vertical-9x16'))
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=360x640:rate=30:duration=4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330:duration=4',
    ...VIDEO,
    ...AUDIO,
    path.join(out, 'vertical-9x16.mp4'),
  ])
// No audio track (robustness: a clear rejection).
if (wanted('no-audio'))
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=30:duration=3',
    ...VIDEO,
    path.join(out, 'no-audio.mp4'),
  ])

fs.rmSync(tmp, { recursive: true, force: true })
for (const f of fs.readdirSync(out))
  console.log(`${f}  ${(fs.statSync(path.join(out, f)).size / 1024).toFixed(0)} KB`)
