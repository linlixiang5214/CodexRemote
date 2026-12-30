import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import type { WSClient } from '@wecom/aibot-node-sdk'
import { validId, type GroupHandler, type Platform } from './platform.js'
import type { Button, Event, Panel } from './bridge.js'
import type { Frame } from './rpc.js'
import { scrub } from './progress.js'
import type { Voice } from './voice.js'

type Request = { chat: string; headers: { req_id: string }; used: boolean }
type Stream = { request: Request; until: ReturnType<typeof setTimeout> }
const uid = () => randomBytes(14).toString('hex')
const mute = () => {}
const logger = { debug: mute, info: mute, warn: mute, error: mute }
export function decode(frame: Frame, botId: string, now = Date.now()) {
  const b = frame.body,
    req = frame.headers?.req_id
  const voice = b?.chattype === 'single' && b?.msgtype === 'voice'
  if (
    frame.cmd !== 'aibot_msg_callback' ||
    typeof req !== 'string' ||
    !req ||
    req.length > 512 ||
    b?.aibotid !== botId ||
    !validId(b.msgid) ||
    !validId(b.from?.userid) ||
    !['single', 'group'].includes(b.chattype) ||
    (!voice && b.msgtype !== 'text') ||
    typeof (voice ? b.voice?.content : b.text?.content) !== 'string'
  )
    return
  const group = b.chattype === 'group',
    chat = group ? b.chatid : b.from.userid
  if (!validId(chat)) return
  if (b.create_time != null) {
    const stamp = Number(b.create_time),
      ms = stamp < 1e11 ? stamp * 1000 : stamp
    if (!(ms >= now - 300000 && ms <= now + 90000)) return
  }
  const text = voice
    ? b.voice.content.trim()
    : group
      ? b.text.content.replace(/^\s*@[^\n]+?\s+/, '').trim()
      : b.text.content.trim()
  if (!text) return
  const event: Event = { id: b.msgid, chat, user: b.from.userid, tenant: botId, text: voice ? '' : text }
  if (voice) event.voice = { key: text, duration: 0 }
  return { event, group, request: { chat, headers: { req_id: req }, used: false } as Request }
}
export function clipped(raw: string) {
  const s = scrub(raw).replace(/<@/g, '＜@').replace(/!\[/g, '！[')
  if (Buffer.byteLength(s) <= 1850) return s
  return (
    Buffer.from(s)
      .subarray(0, 1760)
      .toString()
      .replace(/\uFFFD$/, '') + '\n… 完整内容请在桌面查看。'
  )
}
export function format(text: string, buttons?: Button[], panel?: Panel) {
  if (panel?.kind === 'task')
    return (
      (panel.transcript ? '语音原文 · ' + panel.transcript + '\n' : '') +
      text.split('\n').slice(1).join('\n') +
      (buttons?.length ? '\n发送「取消 ' + buttons[0].cmd.split(' ')[1] + '」停止' : '')
    )
  if (!panel) return text
  const rows = [text.trim()]
  if (panel.kind === 'directory') {
    rows.push(...(panel.entries || []).map((e) => e.label), '发 /use 2 切换会话，/new 1 内容 新建。')
    for (const b of buttons || []) rows.push(b.label + ' ' + b.cmd)
  } else if (panel.kind === 'settings') {
    for (const menu of panel.menus)
      rows.push(menu.label + ' · ' + menu.selected + '\n' + menu.choices.map((c) => c.id).join(' / '))
    rows.push('发 /model 模型名 或 /effort high 切换。')
  } else rows.push(...panel.projects.map((b) => b.label + ' ' + b.cmd), panel.note)
  return rows.filter(Boolean).join('\n')
}
const running = (p?: Panel) =>
  p?.kind === 'task' && ['运行中', '转写中', '压缩中', '停止中'].includes(p.state)
export class WeCom implements Platform {
  readonly plain = true
  private client: WSClient
  private current = new AsyncLocalStorage<Request>()
  private streams = new Map<string, Stream>()
  constructor(
    private id: string,
    secret: string,
    private status: (s: string) => void,
    client?: WSClient
  ) {
    const { WSClient } = createRequire(import.meta.url)(
      '@wecom/aibot-node-sdk'
    ) as typeof import('@wecom/aibot-node-sdk')
    this.client = client || new WSClient({ botId: id, secret, logger })
  }
  async connect(receive: (e: Event) => void, group?: GroupHandler) {
    this.client.on('authenticated', () => this.status('在线'))
    this.client.on('reconnecting', () => this.status('正在重连'))
    this.client.on('disconnected', () => this.status('连接断开'))
    this.client.on('event.disconnected_event', () => this.status('连接被其他客户端占用'))
    this.client.on('error', () => this.status('连接失败，请检查网络或凭证'))
    const incoming = (frame: Frame) => {
      const parsed = decode(frame, this.id)
      if (!parsed) return
      const { event, request } = parsed
      this.current.run(request, () => {
        if (!parsed.group) {
          receive(event)
          return
        }
        if (group)
          void group(event)
            .then(async (text) => {
              if (text) await this.send(event.chat, text)
            })
            .catch(() => this.status('团队回执未送达'))
      })
    }
    this.client.on('message.text', incoming)
    this.client.on('message.voice', incoming)
    this.client.connect()
  }
  // WeCom supplies a transcript. Keep it in the voice path so it cannot be a slash command.
  async transcribe(_mid: string, voice: Voice) {
    return voice.key
  }
  private reply(request: Request, id: string, text: string, done: boolean) {
    return this.client.replyStream(request, id, clipped(text), done)
  }
  async broadcast(chat: string, text: string) {
    await this.client.sendMessage(chat, { msgtype: 'markdown', markdown: { content: clipped(text) } })
  }
  async send(chat: string, text: string, buttons?: Button[], panel?: Panel) {
    const request = this.current.getStore(),
      body = format(text, buttons, panel),
      id = uid()
    // A passive response must always use the originating frame, even with overlapping turns.
    if (!request || request.chat !== chat || request.used) {
      if (!running(panel)) await this.broadcast(chat, body)
      return ''
    }
    request.used = true
    const live = running(panel)
    await this.reply(request, id, body, !live)
    if (live) {
      const until = setTimeout(() => {
        this.streams.delete(id)
        void this.reply(request, id, '仍在执行。稍后可发「结果」或在桌面查看。', true).catch(() => {})
      }, 205000)
      until.unref()
      this.streams.set(id, { request, until })
    }
    return id
  }
  async patch(id: string, text: string, buttons: Button[], panel?: Panel) {
    const stream = this.streams.get(id)
    if (!stream) throw new Error('stream closed')
    const done = !running(panel)
    if (done) {
      clearTimeout(stream.until)
      this.streams.delete(id)
    }
    await this.reply(stream.request, id, format(text, buttons, panel), done)
  }
  async upload(chat: string, name: string, data: Buffer) {
    const type = /\.(png|jpe?g)$/i.test(name) ? 'image' : 'file'
    const media = await this.client.uploadMedia(data, { type, filename: name })
    const req = this.current.getStore()
    if (req && !req.used && req.chat === chat) {
      req.used = true
      await this.client.replyMedia(req, type, media.media_id)
    } else await this.client.sendMediaMessage(chat, type, media.media_id)
    return uid()
  }
  close() {
    for (const s of this.streams.values()) clearTimeout(s.until)
    this.streams.clear()
    this.client.disconnect()
  }
}
