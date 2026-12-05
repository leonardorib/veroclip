/**
 * @veroclip/clip-finder: the versioned prompt, the output schema, the runner seam,
 * post-processing and presets (PLAN.md §4, v0.md §3). Platform-neutral: runs in
 * Electron's main process, and could run in any JavaScript runtime.
 */
export * from './chunking'
export * from './errors'
export * from './finder'
export * from './lines'
export * from './pipeline'
export * from './postprocess'
export * from './presets'
export * from './prompt'
export * from './providers'
export * from './retry'
export * from './runner'
export * from './sanitize'
export * from './schema'
export * from './usage'
