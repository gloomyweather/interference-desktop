import { randomUUID } from 'node:crypto'
import { open, rename, unlink, type FileHandle } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { dialog, type BrowserWindow } from 'electron'

const png = Buffer.from('89504e470d0a1a0a', 'hex')
const jpeg = Buffer.from('ffd8ff', 'hex')

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 255 && !/[\p{Cc}\p{Bidi_Control}<>:"/\\|?*]/u.test(name)
    && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(name)
}

interface Transfer {
  handle: FileHandle
  temp: string
  target: string
  header?: Buffer
  left: number
}

// One modal picker and one ordered stream per editor. No path crosses IPC.
export class CopyWriter {
  private transfer?: Transfer
  private pending?: Promise<string>
  private disposed = false

  async dispose() {
    this.disposed = true
    await this.pending
    await this.discard()
  }

  private async discard() {
    const current = this.transfer
    if (!current) return
    this.transfer = undefined
    await current.handle.close().catch(() => {})
    await unlink(current.temp).catch(() => console.warn('Could not remove partial export'))
  }

  async request(win: BrowserWindow, args: unknown[]) {
    if (this.pending || this.disposed) return 'failed'
    this.pending = this.perform(win, args)
    try {
      return await this.pending
    } finally {
      this.pending = undefined
    }
  }

  private async perform(win: BrowserWindow, args: unknown[]) {
    try {
      const [action, value, size] = args
      if (action === 'begin' && args.length === 3 && !this.transfer && validName(value)
        && typeof size === 'number' && Number.isSafeInteger(size) && size >= 8 && size <= 512 * 1024 * 1024) {
        const isPNG = value.endsWith('-edited.png')
        if (!isPNG && !value.endsWith('-edited.jpg')) return 'failed'
        const extensions = isPNG ? ['png'] : ['jpg', 'jpeg']
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          title: 'Save as Copy', defaultPath: value,
          filters: [{ name: isPNG ? 'PNG' : 'JPEG', extensions }],
        })
        if (canceled || this.disposed) return 'cancelled'
        if (!filePath || !validName(basename(filePath)) || filePath.slice(2).includes(':')
          || !extensions.includes(extname(filePath).slice(1).toLowerCase())) return 'failed'
        const temp = join(dirname(filePath), '.interference-' + randomUUID() + '.tmp')
        const handle = await open(temp, 'wx')
        this.transfer = { handle, temp, target: filePath, left: size, header: isPNG ? png : jpeg }
        return 'ready'
      }
      const current = this.transfer
      if (action === 'abort' && args.length === 1) {
        await this.discard()
        return 'cancelled'
      }
      if (!current || action !== 'write' || args.length !== 2 || !(value instanceof Uint8Array)
        || value.length < 1 || value.length > Math.min(current.left, 1024 * 1024)
        || (current.header && !current.header.equals(value.subarray(0, current.header.length)))) {
        await this.discard()
        return 'failed'
      }
      current.header = undefined
      await current.handle.writeFile(value)
      current.left -= value.length
      if (current.left) return 'ready'
      await current.handle.close()
      if (this.disposed) return 'cancelled'
      await rename(current.temp, current.target)
      this.transfer = undefined
      return 'saved'
    } catch {
      console.warn('Copy export failed')
      await this.discard()
      return 'failed'
    }
  }
}
