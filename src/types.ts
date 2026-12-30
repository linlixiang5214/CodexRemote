import type { Entry } from './store.js'

export const defaultPersonalFull = true
export const platforms = ['feishu', 'wecom'] as const
export type IM = (typeof platforms)[number]
export type Origin = IM | 'desktop'
export const names = { desktop: '桌面', feishu: '飞书', wecom: '企业微信' } as const
export type Channel = {
  im: IM
  app: string
  paths: string[]
  enabled: boolean
  paired: boolean
  status: string
  error: string
  full: boolean
  candidate?: { label: string; suffix: string }
}
export type Row = {
  key: string
  id: number
  from: Origin
  title: string
  project: string
  path: string
  updated: number
  state: string
  detail: string
  live: boolean
  active: boolean
  write: boolean
  full: boolean
  team: boolean
}
export type RoomInfo = { id: number; name: string; im: IM }
export type RequestItem = {
  id: number
  room: number
  summary: string
  task: string
  state: string
  updated: number
  posts: { kind: string; body: string; ts: number }[]
}
export type Route = 'migrate' | 'scan' | 'paste'
export type LoginAction =
  { op: 'login'; kind: 'local' | 'browser' | 'file' } | { op: 'login'; kind: 'key'; key: string }
export type ReportDraft = { id?: string; path: string; time: string; im: IM; text: string }
export type Report = ReportDraft & {
  id: string
  enabled: boolean
  status: string
  lastDay?: string
  task: string
}
export type Snapshot = {
  reports: Report[]
  showTerminal: boolean
  auth?: { source: string; custom: boolean; detail: string }
  previous?: IM[]
  projects: string[]
  channels: Channel[]
  rows: Row[]
  rooms: RoomInfo[]
  tickets: RequestItem[]
  login: string
  error: string
  startup: boolean
}
export type Conversation = { earlier?: boolean; history: Entry[]; progress: string[]; answer: string }
export type Action =
  | { op: 'folder' | 'check' | 'guide' }
  | { op: 'startup' | 'showTerminal'; value: boolean }
  | { op: 'saveReport'; draft: ReportDraft }
  | { op: 'toggleReport'; id: string; value: boolean }
  | { op: 'removeReport'; id: string }
  | { op: 'previewReport'; path: string; text: string }
  | { op: 'remove'; path: string }
  | LoginAction
  | { op: 'migrateAll' }
  | { op: 'cancelLogin' | 'cancelScan' | 'install' }
  | { op: 'poll'; full?: boolean }
  | { op: 'plan' | 'portal' | 'import'; im: IM }
  | { op: 'scan'; paths: string[] }
  | { op: 'migrate'; im: IM; paths: string[]; full?: boolean }
  | { op: 'paste'; im: IM; raw: string; paths: string[]; full?: boolean }
  | { op: 'save'; im: IM; app: string; secret: string; paths: string[]; full?: boolean }
  | { op: 'pair' | 'disconnect' | 'reconnect' | 'forget' | 'confirmRoom'; im: IM }
  | { op: 'invite'; im: IM; name: string }
  | { op: 'removeRoom'; room: number }
  | {
      op: 'send'
      path: string
      key: string
      text: string
      write: boolean
      full?: boolean
      target?: IM
      ticket?: number
      room?: number
    }
  | { op: 'stop' | 'terminal'; key: string }
  | { op: 'handoff'; key: string; im: IM }
  | { op: 'publish'; room: number; ticket: number; key: string; text: string }
  | { op: 'resolve'; ticket: number; room: number }
export interface DesktopAPI {
  snapshot(): Promise<Snapshot>
  history(key: string, limit?: number): Promise<Conversation>
  perform(request: Action): Promise<{
    key?: string
    note?: string
    error?: string
    cancelled?: boolean
    qr?: { image: string; expires: number; wait: number }
    wait?: number
    route?: Route
    assisted?: boolean
    tip?: string
    legacy?: { app: string; paths: string[] }
  }>
  watch(cb: () => void): () => void
}
