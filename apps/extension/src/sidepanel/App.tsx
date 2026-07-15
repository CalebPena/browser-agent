import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Crosshair,
  FolderPlus,
  Loader2,
  MoreHorizontal,
  PlugZap,
  Settings2,
  Square,
  Terminal,
  X,
} from 'lucide-react'
import type {
  ClientMessage,
  BrowserAgentSettings,
  ConnectionState,
  PageContext,
  PathCompletion,
  PickedContext,
  Project,
  ServerMessage,
  Task,
  TaskStatus,
} from '@browser-agent/shared'
import { Badge, Button, Card, Input, Select, Textarea } from './components.js'
import { cn } from '../lib/utils.js'

type BackgroundState = {
  connectionState: ConnectionState
  settings: BrowserAgentSettings
  projects: Project[]
  tasksByProject: Record<string, Task[]>
  pickedContextsByTarget: Record<string, PickedContext[]>
  draftsByTarget: Record<string, string>
  selectedProjectByHostname: Record<string, string>
  activeHostname?: string
  pickerActive: boolean
  pickerTargetKey?: string
  error?: string
}

type BgMessage =
  | { type: 'state'; state: BackgroundState }
  | { type: 'server-response'; message: ServerMessage }
  | { type: 'page-context'; requestId: string; context: PageContext }
  | { type: 'page-context-error'; requestId: string; error: string }
  | { type: 'picker-error'; requestId: string; error: string }

const initialState: BackgroundState = {
  connectionState: 'connecting',
  settings: { projectRoot: '~/', activeAgentRunner: 'opencode' },
  projects: [],
  tasksByProject: {},
  pickedContextsByTarget: {},
  draftsByTarget: {},
  selectedProjectByHostname: {},
  pickerActive: false,
}

const NEW_TASK_CONTEXT_KEY = 'new'

const STATUS_ORDER: Record<TaskStatus, number> = {
  ready: 0,
  failed: 1,
  running: 2,
  complete: 3,
  archived: 4,
}

function requestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function safePost(port: chrome.runtime.Port, message: unknown): boolean {
  try {
    port.postMessage(message)
    return true
  } catch {
    return false
  }
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(diffMs)) return ''
  const sec = Math.round(diffMs / 1000)
  if (sec < 45) return 'just now'
  const min = Math.round(sec / 60)
  if (min < 60) return `${min} min ago`
  const hr = Math.round(min / 60)
  if (hr < 24) return `${hr} hr ago`
  return new Date(iso).toLocaleDateString()
}

