/**
 * Starts Electron for local development.
 * If Vite is already listening on 5173, launches Electron only.
 * Otherwise starts Vite + Electron together.
 */
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = 5173
const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

function isServerUp(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    socket.setTimeout(1500)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', () => resolve(false))
  })
}

function run(command, args, options = {}) {
  return spawn(command, args, {
    cwd: appRoot,
    stdio: 'inherit',
    shell: true,
    ...options,
  })
}

const viteRunning = await isServerUp(PORT)

if (viteRunning) {
  console.log(`[electron:dev] Vite already running on http://localhost:${PORT}`)
  console.log('[electron:dev] Launching Electron...')
  const electron = run('electron', ['.'])
  electron.on('exit', (code) => process.exit(code ?? 0))
} else {
  console.log(`[electron:dev] Starting Vite on http://localhost:${PORT} and Electron...`)
  const dev = run('npx', [
    'concurrently',
    '-k',
    'vite',
    `wait-on http://localhost:${PORT} && electron .`,
  ])
  dev.on('exit', (code) => process.exit(code ?? 0))
}
