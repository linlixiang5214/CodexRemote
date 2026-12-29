import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Notice } from './coordination.js'
import type { GroupEvent } from './platform.js'
import type { Owner } from './store.js'
import { scrub, short } from './progress.js'

type Room = { id: number; account: string; chat: string; tenant: string; name: string }
export type Ticket = { id: number; room: number; summary: string; task: string; state: string; updated: number }
type Post = { id: number; ticket: number; kind: string; body: string; ts: number }
type Pending = { code: string; name: string; until: number; chat?: string; tenant?: string }
const stamp = () => Date.now()
const safe = (s: string) =>
  scrub(s)
    .replace(/(?:\/Users|\/home)\/[^/\s]+/g, '~')
    .replace(/<@/g, '＜@')
    .replace(/!\[/g, '！[')
    .trim()
export function publicText(s: string) {
  const value = safe(s)
  if (!value || Buffer.byteLength(value) > 1650)
    throw new Notice('群消息不能为空，请控制在 1650 字节（约 550 个汉字）内。')
  return value
}

// Group text only enters this board. It is never interpreted as an agent or private command.
export class Board {
  private pending = new Map<string, Pending>()
  constructor(
    private db: DatabaseSync,
    private changed: () => void
  ) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS rooms(id INTEGER PRIMARY KEY AUTOINCREMENT,account TEXT,chat TEXT,tenant TEXT,name TEXT,UNIQUE(account,tenant,chat));' +
        'CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY AUTOINCREMENT,room INTEGER,summary TEXT,task TEXT,state TEXT,updated INTEGER);' +
        'CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY,ticket INTEGER,kind TEXT,body TEXT,ts INTEGER);' +
        'CREATE TABLE IF NOT EXISTS receipts(account TEXT,mid TEXT,ts INTEGER,PRIMARY KEY(account,mid));' +
        'DELETE FROM receipts WHERE ts<unixepoch()*1000-86400000;'
    )
  }
  invite(account: string, name: string) {
    if (!name.trim() || name.length > 32) throw new Notice('请填写群备注，最多 32 个字。')
    const code = randomBytes(10).toString('hex')
    this.pending.set(account, { code, name: name.trim(), until: stamp() + 600000 })
    return '/team ' + code
  }
  cancel(account: string) {
    this.pending.delete(account)
  }
  candidate(account: string) {
    const p = this.pending.get(account)
    if (p && p.until > stamp() && p.chat) return { label: p.name, suffix: p.chat.slice(-7) }
  }
  confirm(account: string) {
    const p = this.pending.get(account)
    if (!p?.chat || !p.tenant || p.until <= stamp()) throw new Notice('群绑定已过期，请重新复制指令。')
    this.cancel(account)
    this.db
      .prepare(
        'INSERT INTO rooms(account,chat,tenant,name) VALUES(?,?,?,?) ON CONFLICT(account,tenant,chat) DO UPDATE SET name=excluded.name'
      )
      .run(account, p.chat, p.tenant, p.name)
    this.changed()
  }
  rooms(account: string) {
    return this.db.prepare('SELECT * FROM rooms WHERE account=?').all(account) as Room[]
  }
  room(account: string, id: number) {
    const r = this.rooms(account).find((r) => r.id === id)
    if (!r) throw new Notice('群已解除绑定。')
    return r
  }
  remove(account: string, id: number) {
    this.room(account, id)
    this.db.prepare('DELETE FROM rooms WHERE id=? AND account=?').run(id, account)
    this.changed()
  }
  tickets(room: number) {
    return this.db
      .prepare('SELECT * FROM tickets WHERE room=? ORDER BY updated DESC,id DESC')
      .all(room) as Ticket[]
  }
  ticket(room: number, id: number) {
    const ticket = this.db.prepare('SELECT * FROM tickets WHERE room=? AND id=?').get(room, id) as
      Ticket | undefined
    if (!ticket) throw new Notice('本群没有这项任务。')
    return ticket
  }
  posts(ticket: number) {
    return this.db
      .prepare('SELECT * FROM posts WHERE ticket=? ORDER BY id DESC LIMIT 60')
      .all(ticket)
      .reverse() as Post[]
  }
  private post(ticket: number, kind: string, body: string) {
    this.db.prepare('INSERT INTO posts(ticket,kind,body,ts) VALUES(?,?,?,?)').run(ticket, kind, body, stamp())
    this.db.prepare('UPDATE tickets SET updated=? WHERE id=?').run(stamp(), ticket)
    this.changed()
  }
  private add(room: number, summary: string, state = '待处理', task = '') {
    return Number(
      this.db
        .prepare('INSERT INTO tickets(room,summary,task,state,updated) VALUES(?,?,?,?,?)')
        .run(room, short(summary, 56), task, state, stamp()).lastInsertRowid
    )
  }
  attach(room: number, id: number, task: string) {
    const out = this.db
      .prepare(
        "UPDATE tickets SET task=?,state='已接收',updated=? WHERE room=? AND id=? AND task='' AND state='待处理'"
      )
      .run(task, stamp(), room, id)
    if (!out.changes) throw new Notice('该需求已被处理。')
    this.changed()
  }
  resolve(room: number, id: number) {
    this.db.prepare("UPDATE tickets SET state='已结束',updated=? WHERE room=? AND id=?").run(stamp(), room, id)
    this.changed()
  }
  sync(key: string, state: string) {
    const publicState = (
      {
        运行中: '处理中',
        压缩中: '处理中',
        停止中: '处理中',
        已完成: '待确认',
        失败: '待跟进',
        中断: '待跟进',
        已停止: '已暂停'
      } as Record<string, string>
    )[state]
    if (publicState)
      this.db
        .prepare("UPDATE tickets SET state=?,updated=? WHERE task=? AND state NOT IN ('已结束','已分享',?)")
        .run(publicState, stamp(), key, publicState)
  }
  async publish(
    account: string,
    room: number,
    id: number,
    task: string,
    draft: string,
    send: (chat: string, text: string) => Promise<void>
  ) {
    const body = publicText(draft),
      dest = this.room(account, room)
    if (id) {
      const ticket = this.ticket(room, id)
      if (ticket.task !== task) throw new Notice('请核对任务与群。')
    }
    const n = id || this.add(room, body, '发送中', task)
    try {
      await send(dest.chat, '进展 #' + n + '\n' + body)
    } catch {
      if (!id) this.db.prepare("UPDATE tickets SET state='未确认' WHERE id=?").run(n)
      this.changed()
      throw new Notice('未收到发送回执。请先核对群聊，避免重复发送。')
    }
    this.db.prepare("UPDATE tickets SET state='已分享' WHERE id=?").run(n)
    this.post(n, '桌面分享', body)
    return n
  }
  incoming(account: string, owner: Owner | undefined, e: GroupEvent) {
    if (!owner || owner.tenant !== e.tenant || !e.chat || !e.user || !e.id || e.text.length > 3000) return
    const p = this.pending.get(account)
    const binding = p && owner.user === e.user && !p.chat && p.until > stamp() && e.text === '/team ' + p.code
    const room = this.rooms(account).find((r) => r.tenant === e.tenant && r.chat === e.chat)
    if (!binding && !room) return
    if (!this.db.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?,?)').run(account, e.id, stamp()).changes)
      return
    if (binding) {
      p.chat = e.chat
      p.tenant = e.tenant
      this.changed()
      return '请在桌面确认群绑定，群标识尾号 ' + e.chat.slice(-7) + '。'
    }
    if (!room) return
    const { text } = e
    const match = /^(提交|反馈\s+#?(\d+))\s+([\s\S]+)$/.exec(text)
    if (match) {
      const message = safe(match[3])
      if (!message) return
      if (match[2]) {
        const i = Number(match[2])
        if (!this.tickets(room.id).some((t) => t.id === i)) return '本群没有此编号。'
        this.post(i, '群反馈', message)
        return '已记录反馈 #' + i + '，等待桌面查看。'
      }
      const i = this.add(room.id, message)
      this.post(i, '群提交', message)
      return '已提交 #' + i + '，等待桌面确认。发「进度 ' + i + '」查看状态。'
    }
    const query = /^(看板|进度)(?:\s+#?(\d+))?$/.exec(text)
    if (query) {
      const rows = this.tickets(room.id)
        .filter((t) => !query[2] || t.id === Number(query[2]))
        .slice(0, 8)
      return (
        rows.map((t) => '#' + t.id + ' · ' + t.state + ' · ' + short(t.summary, 26)).join('\n') ||
        '本群暂无匹配任务。'
      )
    }
    if (text === '帮助') return '请 @机器人 后发送「提交 需求」「进度 编号」「反馈 编号 内容」或「看板」。'
  }
}