export function App() {
  const portRef = useRef<chrome.runtime.Port | null>(null)
  const pendingRef = useRef(new Map<string, (message: ServerMessage) => void>())
  const pagePendingRef = useRef(new Map<string, (context: PageContext | null) => void>())
  const [state, setState] = useState<BackgroundState>(initialState)
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let disposed = false
    let reconnectTimer: number | undefined

    const handleMessage = (message: BgMessage) => {
      if (message.type === 'state') {
        setState(message.state)
        setSelectedProjectId((prev) => {
          const hostProject = message.state.activeHostname
            ? message.state.selectedProjectByHostname[message.state.activeHostname]
            : undefined
          if (hostProject && message.state.projects.some((project) => project.id === hostProject)) return hostProject
          if (message.state.activeHostname) return ''
          if (prev && message.state.projects.some((project) => project.id === prev)) return prev
          return ''
        })
      } else if (message.type === 'server-response') {
        if (message.message.type === 'response') {
          pendingRef.current.get(message.message.requestId)?.(message.message)
          pendingRef.current.delete(message.message.requestId)
        }
      } else if (message.type === 'page-context') {
        pagePendingRef.current.get(message.requestId)?.(message.context)
        pagePendingRef.current.delete(message.requestId)
      } else if (message.type === 'page-context-error') {
        pagePendingRef.current.get(message.requestId)?.(null)
        pagePendingRef.current.delete(message.requestId)
      } else if (message.type === 'picker-error') {
        setError(message.error)
      }
    }

    const connect = () => {
      if (disposed) return
      const port = chrome.runtime.connect({ name: 'sidepanel' })
      portRef.current = port
      port.onMessage.addListener(handleMessage)
      port.onDisconnect.addListener(() => {
        if (portRef.current === port) portRef.current = null
        if (!disposed) reconnectTimer = self.setTimeout(connect, 250)
      })
      safePost(port, { type: 'get-state' })
    }

    connect()

    return () => {
      disposed = true
      if (reconnectTimer !== undefined) self.clearTimeout(reconnectTimer)
      try {
        portRef.current?.disconnect()
      } catch {
        // Ignore an already-disconnected extension port.
      }
      portRef.current = null
    }
  }, [])

  function postToBackground(message: unknown): boolean {
    const port = portRef.current
    if (!port) return false
    return safePost(port, message)
  }

  const tasks = selectedProjectId ? state.tasksByProject[selectedProjectId] ?? [] : []
  const pickedContexts = state.pickedContextsByTarget[NEW_TASK_CONTEXT_KEY] ?? []
  const prompt = state.draftsByTarget[NEW_TASK_CONTEXT_KEY] ?? ''
  const sortedTasks = useMemo(() => {
    return [...tasks].sort((a, b) => {
      const sa = STATUS_ORDER[a.status] ?? 99
      const sb = STATUS_ORDER[b.status] ?? 99
      if (sa !== sb) return sa - sb
      if (a.status === 'ready') return a.updatedAt.localeCompare(b.updatedAt)
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }, [tasks])

  useEffect(() => {
    if (selectedProjectId) void send({ type: 'tasks.list', requestId: requestId(), projectId: selectedProjectId })
  }, [selectedProjectId])

  function selectProject(projectId: string) {
    setSelectedProjectId(projectId)
    if (state.activeHostname && projectId) {
      postToBackground({ type: 'set-host-project', hostname: state.activeHostname, projectId })
    }
  }

  function setDraft(targetKey: string, value: string) {
    setState((prev) => ({
      ...prev,
      draftsByTarget: { ...prev.draftsByTarget, [targetKey]: value },
    }))
    postToBackground({ type: 'set-draft', targetKey, value })
  }

  useEffect(() => {
    if (!state.pickerActive) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (!['h', 'b', 't', 's', 'p', 'c', 'n', 'i', 'Escape'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      postToBackground({ type: 'picker-key', requestId: requestId(), key: event.key })
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [state.pickerActive])

  async function send(message: ClientMessage): Promise<ServerMessage> {
    return new Promise((resolve) => {
      pendingRef.current.set(message.requestId, resolve)
      if (!postToBackground({ type: 'server-message', message })) {
        pendingRef.current.delete(message.requestId)
        resolve({ type: 'response', requestId: message.requestId, ok: false, error: 'Extension background disconnected' })
      }
    })
  }

  async function collectPageContext(targetKey: string): Promise<PageContext | undefined> {
    const id = requestId()
    return new Promise((resolve) => {
      pagePendingRef.current.set(id, (context) => resolve(context ?? undefined))
      if (!postToBackground({ type: 'collect-page-context', requestId: id, targetKey })) {
        pagePendingRef.current.delete(id)
        resolve(undefined)
      }
    })
  }

  async function spawnTask() {
    if (!selectedProjectId || !prompt.trim()) return
    setSubmitting(true)
    setError(null)
    try {
      const pageContext = await collectPageContext(NEW_TASK_CONTEXT_KEY)
      const response = await send({
        type: 'tasks.start',
        requestId: requestId(),
        projectId: selectedProjectId,
        prompt: prompt.trim(),
        pageContext,
      })
      if (response.type === 'response' && !response.ok) setError(response.error)
      else {
        setDraft(NEW_TASK_CONTEXT_KEY, '')
        clearPickedContexts(NEW_TASK_CONTEXT_KEY)
      }
    } finally {
      setSubmitting(false)
    }
  }

  function togglePicker(targetKey = NEW_TASK_CONTEXT_KEY) {
    setError(null)
    postToBackground({ type: 'toggle-picker', requestId: requestId(), targetKey })
  }

  function removePickedContext(targetKey: string, id: string) {
    postToBackground({ type: 'remove-picked-context', targetKey, id })
  }

  function clearPickedContexts(targetKey: string) {
    postToBackground({ type: 'clear-picked-contexts', targetKey })
  }

  const connected = state.connectionState === 'connected'

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5">
          <Select className="h-8 text-xs" value={selectedProjectId} onChange={(event) => selectProject(event.target.value)}>
            <option value="">No project</option>
            {state.projects.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </Select>
          <ConnectionBadge state={state.connectionState} />
          <Button className="h-8 w-8" variant="outline" size="icon" onClick={() => setSettingsOpen((open) => !open)} title="Settings">
            {settingsOpen ? <X className="size-4" /> : <Settings2 className="size-4" />}
          </Button>
        </div>
      </div>

      {settingsOpen && <div className="border-b p-3"><Settings send={send} projects={state.projects} projectRoot={state.settings.projectRoot} /></div>}

      <div className="shrink-0 space-y-2 border-b p-4">
        <Textarea
          value={prompt}
          onChange={(event) => setDraft(NEW_TASK_CONTEXT_KEY, event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey) return
            event.preventDefault()
            void spawnTask()
          }}
          placeholder="Describe a frontend change..."
          className="min-h-24 text-sm"
        />

        <ContextChipList
          contexts={pickedContexts}
          active={state.pickerActive && state.pickerTargetKey === NEW_TASK_CONTEXT_KEY}
          onRemove={(id) => removePickedContext(NEW_TASK_CONTEXT_KEY, id)}
        />
        {error && <p className="whitespace-pre-wrap text-xs text-orange-700">{error}</p>}

        <div className="flex gap-1.5">
          <Button
            variant={state.pickerActive && state.pickerTargetKey === NEW_TASK_CONTEXT_KEY ? 'default' : 'outline'}
            size="sm"
            className="h-8 gap-1 text-xs"
            onClick={() => togglePicker(NEW_TASK_CONTEXT_KEY)}
          >
            <Crosshair className="size-3.5" /> {state.pickerActive && state.pickerTargetKey === NEW_TASK_CONTEXT_KEY ? 'Picking...' : 'Attach context'}
          </Button>
          <Button className="h-8 flex-1 text-xs" size="sm" disabled={!selectedProjectId || !prompt.trim() || !connected || submitting} onClick={spawnTask}>
            {submitting ? <Loader2 className="size-3.5 animate-spin" /> : <Terminal className="size-3.5" />}
            {submitting ? 'Spawning...' : 'Spawn agent'}
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {sortedTasks.length === 0 ? (
          <p className="p-4 text-center text-xs text-muted-foreground">No tasks yet.</p>
        ) : (
          sortedTasks.map((task) => (
            <TaskCard
              key={task.threadId}
              task={task}
              send={send}
              collectPageContext={collectPageContext}
              contexts={state.pickedContextsByTarget[taskContextKey(task.threadId)] ?? []}
              draft={state.draftsByTarget[taskContextKey(task.threadId)] ?? ''}
              pickerActive={state.pickerActive && state.pickerTargetKey === taskContextKey(task.threadId)}
              contextKey={taskContextKey(task.threadId)}
              onSetDraft={setDraft}
              onAttachContext={togglePicker}
              onRemoveContext={removePickedContext}
              onClearContext={clearPickedContexts}
            />
          ))
        )}
      </div>
    </div>
  )
}

function ConnectionBadge({ state }: { state: ConnectionState }) {
  return (
    <Badge className={cn(
      'h-7 shrink-0 px-2 text-[10px]',
      state === 'connected' && 'border-emerald-200 bg-emerald-50 text-emerald-700',
      state !== 'connected' && 'border-amber-200 bg-amber-50 text-amber-800'
    )}>
      <PlugZap className="mr-1 size-3" />
      {state}
    </Badge>
  )
}

function ContextChipList({ contexts, active, onRemove }: { contexts: PickedContext[]; active: boolean; onRemove: (id: string) => void }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  if (contexts.length === 0 && !active) return null

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <ul className="space-y-1">
      {contexts.slice(-5).map((item) => (
        <li key={item.id} className="rounded border bg-muted/40 text-[11px]">
          <div className="flex items-center gap-1 px-2 py-1">
            <button
              type="button"
              className="p-0.5 text-muted-foreground hover:text-foreground"
              onClick={() => toggle(item.id)}
              title={expanded.has(item.id) ? 'Collapse context' : 'Expand context'}
            >
              {expanded.has(item.id) ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            </button>
            <Crosshair className="size-3 shrink-0 text-muted-foreground" />
            <span className="shrink-0 font-medium">{item.kind}</span>
            <button type="button" className="min-w-0 flex-1 truncate text-left text-muted-foreground hover:text-foreground" onClick={() => toggle(item.id)}>
              {contextPreview(item)}
            </button>
            <button
              type="button"
              className="p-0.5 text-muted-foreground hover:text-destructive"
              onClick={() => onRemove(item.id)}
              title="Remove context"
            >
              <X className="size-3" />
            </button>
          </div>
          {expanded.has(item.id) && (
            <div className="max-h-40 overflow-auto border-t bg-background/70 px-2 py-1.5 font-mono text-[10px] leading-relaxed whitespace-pre-wrap">
              {item.content || '(empty context)'}
            </div>
          )}
        </li>
      ))}
      {active && (
        <li className="rounded border border-dashed bg-muted/30 px-2 py-1 text-[11px] text-muted-foreground">
          Hover the page, then press h/b/t/s/p/c/n. Keys work from this panel.
        </li>
      )}
    </ul>
  )
}

function contextPreview(item: PickedContext): string {
  const firstLine = item.content.split(/\r?\n/).map((line) => line.trim()).find(Boolean)
  return firstLine ? `${item.label}: ${firstLine}` : item.label
}

function taskContextKey(threadId: string): string {
  return `task:${threadId}`
}

function Settings({ send, projects, projectRoot }: { send: (message: ClientMessage) => Promise<ServerMessage>; projects: Project[]; projectRoot: string }) {
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState(projectRoot)
  const [completions, setCompletions] = useState<PathCompletion[]>([])
  const [highlightedCompletion, setHighlightedCompletion] = useState(0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const id = self.setTimeout(async () => {
      const response = await send({ type: 'paths.complete', requestId: requestId(), input: cwd })
      if (response.type === 'response' && response.ok) {
        const data = response.data as { completions?: PathCompletion[] } | undefined
        setCompletions(data?.completions ?? [])
        setHighlightedCompletion(0)
      }
    }, 150)
    return () => self.clearTimeout(id)
  }, [cwd, send])

  async function addProject() {
    setError(null)
    const response = await send({ type: 'projects.create', requestId: requestId(), name, cwd })
    if (response.type === 'response' && !response.ok) setError(response.error)
    else {
      setName('')
      setCwd(projectRoot)
      setCompletions([])
    }
  }

  function acceptCompletion(item: PathCompletion) {
    setCwd(completeCurrentSegment(cwd, item.name))
    setCompletions([])
    setHighlightedCompletion(0)
  }

  function handlePathKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (completions.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setHighlightedCompletion((index) => (index + 1) % completions.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setHighlightedCompletion((index) => (index - 1 + completions.length) % completions.length)
    } else if (event.key === 'Tab' || event.key === 'Enter') {
      event.preventDefault()
      acceptCompletion(completions[highlightedCompletion] ?? completions[0])
    } else if (event.key === 'Escape') {
      setCompletions([])
    }
  }

  async function removeProject(projectId: string) {
    await send({ type: 'projects.delete', requestId: requestId(), projectId })
  }

  return (
    <Card className="space-y-3 p-3">
      <div className="flex items-center gap-2">
        <FolderPlus className="size-4" />
        <h2 className="text-sm font-semibold">Projects</h2>
      </div>
      <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Project name" />
      <div className="space-y-1.5">
        <Input value={cwd} onChange={(event) => setCwd(event.target.value)} onKeyDown={handlePathKeyDown} placeholder={`${projectRoot.replace(/\/$/, '')}/my-app`} />
        {completions.length > 0 && (
          <div className="max-h-44 overflow-auto rounded-md border bg-background">
            {completions.map((item, index) => (
              <button
                key={item.path}
                className={cn('block w-full px-3 py-2 text-left text-sm hover:bg-accent', index === highlightedCompletion && 'bg-accent')}
                onMouseEnter={() => setHighlightedCompletion(index)}
                onClick={() => acceptCompletion(item)}
              >
                <span className="block font-medium">{completeCurrentSegment(cwd, item.name)}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{item.path}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {error && <p className="whitespace-pre-wrap text-xs text-destructive">{error}</p>}
      <Button className="w-full" onClick={addProject}>Add project</Button>
      {projects.length > 0 && (
        <ul className="space-y-2 border-t pt-3">
          {projects.map((project) => (
            <li key={project.id} className="grid grid-cols-[1fr_auto] items-center gap-2 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium">{project.name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{project.cwd}</span>
              </span>
              <Button variant="ghost" size="sm" onClick={() => removeProject(project.id)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function completeCurrentSegment(input: string, segment: string): string {
  const trimmed = input.trim()
  if (!trimmed || trimmed.endsWith('/')) return `${trimmed}${segment}/`
  const slash = trimmed.lastIndexOf('/')
  if (slash < 0) return `${segment}/`
  return `${trimmed.slice(0, slash + 1)}${segment}/`
}

function TaskCard({
  task,
  send,
  collectPageContext,
  contexts,
  draft,
  pickerActive,
  contextKey,
  onSetDraft,
  onAttachContext,
  onRemoveContext,
  onClearContext,
}: {
  task: Task
  send: (message: ClientMessage) => Promise<ServerMessage>
  collectPageContext: (targetKey: string) => Promise<PageContext | undefined>
  contexts: PickedContext[]
  draft: string
  pickerActive: boolean
  contextKey: string
  onSetDraft: (targetKey: string, value: string) => void
  onAttachContext: (targetKey: string) => void
  onRemoveContext: (targetKey: string, id: string) => void
  onClearContext: (targetKey: string) => void
}) {
  const [expanded, setExpanded] = useState(task.status === 'ready' || contexts.length > 0)
  const [showHistory, setShowHistory] = useState(false)
  const [queuedFollowUps, setQueuedFollowUps] = useState<{ id: string; prompt: string; pageContext?: PageContext }[]>([])
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [showChanges, setShowChanges] = useState(false)
  const [followError, setFollowError] = useState<string | null>(null)
  const drainingRef = useRef(false)
  const latest = task.iterations[task.iterations.length - 1]
  const previous = task.iterations.slice(0, -1)
  const changed = useMemo(() => [...new Set(task.iterations.flatMap((iteration) => iteration.modifiedFiles))], [task.iterations])
  const runnerMismatch = Boolean(task.activeAgentRunner && task.agentRunner !== task.activeAgentRunner)

  async function follow() {
    const trimmed = draft.trim()
    if (!trimmed) return
    if (runnerMismatch) {
      setFollowError(`Cannot continue a ${task.agentRunner} task while ${task.activeAgentRunner} is the active runner.`)
      return
    }
    setFollowError(null)
    const pageContext = await collectPageContext(contextKey)
    if (task.status === 'running') {
      setQueuedFollowUps((prev) => [...prev, { id: requestId(), prompt: trimmed, pageContext }])
      onSetDraft(contextKey, '')
      onClearContext(contextKey)
      return
    }
    const response = await send({ type: 'tasks.follow', requestId: requestId(), projectId: task.projectId, threadId: task.threadId, prompt: trimmed, pageContext })
    if (response.type === 'response' && !response.ok) {
      setFollowError(response.error)
      return
    }
    onSetDraft(contextKey, '')
    onClearContext(contextKey)
  }

  useEffect(() => {
    if (drainingRef.current || task.status === 'running' || queuedFollowUps.length === 0) return
    const head = queuedFollowUps[0]
    drainingRef.current = true
    ;(async () => {
      try {
        setQueuedFollowUps((prev) => prev.filter((item) => item.id !== head.id))
        const response = await send({ type: 'tasks.follow', requestId: requestId(), projectId: task.projectId, threadId: task.threadId, prompt: head.prompt, pageContext: head.pageContext })
        if (response.type === 'response' && !response.ok) setFollowError(response.error)
      } finally {
        drainingRef.current = false
      }
    })()
  }, [queuedFollowUps, send, task.projectId, task.status, task.threadId])

  async function setStatus(status: 'ready' | 'complete' | 'archived') {
    await send({ type: 'tasks.status', requestId: requestId(), projectId: task.projectId, threadId: task.threadId, status })
  }

  async function setStatusAndCollapse(status: 'complete' | 'archived') {
    await setStatus(status)
    setExpanded(false)
  }

  async function cancel() {
    await send({ type: 'tasks.cancel', requestId: requestId(), projectId: task.projectId, threadId: task.threadId })
  }

  async function copyResumeCommand() {
    if (!task.resumeCommand) return
    await navigator.clipboard.writeText(task.resumeCommand)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
    setMenuOpen(false)
  }

  const isArchived = task.status === 'archived'
  const isRunning = task.status === 'running'
  const isClosed = task.status === 'complete' || task.status === 'archived'

  return (
    <div className={cn('border-b px-3 py-2 text-sm', isArchived && 'opacity-60')}>
      <button className="flex w-full items-center gap-2 text-left" onClick={() => setExpanded((value) => !value)}>
        {expanded ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
        <span className="shrink-0"><StatusIcon status={task.status} /></span>
        <span className={cn('min-w-0 flex-1 truncate text-xs leading-snug', isArchived && 'line-through')}>{task.iterations[0]?.prompt}</span>
        <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground" title={new Date(task.updatedAt).toLocaleString()}>{formatRelativeTime(task.updatedAt)}</span>
      </button>

      {expanded && (
        <div className="mt-2 ml-5 space-y-2">
          {previous.length > 0 && (
            <button type="button" className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground" onClick={() => setShowHistory((value) => !value)}>
              {showHistory ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              {showHistory ? 'Hide previous conversation' : `Show previous conversation (${previous.length})`}
            </button>
          )}

          {showHistory && previous.map((iteration, index) => <IterationView key={index} iteration={iteration} index={index + 1} muted />)}
          {latest && <IterationView iteration={latest} index={task.iterations.length} onStop={task.status === 'running' ? cancel : undefined} />}

          {showChanges && changed.length > 0 && <ChangesList files={changed} />}

          {!isClosed && (
            <div className="space-y-1.5">
              {!runnerMismatch && queuedFollowUps.length > 0 && (
                <ul className="space-y-1">
                  {queuedFollowUps.map((item) => (
                    <li key={item.id} className="flex items-start gap-1 rounded border border-dashed bg-muted/30 px-2 py-1 text-[11px]">
                      <span className="mt-0.5 shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">Queued</span>
                      <span className="min-w-0 flex-1 whitespace-pre-wrap">{item.prompt}</span>
                      {item.pageContext?.pickedContexts?.length ? (
                        <span className="mt-0.5 shrink-0 text-[10px] text-muted-foreground">
                          {item.pageContext.pickedContexts.length} ctx
                        </span>
                      ) : null}
                      <button className="shrink-0 p-0.5 text-muted-foreground hover:text-destructive" onClick={() => setQueuedFollowUps((prev) => prev.filter((queued) => queued.id !== item.id))} title="Remove queued follow-up">
                        <X className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {!runnerMismatch && followError && <p className="whitespace-pre-wrap text-xs text-destructive">{followError}</p>}
              {!runnerMismatch && (
                <>
                  <Textarea
                    value={draft}
                    onChange={(event) => onSetDraft(contextKey, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.shiftKey) return
                      event.preventDefault()
                      void follow()
                    }}
                    placeholder={isRunning ? 'Queue a follow-up to send when the agent finishes...' : 'Follow up to refine this thread...'}
                    className="min-h-16 text-xs"
                  />
                  <ContextChipList contexts={contexts} active={pickerActive} onRemove={(id) => onRemoveContext(contextKey, id)} />
                </>
              )}
              <div className="flex flex-wrap gap-1.5">
                {!runnerMismatch && (
                  <>
                    <Button className="h-7 gap-1 text-xs" variant={pickerActive ? 'default' : 'outline'} size="sm" onClick={() => onAttachContext(contextKey)}>
                      <Crosshair className="size-3" /> Attach context
                    </Button>
                    <Button className="h-7 text-xs" size="sm" onClick={follow} disabled={!draft.trim()}>{isRunning ? 'Queue follow-up' : 'Send follow-up'}</Button>
                  </>
                )}
                {(task.status === 'ready' || task.status === 'failed') && <Button className="h-7 text-xs" variant="outline" size="sm" onClick={() => void setStatusAndCollapse('complete')}>Mark complete</Button>}
                <TaskOverflow
                  open={menuOpen}
                  setOpen={setMenuOpen}
                  copied={copied}
                  canCopy={Boolean(task.resumeCommand)}
                  canArchive={!isRunning}
                  changeCount={changed.length}
                  showChanges={showChanges}
                  onToggleChanges={() => setShowChanges((value) => !value)}
                  onCopyResume={copyResumeCommand}
                  onArchive={() => void setStatusAndCollapse('archived')}
                />
              </div>
            </div>
          )}

          {isClosed && (
            <div className="flex flex-wrap gap-1.5">
              <Button className="h-7 text-xs" variant="outline" size="sm" onClick={() => setStatus('ready')}>{task.status === 'archived' ? 'Unarchive' : 'Reopen'}</Button>
              <TaskOverflow
                open={menuOpen}
                setOpen={setMenuOpen}
                copied={copied}
                canCopy={Boolean(task.resumeCommand)}
                canArchive={false}
                changeCount={changed.length}
                showChanges={showChanges}
                onToggleChanges={() => setShowChanges((value) => !value)}
                onCopyResume={copyResumeCommand}
                onArchive={() => {}}
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function TaskOverflow({
  open,
  setOpen,
  copied,
  canCopy,
  canArchive,
  changeCount,
  showChanges,
  onToggleChanges,
  onCopyResume,
  onArchive,
}: {
  open: boolean
  setOpen: (open: boolean) => void
  copied: boolean
  canCopy: boolean
  canArchive: boolean
  changeCount: number
  showChanges: boolean
  onToggleChanges: () => void
  onCopyResume: () => void | Promise<void>
  onArchive: () => void | Promise<void>
}) {
  if (!canCopy && !canArchive && changeCount === 0) return null
  return (
    <div className="relative ml-auto">
      <Button className="h-7 w-7 text-muted-foreground" variant="ghost" size="icon" onClick={() => setOpen(!open)} title="More options">
        <MoreHorizontal className="size-3.5" />
      </Button>
      {open && (
        <div className="absolute right-0 z-20 mt-1 min-w-32 overflow-hidden rounded-md border bg-card text-card-foreground shadow-md">
          {changeCount > 0 && (
            <button type="button" className="block w-full px-2 py-1.5 text-left text-xs hover:bg-accent" onClick={() => { onToggleChanges(); setOpen(false) }}>
              {showChanges ? 'Hide changes' : `Show changes (${changeCount})`}
            </button>
          )}
          {canCopy && (
            <button type="button" className="block w-full px-2 py-1.5 text-left text-xs hover:bg-accent" onClick={onCopyResume}>
              {copied ? 'Copied' : 'Copy resume'}
            </button>
          )}
          {canArchive && (
            <button type="button" className="block w-full px-2 py-1.5 text-left text-xs text-destructive hover:bg-accent" onClick={onArchive}>
              Archive
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function ChangesList({ files }: { files: string[] }) {
  return (
    <ul className="space-y-1 rounded border bg-muted/30 px-2 py-1.5 text-[11px]">
      {files.map((file) => <li key={file} className="truncate text-blue-700">{file}</li>)}
    </ul>
  )
}

function IterationView({ iteration, index, muted, onStop }: { iteration: Task['iterations'][number]; index: number; muted?: boolean; onStop?: () => void }) {
  const [showContext, setShowContext] = useState(false)
  const picked = iteration.pageContext?.pickedContexts ?? []
  const hasContext = Boolean(iteration.pageContext)
  return (
    <div className={cn('rounded border bg-card px-2 py-1.5 text-xs', muted && 'opacity-70')}>
      <div className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span>{iteration.status === 'running' ? <Loader2 className="size-3 animate-spin" /> : statusIcon(iteration.status)}</span>
        <span>Iteration {index}</span>
        {hasContext && (
          <button type="button" className="ml-1 hover:text-foreground" onClick={() => setShowContext((value) => !value)}>
            {showContext ? 'Hide context' : `Show context${picked.length ? ` (${picked.length})` : ''}`}
          </button>
        )}
        {iteration.completedAt && <span className="ml-auto">{formatRelativeTime(iteration.completedAt)}</span>}
        {onStop && <Button className="ml-auto h-6 px-2 text-[11px]" variant="destructive" size="sm" onClick={onStop}>Stop</Button>}
      </div>
      <p className="max-h-32 overflow-auto whitespace-pre-wrap rounded border bg-muted/20 px-2 py-1.5 text-[11px] text-muted-foreground">{iteration.prompt}</p>
      {showContext && iteration.pageContext && <IterationContext context={iteration.pageContext} />}
      {iteration.summary && <p className="mt-1 whitespace-pre-wrap leading-relaxed">{iteration.summary}</p>}
      {iteration.error && <p className="mt-1 whitespace-pre-wrap text-[11px] text-destructive">{iteration.error}</p>}
    </div>
  )
}

function IterationContext({ context }: { context: PageContext }) {
  const picked = context.pickedContexts ?? []
  return (
    <div className="mt-1 space-y-1 rounded border bg-muted/20 px-2 py-1.5 text-[11px]">
      <div className="space-y-0.5 text-muted-foreground">
        <div className="truncate"><span className="font-medium text-foreground">url</span> {context.url}</div>
        <div className="truncate"><span className="font-medium text-foreground">title</span> {context.title || '(untitled)'}</div>
        <div><span className="font-medium text-foreground">viewport</span> {context.viewport.width}x{context.viewport.height}</div>
        {context.selectedText && <div className="max-h-16 overflow-auto whitespace-pre-wrap"><span className="font-medium text-foreground">selected</span> {context.selectedText}</div>}
        {context.focusedElement && (
          <div className="truncate"><span className="font-medium text-foreground">focused</span> {context.focusedElement.selector || context.focusedElement.tagName}</div>
        )}
      </div>
      {picked.length > 0 && (
        <ul className="space-y-1 border-t pt-1">
          {picked.map((item) => (
            <li key={item.id} className="rounded border bg-background/70">
              <div className="border-b px-2 py-1 text-[10px] text-muted-foreground">
                <span className="font-medium text-foreground">{item.kind}</span> {item.label}
              </div>
              <div className="max-h-32 overflow-auto whitespace-pre-wrap px-2 py-1 font-mono text-[10px] leading-relaxed">
                {item.content || '(empty context)'}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function StatusIcon({ status }: { status: TaskStatus }) {
  return statusIcon(status)
}

function statusIcon(status: TaskStatus | 'running' | 'ready' | 'failed') {
  if (status === 'running') return <Loader2 className="size-3.5 animate-spin text-amber-600" />
  if (status === 'ready') return <CheckCircle2 className="size-3.5 text-emerald-600" />
  if (status === 'failed') return <CircleDot className="size-3.5 text-destructive" />
  if (status === 'archived') return <Archive className="size-3.5 text-muted-foreground" />
  return <CheckCircle2 className="size-3.5 text-muted-foreground" />
}
