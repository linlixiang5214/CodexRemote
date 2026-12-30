import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopAPI } from './types.js'
const api: DesktopAPI = {
  snapshot: () => ipcRenderer.invoke('snapshot'),
  history: (key, limit) => ipcRenderer.invoke('history', { key, limit }),
  perform: (a) => ipcRenderer.invoke('perform', a),
  watch: (cb) => {
    const refresh = () => cb()
    ipcRenderer.on('changed', refresh)
    return () => ipcRenderer.removeListener('changed', refresh)
  }
}
contextBridge.exposeInMainWorld('remote', api)
