import { describe, expect, it } from 'vitest'
import { exeName, resolveAppPaths } from '../../src/main/paths'

const base = {
  arch: 'x64',
  isPackaged: false,
  resourcesPath: '/Applications/VeroClip.app/Contents/Resources',
  appPath: '/repo/apps/desktop',
}

describe('resolveAppPaths', () => {
  it('uses Application Support on macOS', () => {
    const p = resolveAppPaths({
      ...base,
      platform: 'darwin',
      arch: 'arm64',
      env: {},
      userData: '/Users/joão/Library/Application Support/VeroClip',
    })
    expect(p.projectsRoot).toBe('/Users/joão/Library/Application Support/VeroClip/Projects')
    expect(p.dbFile).toBe('/Users/joão/Library/Application Support/VeroClip/veroclip.db')
    expect(p.binDir).toBe('/repo/apps/desktop/resources/bin/darwin-arm64')
    expect(p.noticesFile).toBe('/repo/apps/desktop/out/notices/THIRD_PARTY_NOTICES.txt')
  })
  it('uses local (not roaming) app data on Windows, with accents and spaces', () => {
    const p = resolveAppPaths({
      ...base,
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\João\\AppData\\Local' },
      userData: 'C:\\Users\\João\\AppData\\Roaming\\VeroClip',
      isPackaged: true,
      resourcesPath: 'C:\\Users\\João\\AppData\\Local\\Programs\\VeroClip\\resources',
      appPath: 'C:\\x',
    })
    expect(p.dataRoot).toBe('C:\\Users\\João\\AppData\\Local\\VeroClip')
    expect(p.projectsRoot).toBe('C:\\Users\\João\\AppData\\Local\\VeroClip\\Projects')
    expect(p.modelsRoot).toBe('C:\\Users\\João\\AppData\\Local\\VeroClip\\Models')
    expect(p.binDir).toBe('C:\\Users\\João\\AppData\\Local\\Programs\\VeroClip\\resources\\bin')
    expect(p.noticesFile).toBe(
      'C:\\Users\\João\\AppData\\Local\\Programs\\VeroClip\\resources\\THIRD_PARTY_NOTICES.txt',
    )
  })
  it('honors VEROCLIP_DATA_DIR', () => {
    const p = resolveAppPaths({
      ...base,
      platform: 'win32',
      env: { VEROCLIP_DATA_DIR: 'D:\\Área de Trabalho\\data' },
      userData: 'C:\\u',
    })
    expect(p.dataRoot).toBe('D:\\Área de Trabalho\\data')
    expect(p.logsRoot).toBe('D:\\Área de Trabalho\\data\\Logs')
  })
  it('names executables per platform', () => {
    expect(exeName('win32', 'ffmpeg')).toBe('ffmpeg.exe')
    expect(exeName('darwin', 'ffmpeg')).toBe('ffmpeg')
  })
})
