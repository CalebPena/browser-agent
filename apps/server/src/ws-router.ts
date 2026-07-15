import type { WebSocket } from 'ws'
import fs from 'node:fs'
import path from 'node:path'
import type { AiHooksRequestAction, ClientMessage, PageContext, PickedContext, Project, ServerMessage, Task } from '@browser-agent/shared'
import {
  createProject,
  deleteProject,
  getProject,
  getSettings,
  listProjects,
  updateProject,
} from './config.js'
import { completePath } from './paths.js'
import { finishLastIteration, getTaskDir, listTasks, newThreadId, readTask, setStatus, writeTask } from './agents/store.js'
import { getActiveRunner, getRunner } from './agents/runners.js'

const VERSION = '0.1.0'
const clients = new Set<WebSocket>()
const extensionClients = new Set<WebSocket>()
const pendingAiHooksRequests = new Map<string, { ws: WebSocket; requestId: string }>()
const CONTEXT_DIR = path.resolve(process.cwd(), '.browser-agent/context')

export function attachClient(ws: WebSocket): void {
  clients.add(ws)
  send(ws, { type: 'hello', version: VERSION, projects: listProjects(), settings: getSettings() })
  ws.on('message', (raw) => void handleRaw(ws, raw.toString()))
  ws.on('close', () => {
    const wasExtension = extensionClients.has(ws)
    clients.delete(ws)
    extensionClients.delete(ws)
    for (const [requestId, pending] of pendingAiHooksRequests) {
      if (wasExtension) {
        respondError(pending.ws, pending.requestId, 'Browser Agent extension disconnected')
        pendingAiHooksRequests.delete(requestId)
      } else if (pending.ws === ws) {
        pendingAiHooksRequests.delete(requestId)
      }
    }
  })
}

async function handleRaw(ws: WebSocket, raw: string): Promise<void> {
  let msg: ClientMessage
  try {
    msg = JSON.parse(raw) as ClientMessage
  } catch {
    send(ws, { type: 'error', error: 'Invalid JSON message' })
    return
  }

  try {
    switch (msg.type) {
      case 'client.register':
        if (msg.role === 'extension') extensionClients.add(ws)
        respond(ws, msg.requestId, { ok: true })
        return
      case 'projects.list':
        respond(ws, msg.requestId, { projects: listProjects() })
        return
      case 'projects.create': {
        const project = createProject(msg.name, msg.cwd)
        broadcastProjects()
        respond(ws, msg.requestId, { project })
        return
      }
      case 'projects.update': {
        const project = updateProject(msg.projectId, msg.patch)
        if (!project) throw new Error('Project not found')
        broadcastProjects()
        respond(ws, msg.requestId, { project })
        return
      }
      case 'projects.delete':
        if (!deleteProject(msg.projectId)) throw new Error('Project not found')
        broadcastProjects()
        respond(ws, msg.requestId, { ok: true })
        return
      case 'paths.complete':
        respond(ws, msg.requestId, { completions: completePath(msg.input) })
        return
      case 'tasks.list':
        respond(ws, msg.requestId, { tasks: listTasks(msg.projectId).map(withRuntime) })
        return
      case 'tasks.start': {
        const project = requireProject(msg.projectId)
        const activeRunner = getActiveRunner()
        const prompt = msg.prompt.trim()
        if (!prompt) throw new Error('prompt is required')
        const threadId = newThreadId()
        const now = new Date().toISOString()
        const pageContext = materializePageContext(project, threadId, msg.pageContext)
        const task: Task = {
          threadId,
          projectId: project.id,
          iterations: [{ prompt, pageContext, status: 'running', modifiedFiles: [], startedAt: now }],
          status: 'running',
          agentRunner: activeRunner.name,
          createdAt: now,
          updatedAt: now,
        }
        writeTask(task)
        broadcastTask(project.id, threadId)
        await activeRunner.runner.start(threadId, prompt, buildContext(project, threadId), pageContext)
        respond(ws, msg.requestId, { task: withRuntime(task) })
        return
      }
      case 'tasks.follow': {
        const project = requireProject(msg.projectId)
        const task = readTask(project.id, msg.threadId)
        if (!task) throw new Error('Task not found')
        const activeRunner = getActiveRunner()
        if (task.agentRunner !== activeRunner.name) {
          throw new Error(`Cannot continue a ${task.agentRunner} task while ${activeRunner.name} is the active runner`)
        }
        const prompt = msg.prompt.trim()
        if (!prompt) throw new Error('prompt is required')
        const now = new Date().toISOString()
        const pageContext = materializePageContext(project, msg.threadId, msg.pageContext)
        task.iterations.push({ prompt, pageContext, status: 'running', modifiedFiles: [], startedAt: now })
        task.status = 'running'
        task.updatedAt = now
        writeTask(task)
        broadcastTask(project.id, msg.threadId)
        await activeRunner.runner.follow(msg.threadId, prompt, buildContext(project, msg.threadId), pageContext)
        respond(ws, msg.requestId, { task: withRuntime(task) })
        return
      }
      case 'tasks.cancel':
        requireProject(msg.projectId)
        const task = readTask(msg.projectId, msg.threadId)
        const cancelled = await (task
          ? getRunner(task.agentRunner)
          : getActiveRunner().runner).cancel(msg.threadId)
        if (!cancelled && task?.status === 'running') {
          finishLastIteration(msg.projectId, msg.threadId, { status: 'failed', error: 'Stopped by user', modifiedFiles: [] }, 'failed')
        }
        broadcastTask(msg.projectId, msg.threadId)
        respond(ws, msg.requestId, { task: readTask(msg.projectId, msg.threadId) })
        return
      case 'tasks.status': {
        requireProject(msg.projectId)
        const task = setStatus(msg.projectId, msg.threadId, msg.status)
        if (!task) throw new Error('Task not found')
        broadcastTask(msg.projectId, msg.threadId)
        respond(ws, msg.requestId, { task: withRuntime(task) })
        return
      }
      case 'page.context':
        respond(ws, msg.requestId, { ok: true })
        return
      case 'aiHooks.tabs.list':
        forwardAiHooksRequest(ws, msg.requestId, { action: 'tabs.list' })
        return
      case 'aiHooks.snapshot':
        forwardAiHooksRequest(ws, msg.requestId, { action: 'snapshot', tabId: msg.tabId })
        return
      case 'aiHooks.invoke':
        forwardAiHooksRequest(ws, msg.requestId, {
          action: 'invoke',
          tabId: msg.tabId,
          id: msg.id,
          parameters: msg.parameters,
        })
        return
      case 'aiHooks.response':
        handleAiHooksResponse(msg)
        return
    }
  } catch (err) {
    respondError(ws, msg.requestId, err instanceof Error ? err.message : String(err))
  }
}

