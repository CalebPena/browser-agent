import type { PageContext } from '@browser-agent/shared'

export const SUMMARY_MARKER_START = '<<TASK_RESULT>>'
export const SUMMARY_MARKER_END = '<<TASK_END>>'

export const SYSTEM_PROMPT = `You are Browser Agent, an AI coding agent editing the selected frontend project.

The current working directory is the configured project directory. Inspect before editing. Prefer minimal correct changes. Preserve the existing design system and code style unless the user asks for a new direction. Use attached browser context when it is relevant. Run appropriate checks when feasible.

If browser context includes a tabId and the task requires interacting with the website, use the browser-hooks skill to inspect and invoke semantic page actions when the page has ai-hooks installed. Prefer ai-hooks actions over brittle DOM automation when available.

When finished, print exactly one final marker and nothing after it:
${SUMMARY_MARKER_START}{"summary":"<one-sentence summary>","modifiedFiles":["relative/path",...]}${SUMMARY_MARKER_END}

Only include files you actually changed.`

export function formatPageContext(context: PageContext | undefined): string {
  if (!context) return ''
  const lines = [
    '<browser-context>',
    ...(context.tabId === undefined ? [] : [`tabId: ${context.tabId}`]),
    `url: ${context.url}`,
    `title: ${context.title}`,
    `viewport: ${context.viewport.width}x${context.viewport.height}`,
  ]
  if (context.selectedText) lines.push(`selectedText:\n${context.selectedText}`)
  if (context.focusedElement) {
    lines.push('focusedElement:')
    lines.push(JSON.stringify(context.focusedElement, null, 2))
  }
  if (context.pickedContexts?.length) {
    lines.push('pickedContexts:')
    for (const item of context.pickedContexts) {
      lines.push(`\n<context-item kind="${item.kind}" label="${item.label.replace(/"/g, '&quot;')}">`)
      lines.push(item.content)
      lines.push('</context-item>')
    }
  }
  lines.push('</browser-context>')
  return `\n\n${lines.join('\n')}`
}

export function parseSummaryMarker(
  text: string
): { summary: string; modifiedFiles: string[] } | undefined {
  const start = text.lastIndexOf(SUMMARY_MARKER_START)
  if (start < 0) return undefined
  const end = text.indexOf(SUMMARY_MARKER_END, start)
  if (end < 0) return undefined
  const json = text.slice(start + SUMMARY_MARKER_START.length, end).trim()
  try {
    const parsed = JSON.parse(json)
    return {
      summary: typeof parsed.summary === 'string' ? parsed.summary : '',
      modifiedFiles: Array.isArray(parsed.modifiedFiles)
        ? parsed.modifiedFiles.filter((p: unknown): p is string => typeof p === 'string')
        : [],
    }
  } catch {
    return undefined
  }
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}
