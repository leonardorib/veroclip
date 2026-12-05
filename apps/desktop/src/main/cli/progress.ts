/** Single-line progress on stderr for CLI commands. */
export function progressPrinter(): { update(label: string, fraction: number): void; done(): void } {
  let last = ''
  const tty = process.stderr.isTTY
  return {
    update(label, fraction) {
      const pct = `${label} ${Math.round(fraction * 100)}%`
      if (pct === last) return
      last = pct
      if (tty) process.stderr.write(`\r${pct.padEnd(40)}`)
      else if (fraction === 1 || Math.round(fraction * 100) % 10 === 0)
        process.stderr.write(`${pct}\n`)
    },
    done() {
      if (tty && last) process.stderr.write('\n')
      last = ''
    },
  }
}
