import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('desktop', {
  onCommand(callback: (command: string) => void) {
    const listener = (_event: unknown, command: string) => {
      if (command === 'open' || command === 'export' || command === 'share') callback(command)
    }
    ipcRenderer.on('editor:command', listener)
    return () => { ipcRenderer.removeListener('editor:command', listener) }
  },
  beginCopy: (name: string, size: number) => ipcRenderer.invoke('copy', 'begin', name, size),
  writeCopy: (bytes: Uint8Array) => ipcRenderer.invoke('copy', 'write', bytes),
  abortCopy: () => ipcRenderer.invoke('copy', 'abort'),
})
