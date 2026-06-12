declare global {
  interface Window {
    __baConsoleHook?: boolean
  }
}

type ConsoleEntry = { level: string; t: number; args: string[] }

if (!window.__baConsoleHook) {
  window.__baConsoleHook = true
  const maxEntries = 2000
  const buffer: ConsoleEntry[] = []
  const startedAt = Date.now()
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[method]
    if (typeof original !== 'function') continue
    console[method] = (...args: unknown[]) => {
      try {
        push(method, args)
      } catch {
        // Ignore serialization failures.
      }
      return original.apply(console, args)
    }
  }
  window.addEventListener('error', (event) => {
    push('uncaught', [`${event.message || 'Error'}${event.error?.stack ? `\n${event.error.stack}` : ''}`])
  })
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    push('unhandled-rejection', [reason?.stack || reason?.message || String(reason)])
  })
  window.addEventListener('message', (event) => {
    if (event.source !== window) return
    const data = event.data as { ba?: string; id?: string } | undefined
    if (data?.ba !== 'get-console') return
    window.postMessage({ ba: 'console-data', id: data.id, logs: buffer.slice() }, '*')
  })

  function push(level: string, args: unknown[]) {
    buffer.push({ level, t: Date.now() - startedAt, args: args.map(formatArg) })
    if (buffer.length > maxEntries) buffer.splice(0, buffer.length - maxEntries)
  }
}

function formatArg(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`
  if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}`
  const seen = new WeakSet()
  try {
    return JSON.stringify(value, (_key, next) => {
      if (typeof next === 'bigint') return String(next)
      if (typeof next === 'function') return `[Function ${next.name || ''}]`
      if (next && typeof next === 'object') {
        if (next instanceof Node) return `[${next.nodeName || 'Node'}]`
        if (next instanceof Window) return '[Window]'
        if (seen.has(next)) return '[Circular]'
        seen.add(next)
      }
      return next
    }, 2)
  } catch {
    return String(value)
  }
}

export {}
