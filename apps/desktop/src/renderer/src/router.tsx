import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from '@tanstack/react-router'
import { lazy, Suspense } from 'react'
import { AppShell } from './components/app-shell'
import { EditorScreen } from './screens/editor'
import { FirstRunScreen } from './screens/first-run'
import { LibraryScreen } from './screens/library'
import { ProjectScreen } from './screens/project'
import { SettingsScreen } from './screens/settings'

// Developer page for the caption preview (dev and test mode only); loaded on demand.
const DevCaptionsScreen = lazy(() =>
  import('./screens/dev-captions').then((m) => ({ default: m.DevCaptionsScreen })),
)

const rootRoute = createRootRoute({ component: () => <Outlet /> })

const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  component: AppShell,
})
const libraryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  component: LibraryScreen,
})
const projectRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/projects/$projectId',
  component: ProjectScreen,
})
const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings',
  component: SettingsScreen,
})
const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/clips/$clipId',
  component: EditorScreen,
})
const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/welcome',
  component: () => <FirstRunScreen />,
})

const devCaptionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev/captions',
  component: () => (
    <Suspense>
      <DevCaptionsScreen />
    </Suspense>
  ),
})

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([libraryRoute, projectRoute, settingsRoute]),
  editorRoute,
  welcomeRoute,
  devCaptionsRoute,
])

export function createAppRouter(initialPath: string) {
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    defaultPreload: false,
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
