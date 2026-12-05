import type { AppInfo, ExportJobView, JobProgressEvent, ProjectSummary } from '@shared/ipc'
import type { Settings, SettingsPatch } from '@shared/settings'
import { create } from 'zustand'
import { call, subscribe } from './api'

interface AppState {
  info: AppInfo | null
  settings: Settings | null
  projects: ProjectSummary[]
  projectsLoaded: boolean
  /** Live progress of running jobs, by project id (from `jobs:progress`). */
  progress: Record<string, JobProgressEvent>
  /** Export jobs started in this session, by id. */
  exports: Record<string, ExportJobView>
  load(): Promise<void>
  refreshProjects(): Promise<void>
  updateSettings(patch: SettingsPatch): Promise<Settings>
}

export const useApp = create<AppState>((set, get) => ({
  info: null,
  settings: null,
  projects: [],
  projectsLoaded: false,
  progress: {},
  exports: {},
  async load() {
    const [info, settings] = await Promise.all([call('app:info'), call('settings:get')])
    set({ info, settings })
    await get().refreshProjects()
    subscribe('projects:changed', () => void get().refreshProjects())
    subscribe('settings:changed', (s) => set({ settings: s }))
    subscribe('export:update', (j) => set((st) => ({ exports: { ...st.exports, [j.id]: j } })))
    subscribe('jobs:progress', (p) =>
      set((st) => ({ progress: { ...st.progress, [p.projectId]: p } })),
    )
  },
  async refreshProjects() {
    const projects = await call('projects:list')
    set({ projects, projectsLoaded: true })
  },
  async updateSettings(patch) {
    const settings = await call('settings:update', patch)
    set({ settings })
    return settings
  },
}))
