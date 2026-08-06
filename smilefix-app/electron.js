import { app, BrowserWindow } from 'electron'
import path from 'node:path'

const isDev = !app.isPackaged

function resolveIndexHtml() {
  // app.getAppPath() points at the packaged app root (inside app.asar in production)
  return path.join(app.getAppPath(), 'dist', 'index.html')
}

function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
  })

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    mainWindow.loadFile(resolveIndexHtml())
  }

  mainWindow.on('closed', () => {
    // Dereference handled by window-all-closed on Windows
  })
}

app.whenReady().then(() => {
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
