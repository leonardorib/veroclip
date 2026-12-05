/**
 * Where the bundled caption fonts are (D-013). Pure, so it can be tested with Windows
 * path rules. Packaged builds carry them in `resources/fonts` (an electron-builder
 * `extraResources` entry from `packages/captions/fonts/ttf`); development reads them
 * from the captions package.
 */
import path from 'node:path'
import { FONT_FACES } from '@veroclip/captions'

export interface FontDirInputs {
  isPackaged: boolean
  resourcesPath: string
  /** `app.getAppPath()`: the apps/desktop folder in development. */
  appPath: string
  platform?: NodeJS.Platform
}

export function captionFontsDir(i: FontDirInputs): string {
  const p = (i.platform ?? process.platform) === 'win32' ? path.win32 : path.posix
  return i.isPackaged
    ? p.join(i.resourcesPath, 'fonts')
    : p.join(i.appPath, '..', '..', 'packages', 'captions', 'fonts', 'ttf')
}

/** Every bundled caption font file (all are small; the job folder gets all of them). */
export function captionFontFiles(): string[] {
  return [...new Set(FONT_FACES.map((f) => f.file))]
}
