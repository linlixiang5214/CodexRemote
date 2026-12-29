import type { Event, Transport } from './bridge.js'
export type GroupEvent = { id: string; chat: string; user: string; tenant: string; text: string }
export type GroupHandler = (event: GroupEvent) => Promise<string | undefined>
export interface Platform extends Transport {
  connect(receive: (event: Event) => void, group?: GroupHandler): Promise<void>
  broadcast(chat: string, text: string): Promise<void>
  close(): void
}
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[^\x00-\x20]{1,256}$/.test(id)
