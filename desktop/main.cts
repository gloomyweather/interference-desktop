import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, screen, session } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { CopyWriter } from './copy.cjs'

const origin = 'interference://editor/'
const entry = origin + 'index.html'
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml',
}
const policy = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

async function asset(request: Request) {
  const name = request.url.slice(origin.length)
  if (request.method === 'GET' && request.url.startsWith(origin)
    && (name === 'index.html' || /^assets\/[\w.-]+\.(js|css|woff2|svg)$/.test(name))) {
    try {
      const data = await readFile(join(app.getAppPath(), 'dist', name))
      return new Response(data, { headers: {
        'Content-Type': types[extname(name)]!, 'Content-Security-Policy': policy,
        'X-Content-Type-Options': 'nosniff',
      } })
    } catch { console.warn('Missing editor asset') }
  }
  return new Response(null, { status: 404 })
}

function menu(win: BrowserWindow) {
  const command = (label: string, accelerator: string, action: string) => ({
    label, accelerator, registerAccelerator: false, click: () => win.webContents.send('editor:command', action),
  })
  return Menu.buildFromTemplate([
    { label: '&File', submenu: [
      command('&Open Image…', 'Ctrl+O', 'open'),
      command('&Export…', 'Ctrl+E', 'export'),
      command('&Share…', 'Ctrl+Shift+S', 'share'),
      { type: 'separator' }, { role: 'quit' },
    ] },
    { label: '&Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '&View', submenu: [{ role: 'togglefullscreen' }, { role: 'minimize' },
      ...(!app.isPackaged ? [{ role: 'toggleDevTools' as const }] : [])] },
  ])
}

async function start() {
  nativeTheme.themeSource = 'dark'
  protocol.handle('interference', asset)
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  ses.setPermissionCheckHandler(() => false)
  ses.on('will-download', event => event.preventDefault())
  ses.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !url.startsWith(origin) }))
  const settings = join(app.getPath('userData'), 'window.json')
  const work = screen.getPrimaryDisplay().workAreaSize
  const previous = await readFile(settings, 'utf8').then(data => JSON.parse(data)).catch(() => null)
  const dimension = (value: unknown, min: number, initial: number, max: number) =>
    Math.min(max, typeof value === 'number' && Number.isSafeInteger(value) && value >= min ? value : initial)
  const win = new BrowserWindow({
    width: dimension(previous?.width, 800, 1400, work.width),
    height: dimension(previous?.height, 520, 900, work.height),
    minWidth: Math.min(800, work.width), minHeight: Math.min(520, work.height),
    show: false, backgroundColor: '#000000', autoHideMenuBar: true,
    icon: join(app.getAppPath(), 'desktop', 'icon.ico'),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, webSecurity: true, webviewTag: false,
    },
  })
  Menu.setApplicationMenu(menu(win))
  const web = win.webContents
  web.setWindowOpenHandler(() => ({ action: 'deny' }))
  web.on('will-navigate', event => event.preventDefault())
  web.on('will-frame-navigate', event => event.preventDefault())
  web.on('will-attach-webview', event => event.preventDefault())
  const writer = new CopyWriter()
  ipcMain.handle('copy', (event, ...args: unknown[]) => {
    if (event.sender !== web || event.senderFrame !== web.mainFrame || event.senderFrame.url !== entry) return 'failed'
    return writer.request(win, args)
  })
  web.on('render-process-gone', (_event, details) => {
    console.error('Editor exited', details.reason)
    dialog.showErrorBox('Interference', 'The editor stopped. Reopen the original to recover saved edits.')
    win.close()
  })
  let closing = false
  win.on('close', event => {
    event.preventDefault()
    if (closing) return
    closing = true
    const { width, height } = win.getNormalBounds()
    const state = JSON.stringify({ width, height, maximized: win.isMaximized() })
    Promise.all([writer.dispose(), writeFile(settings, state).catch(() => console.warn('Window settings unavailable'))])
      .finally(() => win.destroy())
  })
  app.on('second-instance', () => {
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  await win.loadURL(entry)
  if (previous?.maximized === true) win.maximize()
  win.show()
}

app.enableSandbox()
app.setAppUserModelId('studio.interference.editor')
protocol.registerSchemesAsPrivileged([{ scheme: 'interference', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
} }])
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(start).catch(() => {
    console.error('Editor startup failed')
    dialog.showErrorBox('Interference', 'Could not load the editor. Check the installation and restart.')
    app.exit(1)
  })
}
