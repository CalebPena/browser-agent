import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { AgentRunnerName, BrowserAgentSettings, Project, ProjectPatch } from '@browser-agent/shared'

type Config = {
  projects: Project[]
}

type LocalConfig = {
  projectRoot?: string
  serverPort?: number
  activeAgentRunner?: AgentRunnerName
  opencodeBin?: string
  opencodeModel?: string
  opencodeVariant?: string
  opencodeAgent?: string
  claudeBin?: string
  claudeModel?: string
}

export const DATA_DIR = path.join(os.homedir(), '.local/share/browser-agent')
const CONFIG_FILE = path.join(DATA_DIR, 'config.json')
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const LOCAL_CONFIG_FILE = path.join(REPO_ROOT, 'browser-agent.local.json')

function ensureDataDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true })
}

function readConfig(): Config {
  ensureDataDir()
  if (!fs.existsSync(CONFIG_FILE)) return { projects: [] }
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'))
    return {
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
    }
  } catch {
    return { projects: [] }
  }
}

function writeConfig(config: Config): void {
  ensureDataDir()
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2))
}

export function listProjects(): Project[] {
  return readConfig().projects
}

export function getSettings(): BrowserAgentSettings {
  const local = readLocalConfig()
  return {
    projectRoot: process.env.BROWSER_AGENT_PROJECT_ROOT || local.projectRoot || '~/',
    activeAgentRunner: getActiveAgentRunner(),
  }
}

export function getActiveAgentRunner(): AgentRunnerName {
  const local = readLocalConfig()
  const raw = process.env.BROWSER_AGENT_AGENT_RUNNER || local.activeAgentRunner || 'opencode'
  return raw === 'claude' ? 'claude' : 'opencode'
}

export function getServerPort(): number {
  const local = readLocalConfig()
  return Number(process.env.BROWSER_AGENT_PORT ?? local.serverPort ?? 3877)
}

export function getOpenCodeSettings(): {
  bin: string
  agent: string
  model?: string
  variant?: string
} {
  const local = readLocalConfig()
  return {
    bin: process.env.OPENCODE_BIN || local.opencodeBin || 'opencode',
    agent: process.env.OPENCODE_AGENT || local.opencodeAgent || 'browser-agent-task',
    model: process.env.OPENCODE_MODEL || local.opencodeModel,
    variant: process.env.OPENCODE_VARIANT || local.opencodeVariant,
  }
}

export function getClaudeSettings(): {
  bin: string
  model?: string
} {
  const local = readLocalConfig()
  return {
    bin: process.env.CLAUDE_BIN || local.claudeBin || 'claude',
    model: process.env.CLAUDE_MODEL || local.claudeModel,
  }
}

export function getProject(projectId: string): Project | undefined {
  return listProjects().find((project) => project.id === projectId)
}

export function createProject(name: string, cwd: string): Project {
  const resolved = validateProjectDir(cwd)
  const now = new Date().toISOString()
  const project: Project = {
    id: randomUUID(),
    name: name.trim() || path.basename(resolved),
    cwd: resolved,
    createdAt: now,
    updatedAt: now,
  }
  const config = readConfig()
  config.projects.push(project)
  writeConfig(config)
  return project
}

export function updateProject(
  projectId: string,
  patch: ProjectPatch
): Project | undefined {
  const config = readConfig()
  const index = config.projects.findIndex((project) => project.id === projectId)
  if (index < 0) return undefined
  const existing = config.projects[index]
  const cwd = patch.cwd === undefined ? existing.cwd : validateProjectDir(patch.cwd)
  const next: Project = {
    ...existing,
    name: patch.name?.trim() || existing.name,
    cwd,
    updatedAt: new Date().toISOString(),
  }
  config.projects[index] = next
  writeConfig(config)
  return next
}

export function deleteProject(projectId: string): boolean {
  const config = readConfig()
  const next = config.projects.filter((project) => project.id !== projectId)
  if (next.length === config.projects.length) return false
  writeConfig({ projects: next })
  return true
}

export function validateProjectDir(input: string): string {
  const resolved = resolveUserPath(input)
  const stat = fs.existsSync(resolved) ? fs.statSync(resolved) : undefined
  if (!stat?.isDirectory()) {
    throw new Error(`Project path is not a directory: ${resolved}`)
  }
  return resolved
}

export function resolveUserPath(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return os.homedir()
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/')) return path.join(os.homedir(), trimmed.slice(2))
  if (path.isAbsolute(trimmed)) return path.resolve(trimmed)
  return path.resolve(os.homedir(), trimmed)
}

function readLocalConfig(): LocalConfig {
  if (!fs.existsSync(LOCAL_CONFIG_FILE)) return {}
  try {
    const parsed = JSON.parse(fs.readFileSync(LOCAL_CONFIG_FILE, 'utf-8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return {
      projectRoot: readString(parsed, 'projectRoot'),
      serverPort: readNumber(parsed, 'serverPort'),
      activeAgentRunner: readAgentRunner(parsed, 'activeAgentRunner'),
      opencodeBin: readString(parsed, 'opencodeBin'),
      opencodeModel: readString(parsed, 'opencodeModel'),
      opencodeVariant: readString(parsed, 'opencodeVariant'),
      opencodeAgent: readString(parsed, 'opencodeAgent'),
      claudeBin: readString(parsed, 'claudeBin'),
      claudeModel: readString(parsed, 'claudeModel'),
    }
  } catch {
    return {}
  }
}

function readString(value: object, key: string): string | undefined {
  const item = (value as Record<string, unknown>)[key]
  return typeof item === 'string' && item.trim() ? item : undefined
}

function readNumber(value: object, key: string): number | undefined {
  const item = (value as Record<string, unknown>)[key]
  return typeof item === 'number' && Number.isFinite(item) ? item : undefined
}

function readAgentRunner(value: object, key: string): AgentRunnerName | undefined {
  const item = (value as Record<string, unknown>)[key]
  return item === 'opencode' || item === 'claude' ? item : undefined
}
