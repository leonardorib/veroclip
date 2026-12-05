/** What e2e tests can reach in the page (see src/preload and App.tsx). */
interface Window {
  veroclip: {
    invoke(channel: string, input?: unknown): Promise<unknown>
    on(event: string, listener: (payload: unknown) => void): () => void
    pathForFile(file: File): string
  }
  __veroclipTest?: { navigate(path: string): Promise<void> }
}
