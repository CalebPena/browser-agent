import fs from 'node:fs'
import path from 'node:path'
import { resolveUserPath } from './config.js'
import type { PathCompletion } from '@browser-agent/shared'

export function completePath(input: string): PathCompletion[] {
  const raw = input.trim() || '~/'
  const hasTrailingSlash = raw.endsWith('/')
  const resolved = resolveUserPath(raw)
  const baseDir = hasTrailingSlash ? resolved : path.dirname(resolved)
  const partial = hasTrailingSlash ? '' : path.basename(resolved)

  if (!fs.existsSync(baseDir)) return []

  const showHidden = partial.startsWith('.')
  try {
    return fs
      .readdirSync(baseDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .filter((entry) => showHidden || !entry.name.startsWith('.'))
      .filter((entry) => entry.name.startsWith(partial))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 30)
      .map((entry) => ({
        path: path.join(baseDir, entry.name),
        name: entry.name,
        kind: 'directory' as const,
      }))
  } catch {
    return []
  }
}
