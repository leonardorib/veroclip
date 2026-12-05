import { Link, Outlet } from '@tanstack/react-router'
import { Film, Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Logo } from './logo'

export function AppShell() {
  const { t } = useTranslation()
  const linkClass =
    'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[status=active]:bg-accent data-[status=active]:text-foreground'
  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link to="/" aria-label="VeroClip">
            <Logo />
          </Link>
          <nav className="flex items-center gap-1">
            <Link
              to="/"
              className={linkClass}
              activeOptions={{ exact: true }}
              data-testid="nav-videos"
            >
              <Film className="size-4" />
              <span className="hidden sm:inline">{t('nav.videos')}</span>
            </Link>
            <Link to="/settings" className={linkClass} data-testid="nav-settings">
              <Settings className="size-4" />
              <span className="hidden sm:inline">{t('nav.settings')}</span>
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <Outlet />
      </main>
    </div>
  )
}
