import type { ClientMessage, ServerMessage } from '@browser-agent/shared'
import type { AiHooksTab, BrowserAgentSettings, ConnectionState, PageContext, PickedContext, Project, Task } from '@browser-agent/shared'

type PanelMessage =
  | { type: 'get-state' }
  | { type: 'server-message'; message: ClientMessage }
  | { type: 'collect-page-context'; requestId: string; targetKey: string }
  | { type: 'toggle-picker'; requestId: string; targetKey: string }
  | { type: 'picker-key'; requestId: string; key: string }
  | { type: 'clear-picked-contexts'; targetKey?: string }
  | { type: 'remove-picked-context'; targetKey: string; id: string }
  | { type: 'set-host-project'; hostname: string; projectId: string }
  | { type: 'set-draft'; targetKey: string; value: string }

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

declare const __BROWSER_AGENT_SERVER_URL__: string

const SERVER_URL = __BROWSER_AGENT_SERVER_URL__
const HOST_PROJECTS_STORAGE_KEY = 'selectedProjectByHostname'
const PICKED_CONTEXTS_STORAGE_KEY = 'pickedContextsByTarget'
const DRAFTS_STORAGE_KEY = 'draftsByTarget'
const ports = new Set<chrome.runtime.Port>()
const pending = new Map<string, (message: ServerMessage) => void>()
const sentRequests = new Map<string, ClientMessage>()
let ws: WebSocket | null = null
let reconnectDelay = 250
let reconnectTimer: number | undefined

const state: BackgroundState = {
  connectionState: 'connecting',
  settings: { projectRoot: '~/', activeAgentRunner: 'opencode' },
  projects: [],
  tasksByProject: {},
  pickedContextsByTarget: {},
  draftsByTarget: {},
  selectedProjectByHostname: {},
  pickerActive: false,
}

void loadPersistedUiState()
void refreshActiveHostname()

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
})

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sidepanel') return
  ports.add(port)
  port.postMessage({ type: 'state', state })
  port.onDisconnect.addListener(() => ports.delete(port))
  port.onMessage.addListener((message: PanelMessage) => {
    if (message.type === 'get-state') {
      port.postMessage({ type: 'state', state })
      return
    }
    if (message.type === 'server-message') {
      sendToServer(message.message)
      return
    }
    if (message.type === 'collect-page-context') {
      void collectPageContext(message.requestId, message.targetKey, port)
      return
    }
    if (message.type === 'toggle-picker') {
      void togglePicker(message.requestId, message.targetKey, port)
      return
    }
    if (message.type === 'picker-key') {
      void forwardPickerKey(message.requestId, message.key, port)
      return
    }
    if (message.type === 'clear-picked-contexts') {
      void clearPickedContexts(message.targetKey)
      return
    }
    if (message.type === 'remove-picked-context') {
      removePickedContext(message.targetKey, message.id)
      return
    }
    if (message.type === 'set-host-project') {
      void setHostProject(message.hostname, message.projectId)
      return
    }
    if (message.type === 'set-draft') {
      void setDraft(message.targetKey, message.value)
    }
  })
})

chrome.tabs.onActivated.addListener(() => void refreshActiveHostname())
chrome.tabs.onHighlighted.addListener(() => void refreshActiveHostname())
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete' || tab.active) void refreshActiveHostname()
})
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) void refreshActiveHostname()
})

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === 'BA_CAPTURE_VISIBLE') {
    const windowId = sender.tab?.windowId
    const tabId = sender.tab?.id
    if (!tabId) return false
    const capture = windowId === undefined
      ? chrome.tabs.captureVisibleTab({ format: 'png' })
      : chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
    capture
      .then((dataUrl) => message.id && chrome.tabs.sendMessage(tabId, { type: 'BA_CAPTURE_RESULT', id: message.id, dataUrl }))
      .catch((err) => message.id && chrome.tabs.sendMessage(tabId, { type: 'BA_CAPTURE_RESULT', id: message.id, error: String(err) }))
    return false
  }
  if (message?.type !== 'BA_CONTEXT_PICKED' || !sender.tab?.id) return false
  const targetKey = state.pickerTargetKey ?? 'new'
  const existing = state.pickedContextsByTarget[targetKey] ?? []
  state.pickedContextsByTarget = {
    ...state.pickedContextsByTarget,
    [targetKey]: [...existing, message.item as PickedContext].slice(-10),
  }
  state.pickerActive = false
  state.pickerTargetKey = undefined
  void persistPickedContexts()
  broadcastState()
  return false
})

