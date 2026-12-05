/**
 * The dev CLI: the Electron app in headless mode (v0.md §4), e.g.
 * `pnpm cli info` or (from M1) `pnpm cli transcribe <file> --lang pt`.
 * It runs from source and isn't shipped. Each pipeline stage gets its own command so
 * it can be re-run on cached inputs without repeating earlier stages.
 */
import type { MainContext } from '../context'

export interface CliCommand {
  summary: string
  usage: string
  run(ctx: MainContext, args: string[]): Promise<number>
}

const commands: Record<string, CliCommand> = {
  info: {
    summary: 'Show versions and where VeroClip keeps its files',
    usage: 'info',
    async run(ctx) {
      console.log(
        JSON.stringify(
          {
            version: __APP_VERSION__,
            buildDate: __BUILD_DATE__,
            electron: process.versions.electron,
            node: process.versions.node,
            paths: ctx.paths,
          },
          null,
          2,
        ),
      )
      return 0
    },
  },
  projects: {
    summary: 'List projects in the index',
    usage: 'projects',
    async run(ctx) {
      for (const p of await ctx.projects.list()) {
        console.log(`${p.id}  ${p.status.padEnd(10)}  ${p.clipCount} clips  ${p.name}`)
      }
      return 0
    },
  },
  'rebuild-index': {
    summary: 'Rebuild the SQLite index from the project folders',
    usage: 'rebuild-index',
    async run(ctx) {
      console.log(JSON.stringify(await ctx.projects.rebuildIndex()))
      return 0
    },
  },
}

export function registerCliCommand(name: string, command: CliCommand): void {
  commands[name] = command
}

function help(): void {
  console.log('Usage: pnpm cli <command> [options]\n\nCommands:')
  for (const [name, c] of Object.entries(commands)) console.log(`  ${name.padEnd(16)} ${c.summary}`)
}

export async function runCli(ctx: MainContext, argv: string[]): Promise<number> {
  const [name, ...rest] = argv
  if (!name || name === 'help' || name === '--help') {
    help()
    return 0
  }
  const command = commands[name]
  if (!command) {
    console.error(`Unknown command: ${name}\n`)
    help()
    return 2
  }
  return command.run(ctx, rest)
}
