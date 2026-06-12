import type { AiHooksRequestAction, BrowserAgentSettings, PageContext, PathCompletion, Project, ProjectPatch, Task, TaskStatus } from './types.js'

export type ClientMessage =
  | { type: 'client.register'; requestId: string; role: 'extension' }
  | { type: 'projects.list'; requestId: string }
  | { type: 'projects.create'; requestId: string; name: string; cwd: string }
  | { type: 'projects.update'; requestId: string; projectId: string; patch: ProjectPatch }
  | { type: 'projects.delete'; requestId: string; projectId: string }
  | { type: 'tasks.list'; requestId: string; projectId: string }
  | { type: 'tasks.start'; requestId: string; projectId: string; prompt: string; pageContext?: PageContext }
  | { type: 'tasks.follow'; requestId: string; projectId: string; threadId: string; prompt: string; pageContext?: PageContext }
  | { type: 'tasks.cancel'; requestId: string; projectId: string; threadId: string }
  | { type: 'tasks.status'; requestId: string; projectId: string; threadId: string; status: Extract<TaskStatus, 'ready' | 'complete' | 'archived'> }
  | { type: 'paths.complete'; requestId: string; input: string }
  | { type: 'page.context'; requestId: string; tabId?: number; context: PageContext }
  | { type: 'aiHooks.tabs.list'; requestId: string }
  | { type: 'aiHooks.snapshot'; requestId: string; tabId: number }
  | { type: 'aiHooks.invoke'; requestId: string; tabId: number; id: string; parameters?: unknown[] }
  | { type: 'aiHooks.response'; requestId: string; ok: true; data?: unknown }
  | { type: 'aiHooks.response'; requestId: string; ok: false; error: string }

export type ServerMessage =
  | { type: 'hello'; version: string; projects: Project[]; settings: BrowserAgentSettings }
  | { type: 'response'; requestId: string; ok: true; data?: unknown }
  | { type: 'response'; requestId: string; ok: false; error: string }
  | { type: 'projects.updated'; projects: Project[] }
  | { type: 'task.updated'; projectId: string; task: Task }
  | { type: 'task.output'; projectId: string; threadId: string; stream: 'stdout' | 'stderr'; text: string }
  | ({ type: 'aiHooks.request'; requestId: string } & AiHooksRequestAction)
  | { type: 'error'; error: string }

export type PathCompletionResponse = { completions: PathCompletion[] }