connect()

function connect(): void {
  clearReconnect()
  setConnectionState(reconnectDelay === 250 ? 'connecting' : 'reconnecting')
  ws = new WebSocket(SERVER_URL)
  ws.addEventListener('open', () => {
    reconnectDelay = 250
    setConnectionState('connected')
    sendToServer({ type: 'client.register', requestId: requestId(), role: 'extension' })
  })
  ws.addEventListener('message', (event) => handleServerMessage(JSON.parse(String(event.data)) as ServerMessage))
  ws.addEventListener('close', scheduleReconnect)
  ws.addEventListener('error', () => {
    state.error = 'Unable to connect to Browser Agent server'
    broadcastState()
  })
}

async function loadPersistedUiState(): Promise<void> {
  const stored = await chrome.storage.local.get([
    HOST_PROJECTS_STORAGE_KEY,
    PICKED_CONTEXTS_STORAGE_KEY,
    DRAFTS_STORAGE_KEY,
  ])
  const hostProjects = stored[HOST_PROJECTS_STORAGE_KEY]
  const pickedContexts = stored[PICKED_CONTEXTS_STORAGE_KEY]
  const drafts = stored[DRAFTS_STORAGE_KEY]
  state.selectedProjectByHostname = hostProjects && typeof hostProjects === 'object' && !Array.isArray(hostProjects)
    ? hostProjects as Record<string, string>
    : {}
  state.pickedContextsByTarget = pickedContexts && typeof pickedContexts === 'object' && !Array.isArray(pickedContexts)
    ? pickedContexts as Record<string, PickedContext[]>
    : {}
  state.draftsByTarget = drafts && typeof drafts === 'object' && !Array.isArray(drafts)
    ? drafts as Record<string, string>
    : {}
  broadcastState()
}

async function refreshActiveHostname(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  const hostname = hostnameFromUrl(tab?.url)
  if (state.activeHostname === hostname) return
  state.activeHostname = hostname
  broadcastState()
}

async function setHostProject(hostname: string, projectId: string): Promise<void> {
  if (!hostname) return
  state.selectedProjectByHostname = {
    ...state.selectedProjectByHostname,
    [hostname]: projectId,
  }
  await chrome.storage.local.set({ [HOST_PROJECTS_STORAGE_KEY]: state.selectedProjectByHostname })
  broadcastState()
}

async function setDraft(targetKey: string, value: string): Promise<void> {
  state.draftsByTarget = {
    ...state.draftsByTarget,
    [targetKey]: value,
  }
  await chrome.storage.local.set({ [DRAFTS_STORAGE_KEY]: state.draftsByTarget })
  broadcastState()
}

async function persistPickedContexts(): Promise<void> {
  await chrome.storage.local.set({ [PICKED_CONTEXTS_STORAGE_KEY]: state.pickedContextsByTarget })
}

function hostnameFromUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol === 'file:') return 'file://'
    return url.hostname || undefined
  } catch {
    return undefined
  }
}

function scheduleReconnect(): void {
  setConnectionState('disconnected')
  reconnectTimer = self.setTimeout(() => {
    reconnectDelay = Math.min(reconnectDelay * 2, 5000)
    connect()
  }, reconnectDelay)
}

function clearReconnect(): void {
  if (reconnectTimer !== undefined) self.clearTimeout(reconnectTimer)
  reconnectTimer = undefined
}

