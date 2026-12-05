/**
 * The subset of sherpa-onnx-node (2.x) that VeroClip uses. The package ships JSDoc
 * types only; these mirror its `types.js` and `non-streaming-asr.js` / `vad.js`.
 */
declare module 'sherpa-onnx-node' {
  export interface SileroVadModelConfig {
    model: string
    threshold?: number
    minSilenceDuration?: number
    minSpeechDuration?: number
    windowSize?: number
    maxSpeechDuration?: number
  }

  export interface VadConfig {
    sileroVad: SileroVadModelConfig
    sampleRate?: number
    numThreads?: number
    provider?: string
    debug?: boolean | number
  }

  export interface SpeechSegment {
    /** Start, as a sample index in the stream fed to the detector. */
    start: number
    samples: Float32Array
  }

  export class Vad {
    constructor(config: VadConfig, bufferSizeInSeconds: number)
    acceptWaveform(samples: Float32Array): void
    isEmpty(): boolean
    isDetected(): boolean
    pop(): void
    clear(): void
    front(enableExternalBuffer?: boolean): SpeechSegment
    reset(): void
    flush(): void
  }

  export interface OfflineRecognizerConfig {
    featConfig?: { sampleRate?: number; featureDim?: number }
    modelConfig: {
      transducer?: { encoder: string; decoder: string; joiner: string }
      tokens: string
      numThreads?: number
      provider?: string
      debug?: boolean | number
      modelType?: string
    }
    decodingMethod?: string
  }

  /** `OfflineRecognitionResult::AsJsonString()`; times are seconds from the stream start. */
  export interface OfflineRecognizerResult {
    text: string
    lang: string
    tokens: string[]
    timestamps: number[]
    /** Per-token durations; filled by TDT models (Parakeet), empty for others. */
    durations: number[]
    ys_log_probs: number[]
    words: number[]
  }

  export interface Waveform {
    samples: Float32Array
    sampleRate: number
  }

  export class OfflineStream {
    acceptWaveform(obj: Waveform): void
  }

  export class OfflineRecognizer {
    constructor(config: OfflineRecognizerConfig)
    static createAsync(config: OfflineRecognizerConfig): Promise<OfflineRecognizer>
    createStream(): OfflineStream
    decode(stream: OfflineStream): void
    decodeAsync(stream: OfflineStream): Promise<OfflineRecognizerResult>
    getResult(stream: OfflineStream): OfflineRecognizerResult
  }

  export const version: string
  export const gitSha1: string
  export const onnxruntimeVersion: string
}
