import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Task, TaskIteration, TaskStatus } from '@browser-agent/shared'
import { DATA_DIR } from '../config.js'

type ProjectTaskRecord = {
  version: 1
  projectId: string
  tasks: Task[]
  updatedAt: string
}

const STORE_ROOT = path.resolve(process.cwd(), '.browser-agent')
const PROJECT_RECORD_ROOT = path.join(STORE_ROOT, 'projects')
const LEGACY_TASK_ROOT = path.join(DATA_DIR, 'tasks')

function projectRecordFile(projectId: string): string {
  return path.join(PROJECT_RECORD_ROOT, `${safeFileName(projectId)}.json`)
}

function safeFileName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function emptyRecord(projectId: string): ProjectTaskRecord {
  return {
    version: 1,
    projectId,
    tasks: [],
    updatedAt: new Date().toISOString(),
  }
}

function readRecord(projectId: string): ProjectTaskRecord {
  const file = projectRecordFile(projectId)
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<ProjectTaskRecord>
      return {
        version: 1,
        projectId,
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      }
    } catch {
      return emptyRecord(projectId)
    }
  }

  const legacyTasks = readLegacyTasks(projectId)
  if (legacyTasks.length > 0) {
    const record = { ...emptyRecord(projectId), tasks: legacyTasks }
    writeRecord(record)
    return record
  }

  return emptyRecord(projectId)
}

function writeRecord(record: ProjectTaskRecord): void {
  fs.mkdirSync(PROJECT_RECORD_ROOT, { recursive: true })
  fs.writeFileSync(
    projectRecordFile(record.projectId),
    JSON.stringify({ ...record, updatedAt: new Date().toISOString() }, null, 2)
  )
}

function readLegacyTasks(projectId: string): Task[] {
  const dir = path.join(LEGACY_TASK_ROOT, projectId)
  if (!fs.existsSync(dir)) return []
  const tasks: Task[] = []
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    try {
      tasks.push(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as Task)
    } catch {
      // Ignore malformed legacy task records.
    }
  }
  return tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function newThreadId(): string {
  return randomUUID()
}

export function getTaskDir(projectId: string): string {
  fs.mkdirSync(PROJECT_RECORD_ROOT, { recursive: true })
  return PROJECT_RECORD_ROOT
}

export function writeTask(task: Task): void {
  const record = readRecord(task.projectId)
  record.tasks = [task, ...record.tasks.filter((existing) => existing.threadId !== task.threadId)]
  writeRecord(record)
}

export function readTask(projectId: string, threadId: string): Task | undefined {
  return readRecord(projectId).tasks.find((task) => task.threadId === threadId)
}

export function listTasks(projectId: string): Task[] {
  return readRecord(projectId).tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function patchTask(
  projectId: string,
  threadId: string,
  patch: Partial<Task>
): Task | undefined {
  const existing = readTask(projectId, threadId)
  if (!existing) return undefined
  const next: Task = { ...existing, ...patch, updatedAt: new Date().toISOString() }
  writeTask(next)
  return next
}

export function setStatus(
  projectId: string,
  threadId: string,
  status: TaskStatus
): Task | undefined {
  return patchTask(projectId, threadId, { status })
}

export function finishLastIteration(
  projectId: string,
  threadId: string,
  patch: Partial<TaskIteration>,
  outerStatus: TaskStatus
): Task | undefined {
  const existing = readTask(projectId, threadId)
  const last = existing?.iterations[existing.iterations.length - 1]
  if (!existing || !last) return undefined
  const next: Task = {
    ...existing,
    iterations: [
      ...existing.iterations.slice(0, -1),
      { ...last, ...patch, completedAt: new Date().toISOString() },
    ],
    status: outerStatus,
    updatedAt: new Date().toISOString(),
  }
  writeTask(next)
  return next
}
