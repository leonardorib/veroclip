/**
 * The transcription models, as download-manifest entries (v0.md §3). Sizes and
 * SHA-256s were computed from the downloaded files on 2026-11-08 (they match the
 * Hugging Face LFS ids). The Hugging Face URL is pinned to a commit, so it can't change
 * under us.
 */
import path from 'node:path'
import type { ManifestEntry } from '../downloads/manifest'

export const PARAKEET_ID = 'parakeet-tdt-0.6b-v3-int8'
export const SILERO_VAD_ID = 'silero-vad'

/** NVIDIA Parakeet TDT 0.6B v3, int8, exported for sherpa-onnx by its authors. */
export const PARAKEET_V3_INT8: ManifestEntry = {
  id: PARAKEET_ID,
  baseUrl:
    'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/',
  license: 'CC-BY-4.0 (NVIDIA parakeet-tdt-0.6b-v3)',
  files: [
    {
      path: 'encoder.int8.onnx',
      size: 652282294,
      sha256: '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479',
    },
    {
      path: 'decoder.int8.onnx',
      size: 11845274,
      sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5',
    },
    {
      path: 'joiner.int8.onnx',
      size: 6355277,
      sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98',
    },
    {
      path: 'tokens.txt',
      size: 93939,
      sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
    },
  ],
}

/** Silero VAD (ONNX), as published with sherpa-onnx's model releases. */
export const SILERO_VAD: ManifestEntry = {
  id: SILERO_VAD_ID,
  baseUrl: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/',
  license: 'MIT (snakers4/silero-vad)',
  files: [
    {
      path: 'silero_vad.onnx',
      size: 643854,
      sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
    },
  ],
}

export const TRANSCRIPTION_MODELS: ManifestEntry[] = [PARAKEET_V3_INT8, SILERO_VAD]

export interface ModelPaths {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
  vad: string
}

export function transcriptionModelPaths(modelsRoot: string): ModelPaths {
  const p = path.join(modelsRoot, PARAKEET_ID)
  return {
    encoder: path.join(p, 'encoder.int8.onnx'),
    decoder: path.join(p, 'decoder.int8.onnx'),
    joiner: path.join(p, 'joiner.int8.onnx'),
    tokens: path.join(p, 'tokens.txt'),
    vad: path.join(modelsRoot, SILERO_VAD_ID, 'silero_vad.onnx'),
  }
}