function forwardAiHooksRequest(
  ws: WebSocket,
  originalRequestId: string,
  action: AiHooksRequestAction
): void {
  const extension = Array.from(extensionClients).find((client) => client.readyState === client.OPEN)
  if (!extension) throw new Error('Browser Agent extension is not connected')

  const requestId = `ai-hooks-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  pendingAiHooksRequests.set(requestId, { ws, requestId: originalRequestId })
  send(extension, { type: 'aiHooks.request', requestId, ...action } as ServerMessage)
}

function handleAiHooksResponse(msg: Extract<ClientMessage, { type: 'aiHooks.response' }>): void {
  const pending = pendingAiHooksRequests.get(msg.requestId)
  if (!pending) return
  pendingAiHooksRequests.delete(msg.requestId)

  if (msg.ok) respond(pending.ws, pending.requestId, msg.data)
  else respondError(pending.ws, pending.requestId, msg.error)
}

function requireProject(projectId: string): Project {
  const project = getProject(projectId)
  if (!project) throw new Error('Project not found')
  return project
}

function buildContext(project: Project, threadId: string) {
  return {
    projectId: project.id,
    cwd: project.cwd,
    taskDir: getTaskDir(project.id),
    emitOutput: (stream: 'stdout' | 'stderr', text: string) =>
      broadcast({ type: 'task.output', projectId: project.id, threadId, stream, text }),
    emitTaskUpdate: () => {
      broadcastTask(project.id, threadId)
    },
  }
}

function materializePageContext(
  project: Project,
  threadId: string,
  pageContext: PageContext | undefined
): PageContext | undefined {
  if (!pageContext?.pickedContexts?.length) return pageContext
  const pickedContexts = pageContext.pickedContexts.map((item) =>
    item.kind === 'screenshot' && item.dataUrl
      ? materializeScreenshot(project, threadId, item)
      : item
  )
  return { ...pageContext, pickedContexts }
}

function materializeScreenshot(
  project: Project,
  threadId: string,
  item: PickedContext
): PickedContext {
  const match = /^data:image\/png;base64,(.+)$/.exec(item.dataUrl ?? '')
  if (!match) return { ...item, dataUrl: undefined }

  const dir = path.join(CONTEXT_DIR, safeFileName(project.id), safeFileName(threadId))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${safeFileName(item.id)}.png`)
  fs.writeFileSync(file, Buffer.from(match[1], 'base64'))

  const content = [
    item.content,
    `savedScreenshot: ${file}`,
  ].filter(Boolean).join('\n')

  return {
    ...item,
    content,
    filePath: file,
    dataUrl: undefined,
  }
}

function safeFileName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function withRuntime(task: Task): Task {
  const project = getProject(task.projectId)
  const activeRunner = getActiveRunner()
  if (!project) return { ...task, activeAgentRunner: activeRunner.name }
  return {
    ...task,
    activeAgentRunner: activeRunner.name,
    resumeCommand: getRunner(task.agentRunner).resumeCommand(task.threadId, { cwd: project.cwd, projectId: project.id }),
  }
}

function broadcastProjects(): void {
  broadcast({ type: 'projects.updated', projects: listProjects() })
}

function broadcastTask(projectId: string, threadId: string): void {
  const task = readTask(projectId, threadId)
  if (task) broadcast({ type: 'task.updated', projectId, task: withRuntime(task) })
}

function respond(ws: WebSocket, requestId: string, data?: unknown): void {
  send(ws, { type: 'response', requestId, ok: true, data })
}

function respondError(ws: WebSocket, requestId: string, error: string): void {
  send(ws, { type: 'response', requestId, ok: false, error })
}

function broadcast(message: ServerMessage): void {
  for (const client of clients) send(client, message)
}

function send(ws: WebSocket, message: ServerMessage): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message))
}
