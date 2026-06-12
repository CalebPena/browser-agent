import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'apps/extension/dist')
const localConfigFile = path.join(root, 'browser-agent.local.json')
const target = getExtensionTarget()

run('npm', ['run', 'build', '--workspace=@browser-agent/extension'])

if (!fs.existsSync(source)) {
  throw new Error(`Extension build not found: ${source}`)
}

if (target === '/' || target.length < 10) {
  throw new Error(`Refusing unsafe extension target: ${target}`)
}

fs.rmSync(target, { recursive: true, force: true })
fs.mkdirSync(path.dirname(target), { recursive: true })
fs.cpSync(source, target, { recursive: true })

console.log(`Copied extension build to ${target}`)

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function getExtensionTarget() {
  const configured = process.env.BROWSER_AGENT_EXTENSION_DIR || readLocalConfigTarget()
  if (!configured) {
    throw new Error(
      'Set BROWSER_AGENT_EXTENSION_DIR or create browser-agent.local.json with { "extensionDir": "/path/to/unpacked/browser-agent" }'
    )
  }
  return path.resolve(configured)
}

function readLocalConfigTarget() {
  if (!fs.existsSync(localConfigFile)) return undefined
  try {
    const parsed = JSON.parse(fs.readFileSync(localConfigFile, 'utf-8'))
    return typeof parsed.extensionDir === 'string' ? parsed.extensionDir : undefined
  } catch (error) {
    throw new Error(`Invalid local config file: ${localConfigFile}\n${error instanceof Error ? error.message : String(error)}`)
  }
}
