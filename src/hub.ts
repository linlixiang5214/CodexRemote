import { join } from 'node:path'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { Bridge, type Transport } from './bridge.js'
import { Notice, Reservations } from './coordination.js'
import type { Platform } from './platform.js'
import { Feishu } from './feishu.js'
import { WeCom } from './wecom.js'
import { Reports, reportPrompt } from './reports.js'
import { Board } from './team.js'
import type { Engine } from './rpc.js'
import { Store, checkProject, projectName, type Owner, type Task } from './store.js'
import {
  defaultPersonalFull,
  platforms,
  type IM,
  type Origin,
  type Action,
  type Snapshot,
  type Channel,
  type Row,
  type Conversation
} from './types.js'

type Config = {
  account: string
  app: string
  secret: string
  paths: string[]
  enabled: boolean
  full: boolean
}
type Settings = { showTerminal?: boolean; projects: string[]; bots: Partial<Record<IM, Config>> }
type Slot = {
  origin: Origin
  account: string
  db: Store
  b: Bridge
  status: string
  error: string
  bot?: Platform
}
const local: Transport = { send: async () => '' }
const off: Transport = {
  send: async () => {
    throw new Notice('平台未连接。')
  }
}
const idOf = (s: Slot, id: number) => s.account + ':' + id
export interface Host {
  requireLogin?: boolean
  root: string
  engine: Engine
  encrypt: (plain: string) => string
  decrypt: (cipher: string) => string
  changed: () => void
  copy: (s: string) => void | Promise<void>
  openTerminal: (task: Task, automatic?: boolean) => void
  createPlatform?: (im: IM, id: string, secret: string, status: (s: string) => void) => Platform
}
export class Hub {
  readonly slots = new Map<Origin, Slot>()
  readonly pool = new Reservations()
  readonly reports: Reports
  readonly board: Board
  readonly settings: Settings
  private publishing = false
  private accepting = new Set<number>()
  private desk: Store
  login = '检测中'
  startup = false
  error = ''
  constructor(private host: Host) {
    mkdirSync(host.root, { recursive: true, mode: 0o700 })
    this.desk = new Store(join(host.root, 'local.sqlite'))
    this.settings = JSON.parse(this.desk.get('settings') || '{"projects":[],"bots":{}}')
    this.desk.put('owner', JSON.stringify({ user: 'desktop', chat: 'desktop', tenant: 'desktop' }))
    this.board = new Board(this.desk.db, host.changed)
    this.build('desktop', 'desktop', this.desk, this.settings.projects, defaultPersonalFull)
    for (const im of platforms) {
      const c = this.settings.bots[im]
      if (!c) continue
      this.openSlot(im, c)
      if (c.enabled && !this.host.requireLogin) this.start(im)
    }
    this.reports = new Reports({
      root: host.root,
      db: this.desk,
      changed: host.changed,
      target: ({ im, path }) => {
        const slot = this.slots.get(im)
        const owner = slot?.db.owner()
        if (
          !slot ||
          !owner?.chat ||
          slot.origin === 'desktop' ||
          !slot.b.projects.includes(path) ||
          !this.settings.projects.includes(path)
        )
          return
        const bot = slot.bot
        return {
          account: slot.account,
          deliver:
            this.authorized && bot && slot.status === '在线'
              ? (text: string) => bot.broadcast(owner.chat, text)
              : undefined
        }
      },
      waiting: (path) =>
        !this.authorized ? '等待登录' : this.pool.conflict(path, false) ? '等待项目空闲' : '',
      generate: (path, text) => this.slot('desktop').b.report(path, text)
    })
  }
  private get authorized() {
    return !this.host.requireLogin || this.login === '已登录'
  }
  get busy() {
    return !!(
      this.reports.busy ||
      this.publishing ||
      this.accepting.size ||
      this.pool.size ||
      [...this.slots.values()].some((s) => s.b.busy)
    )
  }
  setLogin(value: string) {
    this.login = value
    if (this.authorized)
      for (const im of platforms) {
        if (this.settings.bots[im]?.enabled && !this.slot(im).bot) this.start(im)
      }
    this.host.changed()
  }
  private persist() {
    this.desk.put('settings', JSON.stringify(this.settings))
    this.host.changed()
  }
  private build(origin: Origin, account: string, db: Store, projects: string[], full: boolean) {
    const b = new Bridge(
      db,
      this.host.engine,
      origin === 'desktop' ? local : off,
      projects,
      this.host.root,
      '',
      (event) => {
        const s = this.slots.get(origin)
        if (!s || s.db !== db) return
        if (event.startsWith('open:') || (this.settings.showTerminal && event.startsWith('auto:'))) {
          const t = db.task(Number(event.slice(5)))
          if (t)
            try {
              this.host.openTerminal(t, event.startsWith('auto:'))
            } catch {
              this.error = '无法打开终端，请检查项目文件夹和 Codex。'
            }
        } else if (event === 'paired' || event === 'tasks') {
          for (const t of db.list()) this.board.sync(idOf(s, t.id), t.state)
        } else if (!event.startsWith('auto:')) s.error = event
        this.host.changed()
      },
      true,
      full,
      this.pool,
      origin
    )
    this.slots.set(origin, { origin, account, db, b, status: '已暂停', error: '' })
    const s = this.slots.get(origin)!
    for (const t of db.list()) this.board.sync(idOf(s, t.id), t.state)
    return s
  }
  private openSlot(im: IM, c: Config) {
    if (!/^[\da-f-]{36}$/.test(c.account)) throw new Notice('无效的账号存储。')
    return this.build(im, c.account, new Store(join(this.host.root, c.account + '.sqlite')), c.paths, c.full)
  }
  private slot(im: Origin) {
    const s = this.slots.get(im)
    if (!s) throw new Notice('请先配置机器人。')
    return s
  }
  private start(im: IM) {
    const s = this.slot(im),
      c = this.settings.bots[im]!
    if (s.bot) this.pause(im)
    s.error = ''
    s.status = '连接中'
    c.enabled = true
    try {
      const secret = this.host.decrypt(c.secret)
      const status = (value: string) => {
        if (!s.bot || s.bot !== bot) return
        if (/^(在线|连接|正在重连)/.test(value)) s.status = value
        else s.error = value
        if (value === '在线') s.error = ''
        this.host.changed()
      }
      const bot: Platform =
        this.host.createPlatform?.(im, c.app, secret, status) ??
        (im === 'feishu' ? new Feishu(c.app, secret, status) : new WeCom(c.app, secret, status))
      s.bot = bot
      s.b.changeTransport(bot)
      void bot
        .connect(
          (event) => {
            if (s.bot === bot && this.authorized) void s.b.receive(event)
          },
          async (event) => {
            if (s.bot === bot && this.authorized) return this.board.incoming(s.account, s.db.owner(), event)
          }
        )
        .catch(() => status('连接失败，请检查凭证和网络'))
    } catch {
      s.status = '连接失败'
      s.error = '无法读取本机密钥，请重新填写。'
    }
    this.persist()
  }
  private pause(im: IM) {
    const s = this.slot(im)
    if (s.b.busy || this.publishing) throw new Notice('请先等任务结束，或停止后再操作。')
    const bot = s.bot
    s.bot = undefined
    s.b.changeTransport(off)
    s.b.repair('')
    this.board.cancel(s.account)
    bot?.close()
    s.status = '已暂停'
    s.error = ''
    this.settings.bots[im]!.enabled = false
    this.persist()
  }
  private drop(im: IM) {
    const s = this.slots.get(im)
    if (!s) return
    this.pause(im)
    s.b.detach()
    s.db.close()
    this.slots.delete(im)
    delete this.settings.bots[im]
    this.persist()
  }
  addBot(
    im: IM,
    paths: string[],
    credentials: { app: string; secret: string; owner?: Owner },
    full: boolean = defaultPersonalFull
  ) {
    if (this.settings.bots[im]) throw new Notice('已配置此机器人，请在设置中管理。')
    const { app, secret, owner } = credentials
    this.save({ op: 'save', im, app, secret, paths, full }, owner)
  }
  private save(a: Extract<Action, { op: 'save' }>, owner?: Owner) {
    if (!this.authorized) throw new Notice('请先登录 Codex。')
    const { im, paths } = a
    const app = a.app.trim(),
      value = a.secret.trim()
    const old = this.settings.bots[im]
    if (!(im === 'feishu' ? /^cli_[a-zA-Z0-9]{5,80}$/ : /^aib[\w-]{8,150}$/).test(app))
      throw new Notice('请核对机器人 ID。')
    if (
      !paths.length ||
      paths.length > 3 ||
      new Set(paths).size !== paths.length ||
      !paths.every((p) => this.settings.projects.includes(p) && checkProject(p, this.host.root) === p)
    )
      throw new Notice('请选择 1 至 3 个已添加的项目。')
    if (value && (!/^[!-~]{12,512}$/.test(value) || value === app))
      throw new Notice('请核对 Secret，避免漏选或带空格。')
    const same = old?.app === app
    const secret = value ? this.host.encrypt(value) : same ? old.secret : ''
    if (!secret) throw new Notice('请填写机器人的 Secret。')
    const config = {
      app,
      paths,
      account: same ? old.account : randomUUID(),
      secret,
      enabled: true,
      full: a.full === undefined ? (same ? old.full : defaultPersonalFull) : a.full === true
    }
    this.drop(im)
    this.settings.bots[im] = config
    const slot = this.openSlot(im, config)
    if (owner) slot.db.put('owner', JSON.stringify(owner))
    this.start(im)
    this.reports.reconcile()
  }
  private channel(im: IM): Channel {
    const s = this.slots.get(im),
      c = this.settings.bots[im]
    return {
      im,
      app: c?.app || '',
      enabled: !!c?.enabled,
      paths: c?.paths || [],
      paired: !!s?.db.owner(),
      full: c ? c.full === true : defaultPersonalFull,
      status: c?.enabled && !this.authorized ? '等待登录' : s?.status || '未配置',
      error: s?.error || '',
      candidate: s && this.board.candidate(s.account)
    }
  }
  private find(key: string) {
    const [account, n] = key.split(':')
    const s = [...this.slots.values()].find((s) => s.account === account),
      t = s?.db.task(Number(n))
    if (!s || !t || idOf(s, t.id) !== key || !s.b.projects.includes(t.project))
      throw new Notice('会话不可用，请确认项目授权。')
    return { s, t }
  }
  private room(id: number) {
    for (const im of platforms) {
      const s = this.slots.get(im)
      if (s && this.board.rooms(s.account).some((r) => r.id === id)) return s
    }
    throw new Notice('找不到群，请重新绑定。')
  }
  snapshot(): Snapshot {
    const rows: Row[] = [],
      rooms: Snapshot['rooms'] = [],
      tickets: Snapshot['tickets'] = []
    for (const s of this.slots.values()) {
      const { b, db } = s
      for (const path of b.projects)
        for (const t of db.sessions(path)) {
          const active = b.active.get(t.id),
            live = b.isLive(t)
          const mode = b.mode(t)
          rows.push({
            key: idOf(s, t.id),
            id: t.id,
            from: s.origin,
            project: projectName(path),
            path,
            title: db.get('title:' + t.id) || b.topic(t) || '新会话',
            updated: t.updated,
            state: live && !active ? '进行中' : t.state,
            active: !!active,
            live,
            full: mode === 'full',
            team: mode === 'team',
            write: !!active?.write,
            detail: b.detail(t)
          })
        }
      if (s.origin !== 'desktop')
        for (const r of this.board.rooms(s.account)) {
          rooms.push({ id: r.id, name: r.name, im: s.origin })
          for (const t of this.board.tickets(r.id)) tickets.push({ ...t, posts: this.board.posts(t.id) })
        }
    }
    return {
      reports: this.reports.snapshot(),
      showTerminal: this.settings.showTerminal === true,
      projects: this.settings.projects,
      channels: platforms.map((im) => this.channel(im)),
      rows: rows.sort((a, b) => b.updated - a.updated),
      rooms,
      tickets: tickets.sort((a, b) => b.updated - a.updated),
      login: this.login,
      startup: this.startup,
      error: this.error
    }
  }
  history(key: string, limit = 60): Conversation {
    const { s, t } = this.find(key)
    const count = Number.isInteger(limit) ? Math.max(1, Math.min(limit, 60)) : 60
    const history = s.db.history(t.id, count + 1)
    return {
      earlier: count < 60 && history.length > count,
      history: history.slice(-count),
      progress: s.b.active.get(t.id)?.progress.lines(false) || [],
      answer: s.db.latest(t.id)
    }
  }
  addFolder(dir: string) {
    let path: string
    try {
      path = checkProject(dir, this.host.root)
    } catch {
      throw new Notice('请选择具体项目文件夹，不能选择主目录或系统配置目录。')
    }
    if (!this.settings.projects.includes(path)) this.settings.projects.push(path)
    this.persist()
    return path
  }
  async perform(a: Action): Promise<{ key?: string; note?: string }> {
    if ('im' in a && !platforms.includes(a.im)) throw new Notice('未知平台。')
    if (
      !this.authorized &&
      [
        'save',
        'pair',
        'reconnect',
        'previewReport',
        'send',
        'handoff',
        'terminal',
        'publish',
        'invite',
        'confirmRoom'
      ].includes(a.op)
    )
      throw new Notice('请先登录 Codex。')
    this.error = ''
    switch (a.op) {
      case 'showTerminal':
        this.settings.showTerminal = a.value === true
        this.persist()
        break
      case 'saveReport':
        this.reports.save(a.draft)
        return { note: '每日汇报已启用。' }
      case 'toggleReport':
        this.reports.toggle(a.id, a.value)
        break
      case 'removeReport':
        this.reports.remove(a.id)
        break
      case 'previewReport': {
        const desktop = this.slot('desktop')
        const id = await desktop.b.desktop(a.path, 0, reportPrompt(a.text, new Date()), false, 'limited')
        return { key: idOf(desktop, id), note: '仅在桌面生成，不会发送通知。' }
      }
      case 'save':
        this.save(a)
        return { note: '已保存。连接成功后，在机器人私聊中完成配对。' }
      case 'disconnect':
        this.pause(a.im)
        break
      case 'reconnect':
        this.start(a.im)
        break
      case 'forget':
        this.drop(a.im)
        this.reports.reconcile()
        break
      case 'pair': {
        const s = this.slot(a.im)
        if (!s.bot || s.db.owner()) throw new Notice('请先连接尚未配对的机器人。')
        const code = randomBytes(12).toString('hex')
        s.b.repair(code)
        await this.host.copy('/bind ' + code)
        return { note: '已复制。10 分钟内发给机器人私聊，剪贴板 60 秒后清空。' }
      }
      case 'invite': {
        const s = this.slot(a.im)
        if (!s.db.owner() || s.status !== '在线') throw new Notice('请先完成个人配对并保持在线。')
        await this.host.copy(this.board.invite(s.account, a.name))
        return { note: '已复制群指令。10 分钟内在目标群 @机器人 后粘贴发送。' }
      }
      case 'confirmRoom':
        this.board.confirm(this.slot(a.im).account)
        break
      case 'removeRoom': {
        if (this.publishing) throw new Notice('请等待发送完成。')
        this.board.remove(this.room(a.room).account, a.room)
        break
      }
      case 'remove': {
        if (
          [...this.slots.values()].some(
            (s) => s.b.busy || (s.origin !== 'desktop' && s.b.projects.includes(a.path))
          )
        )
          throw new Notice('请先结束任务，并在机器人设置中取消该项目授权。')
        const i = this.settings.projects.indexOf(a.path)
        if (i >= 0) this.settings.projects.splice(i, 1)
        this.persist()
        break
      }
      case 'send': {
        const source = a.key ? this.find(a.key) : undefined
        if (a.target && (!platforms.includes(a.target) || a.key || a.ticket))
          throw new Notice('请选择个人私聊。')
        const s = source?.s || this.slot(a.target || 'desktop')
        if (s.origin !== 'desktop' && (!s.db.owner() || s.status !== '在线'))
          throw new Notice('原平台未连接，请先恢复连接。')
        const n = a.ticket
        if (n) {
          if (a.full || a.write) throw new Notice('群需求仅允许只读执行。')
          this.room(a.room!)
          const t = this.board.ticket(a.room!, n)
          if (a.key || t.task || t.state !== '待处理' || this.accepting.has(n))
            throw new Notice('该需求已被处理。')
          this.accepting.add(n)
        }
        try {
          // New desktop tasks may opt out. Follow-ups use the persisted thread mode.
          // Private IM permissions come exclusively from the local channel, never the request.
          const desktopFull = !a.write && (a.full === undefined ? defaultPersonalFull : a.full === true)
          const id = await s.b.desktop(
            a.path,
            source?.t.id || 0,
            a.text,
            a.write,
            n ? 'team' : desktopFull ? 'full' : 'limited'
          )
          const key = idOf(s, id)
          if (n) {
            this.board.attach(a.room!, n, key)
            this.board.sync(key, s.db.task(id)!.state)
          }
          this.host.changed()
          return { key }
        } finally {
          if (n) this.accepting.delete(n)
        }
      }
      case 'stop': {
        const { s, t } = this.find(a.key)
        await s.b.stopFromDesktop(t.id)
        break
      }
      case 'terminal': {
        const { s, t } = this.find(a.key)
        await s.b.openMac(t.id)
        break
      }
      case 'handoff': {
        const { s, t } = this.find(a.key),
          dest = this.slot(a.im)
        if (
          dest === s ||
          s.b.isLive(t) ||
          t.state !== '已完成' ||
          !dest.db.owner() ||
          dest.status !== '在线' ||
          dest.b.full !== (s.b.mode(t) === 'full')
        )
          throw new Notice('请确认会话已完成，目标已配对、在线，且两端权限模式一致。')
        const id = await dest.b.acceptCopy(t, s.db.get('title:' + t.id) || '接续会话', s.db.latest(t.id))
        await dest.b.flush()
        return { key: idOf(dest, id), note: '已创建独立续聊，后续消息留在目标私聊。' }
      }
      case 'publish': {
        if (this.publishing) throw new Notice('正在发送，请稍候。')
        const s = this.room(a.room)
        if (s.status !== '在线' || !s.bot || !s.db.owner()) throw new Notice('请先连接群所在的机器人。')
        if (a.key) this.find(a.key)
        this.publishing = true
        try {
          await this.board.publish(s.account, a.room, a.ticket, a.key, a.text, (chat, text) =>
            s.bot!.broadcast(chat, text)
          )
          return { note: '已分享至指定群。' }
        } finally {
          this.publishing = false
        }
      }
      case 'resolve':
        this.room(a.room)
        this.board.resolve(a.room, a.ticket)
        break
    }
    this.host.changed()
    return {}
  }
  shutdown() {
    this.reports.close()
    for (const s of this.slots.values()) {
      s.bot?.close()
      s.b.detach()
    }
    this.host.engine.close()
    for (const s of this.slots.values()) s.db.close()
  }
}
