/** Runs an external program (ffmpeg, ffprobe…) with cancellation and line callbacks. */
import { type ChildProcess, spawn } from 'node:child_process'

/**
 * Every program we started and that is still running. When the app exits (a quit in the
 * middle of an export, an uncaught error), these are stopped with it: ffmpeg ignores the
 * broken progress pipe and would otherwise keep encoding on its own, with nobody to move
 * its output into place.
 */
const running = new Set<ChildProcess>()
let exitHookInstalled = false

export function killRunningProcesses(): number {
  let n = 0
  for (const child of running) if (child.kill()) n++
  running.clear()
  return n
}

function trackChild(child: ChildProcess): void {
  if (!exitHookInstalled) {
    exitHookInstalled = true
    process.once('exit', () => {
      killRunningProcesses()
    })
  }
  running.add(child)
  child.once('close', () => running.delete(child))
}

export interface RunOptions {
  cwd?: string
  signal?: AbortSignal
  onStdoutLine?(line: string): void
  onStderrLine?(line: string): void
  /** Keep at most this many bytes of stderr for error messages. */
  stderrTailBytes?: number
}

export interface RunResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderrTail: string
}

export class ProcessError extends Error {
  constructor(
    message: string,
    readonly result: RunResult,
  ) {
    super(message)
    this.name = 'ProcessError'
  }
}

export class CancelledError extends Error {
  constructor() {
    super('cancelled')
    this.name = 'CancelledError'
  }
}

function lineSplitter(cb?: (line: string) => void): (chunk: string) => void {
  let buf = ''
  return (chunk) => {
    if (!cb) return
    buf += chunk
    const parts = buf.split(/\r\n|\n|\r/)
    buf = parts.pop() ?? ''
    for (const p of parts) cb(p)
  }
}

export function runProcess(
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new CancelledError())
      return
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    trackChild(child)
    let stdout = ''
    let stderrTail = ''
    const tail = options.stderrTailBytes ?? 8000
    const outLines = lineSplitter(options.onStdoutLine)
    const errLines = lineSplitter(options.onStderrLine)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      if (stdout.length < 50_000_000) stdout += d
      outLines(d)
    })
    child.stderr.on('data', (d: string) => {
      stderrTail = (stderrTail + d).slice(-tail)
      errLines(d)
    })
    const onAbort = () => {
      child.kill()
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (err) => {
      options.signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
    child.on('close', (code, signal) => {
      options.signal?.removeEventListener('abort', onAbort)
      if (options.signal?.aborted) reject(new CancelledError())
      else resolve({ code, signal, stdout, stderrTail })
    })
  })
}
