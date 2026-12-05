/**
 * The few web-standard globals this package uses. They exist in Node ≥ 18, Electron's
 * main process and other JavaScript runtimes alike. Declared here instead of pulling in the DOM
 * or Node typings, so the package stays platform-neutral (CLAUDE.md).
 */

interface AbortSignal {
  readonly aborted: boolean
  readonly reason: unknown
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

interface AbortController {
  readonly signal: AbortSignal
  abort(reason?: unknown): void
}

declare var AbortController: {
  prototype: AbortController
  new (): AbortController
}

interface URL {
  readonly hostname: string
  readonly protocol: string
  readonly href: string
}

declare var URL: {
  prototype: URL
  new (url: string, base?: string): URL
}

declare function setTimeout(callback: () => void, ms?: number): unknown
declare function clearTimeout(handle: unknown): void