function sendToServer(message: ClientMessage): void {
  if (ws?.readyState !== WebSocket.OPEN) {
    broadcast({ type: 'server-response', message: { type: 'response', requestId: message.requestId, ok: false, error: 'Server disconnected' } })
    return
  }
  sentRequests.set(message.requestId, message)
  ws.send(JSON.stringify(message))
}

function requestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function handleServerMessage(message: ServerMessage): void {
  if (message.type === 'aiHooks.request') {
    void handleAiHooksRequest(message)
    return
  }
  if (message.type === 'hello') {
    state.settings = message.settings
    state.projects = message.projects
    state.error = undefined
    broadcastState()
    return
  }
  if (message.type === 'projects.updated') {
    state.projects = message.projects
    broadcastState()
    return
  }
  if (message.type === 'task.updated') {
    const tasks = state.tasksByProject[message.projectId] ?? []
    const next = [message.task, ...tasks.filter((task) => task.threadId !== message.task.threadId)]
    state.tasksByProject = { ...state.tasksByProject, [message.projectId]: next }
    broadcastState()
  }
  if (message.type === 'response') {
    applyResponseToState(message)
    pending.get(message.requestId)?.(message)
    pending.delete(message.requestId)
    sentRequests.delete(message.requestId)
  }
  broadcast({ type: 'server-response', message })
}

async function handleAiHooksRequest(message: Extract<ServerMessage, { type: 'aiHooks.request' }>): Promise<void> {
  try {
    if (message.action === 'tabs.list') {
      sendAiHooksResponse({ type: 'aiHooks.response', requestId: message.requestId, ok: true, data: { tabs: await listAiHooksTabs() } })
      return
    }

    if (message.action === 'snapshot') {
      const response = await sendAiHooksPageRequest(message.tabId, { type: 'getSnapshot' })
      sendAiHooksResponse({ type: 'aiHooks.response', requestId: message.requestId, ok: true, data: response.data })
      return
    }

    if (message.action === 'invoke') {
      const response = await sendAiHooksPageRequest(message.tabId, {
        type: 'invokeAction',
        id: message.id,
        parameters: message.parameters,
      })
      sendAiHooksResponse({ type: 'aiHooks.response', requestId: message.requestId, ok: true, data: response.data })
      return
    }

    throw new Error('Invalid AI Hooks request action')
  } catch (err) {
    sendAiHooksResponse({
      type: 'aiHooks.response',
      requestId: message.requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

function sendAiHooksResponse(message: Extract<ClientMessage, { type: 'aiHooks.response' }>): void {
  if (ws?.readyState !== WebSocket.OPEN) return
  ws.send(JSON.stringify(message))
}

async function listAiHooksTabs(): Promise<AiHooksTab[]> {
  const tabs = await chrome.tabs.query({})
  const results = await Promise.all(tabs.map(async (tab): Promise<AiHooksTab | undefined> => {
    if (!tab.id || !tab.url) return undefined

    try {
      const response = await sendAiHooksPageRequest(tab.id, { type: 'ping' })
      const data = response.data as { installed?: boolean } | undefined
      if (!data?.installed) return undefined

      return {
        tabId: tab.id,
        url: tab.url,
        title: tab.title ?? '',
      }
    } catch {
      return undefined
    }
  }))

  return results.filter((tab): tab is AiHooksTab => Boolean(tab))
}

async function sendAiHooksPageRequest(
  tabId: number,
  payload: { type: 'ping' } | { type: 'getSnapshot' } | { type: 'invokeAction'; id: string; parameters?: unknown[] }
): Promise<{ ok: true; data?: unknown }> {
  const response = await chrome.tabs.sendMessage(tabId, {
    type: 'AI_HOOKS_REQUEST',
    payload,
  }) as { ok?: boolean; data?: unknown; error?: string } | undefined

  if (!response?.ok) throw new Error(response?.error ?? 'AI Hooks is not available on this tab')
  return { ok: true, data: response.data }
}

function applyResponseToState(message: Extract<ServerMessage, { type: 'response' }>): void {
  const request = sentRequests.get(message.requestId)
  if (!request || !message.ok) return

  if (request.type === 'tasks.list') {
    const data = message.data as { tasks?: Task[] } | undefined
    state.tasksByProject = {
      ...state.tasksByProject,
      [request.projectId]: Array.isArray(data?.tasks) ? data.tasks : [],
    }
    broadcastState()
    return
  }

  if (
    request.type === 'tasks.start' ||
    request.type === 'tasks.follow' ||
    request.type === 'tasks.cancel' ||
    request.type === 'tasks.status'
  ) {
    const data = message.data as { task?: Task } | undefined
    if (!data?.task) return
    const tasks = state.tasksByProject[data.task.projectId] ?? []
    state.tasksByProject = {
      ...state.tasksByProject,
      [data.task.projectId]: [
        data.task,
        ...tasks.filter((task) => task.threadId !== data.task?.threadId),
      ],
    }
    broadcastState()
    return
  }

  if (request.type === 'projects.list') {
    const data = message.data as { projects?: Project[] } | undefined
    if (Array.isArray(data?.projects)) {
      state.projects = data.projects
      broadcastState()
    }
  }
}

async function collectPageContext(requestId: string, targetKey: string, port: chrome.runtime.Port): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!tab.id) throw new Error('No active tab')
    const context = await chrome.tabs.sendMessage(tab.id, {
      type: 'collect-page-context',
      pickedContexts: state.pickedContextsByTarget[targetKey] ?? [],
    }) as PageContext
    port.postMessage({ type: 'page-context', requestId, context: { ...context, tabId: tab.id } })
  } catch (err) {
    port.postMessage({ type: 'page-context-error', requestId, error: err instanceof Error ? err.message : String(err) })
  }
}

async function togglePicker(requestId: string, targetKey: string, port: chrome.runtime.Port): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!tab.id) throw new Error('No active tab')
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'BA_PICK_TOGGLE' }) as { active?: boolean } | undefined
    state.pickerActive = Boolean(response?.active)
    state.pickerTargetKey = response?.active ? targetKey : undefined
    broadcastState()
    port.postMessage({ type: 'picker-toggled', requestId })
  } catch (err) {
    port.postMessage({ type: 'picker-error', requestId, error: err instanceof Error ? err.message : String(err) })
  }
}

