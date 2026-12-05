/**
 * The logging interface (v0.md §3). Local rotating log files now; Sentry plugs in later
 * as another sink (D-017). Everything is scrubbed before any sink sees it.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Scrubber } from './scrub'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogFields = Record<string, string | number | boolean | null | undefined>

export interface LogRecord {
  time: string
  level: LogLevel
  scope: string
  message: string
  fields?: LogFields
  error?: { name: string; message: string; stack?: string }
}

export interface LogSink {
  write(record: LogRecord): void
  flush?(): Promise<void>
}

export interface Logger {
  debug(message: string, fields?: LogFields): void
  info(message: string, fields?: LogFields): void
  warn(message: string, fields?: LogFields, error?: unknown): void
  error(message: string, error?: unknown, fields?: LogFields): void
  child(scope: string): Logger
}

function toErrorInfo(error: unknown): LogRecord['error'] | undefined {
  if (error === undefined || error === null) return undefined
  if (error instanceof Error)
    return { name: error.name, message: error.message, stack: error.stack }
  return { name: 'NonError', message: String(error) }
}

export class LogHub {
  private sinks: LogSink[] = []
  constructor(private readonly scrubber: Scrubber) {}

  addSink(sink: LogSink): void {
    this.sinks.push(sink)
  }

  emit(record: LogRecord): void {
    const scrubbed: LogRecord = {
      ...record,
      message: this.scrubber.scrub(record.message),
      fields: record.fields
        ? Object.fromEntries(
            Object.entries(record.fields).map(([k, v]) => [
              k,
              typeof v === 'string' ? this.scrubber.scrub(v) : v,
            ]),
          )
        : undefined,
      error: record.error
        ? {
            name: record.error.name,
            message: this.scrubber.scrub(record.error.message),
            stack: record.error.stack ? this.scrubber.scrub(record.error.stack) : undefined,
          }
        : undefined,
    }
    for (const sink of this.sinks) {
      try {
        sink.write(scrubbed)
      } catch {
        // A failing sink must never break the app.
      }
    }
  }

  async flush(): Promise<void> {
    await Promise.all(this.sinks.map((s) => s.flush?.()))
  }

  logger(scope = 'main'): Logger {
    const make = (s: string): Logger => {
      const at = (level: LogLevel, message: string, fields?: LogFields, error?: unknown) =>
        this.emit({
          time: new Date().toISOString(),
          level,
          scope: s,
          message,
          fields,
          error: toErrorInfo(error),
        })
      return {
        debug: (m, f) => at('debug', m, f),
        info: (m, f) => at('info', m, f),
        warn: (m, f, e) => at('warn', m, f, e),
        error: (m, e, f) => at('error', m, f, e),
        child: (sub) => make(`${s}:${sub}`),
      }
    }
    return make(scope)
  }
}

export function formatRecord(r: LogRecord): string {
  const fields = r.fields
    ? Object.entries(r.fields)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
        .join(' ')
    : ''
  const err = r.error
    ? ` | ${r.error.name}: ${r.error.message}${r.error.stack ? `\n${r.error.stack}` : ''}`
    : ''
  return `${r.time} ${r.level.toUpperCase().padEnd(5)} [${r.scope}] ${r.message}${fields ? ` ${fields}` : ''}${err}\n`
}

/** Appends to `<dir>/<name>.log`, rotating to `.1.log` … `.N.log` past `maxBytes`. */
export class RotatingFileSink implements LogSink {
  private size = 0
  private queue: string[] = []
  private writing: Promise<void> | null = null

  constructor(
    private readonly dir: string,
    private readonly name = 'main',
    private readonly maxBytes = 2 * 1024 * 1024,
    private readonly keep = 5,
  ) {
    fs.mkdirSync(dir, { recursive: true })
    try {
      this.size = fs.statSync(this.file).size
    } catch {
      this.size = 0
    }
  }

  get file(): string {
    return path.join(this.dir, `${this.name}.log`)
  }

  write(record: LogRecord): void {
    this.queue.push(formatRecord(record))
    if (!this.writing) this.writing = this.drain()
  }

  private async drain(): Promise<void> {
    while (this.queue.length) {
      const chunk = this.queue.splice(0).join('')
      if (this.size + chunk.length > this.maxBytes) this.rotate()
      try {
        await fs.promises.appendFile(this.file, chunk, 'utf8')
        this.size += Buffer.byteLength(chunk)
      } catch {
        // Disk full or permissions: drop the chunk rather than crash.
      }
    }
    this.writing = null
  }

  private rotate(): void {
    try {
      for (let i = this.keep - 1; i >= 1; i--) {
        const from = path.join(this.dir, `${this.name}.${i}.log`)
        const to = path.join(this.dir, `${this.name}.${i + 1}.log`)
        if (fs.existsSync(from)) fs.renameSync(from, to)
      }
      if (fs.existsSync(this.file))
        fs.renameSync(this.file, path.join(this.dir, `${this.name}.1.log`))
    } catch {
      // Ignore rotation failures (e.g. a file locked by antivirus on Windows).
    }
    this.size = 0
  }

  async flush(): Promise<void> {
    while (this.writing) await this.writing
  }
}

/** Mirrors records to the console (development and the CLI). */
export class ConsoleSink implements LogSink {
  constructor(private readonly minLevel: LogLevel = 'info') {}
  write(r: LogRecord): void {
    const order: LogLevel[] = ['debug', 'info', 'warn', 'error']
    if (order.indexOf(r.level) < order.indexOf(this.minLevel)) return
    // Always stderr, so CLI commands can print clean results on stdout.
    console.error(formatRecord(r).trimEnd())
  }
}
