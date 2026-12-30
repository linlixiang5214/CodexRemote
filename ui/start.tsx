import { createRoot } from 'react-dom/client'
import { App } from './app'
import type { DesktopAPI } from '../src/types'
declare global {
  interface Window {
    remote: DesktopAPI
  }
}
createRoot(document.getElementById('root')!).render(<App api={window.remote} />)

window.addEventListener('beforeunload', (e) => {
  if (document.querySelector('dialog[open], [data-dirty=true], .composer textarea:not(:placeholder-shown)')) {
    e.preventDefault()
    e.returnValue = false
  }
})
