import { ExternalLink, FileText } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { call } from '@/lib/api'
import { FFMPEG_SOURCE_URL, LICENSES, type LicenseEntry } from '@/lib/licenses'

function LicenseList({ entries, testId }: { entries: LicenseEntry[]; testId?: string }) {
  const { t } = useTranslation()
  return (
    <ul className="divide-y text-sm" data-testid={testId}>
      {entries.map((l) => (
        <li key={l.name} className="flex items-start justify-between gap-3 py-2">
          <div className="min-w-0">
            <p className="font-medium">{l.name}</p>
            <p className="text-xs text-muted-foreground">
              {t(`settings.licenses.uses.${l.use}`)} · {l.license}
            </p>
          </div>
          <a
            href={l.url}
            target="_blank"
            rel="noreferrer"
            className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label={l.name}
          >
            <ExternalLink className="size-4" />
          </a>
        </li>
      ))}
    </ul>
  )
}

/** Opens THIRD_PARTY_NOTICES.txt, every license text, which ships next to the app. */
async function openNotices(missing: string): Promise<void> {
  if (!(await call('app:openNotices'))) toast.error(missing)
}

/**
 * About and Licenses (D-012: the LGPL notice and a link to FFmpeg's source). Components
 * downloaded on demand (D-028: link import's yt-dlp and Deno) are listed apart; the full
 * license texts open from a file.
 */
export function LicensesDialog() {
  const { t } = useTranslation()
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" data-testid="open-licenses">
          {t('settings.licenses.title')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.licenses.title')}</DialogTitle>
          <DialogDescription>{t('settings.licenses.intro')}</DialogDescription>
        </DialogHeader>
        <p className="rounded-xl bg-muted p-3 text-sm">
          {t('settings.licenses.ffmpegNotice')}{' '}
          <a
            href={FFMPEG_SOURCE_URL}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-brand underline-offset-2 hover:underline"
          >
            {t('settings.licenses.ffmpegSource')}
          </a>
        </p>
        <ScrollArea className="max-h-[50vh] pr-3">
          <LicenseList entries={LICENSES.filter((l) => !l.onDemand)} />
          <div className="mt-4 border-t pt-4">
            <h3 className="text-sm font-semibold">{t('settings.licenses.onDemandTitle')}</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {t('settings.licenses.onDemandBody')}
            </p>
            <LicenseList entries={LICENSES.filter((l) => l.onDemand)} testId="licenses-on-demand" />
          </div>
        </ScrollArea>
        <Button
          variant="outline"
          size="sm"
          data-testid="open-notices"
          onClick={() => void openNotices(t('settings.licenses.noticesMissing'))}
        >
          <FileText />
          {t('settings.licenses.notices')}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
