import type { AgentRunnerName, PageContext } from '@browser-agent/shared'

export type AgentContext = {
  projectId: string
  cwd: string
  taskDir: string
  emitOutput: (stream: 'stdout' | 'stderr', text: string) => void
  emitTaskUpdate: () => void
}

export interface AgentRunner {
  start(
    threadId: string,
    prompt: string,
    ctx: AgentContext,
    pageContext?: PageContext
  ): Promise<void>
  follow(
    threadId: string,
    prompt: string,
    ctx: AgentContext,
    pageContext?: PageContext
  ): Promise<void>
  cancel(threadId: string): Promise<boolean>
  resumeCommand(threadId: string, ctx: Pick<AgentContext, 'cwd' | 'projectId'>): string
}

export type RunnerSelection = {
  name: AgentRunnerName
  runner: AgentRunner
}
