/**
 * Third-party components VeroClip ships or downloads, for the About and Licenses dialog.
 * D-012: ffmpeg is LGPL; we show the notice and where to get its source and our build
 * script. Names and license identifiers are not translated.
 */
export interface LicenseEntry {
  name: string
  license: string
  url: string
  /** What it does in VeroClip (an i18n key under settings.licenses.uses). */
  use: 'video' | 'captions' | 'transcription' | 'faces' | 'links' | 'ui' | 'fonts'
  /**
   * Not in the installer: downloaded from its official releases when first needed (D-028,
   * the link-import add-on).
   */
  onDemand?: true
}

export const FFMPEG_SOURCE_URL = 'https://ffmpeg.org/download.html'

export const LICENSES: LicenseEntry[] = [
  {
    name: 'FFmpeg',
    license: 'LGPL-2.1-or-later',
    url: 'https://ffmpeg.org/legal.html',
    use: 'video',
  },
  {
    name: 'dav1d',
    license: 'BSD-2-Clause',
    url: 'https://code.videolan.org/videolan/dav1d',
    use: 'video',
  },
  { name: 'libass', license: 'ISC', url: 'https://github.com/libass/libass', use: 'captions' },
  { name: 'FreeType', license: 'FTL', url: 'https://freetype.org/license.html', use: 'captions' },
  {
    name: 'HarfBuzz',
    license: 'MIT',
    url: 'https://github.com/harfbuzz/harfbuzz',
    use: 'captions',
  },
  {
    name: 'GNU FriBidi',
    license: 'LGPL-2.1-or-later',
    url: 'https://github.com/fribidi/fribidi',
    use: 'captions',
  },
  // Built into the Windows ffmpeg only (scripts/ffmpeg/build-windows.sh, D-030).
  { name: 'zlib (Windows)', license: 'Zlib', url: 'https://zlib.net', use: 'video' },
  {
    name: 'NVIDIA codec headers (Windows)',
    license: 'MIT',
    url: 'https://github.com/FFmpeg/nv-codec-headers',
    use: 'video',
  },
  {
    name: 'AMD AMF headers (Windows)',
    license: 'MIT',
    url: 'https://github.com/GPUOpen-LibrariesAndSDKs/AMF',
    use: 'video',
  },
  {
    name: 'Intel oneVPL dispatcher (Windows)',
    license: 'MIT',
    url: 'https://github.com/intel/libvpl',
    use: 'video',
  },
  {
    name: 'MinGW-w64 runtime and winpthreads (Windows)',
    license: 'MinGW-w64 runtime license (BSD-style) / MIT',
    url: 'https://www.mingw-w64.org',
    use: 'video',
  },
  {
    name: 'JASSUB',
    license: 'MIT (bundled libraries: see above)',
    url: 'https://github.com/ThaUnknown/jassub',
    use: 'captions',
  },
  {
    name: 'sherpa-onnx',
    license: 'Apache-2.0',
    url: 'https://github.com/k2-fsa/sherpa-onnx',
    use: 'transcription',
  },
  {
    name: 'ONNX Runtime',
    license: 'MIT',
    url: 'https://github.com/microsoft/onnxruntime',
    use: 'transcription',
  },
  {
    name: 'NVIDIA Parakeet TDT 0.6B v3',
    license: 'CC-BY-4.0',
    url: 'https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3',
    use: 'transcription',
  },
  {
    name: 'Silero VAD',
    license: 'MIT',
    url: 'https://github.com/snakers4/silero-vad',
    use: 'transcription',
  },
  {
    name: 'YuNet face detection model (OpenCV Model Zoo)',
    license: 'MIT',
    url: 'https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet',
    use: 'faces',
  },
  {
    name: 'ONNX Runtime Web',
    license: 'MIT',
    url: 'https://github.com/microsoft/onnxruntime',
    use: 'faces',
  },
  {
    name: 'MediaPipe (with the Face Landmarker model)',
    license: 'Apache-2.0',
    url: 'https://github.com/google-ai-edge/mediapipe',
    use: 'faces',
  },
  {
    name: 'mp4box.js',
    license: 'BSD-3-Clause',
    url: 'https://github.com/gpac/mp4box.js',
    use: 'faces',
  },
  {
    name: 'yt-dlp (and the libraries in its THIRD_PARTY_LICENSES)',
    license: 'Unlicense',
    url: 'https://github.com/yt-dlp/yt-dlp',
    use: 'links',
    onDemand: true,
  },
  {
    name: 'Deno',
    license: 'MIT',
    url: 'https://github.com/denoland/deno',
    use: 'links',
    onDemand: true,
  },
  {
    name: 'Brotli, mimalloc, Emscripten runtime and libc (in JASSUB)',
    license: 'MIT / Apache-2.0 WITH LLVM-exception',
    url: 'https://github.com/ThaUnknown/jassub',
    use: 'captions',
  },
  { name: 'Electron', license: 'MIT', url: 'https://github.com/electron/electron', use: 'ui' },
  { name: 'React', license: 'MIT', url: 'https://github.com/facebook/react', use: 'ui' },
  {
    name: 'Radix UI, shadcn/ui, lucide',
    license: 'MIT / ISC',
    url: 'https://ui.shadcn.com',
    use: 'ui',
  },
  { name: 'Inter', license: 'OFL-1.1', url: 'https://rsms.me/inter/', use: 'fonts' },
  {
    name: 'Poppins, Anton, Archivo Black, Bebas Neue',
    license: 'OFL-1.1',
    url: 'https://github.com/google/fonts',
    use: 'fonts',
  },
]