async function forwardPickerKey(requestId: string, key: string, port: chrome.runtime.Port): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!tab.id) throw new Error('No active tab')
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'BA_PICK_MODE', key }) as { active?: boolean } | undefined
    state.pickerActive = Boolean(response?.active)
    if (!response?.active) state.pickerTargetKey = undefined
    broadcastState()
    port.postMessage({ type: 'picker-key-forwarded', requestId })
  } catch (err) {
    port.postMessage({ type: 'picker-error', requestId, error: err instanceof Error ? err.message : String(err) })
  }
}

async function clearPickedContexts(targetKey?: string): Promise<void> {
  if (targetKey) {
    const next = { ...state.pickedContextsByTarget }
    delete next[targetKey]
    state.pickedContextsByTarget = next
  } else {
    state.pickedContextsByTarget = {}
  }
  await persistPickedContexts()
  broadcastState()
}

function removePickedContext(targetKey: string, id: string): void {
  const existing = state.pickedContextsByTarget[targetKey] ?? []
  state.pickedContextsByTarget = {
    ...state.pickedContextsByTarget,
    [targetKey]: existing.filter((item) => item.id !== id),
  }
  void persistPickedContexts()
  broadcastState()
}

function setConnectionState(connectionState: ConnectionState): void {
  state.connectionState = connectionState
  broadcastState()
}

function broadcastState(): void {
  broadcast({ type: 'state', state })
}

function broadcast(message: unknown): void {
  for (const port of ports) port.postMessage(message)
}
