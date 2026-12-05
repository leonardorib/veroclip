/**
 * `pnpm cli link-tools [status|install|update|remove]`: the link-import add-on (D-028) from
 * the command line, through the same service the app uses. Development and CI only.
 */
import { AppError } from '@shared/errors'
import { LinkToolsService, linkToolsConfig } from '../link-tools/service'
import { forgetYtdlpTools } from '../pipeline/import-link'
import { registerCliCommand } from './index'

const HINTS: Partial<Record<string, string>> = {
  linkToolsDownloadFailed:
    'The download failed. Check the connection and run it again; it resumes.',
  linkToolsBlocked:
    'The tools were downloaded but did not start. An antivirus may have blocked them; see the log.',
  linkToolsBusy: 'Another install, update or link import is using the add-on. Try again after it.',
  diskFull: 'Not enough disk space. Free some space and run it again.',
  offline: 'No connection to GitHub. Check the connection and run it again.',
  cancelled: 'Cancelled. Run it again to resume the download.',
}

registerCliCommand('link-tools', {
  summary: 'Show, install, update or remove the link-import add-on (yt-dlp + Deno)',
  usage: 'link-tools [status|install|update|remove]',
  async run(ctx, args) {
    const action = args[0] ?? 'status'
    if (!['status', 'install', 'update', 'remove'].includes(action)) {
      console.error('Usage: pnpm cli link-tools [status|install|update|remove]')
      return 2
    }
    let lastPhase = ''
    const service = new LinkToolsService(
      { ...linkToolsConfig(ctx.paths.toolsRoot, ctx.isTest), onToolsChanged: forgetYtdlpTools },
      ctx.log.child('link-tools'),
      (s) => {
        const line =
          s.phase === 'download' && s.progress !== null
            ? `download ${Math.round(s.progress * 100)}%`
            : (s.phase ?? '')
        if (line && line !== lastPhase) {
          lastPhase = line
          console.error(`  ${line}`)
        }
      },
    )
    await service.init()
    const onSigint = () => service.cancel()
    process.once('SIGINT', onSigint)
    try {
      if (action === 'install') await service.install()
      if (action === 'remove') await service.remove()
      if (action === 'update') {
        const r = await service.update()
        console.log(
          r.updated ? `Updated yt-dlp to ${r.ytdlpVersion}` : `Up to date (${r.ytdlpVersion})`,
        )
      }
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'generic'
      console.error(
        `${HINTS[code] ?? 'It failed; see the log.'} (${code}${err instanceof AppError && err.message !== code ? `: ${err.message}` : ''})`,
      )
      return 1
    } finally {
      process.off('SIGINT', onSigint)
    }
    const s = await service.status()
    console.log(
      s.state === 'installed'
        ? `installed: yt-dlp ${s.ytdlpVersion}, Deno ${s.denoVersion}`
        : `${s.state} (a fresh install downloads ${(s.downloadBytes / 1e6).toFixed(0)} MB)`,
    )
    console.log(`(tools folder: ${ctx.paths.toolsRoot})`)
    return 0
  },
})
