import { validId, type GroupHandler, type GroupEvent } from './platform.js'
import { createRequire } from 'node:module'
import type * as Lark from '@larksuiteoapi/node-sdk'
import { homedir } from 'node:os'
import { effortLabel } from './models.js'
import { randomUUID } from 'node:crypto'
import type { Transport, Event, Button, Panel } from './bridge.js'
import { maxBytes, recognize, VoiceIssue, type Voice } from './voice.js'
import type { Topic } from './store.js'
import type { Frame } from './rpc.js'
const mute = () => {}
const logger = { error: mute, warn: mute, info: mute, debug: mute, trace: mute }
export function parseGroup(data: Frame, app: string, now = Date.now()): GroupEvent | undefined {
  const m = data.message,
    s = data.sender
  if (
    data.app_id !== app ||
    m?.chat_type !== 'group' ||
    m.message_type !== 'text' ||
    s?.sender_type !== 'user' ||
    !(Math.abs(now - Number(m.create_time)) < 300000) ||
    !m.mentions?.length
  )
    return
  const id = m.message_id,
    chat = m.chat_id,
    user = s.sender_id?.open_id,
    tenant = data.tenant_key || s.tenant_key
  if (![id, chat, user, tenant].every(validId)) return
  try {
    const value = JSON.parse(m.content).text
    if (typeof value === 'string')
      return { id, chat, user, tenant, text: value.replace(/^(?:\s*@_user_\d+\s*)+/, '').trim() }
  } catch {}
}
export function parseEvent(data: Frame, app: string, now = Date.now()): Event | undefined {
  if (data.app_id !== app) return
  const m = data.message,
    s = data.sender
  if (
    m?.chat_type !== 'p2p' ||
    s?.sender_type !== 'user' ||
    !m.create_time ||
    !(Math.abs(now - Number(m.create_time)) < 300000)
  )
    return
  let c
  try {
    c = JSON.parse(m.content)
  } catch {
    return
  }
  let text = '',
    image,
    voice: Voice | undefined
  if (m.message_type === 'text' && typeof c?.text === 'string') text = c.text.trim()
  else if (m.message_type === 'image' && /^img_[\w-]+$/.test(c?.image_key)) image = c.image_key
  else if (
    m.message_type === 'audio' ||
    (m.message_type === 'file' &&
      typeof c?.file_name === 'string' &&
      /^语音指令\.(opus|ogg|wav|mp3|m4a)$/i.test(c.file_name))
  ) {
    if (typeof c?.file_key !== 'string' || !/^file_[a-zA-Z0-9_-]{1,240}$/.test(c.file_key)) return
    voice = { key: c.file_key, duration: Number(c.duration ?? 0) }
  } else if (m.message_type === 'post' && Array.isArray(c?.content)) {
    const lines: string[] = []
    for (const line of c.content) {
      if (!Array.isArray(line) || line.some((x) => x.tag !== 'text')) return
      lines.push(line.map((x) => x.text).join(''))
    }
    text = lines.join('\n').trim()
  } else return
  if (!text && !image && !voice) return
  return {
    id: m.message_id,
    chat: m.chat_id,
    tenant: data.tenant_key || s.tenant_key,
    user: s.sender_id?.open_id,
    text,
    image,
    voice,
    ref: m.parent_id,
    root: m.root_id,
    thread: m.thread_id || undefined
  }
}
export function parseMenu(data: Frame, app: string, now = Date.now()): Event | undefined {
  const user = data.operator?.operator_id?.open_id
  const stamp = Number(data.create_time || data.timestamp)
  const time = stamp < 1e11 ? stamp * 1000 : stamp
  const text = new Map([
    ['codex_sessions', '/list'],
    ['codex_new', '/choose'],
    ['codex_settings', '/settings']
  ]).get(data.event_key)
  if (
    !text ||
    data.app_id !== app ||
    !data.event_id ||
    !user ||
    !data.tenant_key ||
    !(Math.abs(now - time) < 300000)
  )
    return
  // Menu events contain the operator, not a chat. Bridge resolves only the paired private chat.
  return { user, tenant: data.tenant_key, chat: '', id: 'menu:' + data.event_id, text, menu: true }
}
export function parseAction(data: Frame, app: string): Event | undefined {
  let text = data.action?.value?.cmd
  if (data.app_id !== app || !data.event_id || typeof text !== 'string') return
  const origin = data.context?.open_message_id || data.open_message_id
  if (text === '/target' || text === '/default') {
    const v = data.action?.option
    if (!origin || typeof v !== 'string' || !/^[1-9]\d{0,9}$/.test(v)) return
    text = (text === '/target' ? '/settings ' : '/use ') + v
  } else if (/^\/(model|effort) \d+$/.test(text)) {
    const value = data.action?.option
    if (!origin || typeof value !== 'string' || !/^[\w.-]{1,72}$/.test(value)) return
    text += ' ' + value
  } else if (
    !/^\/(?:(?:allow|deny) [a-f0-9]{12}|(?:cd|pick) [123]|page [123] [0-9]{1,6}|(?:status|use|terminal|clear) \d+|stop \d+ [\w-]+)$/.test(
      text
    )
  )
    return
  return {
    id: 'action:' + data.event_id,
    chat: data.context?.open_chat_id || data.open_chat_id,
    user: data.operator?.open_id,
    tenant: data.tenant_key || data.operator?.tenant_key,
    text,
    origin
  }
}
export function renderCard(text: string, buttons: Button[], panel?: Panel) {
  const [title, ...body] = text.split('\n')
  const plain = (content: string) => ({ tag: 'plain_text', content })
  const config = { wide_screen_mode: true, enable_forward: false, update_multi: true }
  const content = body.join('\n').trim()
  if (!panel) {
    const template = buttons[0]?.cmd.startsWith('/allow') ? 'orange' : 'blue'
    const elements: Frame[] = [{ tag: 'div', text: plain(content || title) }]
    if (buttons.length)
      elements.push({
        tag: 'action',
        actions: buttons.map((b) => ({
          tag: 'button',
          text: plain(b.label),
          type: b.kind || 'default',
          value: { cmd: b.cmd }
        }))
      })
    return { config, header: { template, title: plain(title) }, elements }
  }
  const callback = (cmd: string) => [{ type: 'callback', value: { cmd } }]
  const button = (b: Button) => ({
    tag: 'button',
    text: plain(b.label),
    type: b.kind || 'default',
    width: 'fill',
    size: 'small',
    behaviors: b.url ? [{ type: 'open_url', default_url: b.url }] : callback(b.cmd)
  })
  const row = (items: Frame[], weights?: number[]) => ({
    tag: 'column_set',
    flex_mode: 'none',
    horizontal_spacing: 'small',
    columns: items.map((item, i) => ({
      tag: 'column',
      width: 'weighted',
      weight: weights?.[i] || 1,
      vertical_align: 'center',
      elements: [item]
    }))
  })
  const note = (s: string) => ({
    tag: 'div',
    text: { ...plain(s), text_size: 'notation', text_color: 'grey' }
  })
  const div = (s: string) => ({ tag: 'div', text: plain(s) })
  const elements: Frame[] = []
  const selector = (m: Panel['menus'][number], placeholder: string) => ({
    tag: 'select_static',
    placeholder: plain(placeholder),
    width: 'fill',
    options: m.choices.map((c) => ({
      text: plain((c.id === m.selected ? '✓ ' : '') + c.label),
      value: c.id
    })),
    behaviors: callback(m.cmd)
  })
  if (panel.kind === 'directory' || panel.kind === 'new' || panel.kind === 'settings') {
    if (panel.kind === 'new') elements.push(div('选择项目，新建独立话题'))
    if (panel.projects.length) elements.push(row(panel.projects.map(button)))
    if (panel.kind !== 'new') elements.push(note(title === homedir() ? title + '/' : title))
    if (content) elements.push(div(content))
    for (const entry of panel.entries || []) elements.push(button(entry))
    if (panel.kind === 'settings') {
      if (panel.target) elements.push(selector(panel.target, panel.target.label))
      const [model, effort] = panel.menus
      const selected = model?.choices.find((x) => x.id === model.selected)?.label
      elements.push(
        note(
          [panel.note, selected, effort && effortLabel(effort.selected).split(' · ')[0]]
            .filter(Boolean)
            .join(' · ')
        )
      )
      const controls: Frame[] = panel.menus.map((m) => selector(m, m === model ? '模型' : '推理'))
      controls.push(...buttons.map(button))
      if (controls.length) elements.push(row(controls))
    } else {
      if (buttons.length) elements.push(row(buttons.map(button)))
      if (panel.target) elements.push(selector(panel.target, panel.target.label))
      if (panel.note) elements.push(note(panel.note))
    }
  } else {
    if (panel.transcript) elements.push(note('语音原文 · ' + panel.transcript), { tag: 'hr' })
    if (content) elements.push(div(content))
    if (buttons.length) elements.push(row([note(panel.note), button(buttons[0])], [3, 1]))
    if (!elements.length) elements.push(note(panel.note || title))
  }
  return {
    schema: '2.0',
    config,
    body: { vertical_spacing: '8px', padding: '12px 12px 12px 12px', elements }
  }
}
const sdk = () =>
  createRequire(import.meta.url)('@larksuiteoapi/node-sdk') as typeof import('@larksuiteoapi/node-sdk')
