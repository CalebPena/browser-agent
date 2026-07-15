import { spawn, type ChildProcess } from 'node:child_process'
import { getClaudeSettings } from '../config.js'
import { finishLastIteration, patchTask, readTask } from './store.js'
import type { AgentContext, AgentRunner } from './types.js'
import type { PageContext } from '@browser-agent/shared'
import {
  formatPageContext,
  parseSummaryMarker,
  shellQuote,
  SUMMARY_MARKER_START,
  SYSTEM_PROMPT,
} from './common.js'

const inflight = new Map<string, ChildProcess>()
const cancelledThreads = new Set<string>()

export const claudeRunner: AgentRunner = {
  async start(threadId, prompt, ctx, pageContext) {
    await spawnClaude(threadId, prompt, ctx, false, pageContext)
  },

  async follow(threadId, prompt, ctx, pageContext) {
    await spawnClaude(threadId, prompt, ctx, true, pageContext)
  },

  async cancel(threadId) {
    const proc = inflight.get(threadId)
    if (!proc) return false
    cancelledThreads.add(threadId)
    terminateProcess(threadId, proc)
    return true
  },

  resumeCommand(threadId, ctx) {
    const task = readTask(ctx.projectId, threadId)
    const { bin } = getClaudeSettings()
    const sessionId = task?.sessionId ?? threadId
    return `cd ${shellQuote(ctx.cwd)} && ${shellQuote(bin)} --resume ${shellQuote(sessionId)}`
  },
}

async function spawnClaude(
  threadId: string,
  prompt: string,
  ctx: AgentContext,
  resume: boolean,
  pageContext?: PageContext
): Promise<void> {
  const task = readTask(ctx.projectId, threadId)
  const { bin, model } = getClaudeSettings()
  const args = [
    '-p',
    `${prompt}${formatPageContext(pageContext)}`,
    '--output-format',
    'stream-json',
    '--verbose',
    '--dangerously-skip-permissions',
    '--append-system-prompt',
    SYSTEM_PROMPT,
  ]
  if (model) args.push('--model', model)
  if (resume && task?.sessionId) args.push('--resume', task.sessionId)

  const proc = spawn(bin, args, {
    cwd: ctx.cwd,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  inflight.set(threadId, proc)

  let stdoutBuf = ''
  let stderrBuf = ''
  let lastAssistantText = ''
  let providerSessionId = task?.sessionId

  const processLine = (line: string) => {
    try {
      const evt = JSON.parse(line) as Record<string, unknown>
      providerSessionId = readSessionId(evt) ?? providerSessionId
      lastAssistantText = readAssistantText(evt) ?? readMarkerText(evt) ?? lastAssistantText
    } catch {
      if (line.includes(SUMMARY_MARKER_START)) lastAssistantText = line
    }
  }

  proc.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf-8')
    ctx.emitOutput('stdout', text)
    stdoutBuf += text
    let nl: number
    while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, nl).trim()
      stdoutBuf = stdoutBuf.slice(nl + 1)
      if (line) processLine(line)
    }
  })

  proc.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf-8')
    ctx.emitOutput('stderr', text)
    stderrBuf += text
  })

  proc.on('error', (err) => {
    inflight.delete(threadId)
    finishLastIteration(ctx.projectId, threadId, { status: 'failed', error: err.message, modifiedFiles: [] }, 'failed')
    ctx.emitTaskUpdate()
  })

  proc.on('close', (code) => {
    inflight.delete(threadId)
    const trailing = stdoutBuf.trim()
    if (trailing) processLine(trailing)
    if (providerSessionId) patchTask(ctx.projectId, threadId, { sessionId: providerSessionId })
    if (cancelledThreads.has(threadId)) {
      cancelledThreads.delete(threadId)
      finishLastIteration(ctx.projectId, threadId, { status: 'failed', error: 'Stopped by user', modifiedFiles: [] }, 'failed')
      ctx.emitTaskUpdate()
      return
    }
    if (code === 0) {
      const parsed = parseSummaryMarker(lastAssistantText)
      finishLastIteration(
        ctx.projectId,
        threadId,
        { status: 'ready', summary: parsed?.summary ?? lastAssistantText, modifiedFiles: parsed?.modifiedFiles ?? [] },
        'ready'
      )
    } else {
      finishLastIteration(
        ctx.projectId,
        threadId,
        { status: 'failed', error: stderrBuf.slice(-2000) || `exited with code ${code}`, modifiedFiles: [] },
        'failed'
      )
    }
    ctx.emitTaskUpdate()
  })
}

function terminateProcess(threadId: string, proc: ChildProcess): void {
  sendSignal(proc, 'SIGTERM')
  setTimeout(() => {
    if (inflight.get(threadId) === proc) sendSignal(proc, 'SIGKILL')
  }, 2500).unref()
}

function sendSignal(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (!proc.pid) return
  try {
    if (process.platform !== 'win32') process.kill(-proc.pid, signal)
    else proc.kill(signal)
  } catch {
    try {
      proc.kill(signal)
    } catch {
      // Process already exited.
    }
  }
}

function readSessionId(evt: Record<string, unknown>): string | undefined {
  for (const key of ['session_id', 'sessionID', 'sessionId']) {
    if (typeof evt[key] === 'string') return evt[key]
  }
  if (typeof evt.session_id === 'string') return evt.session_id
  return undefined
}

function readAssistantText(evt: Record<string, unknown>): string | undefined {
  const type = String(evt.type ?? '')
  if (type === 'assistant') return collectText(evt.message).join('\n') || undefined
  if (type === 'result' && typeof evt.result === 'string') return evt.result
  return collectText(evt).join('\n') || undefined
}

function collectText(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(collectText)
  const obj = value as Record<string, unknown>
  if (typeof obj.text === 'string') return [obj.text]
  if (typeof obj.content === 'string') return [obj.content]
  return ['content', 'parts', 'message'].flatMap((key) => collectText(obj[key]))
}

function readMarkerText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.includes(SUMMARY_MARKER_START) ? value : undefined
  if (!value || typeof value !== 'object') return undefined
  if (Array.isArray(value)) return value.map(readMarkerText).find(Boolean)
  return Object.values(value).map(readMarkerText).find(Boolean)
}
