import type { AgentRunnerName } from '@browser-agent/shared'
import { getActiveAgentRunner } from '../config.js'
import { claudeRunner } from './claude-runner.js'
import { openCodeRunner } from './opencode-runner.js'
import type { AgentRunner } from './types.js'

const runners: Record<AgentRunnerName, AgentRunner> = {
  opencode: openCodeRunner,
  claude: claudeRunner,
}

export function getActiveRunner(): { name: AgentRunnerName; runner: AgentRunner } {
  const name = getActiveAgentRunner()
  return { name, runner: runners[name] }
}

export function getRunner(name: AgentRunnerName): AgentRunner {
  return runners[name]
}
