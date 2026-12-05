/**
 * Where VeroClip keeps its files. Pure (no Electron imports) so it can be tested with
 * both POSIX and Windows path rules.
 *
 * - Data root: large files live in local (not roaming) app data on Windows
 *   (`%LOCALAPPDATA%\VeroClip`, PLAN.md §7) and in Application Support on macOS.
 *   `VEROCLIP_DATA_DIR` overrides it (tests, e2e, the dev CLI).
 * - Bundled tools (ffmpeg, yt-dlp…): `resources/bin` in packaged builds, and
 *   `apps/desktop/resources/bin/<platform>-<arch>` in development.
 */
import path from 'node:path'

export interface AppPaths {
  dataRoot: string
  projectsRoot: string
  modelsRoot: string
  /** Add-ons downloaded on demand, such as link import's yt-dlp and Deno (D-028). */
  toolsRoot: string
  logsRoot: string
  tmpRoot: string
  dbFile: string
  binDir: string
  /** Every third-party license text (scripts/notices.mjs): next to the app when packaged. */
  noticesFile: string
}

export interface PathInputs {
  platform: NodeJS.Platform
  arch: string
  env: Record<string, string | undefined>
  /** Electron's `app.getPath('userData')`. */
  userData: string
  isPackaged: boolean
  /** `process.resourcesPath` (packaged) */
  resourcesPath: string
  /** `app.getAppPath()` (development: the apps/desktop folder) */
  appPath: string
  appName?: string
}

export function pathApi(platform: NodeJS.Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}

export function resolveAppPaths(i: PathInputs): AppPaths {
  const p = pathApi(i.platform)
  const name = i.appName ?? 'VeroClip'
  let dataRoot: string
  if (i.env.VEROCLIP_DATA_DIR) {
    dataRoot = p.resolve(i.env.VEROCLIP_DATA_DIR)
  } else if (i.platform === 'win32' && i.env.LOCALAPPDATA) {
    dataRoot = p.join(i.env.LOCALAPPDATA, name)
  } else {
    dataRoot = i.userData
  }
  const binDir = i.isPackaged
    ? p.join(i.resourcesPath, 'bin')
    : p.join(i.appPath, 'resources', 'bin', `${i.platform}-${i.arch}`)
  return {
    dataRoot,
    projectsRoot: p.join(dataRoot, 'Projects'),
    // Tests and the dev CLI can share one downloaded copy of the models.
    modelsRoot: i.env.VEROCLIP_MODELS_DIR
      ? p.resolve(i.env.VEROCLIP_MODELS_DIR)
      : p.join(dataRoot, 'Models'),
    // Tests and the dev CLI can share one installed copy of the link-import add-on.
    toolsRoot: i.env.VEROCLIP_TOOLS_DIR
      ? p.resolve(i.env.VEROCLIP_TOOLS_DIR)
      : p.join(dataRoot, 'Tools'),
    logsRoot: p.join(dataRoot, 'Logs'),
    tmpRoot: p.join(dataRoot, 'Temp'),
    dbFile: p.join(dataRoot, 'veroclip.db'),
    binDir,
    noticesFile: i.isPackaged
      ? p.join(i.resourcesPath, 'THIRD_PARTY_NOTICES.txt')
      : p.join(i.appPath, 'out', 'notices', 'THIRD_PARTY_NOTICES.txt'),
  }
}

/** The file name of a bundled executable on this platform. */
export function exeName(platform: NodeJS.Platform, name: string): string {
  return platform === 'win32' ? `${name}.exe` : name
}