export class Feishu implements Transport {
  readonly topics = true
  private client: Lark.Client
  private socket: Lark.WSClient
  constructor(
    private app: string,
    secret: string,
    status: (s: string) => void
  ) {
    const Lark = sdk()
    const opts = {
      appId: app,
      appSecret: secret,
      logger,
      domain: Lark.Domain.Feishu,
      appType: Lark.AppType.SelfBuild
    }
    this.client = new Lark.Client(opts)
    this.socket = new Lark.WSClient({
      ...opts,
      handshakeTimeoutMs: 15000,
      wsConfig: { pingTimeout: 35 },
      onReady: () => status('在线'),
      onReconnecting: () => status('正在重连'),
      onReconnected: () => status('在线'),
      onError: () => status('连接失败，请核对凭证')
    })
  }
  async broadcast(chat: string, text: string) {
    await this.post(chat, 'text', { text })
  }
  async connect(receive: (e: Event) => void, group?: GroupHandler) {
    const Lark = sdk()
    const dispatcher = new Lark.EventDispatcher({ logger }).register({
      'application.bot.menu_v6': (data: Frame) => {
        const e = parseMenu(data, this.app)
        if (e) receive(e)
      },
      'im.message.receive_v1': async (data: Frame) => {
        const e = parseEvent(data, this.app)
        if (e) return receive(e)
        const g = group && parseGroup(data, this.app)
        if (g && group) {
          const response = await group(g)
          if (response) await this.broadcast(g.chat, response)
        }
      },
      'card.action.trigger': (data: Frame) => {
        const e = parseAction(data, this.app)
        if (e) receive(e)
        return { toast: { type: 'info', content: e ? '已收到操作' : '请使用文字命令' } }
      }
    })
    await this.socket.start({ eventDispatcher: dispatcher })
  }
  close() {
    this.socket.close({ force: true })
  }
  private async post(chat: string, kind: string, body: Frame, topic?: Topic) {
    const data = { msg_type: kind, content: JSON.stringify(body), uuid: randomUUID() }
    const api = this.client.im.v1.message
    const r = topic
      ? await api.reply({ path: { message_id: topic.root }, data: { ...data, reply_in_thread: true } })
      : await api.create({ params: { receive_id_type: 'chat_id' }, data: { ...data, receive_id: chat } })
    if (r.code !== 0 || !r.data?.message_id) throw Error('send')
    if (topic) {
      if (r.data.chat_id && r.data.chat_id !== chat) throw Error('Unexpected chat')
      if (r.data.thread_id) {
        if (topic.tid && topic.tid !== r.data.thread_id) throw Error('Unexpected topic')
        topic.tid = r.data.thread_id
      }
      const url = r.data.message_app_link
      if (url && /^https:\/\/(?:applink|[a-z0-9-]+)\.feishu\.cn\//i.test(url)) topic.link = url
    }
    return r.data.message_id
  }
  async rename(root: string, text: string) {
    const r = await this.client.im.v1.message.update({
      path: { message_id: root },
      data: { msg_type: 'text', content: JSON.stringify({ text }) }
    })
    if (r.code !== 0) throw Error('rename')
  }
  async forward(chat: string, tid: string) {
    const r = await this.client.im.v1.thread.forward({
      path: { thread_id: tid },
      params: { receive_id_type: 'chat_id', uuid: randomUUID() },
      data: { receive_id: chat }
    })
    if (r.code !== 0 || !r.data?.message_id) throw Error('forward')
    return r.data.message_id
  }
  async patch(id: string, text: string, buttons: Button[], panel?: Panel) {
    const r = await this.client.im.v1.message.patch({
      path: { message_id: id },
      data: { content: JSON.stringify(renderCard(text, buttons, panel)) }
    })
    if (r.code !== 0) throw Error('patch')
  }
  async send(chat: string, text: string, buttons?: Button[], panel?: Panel, topic?: Topic) {
    if (buttons?.length || panel) {
      try {
        return await this.post(chat, 'interactive', renderCard(text, buttons || [], panel), topic)
      } catch (err: any) {
        // Do not re-send an uncertain transport failure or route a reply to the main chat.
        const code = err?.response?.data?.code || err?.code
        if (![230099, 230025, 230001].includes(Number(code))) throw err
        if (panel?.kind && panel.kind !== 'task') text += '\n请发 /help 查看文字命令。'
        if (panel?.transcript) text = '语音原文 · ' + panel.transcript + '\n' + text
      }
    }
    return this.post(chat, 'text', { text }, topic)
  }
  async upload(chat: string, name: string, data: Buffer, topic?: Topic) {
    if (/\.(png|jpe?g|gif|webp)$/i.test(name)) {
      const r = await this.client.im.v1.image.create({ data: { image_type: 'message', image: data } })
      if (!r?.image_key) throw Error()
      return this.post(chat, 'image', { image_key: r.image_key }, topic)
    }
    const r = await this.client.im.v1.file.create({
      data: { file_type: 'stream', file_name: name, file: data }
    })
    if (!r?.file_key) throw Error()
    return this.post(chat, 'file', { file_key: r.file_key }, topic)
  }
  async transcribe(mid: string, voice: Voice, signal: AbortSignal) {
    const chunks: Buffer[] = []
    let bytes = 0
    try {
      const resource = await this.client.im.v1.messageResource.get({
        path: { message_id: mid, file_key: voice.key },
        params: { type: 'file' }
      })
      const stream = resource.getReadableStream()
      const stop = () => {
        stream.destroy()
      }
      signal.addEventListener('abort', stop, { once: true })
      try {
        if (signal.aborted) {
          stream.destroy()
          signal.throwIfAborted()
        }
        for await (const chunk of stream) {
          bytes += chunk.length
          if (bytes > maxBytes) throw new VoiceIssue('size')
          chunks.push(Buffer.from(chunk))
        }
      } finally {
        signal.removeEventListener('abort', stop)
      }
    } catch (e) {
      if (e instanceof VoiceIssue) throw e
      throw new VoiceIssue('download')
    }
    return recognize(Buffer.concat(chunks, bytes), signal)
  }
  async image(mid: string, key: string) {
    const r = await this.client.im.v1.messageResource.get({
      path: { message_id: mid, file_key: key },
      params: { type: 'image' }
    })
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of r.getReadableStream()) {
      size += chunk.length
      if (size > 8 * 1024 * 1024) throw Error()
      chunks.push(chunk)
    }
    const b = Buffer.concat(chunks),
      magic = b.subarray(0, 4).toString('hex')
    const mime =
      magic === '89504e47' ? 'png' : magic.startsWith('ffd8ff') ? 'jpeg' : magic === '52494646' ? 'webp' : ''
    if (!mime) throw Error()
    return 'data:image/' + mime + ';base64,' + b.toString('base64')
  }
}
