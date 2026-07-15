import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { getOpenCodeSettings } from '../config.js'
import { readTask, finishLastIteration, patchTask } from './store.js'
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

export const openCodeRunner: AgentRunner = {
  async start(threadId, prompt, ctx, pageContext) {
    await spawnOpenCode(threadId, prompt, ctx, false, pageContext)
  },

  async follow(threadId, prompt, ctx, pageContext) {
    await spawnOpenCode(threadId, prompt, ctx, true, pageContext)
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
    const { bin } = getOpenCodeSettings()
    const sessionId = task?.sessionId ?? threadId
    return `cd ${shellQuote(ctx.cwd)} && ${shellQuote(bin)} --session ${shellQuote(sessionId)}`
  },
}

async function spawnOpenCode(
  threadId: string,
  prompt: string,
  ctx: AgentContext,
  resume: boolean,
  pageContext?: PageContext
): Promise<void> {
  const task = readTask(ctx.projectId, threadId)
  const { bin, agent, model, variant } = getOpenCodeSettings()
  const args = ['run', '--format', 'json', '--dir', ctx.cwd, '--dangerously-skip-permissions']
  if (model) args.push('--model', model)
  if (variant) args.push('--variant', variant)
  args.push('--agent', agent)
  if (resume && task?.sessionId) args.push('--session', task.sessionId)
  args.push(`${prompt}${formatPageContext(pageContext)}`)

  const proc = spawn(bin, args, {
    cwd: ctx.cwd,
    env: openCodeEnv(agent),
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

function openCodeEnv(agent: string): NodeJS.ProcessEnv {
  const existing = parseConfigContent(process.env.OPENCODE_CONFIG_CONTENT)
  const skillPath = fileURLToPath(new URL('../../opencode/skills', import.meta.url))
  const existingSkills = existing.skills && typeof existing.skills === 'object' && !Array.isArray(existing.skills)
    ? existing.skills as { paths?: unknown; [key: string]: unknown }
    : {}
  const existingSkillPaths = Array.isArray(existingSkills.paths)
    ? existingSkills.paths.filter((item): item is string => typeof item === 'string')
    : []

  return {
    ...process.env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...existing,
      skills: {
        ...existingSkills,
        paths: [...new Set([...existingSkillPaths, skillPath])],
      },
      agent: {
        ...existing.agent,
        [agent]: {
          ...existing.agent?.[agent],
          description: 'Edits the selected frontend project from the Browser Agent side panel',
          mode: 'primary',
          prompt: SYSTEM_PROMPT,
        },
      },
    }),
  }
}

function parseConfigContent(raw: string | undefined): { agent?: Record<string, Record<string, unknown>>; [key: string]: unknown } {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function readSessionId(evt: Record<string, unknown>): string | undefined {
  for (const key of ['session_id', 'sessionID', 'sessionId']) {
    if (typeof evt[key] === 'string') return evt[key]
  }
  const session = evt.session
  if (session && typeof session === 'object' && typeof (session as Record<string, unknown>).id === 'string') {
    return (session as Record<string, unknown>).id as string
  }
  if (typeof evt.id === 'string' && String(evt.type ?? '').includes('session')) return evt.id
  return undefined
}

function readAssistantText(evt: Record<string, unknown>): string | undefined {
  const role = String(evt.role ?? '')
  const type = String(evt.type ?? '')
  if (type === 'text' || role === 'assistant' || type === 'assistant') return collectText(evt).join('\n') || undefined
  const message = evt.message
  if (message && typeof message === 'object' && (message as Record<string, unknown>).role === 'assistant') {
    return collectText(message).join('\n') || undefined
  }
  return undefined
}

function collectText(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(collectText)
  const obj = value as Record<string, unknown>
  if (typeof obj.text === 'string') return [obj.text]
  if (typeof obj.content === 'string') return [obj.content]
  return ['content', 'parts', 'message', 'part'].flatMap((key) => collectText(obj[key]))
}

function readMarkerText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.includes(SUMMARY_MARKER_START) ? value : undefined
  if (!value || typeof value !== 'object') return undefined
  if (Array.isArray(value)) return value.map(readMarkerText).find(Boolean)
  return Object.values(value).map(readMarkerText).find(Boolean)
}
