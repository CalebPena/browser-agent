import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import { resolve } from 'node:path'

const localConfig = readLocalConfig()
const serverPort = Number(process.env.BROWSER_AGENT_PORT ?? localConfig.serverPort ?? 3877)
const serverUrl = `ws://127.0.0.1:${serverPort}`

export default defineConfig({
  define: {
    __BROWSER_AGENT_SERVER_URL__: JSON.stringify(serverUrl),
  },
  plugins: [react(), manifestPortPlugin(serverPort)],
  publicDir: 'public',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, 'src/sidepanel/index.html'),
        background: resolve(__dirname, 'src/background.ts'),
        content: resolve(__dirname, 'src/content.ts'),
        console_hook: resolve(__dirname, 'src/console_hook.ts'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
})

function readLocalConfig(): { serverPort?: number } {
  const file = resolve(__dirname, '../../browser-agent.local.json')
  if (!fs.existsSync(file)) return {}
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.serverPort === 'number'
      ? { serverPort: parsed.serverPort }
      : {}
  } catch {
    return {}
  }
}

function manifestPortPlugin(port: number) {
  return {
    name: 'browser-agent-manifest-port',
    closeBundle() {
      const file = resolve(__dirname, 'dist/manifest.json')
      const manifest = JSON.parse(fs.readFileSync(file, 'utf-8'))
      manifest.content_security_policy.extension_pages = `script-src 'self'; object-src 'self'; connect-src ws://127.0.0.1:${port} http://127.0.0.1:${port}`
      fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`)
    },
  }
}
