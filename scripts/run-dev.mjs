import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import './copy-extension.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const child = spawn('npm', ['run', 'dev:server'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  process.exit(code ?? 0)
})
