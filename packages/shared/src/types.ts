export type ConnectionState =
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'reconnecting'

export type Project = {
  id: string
  name: string
  cwd: string
  createdAt: string
  updatedAt: string
}

export type ProjectPatch = Partial<Pick<Project, 'name' | 'cwd'>>

export type BrowserAgentSettings = {
  projectRoot: string
  activeAgentRunner: AgentRunnerName
}

export type PageContext = {
  tabId?: number
  url: string
  title: string
  selectedText?: string
  viewport: { width: number; height: number }
  focusedElement?: {
    tagName: string
    id?: string
    className?: string
    text?: string
    selector?: string
  }
  pickedContexts?: PickedContext[]
}

export type PickedContext = {
  id: string
  kind: 'html' | 'html-bare' | 'text' | 'styles' | 'selector' | 'console' | 'network' | 'screenshot'
  label: string
  content: string
  url: string
  title: string
  createdAt: string
  dataUrl?: string
  filePath?: string
  bounds?: { x: number; y: number; width: number; height: number; dpr: number }
}

export type TaskStatus = 'running' | 'ready' | 'complete' | 'archived' | 'failed'

export type AgentRunnerName = 'opencode' | 'claude'

export type TaskIteration = {
  prompt: string
  pageContext?: PageContext
  status: 'running' | 'ready' | 'failed'
  summary?: string
  modifiedFiles: string[]
  error?: string
  startedAt: string
  completedAt?: string
}

export type Task = {
  threadId: string
  projectId: string
  iterations: TaskIteration[]
  status: TaskStatus
  sessionId?: string
  agentRunner: AgentRunnerName
  activeAgentRunner?: AgentRunnerName
  resumeCommand?: string
  createdAt: string
  updatedAt: string
}

export type PathCompletion = {
  path: string
  name: string
  kind: 'directory'
}

export type AiHooksTab = {
  tabId: number
  url: string
  title: string
}

export type AiHooksRequestAction =
  | { action: 'tabs.list' }
  | { action: 'snapshot'; tabId: number }
  | { action: 'invoke'; tabId: number; id: string; parameters?: unknown[] }
