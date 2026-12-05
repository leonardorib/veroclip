/**
 * Lets Node run the eval straight from TypeScript (dev only). Node ≥ 24 strips types
 * natively; this hook only resolves the extensionless relative imports our packages use
 * (`./lines` → `./lines.ts`, `./dir` → `./dir/index.ts`). Loaded with `--import`.
 */
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      const relative = specifier.startsWith('./') || specifier.startsWith('../')
      // A directory resolves as ERR_UNSUPPORTED_DIR_IMPORT, a missing file as ERR_MODULE_NOT_FOUND.
      const retry =
        error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'ERR_UNSUPPORTED_DIR_IMPORT'
      if (!relative || !retry) throw error
      for (const suffix of ['.ts', '/index.ts']) {
        try {
          return nextResolve(specifier + suffix, context)
        } catch {
          // try the next candidate
        }
      }
      throw error
    }
  },
})
