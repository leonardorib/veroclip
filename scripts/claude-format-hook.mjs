#!/usr/bin/env node
// Claude Code PostToolUse hook (v0.md M0): formats every file an agent edits with Biome
// (format + safe fixes such as import sorting).
// Reads the hook payload from stdin; never fails the tool call.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FORMATTABLE = /\.(c|m)?(j|t)sx?$|\.jsonc?$|\.css$/

let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  input += d
})
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(input)
    const file = payload?.tool_input?.file_path
    if (!file || !FORMATTABLE.test(file) || !existsSync(file)) return
    if (!path.resolve(file).startsWith(root + path.sep)) return
    const biome = path.join(
      root,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'biome.cmd' : 'biome',
    )
    if (!existsSync(biome)) return
    spawnSync(biome, ['check', '--write', '--no-errors-on-unmatched', file], {
      cwd: root,
      stdio: 'ignore',
      shell: process.platform === 'win32',
    })
  } catch {
    // Formatting is best effort.
  }
})
