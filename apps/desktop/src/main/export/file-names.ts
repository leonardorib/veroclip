/**
 * Export file names that are valid on Windows and macOS: no reserved characters,
 * no reserved device names (CON, NUL, COM1…), no trailing dots or spaces, and a
 * length that keeps full paths well under Windows' 260-character limit.
 */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i

export function safeFileStem(name: string, maxLength = 80): string {
  let s = name
    .normalize('NFC')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length > maxLength) s = s.slice(0, maxLength).trim()
  s = s.replace(/[. ]+$/, '')
  if (!s || RESERVED.test(s)) s = `_${s || 'clip'}`
  return s
}

const ASPECT_SUFFIX: Record<string, string> = { '9:16': '9x16', '1:1': '1x1', '4:5': '4x5' }

export function exportFileName(o: {
  project: string
  rank: number
  title: string
  aspect: string
}): string {
  const project = safeFileStem(o.project, 40)
  const title = safeFileStem(o.title, 60)
  return `${project} - #${o.rank} ${title} (${ASPECT_SUFFIX[o.aspect] ?? o.aspect}).mp4`
}

/** Appends " (2)", " (3)"… until `exists` says the name is free. */
export function uniqueName(name: string, exists: (candidate: string) => boolean): string {
  if (!exists(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; i < 1000; i++) {
    const candidate = `${stem} (${i})${ext}`
    if (!exists(candidate)) return candidate
  }
  return `${stem} (${Date.now()})${ext}`
}
