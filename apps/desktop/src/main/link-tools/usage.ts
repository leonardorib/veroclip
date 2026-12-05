/**
 * Which link imports are using the add-on right now, in this process. Updating or removing
 * it waits for none: replacing yt-dlp's files under a running copy breaks it (it loads its
 * modules lazily), and Windows refuses to rename a folder with a running executable.
 */
let users = 0

/** Marks the add-on as in use; call the returned function when done (idempotent). */
export function acquireLinkTools(): () => void {
  users++
  let released = false
  return () => {
    if (released) return
    released = true
    users--
  }
}

export function linkToolsInUse(): boolean {
  return users > 0
}
