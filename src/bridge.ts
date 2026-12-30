import { Notice, Reservations } from './coordination.js'
import { setTimeout as delay } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import { relative, join, extname, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { VoiceIssue, maxDuration, validateText, type Voice } from './voice.js'
import { Models, type Selector, type Choice } from './models.js'
import { Progress, short, scrub } from './progress.js'
export { scrub } from './progress.js'
import { realpathSync, statSync, openSync, closeSync, constants, fstatSync, readFileSync } from 'node:fs'
import { type Engine, type Frame, options, policy } from './rpc.js'
import { Store, type Task, type Topic, type Owner, checkProject, overlap, projectName } from './store.js'

export type Event = Owner & {
  id: string
  text: string
  origin?: string
  thread?: string
  menu?: boolean
  ref?: string
  root?: string
  image?: string
  voice?: Voice
}
export type Button = { label: string; cmd: string; url?: string; kind?: 'primary' | 'danger' }
export type Panel = {
  kind?: 'task' | 'directory' | 'new' | 'settings' | 'closed'
  entries?: Button[]
  target?: Selector
  note: string
  menus: Selector[]
  state: string
  transcript?: string
  projects: Button[]
}
type View = { task: number; text: string; buttons: Button[]; panel: Panel }
export interface Transport {
  readonly topics?: boolean
  readonly plain?: boolean
  rename?(root: string, text: string): Promise<void>
  forward?(chat: string, tid: string): Promise<string>
  send(chat: string, text: string, buttons?: Button[], panel?: Panel, topic?: Topic): Promise<string>
  patch?(id: string, text: string, buttons: Button[], panel?: Panel): Promise<void>
  transcribe?(mid: string, voice: Voice, signal: AbortSignal): Promise<string>
  image?(mid: string, key: string): Promise<string>
  upload?(chat: string, name: string, data: Buffer, topic?: Topic): Promise<string>
}
type Active = {
  t: Task
  report?: (result: string) => void
  transcript?: string
  choice: Choice
  turn: string
  answer: string
  progress: Progress
  card: string
  updating: boolean
  refresh?: NodeJS.Timeout
  next: number
  ticker: NodeJS.Timeout
  write: boolean
  timeout: NodeJS.Timeout
  compact: boolean
}
type Recording = {
  t: Task
  existing?: Active
  card: string
  text: string
  token: string
  abort: AbortController
}
type Pending = { code: string; t: Task; text: string; expires: number }
const plainHelp =
  'Codex Remote · 个人任务\n发消息继续当前会话，或发「/new 1 任务内容」新建。\n项目 · 会话 · 状态 · 取消 · 结果\n/cd 2 切换项目，/use 2 切换会话\n#2 补充要求 · /result 2 查结果 · /model 选模型\n/write 2 修改说明 · /file 2 文件名'
const help = `Codex Remote · 私聊
会话 · 按项目查找话题    新建 · 选择项目\n设置 · 模型、推理强度与终端\n/projects  选项目    /pwd  当前完整目录
/cd 2  切回项目 2 的上次会话
/terminal 2  在 Mac 打开当前会话终端
/new 1 任务内容  新建会话
/model  选择模型与推理强度
/clear  新建话题，保留目录和模型
/list  最近会话    /use 2  切换到 #2
/status 2  查询进度    /stop 2  停止
/fork 2  分支    /compact 2  压缩
/write 2 修改说明  申请单轮工作区写入
/file 2 文件名  取回项目 RemoteExports 里的文件
可直接发送普通话语音，自动转写后执行，原文和结果同卡显示。
话题内的消息只发给该会话。主聊天发文字、语音或图片会继续默认会话，引用可指定会话。运行中可补充要求。权限以 Mac 设置为准。编号可写成 #2。`
function exportFile(t: Task, name: string) {
  if (
    !/^[^/\\\0\r\n]{1,150}$/u.test(name) ||
    name.startsWith('.') ||
    !/^\.(png|jpg|jpeg|gif|webp|mp4|mov|pdf|md|txt|diff|log)$/i.test(extname(name))
  )
    throw Error()
  const file = join(t.project, 'RemoteExports', name)
  if (realpathSync(file) !== file || isAbsolute(relative(t.project, file)) || !statSync(file).isFile())
    throw Error()
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      st.size > 20 * 1024 * 1024 ||
      !st.size ||
      realpathSync(file) !== file
    )
      throw Error()
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}
const num = (s: string) => Number(s?.replace(/^#/, '')) || 0
export class Bridge {
  private listeners: Array<[string, (f: Frame) => void]> = []
  private listen(name: string, fn: (f: Frame) => void) {
    this.listeners.push([name, fn])
    this.engine.on(name, fn)
  }
  detach() {
    for (const [key, fn] of this.listeners) this.engine.off?.(key, fn)
    this.listeners = []
  }
  changeTransport(transport: Transport) {
    this.transport = transport
  }
  readonly models: Models
  isLive(t: Task) {
    return this.local.has(t.thread) || this.active.has(t.id) || this.recordings.has(t.id)
  }
  private get guide() {
    return this.transport.plain ? plainHelp : help
  }
  private markMain(id: string) {
    this.db.put('prev-main', this.db.get('last-main') || '')
    this.db.put('last-main', id)
  }
  private remember(id: string, v: View) {
    if (id && v.task) this.db.link(id, v.task)
  }
  private title(t: Task) {
    return this.db.get('title:' + t.id) || this.topic(t) || '新会话'
  }
  private label(t: Task) {
    return t.project === homedir() ? '主目录' : projectName(t.project)
  }
  // Creating a Feishu thread takes one root message followed by a threaded reply.
  // Called on the serial outbox. No task content is rerouted to the main chat on failure.
  private async route(t: Task) {
    if (!this.transport.topics) return
    let topic = this.db.topic(t.id)
    if (!topic) {
      const root = await this.transport.send(
        this.db.owner()!.chat,
        '#' + t.id + ' · ' + this.label(t) + '　' + short(this.title(t), 32)
      )
      topic = { root, task: t.id, tid: '', link: '' }
      this.db.saveTopic(topic)
      this.db.link(root, t.id)
      this.markMain(root)
      this.db.put('topic-preview', root)
      if (!this.topic(t)) this.db.put('untitled:' + t.id, root)
    }
    return topic
  }
  private async sendTo(text: string, t?: Task, buttons?: Button[], panel?: Panel) {
    const o = this.db.owner()
    if (!o) return ''
    const topic = t ? await this.route(t) : undefined
    const id = await this.transport.send(o.chat, text, buttons, panel, topic)
    if (topic) this.db.saveTopic(topic)
    else if (id) this.markMain(id)
    if (t && id) this.db.link(id, t.id)
    return id
  }
  active = new Map<number, Active>()
  private recordings = new Map<number, Recording>()
  private processing = new Set<Promise<void>>()
  private pending = new Map<string, Pending>()
  private loaded = new Set<string>()
  private chain = Promise.resolve()
  private outbox = Promise.resolve()
  private expires = Date.now() + 600000
  private failures = 0
  private local = new Map<string, string>()
  private terminal(t: Task, force = false) {
    this.status((force ? 'open:' : 'auto:') + t.id)
  }
  private tabs(project: string): Button[] {
    return this.projects.map((p, i) => ({
      label: p === homedir() ? '主目录' : short(projectName(p), 12),
      cmd: '/cd ' + (i + 1),
      kind: p === project ? 'primary' : undefined
    }))
  }
  private path(t: Task) {
    return '工作目录  ' + t.project
  }
  topic(t: Task) {
    return this.db.get('topic:' + t.id) || ''
  }
  detail(t: Task) {
    const a = this.active.get(t.id)
    if (this.recordings.has(t.id)) return '正在本机转写语音'
    if (a) return a.progress.elapsed + ' · ' + a.progress.activity
    if (this.local.has(t.thread)) return '在 Mac 终端运行中'
    return this.db.get('last:' + t.id) || ''
  }
  // Only desktop sessions carry a per-thread override. A bot always uses its local pairing settings.
  mode(t: Task): 'full' | 'limited' | 'team' {
    if (this.channel !== 'desktop') return this.full ? 'full' : 'limited'
    const saved = this.db.get('desktop-access:' + t.id)
    // Older desktop threads were created with the read-only sandbox.
    return saved === 'full' || saved === 'team' ? saved : 'limited'
  }
  private access(t: Task, write = false) {
    return this.mode(t) === 'full' ? '完全控制' : write ? '本轮可写' : '只读'
  }
  private cardText(a: Active, finished = false) {
    const body = finished ? a.answer : a.progress.lines(false).join('\n\n')
    return scrub(a.t.project + '\n' + body)
  }
  private view(t: Task, text: string, active?: Active, done = false): View {
    const running = active && !done
    const buttons: Button[] = []
    if (running && active.turn)
      buttons.push({ label: '停止', kind: 'danger', cmd: '/stop ' + t.id + ' ' + active.turn })
    const note = [t.state, active?.progress.elapsed].filter(Boolean).join(' · ')
    return {
      task: t.id,
      text,
      buttons,
      panel: { kind: 'task', note, projects: [], menus: [], state: t.state, transcript: active?.transcript }
    }
  }
  private async deliver(v: View, id?: string) {
    if (id && this.transport.patch) {
      await this.transport.patch(id, v.text, v.buttons, v.panel)
      this.remember(id, v)
      return id
    }
    const t = v.panel.kind === 'task' ? this.db.task(v.task) : undefined
    if (v.panel.kind === 'task' && !t) throw Error('Missing session')
    const mid = await this.sendTo(v.text, t, v.buttons, v.panel)
    this.remember(mid, v)
    return mid
  }
  private navigation(v: View, origin?: string) {
    this.outbox = this.outbox
      .then(async () => {
        const prev = !this.transport.plain && this.db.get('nav150')
        const last = this.db.get('last-main')
        // A single native topic preview still leaves the controls directly above it.
        const nearby = this.db.get('prev-main') === prev && last && last === this.db.get('topic-preview')
        const same = prev && (origin === prev || last === prev || nearby)
        if (prev && this.transport.patch) {
          if (same) {
            try {
              await this.deliver(v, prev)
              this.db.put('nav-kind', v.panel.kind!)
              return
            } catch {}
          }
          try {
            await this.transport.patch(prev, '会话\n已收起 · 点输入框上方菜单重新打开', [], {
              kind: 'closed',
              note: '',
              state: '',
              menus: [],
              projects: []
            })
          } catch {}
        }
        const id = await this.deliver(v)
        if (id) {
          this.db.put('nav150', id)
          this.db.put('nav-kind', v.panel.kind!)
        }
      })
      .catch(() => this.status('操作菜单未送达，请检查连接'))
  }
  private target(t: Task, settings: boolean, rows: Task[]): Selector {
    const list = rows.filter((s) => s.id !== t.id)
    return {
      label: (settings ? '设置对象' : '主聊天') + ' · #' + t.id + ' ' + short(this.title(t), 14),
      cmd: settings ? '/target' : '/default',
      selected: String(t.id),
      choices: [t, ...list].slice(0, 40).map((s) => ({
        id: String(s.id),
        label: '#' + s.id + ' ' + this.label(s) + ' · ' + short(this.title(s), 20)
      }))
    }
  }
  private async settings(t: Task, origin?: string, changed = false) {
    await this.models.init(t.project)
    const rows = this.projects.flatMap((p) => this.db.sessions(p)).sort((a, b) => b.updated - a.updated)
    this.navigation(
      {
        task: t.id,
        text: t.project + '\n',
        buttons: [{ label: '终端', cmd: '/terminal ' + t.id }],
        panel: {
          kind: 'settings',
          note: changed ? '下轮生效' : this.access(t),
          projects: [],
          state: t.state,
          menus: this.models.menu(t.id),
          target: this.target(t, true, rows)
        }
      },
      origin
    )
  }
  private choose(e: Event) {
    const tabs = this.tabs('').map((v, i) => ({ ...v, cmd: '/pick ' + (i + 1) }))
    this.navigation(
      {
        task: 0,
        text: '新建\n',
        buttons: [],
        panel: {
          kind: 'new',
          projects: tabs,
          menus: [],
          state: '',
          note: '沿用所选项目的模型和推理强度，原会话将保留。'
        }
      },
      e.origin
    )
  }
  private directory(t: Task, origin?: string, page = 0) {
    this.db.put('nav-page', String(page))
    this.navigation(this.directoryView(t, page), origin)
  }
  private refreshDirectory(changed: Task) {
    if (!this.transport.topics || !this.transport.patch) return
    this.outbox = this.outbox
      .then(async () => {
        const nav = this.db.get('nav150'),
          t = this.db.task(this.db.current())
        if (
          !t ||
          t.project !== changed.project ||
          !nav ||
          this.db.ref(nav) !== t.id ||
          this.db.get('nav-kind') !== 'directory'
        )
          return
        const v = this.directoryView(t, Number(this.db.get('nav-page')) || 0)
        if (v.panel.entries?.some((x) => x.cmd === '/use ' + changed.id)) await this.deliver(v, nav)
      })
      .catch(() => {}) // Directory refreshes are optional. Never send a duplicate on failure.
  }
  private directoryView(t: Task, page: number): View {
    const rows = this.db.sessions(t.project),
      size = 6,
      index = Math.min(page, Math.max(0, Math.ceil(rows.length / size) - 1))
    const entries = rows.slice(size * index, size * (index + 1)).map((s) => {
      const topic = this.db.topic(s.id),
        active = this.active.has(s.id) || this.local.has(s.thread)
      const state = this.recordings.has(s.id) ? '转写中' : active ? '运行中' : s.state
      return {
        label: '#' + s.id + '  ' + short(this.title(s), 12) + '  ·  ' + state,
        cmd: '/use ' + s.id,
        kind: s.id === t.id ? ('primary' as const) : undefined,
        url: topic?.link || undefined
      }
    })
    const slot = this.projects.indexOf(t.project) + 1
    const buttons: Button[] = []
    if (index) buttons.push({ label: '上一页', cmd: '/page ' + slot + ' ' + (index - 1) })
    if ((index + 1) * size < rows.length)
      buttons.push({ label: '下一页', cmd: '/page ' + slot + ' ' + (index + 1) })
    const hasLinks = entries.some((e) => e.url)
    return {
      task: t.id,
      text: t.project + '\n',
      buttons,
      panel: {
        kind: 'directory',
        projects: this.tabs(t.project),
        entries,
        note: hasLinks ? '点会话打开话题。' : '主聊天默认发到 #' + t.id + '。选择后点话题卡继续。',
        state: t.state,
        menus: [],
        target:
          hasLinks && rows.length > 1
            ? this.target(t, false, rows.slice(index * size, index * size + size))
            : undefined
      }
    }
  }
  private openTopic(t: Task, origin?: string) {
    if (this.transport.plain)
      return this.say('已新建会话 #' + t.id + ' · ' + this.label(t) + '。直接发消息继续。', t)
    this.outbox = this.outbox
      .then(async () => {
        const topic = this.db.topic(t.id)
        const preview = this.db.get('topic-preview')
        if (topic?.tid && preview && this.db.get('last-main') === preview && this.db.ref(preview) === t.id)
          return
        if (topic?.tid && !topic.link && this.transport.forward) {
          try {
            const mid = await this.transport.forward(this.db.owner()!.chat, topic.tid)
            this.db.link(mid, t.id)
            this.markMain(mid)
            this.db.put('topic-preview', mid)
            return
          } catch {
            /* A same-chat forward may be unavailable. Keep the original thread. */
          }
        }
        if (!topic?.tid || !topic.link) {
          await this.sendTo('工作目录  ' + t.project + '\n在本话题发消息即可继续 #' + t.id + '。', t)
        }
      })
      .catch(() => this.status('无法打开话题，请在主聊天点「会话」重试'))
    if (origin) this.directory(t, origin)
  }
  private publish(a: Active, finished = false) {
    if (!finished && (a.updating || Date.now() < a.next)) {
      if (!a.refresh) {
        a.refresh = setTimeout(
          () => {
            a.refresh = undefined
            if (this.active.get(a.t.id) === a) this.publish(a)
          },
          Math.max(400, a.next - Date.now() + 30)
        )
        a.refresh.unref()
      }
      return
    }
    a.updating = true
    a.next = Date.now() + 1750
    this.outbox = this.outbox
      .then(async () => {
        if (!finished && this.active.get(a.t.id) !== a) return
        const v = this.view(a.t, this.cardText(a, finished), a, finished)
        if (a.card && this.transport.patch) {
          const attempts = finished && !this.transport.plain ? [0, 450, 1200] : [0]
          for (const ms of attempts) {
            if (ms) await delay(ms)
            try {
              await this.deliver(v, a.card)
              return
            } catch {}
          }
          if (!finished) return
        }
        if (finished) {
          if (!a.card && this.transport.patch) {
            await this.deliver(v)
            return
          }
          // Only deliver separately when the original card could not be updated.
          const owner = this.db.owner()
          if (owner) {
            const id = await this.sendTo(
              v.panel.transcript
                ? v.text.split('\n')[0] +
                    '\n语音原文 · ' +
                    v.panel.transcript +
                    '\n\n' +
                    v.text.split('\n').slice(1).join('\n')
                : v.text,
              a.t
            )
            this.db.link(id, a.t.id)
            if (a.card && this.transport.patch) this.status('卡片更新失败，已用文字送达结果')
          }
        }
      })
      .catch(() => this.status('未能更新进度，请使用 /status'))
      .finally(() => {
        a.updating = false
      })
  }
  private startCard(a: Active) {
    const owner = this.db.owner()
    if (!owner) return
    a.next = Date.now() + 1500
    this.outbox = this.outbox
      .then(async () => {
        if (this.active.get(a.t.id) !== a) return
        a.card = await this.deliver(this.view(a.t, this.cardText(a), a), a.card || undefined)
      })
      .catch(() => this.status('进度卡发送失败，请查 /status'))
  }
  constructor(
    public db: Store,
    public engine: Engine,
    private transport: Transport,
    public projects: string[],
    private root: string,
    private pair: string,
    private status: (s: string) => void,
    private allowWrite = true,
    readonly full = false,
    private pool = new Reservations(),
    private channel = 'private'
  ) {
    this.models = new Models(engine, db)
    const current = db.task(db.current())
    if (current && !projects.includes(current.project)) db.select(db.lastForProject(projects[0])?.id || 0)
    for (const name of [
      'turn/started',
      'turn/completed',
      'turn/plan/updated',
      'item/agentMessage/delta',
      'item/started',
      'item/completed',
      'thread/tokenUsage/updated'
    ])
      this.listen(name, (p) => this.notify(name, p))
    this.listen('disconnected', () => {
      for (const thread of this.local.keys()) this.pool.release('local:' + thread)
      this.loaded.clear()
      this.local.clear()
      for (const a of [...this.active.values()]) this.finish(a, '中断', 'Codex 已断开，检查本机登录后再试。')
    })
  }
  repair(code: string) {
    this.pair = code
    this.expires = Date.now() + 600000
    this.failures = 0
  }
  private notify(method: string, p: Frame) {
    const a = [...this.active.values()].find((a) => a.t.thread === p.threadId)
    const turn = p.turn?.id || p.turnId
    if (!a) {
      if (!['turn/started', 'turn/completed'].includes(method) || typeof p.threadId !== 'string') return
      const terminal = this.db.findThread(p.threadId)
      if (!terminal) return
      if (method === 'turn/started') {
        this.pool.take('local:' + p.threadId, terminal.project, true)
        this.local.set(p.threadId, turn)
        for (const [code, request] of this.pending)
          if (request.t.thread === p.threadId) this.pending.delete(code)
        this.status('tasks')
      }
      if (method === 'turn/completed') {
        this.pool.release('local:' + p.threadId)
        this.local.delete(p.threadId)
        this.status('tasks')
      }
      return
    }
    if (a.turn && turn !== a.turn) return
    if (method === 'turn/started') {
      a.turn = turn
      return
    }
    if (method === 'thread/tokenUsage/updated') {
      const u = p.tokenUsage
      if (u?.last?.inputTokens)
        this.db.update(
          a.t,
          a.t.state,
          '最近输入 ' +
            u.last.inputTokens +
            ' tokens' +
            (u.modelContextWindow ? '，窗口 ' + u.modelContextWindow : '')
        )
    }
    if (
      method === 'item/completed' &&
      p.item?.type === 'agentMessage' &&
      p.item.phase !== 'commentary' &&
      (!a.report || !p.item.phase || p.item.phase === 'final_answer')
    )
      a.answer = p.item.text
    if (a.progress.event(method, p)) {
      if (method !== 'item/agentMessage/delta') this.status('tasks')
      this.publish(a)
    }
    if (method === 'turn/completed') {
      if (p.turn.status === 'completed')
        this.finish(a, '已完成', a.compact ? '上下文已压缩。' : a.answer || '本轮结束，未收到文字结果。')
      else if (p.turn.status === 'interrupted')
        this.finish(a, '已停止', '已停止本轮。已写入的文件不会自动还原。')
      else this.finish(a, '失败', '执行失败，请检查本机 Codex 的网络、登录与用量。')
    }
  }
  private finish(a: Active, state: string, answer: string) {
    if (!this.active.delete(a.t.id)) return
    this.pool.release(a.t.thread)
    clearTimeout(a.timeout)
    clearTimeout(a.refresh)
    clearInterval(a.ticker)
    this.db.update(a.t, state)
    this.db.put('last:' + a.t.id, a.progress.elapsed + ' · ' + a.progress.tools + ' 项操作')
    const s = scrub(answer)
    this.db.entry(a.t.id, state === '已完成' ? 'answer' : 'notice', 'codex', s)
    a.report?.(state === '已完成' && a.answer.trim() ? s.slice(0, 32000) : '')
    a.answer = s.slice(0, 9800) + (s.length > 9800 ? '\n（回答较长，完整内容请在 Mac 终端查看）' : '')
    this.publish(a, true)
    this.refreshDirectory(a.t)
    this.status('tasks')
  }
  private summary(t: Task) {
    const a = this.active.get(t.id)
    return [
      a
        ? this.cardText(a)
        : '#' + t.id + '  ' + t.state + '  ·  ' + projectName(t.project) + '\n' + this.path(t),
      !a && this.topic(t) ? '任务  ' + this.topic(t) : '',
      !a ? this.detail(t) : a.progress.elapsed,
      this.access(t, a?.write),
      t.info
    ]
      .filter(Boolean)
      .join('\n')
  }
  private say(text: string, t?: Task, buttons?: Button[]) {
    const o = this.db.owner()
    if (!o) return
    this.outbox = this.outbox
      .then(async () => {
        await this.sendTo(scrub(text), t, buttons)
      })
      .catch(() => this.status('消息发送失败，请检查权限或网络'))
  }
  async flush() {
    await this.chain
    await Promise.all([...this.processing])
    await this.chain
    await this.outbox
  }
  receive(e: Event) {
    this.operations++
    this.chain = this.chain
      .then(() => this.handle(e))
      .catch((err) => {
        if (err?.message === 'RPC timeout')
          this.say(
            '启动超时，请检查 Mac 上是否有待处理的文件访问提示，然后重新发起任务。',
            this.db.task(this.db.ref(e.id))
          )
        else
          this.say(
            '操作未完成。请检查 Mac 的项目权限、Codex 登录和网络，或使用 /status 查看状态。',
            this.db.task(this.db.ref(e.id))
          )
      })
      .finally(() => {
        this.operations--
      })
    return this.chain
  }
  private async load(t: Task) {
    if (this.loaded.has(t.thread)) return
    const full = this.mode(t) === 'full'
    let r: Frame
    try {
      r = await this.engine.call('thread/resume', {
        ...options(t.project, full),
        threadId: t.thread,
        excludeTurns: true
      })
    } catch (e: any) {
      // Codex may not persist a brand-new thread until the first turn. Never replace a used thread.
      if (
        e.message !== 'Codex missing rollout' ||
        t.state !== '就绪' ||
        t.info ||
        this.topic(t) ||
        this.db.get('fork:' + t.id)
      )
        throw e
      r = await this.engine.call('thread/start', options(t.project, full))
      if (
        !r.thread?.id ||
        r.cwd !== t.project ||
        r.sandbox?.type !== (full ? 'dangerFullAccess' : 'readOnly') ||
        r.approvalPolicy !== 'never'
      )
        throw Error()
      this.db.replaceEmpty(t, r.thread.id)
      this.status('tasks')
    }
    if (
      r.sandbox?.type !== (full ? 'dangerFullAccess' : 'readOnly') ||
      r.approvalPolicy !== 'never' ||
      r.thread.id !== t.thread ||
      r.thread.status?.type === 'active' ||
      r.cwd !== t.project
    )
      throw Error()
    this.loaded.add(t.thread)
  }
  private async create(
    p: string,
    fork?: Task,
    mode: 'full' | 'limited' | 'team' = this.full ? 'full' : 'limited'
  ) {
    const full = mode === 'full'
    const r = await this.engine.call(fork ? 'thread/fork' : 'thread/start', {
      ...options(p, full),
      ...(fork ? { threadId: fork.thread, excludeTurns: true } : {})
    })
    if (
      !r.thread?.id ||
      r.cwd !== p ||
      r.sandbox?.type !== (full ? 'dangerFullAccess' : 'readOnly') ||
      r.approvalPolicy !== 'never'
    )
      throw Error()
    const t = this.db.add(p, r.thread.id)
    if (this.channel === 'desktop') this.db.put('desktop-access:' + t.id, mode)
    if (fork) this.db.put('fork:' + t.id, String(fork.id))
    this.loaded.add(t.thread)
    this.status('tasks')
    return t
  }
  private validate(p: string) {
    try {
      return this.projects.includes(p) && checkProject(p, this.root, true) === p
    } catch {
      return false
    }
  }
  private async switchProject(e: Event, project?: string) {
    if (!project || !this.validate(project))
      return this.say('项目不可用，请点卡片顶部的目录，或在 Mac 检查该文件夹。')
    const t = this.db.lastForProject(project) ?? (await this.create(project))
    this.db.select(t.id)
    this.db.link(e.id, t.id)
    this.status('tasks')
    this.directory(t, e.origin)
  }
  private async stop(a: Active, silent = false) {
    if (!a.turn) return this.say('尚未收到本轮编号，请稍后重试。', a.t)
    this.db.update(a.t, '停止中')
    a.progress.activity = '正在停止本轮'
    this.status('tasks')
    this.publish(a)
    for (const ms of [0, 150, 500, 1200]) {
      if (ms) await delay(ms)
      if (this.active.get(a.t.id) !== a) return
      try {
        await this.engine.call('turn/interrupt', { threadId: a.t.thread, turnId: a.turn })
        if (!silent && this.active.get(a.t.id) === a) this.say('已请求停止 #' + a.t.id, a.t)
        return
      } catch {
        /* The server can acknowledge turn/start just before it registers a running turn. */
      }
    }
    if (this.active.get(a.t.id) === a) {
      this.db.update(a.t, '运行中')
      this.say('停止未确认，请重试或在 Mac 暂停服务。', a.t)
    }
  }
  private voiceMessage(r: Recording, message: string) {
    const transcript = r.text ? scrub(r.text) : undefined
    const v: View = {
      task: r.t.id,
      text: scrub(r.t.project + '\n' + message),
      buttons: [],
      panel: {
        kind: 'task',
        projects: [],
        note: '#' + r.t.id + '  ·  未执行',
        state: '已停止',
        menus: [],
        transcript
      }
    }
    this.outbox = this.outbox
      .then(async () => {
        if (r.card && this.transport.patch) {
          try {
            await this.deliver(v, r.card)
            return
          } catch {}
        }
        await this.deliver(v)
      })
      .catch(() => this.status('语音状态发送失败，请在飞书中重试'))
  }
  private async record(t: Task, mid: string, voice: Voice) {
    if (this.recordings.has(t.id)) return this.say('上一段语音还在转写，请稍后重发本段。', t)
    const existing = this.active.get(t.id)
    const r: Recording = {
      t,
      existing,
      card: '',
      text: '',
      token: 'voice-' + randomBytes(8).toString('hex'),
      abort: new AbortController()
    }
    if (!Number.isFinite(voice.duration) || voice.duration < 0 || voice.duration > maxDuration)
      return this.voiceMessage(r, new VoiceIssue('duration').message)
    if (!this.transport.transcribe) return this.voiceMessage(r, new VoiceIssue('unsupported').message)
    if (existing?.write || existing?.compact || this.local.has(t.thread))
      return this.voiceMessage(r, '当前会话正忙，请在本轮结束后重发。')
    this.recordings.set(t.id, r)
    this.status('tasks')
    if (existing) {
      existing.progress.activity = '正在本机转写补充语音'
      this.publish(existing)
    } else {
      const progress: View = {
        task: t.id,
        text: scrub(t.project + '\n' + (this.transport.plain ? '正在确认语音内容…' : '正在 Mac 上转写语音…')),
        buttons: [{ label: '取消', cmd: '/stop ' + t.id + ' ' + r.token }],
        panel: { kind: 'task', projects: [], note: '普通话 · 转写中', menus: [], state: '转写中' }
      }
      this.outbox = this.outbox
        .then(async () => {
          r.card = await this.deliver(progress)
        })
        .catch(() => {})
    }
    const job = this.convert(mid, voice, r)
    this.processing.add(job)
    void job.finally(() => this.processing.delete(job))
  }
  private async convert(mid: string, voice: Voice, r: Recording) {
    const { t, abort } = r
    const deadline = setTimeout(() => abort.abort(), 100000)
    deadline.unref()
    let error = ''
    try {
      const aborted = new Promise<never>((_, reject) =>
        abort.signal.addEventListener('abort', () => reject(new VoiceIssue('timeout')), { once: true })
      )
      r.text = validateText(
        await Promise.race([this.transport.transcribe!(mid, voice, abort.signal), aborted])
      )
    } catch (e) {
      error = e instanceof VoiceIssue ? e.message : new VoiceIssue('failed').message
    } finally {
      clearTimeout(deadline)
    }
    this.chain = this.chain
      .then(async () => {
        if (this.recordings.get(t.id) !== r) return
        this.recordings.delete(t.id)
        this.status('tasks')
        await this.outbox
        if (error) return this.voiceMessage(r, error)
        if (r.existing !== this.active.get(t.id) || !this.validate(t.project) || this.local.has(t.thread))
          return this.voiceMessage(r, '转写期间会话状态已改变，本段语音未执行。请核对原文后重发。')
        // Voice is only a natural-language turn, never a local slash command or an approval.
        await this.run(t, r.text, false, false, undefined, r)
      })
      .catch(() => this.voiceMessage(r, '未能启动这段语音任务，请检查连接后重发。'))
    await this.chain
  }
  private async run(
    t: Task,
    text: string,
    write = false,
    compact = false,
    image?: string,
    recording?: Recording,
    desktop = false,
    report?: (result: string) => void
  ) {
    const reject = (message: string) => {
      if (desktop) throw new Notice(message)
      return recording ? this.voiceMessage(recording, message) : this.say(message, t)
    }
    const log = () =>
      this.db.entry(
        t.id,
        'user',
        desktop ? 'desktop' : this.channel,
        scrub(image ? '[图片] ' + text : compact ? '压缩上下文' : text)
      )
    if (!this.validate(t.project) || (!this.allowWrite && write)) return reject('该项目或权限未开放。')
    const mode = this.mode(t)
    if (mode === 'team' && write) return reject('群需求仅允许只读执行。')
    const full = mode === 'full'
    const input: Frame[] = [{ type: 'text', text, text_elements: [] }]
    if (image) input.push({ type: 'image', url: image })
    const existing = this.active.get(t.id)
    if (existing) {
      if (existing.report) return reject('自动汇报期间无法补充要求。')
      if (write || compact || existing.compact || existing.write || !existing.turn)
        return reject('请等本轮结束，或先 /stop ' + t.id)
      await this.engine.call('turn/steer', { threadId: t.thread, expectedTurnId: existing.turn, input })
      log()
      this.status('tasks')
      if (recording) {
        const combined = [existing.transcript, scrub(recording.text)].filter(Boolean).join('\n')
        existing.transcript = combined.length > 5000 ? '…' + combined.slice(-4999) : combined
      }
      existing.progress.activity = '已收到补充要求，继续处理'
      this.publish(existing)
      return
    }
    if (
      this.local.has(t.thread) ||
      this.db.list().some((other) => this.local.has(other.thread) && overlap(other.project, t.project))
    )
      return reject('该项目正由 Mac 终端操作，请等待本轮结束。')
    if (this.active.size >= 3) return reject('已有 3 个任务在运行，请稍后再试。')
    if (
      [...this.active.values()].some(
        (a) => overlap(a.t.project, t.project) && (full || this.mode(a.t) === 'full' || write || a.write)
      )
    )
      return reject('此项目还有任务在运行。写入须独占目录，请稍后重试。')
    const reservation = this.pool.take(t.thread, t.project, full || write)
    if (reservation) return reject(reservation)
    const before = t.thread
    try {
      await this.load(t)
      await this.models.init(t.project)
    } catch (error) {
      this.pool.release(before)
      throw error
    }
    if (t.thread !== before) {
      this.pool.release(before)
      const conflict = this.pool.take(t.thread, t.project, full || write)
      if (conflict) return reject(conflict)
    }
    log()
    const choice = this.models.get(t.id)
    const timeout = setTimeout(() => {
      const a = this.active.get(t.id)
      if (a) this.stop(a).catch(() => this.engine.close())
    }, 45 * 60000)
    timeout.unref()
    const progress = new Progress()
    if (compact) progress.activity = '正在压缩上下文'
    else {
      if (!this.db.get('title:' + t.id))
        this.db.put('title:' + t.id, this.topic(t) || short(image ? '分析图片' : text, 32))
      this.db.put('topic:' + t.id, short(image ? '分析图片' : text, 64))
    }
    const ticker = setInterval(() => {
      if (this.active.get(t.id) === a) {
        this.status('tasks')
        this.publish(a)
      }
    }, 6000)
    ticker.unref()
    const a: Active = {
      t,
      report,
      choice,
      turn: '',
      progress,
      transcript: recording ? scrub(text) : undefined,
      card: recording?.card || '',
      next: Date.now() + 1500,
      updating: false,
      ticker,
      answer: '',
      timeout,
      compact,
      write
    }
    this.active.set(t.id, a)
    this.db.update(t, compact ? '压缩中' : '运行中')
    this.status('tasks')
    try {
      const r = await this.engine.call(
        compact ? 'thread/compact/start' : 'turn/start',
        compact
          ? { threadId: t.thread }
          : {
              threadId: t.thread,
              input,
              cwd: t.project,
              approvalPolicy: 'never',
              sandboxPolicy: policy(write, full),
              ...(choice.model ? { model: choice.model } : {}),
              ...(choice.effort ? { effort: choice.effort } : {})
            }
      )
      if (this.active.get(t.id) !== a) return
      a.turn = r.turn?.id || a.turn
      this.terminal(t)
      this.startCard(a)
      this.refreshDirectory(t)
      if (this.db.get('untitled:' + t.id) && this.topic(t) && this.transport.rename) {
        this.outbox = this.outbox
          .then(async () => {
            const root = this.db.get('untitled:' + t.id)
            if (!root || root !== this.db.topic(t.id)?.root) return
            this.db.put('untitled:' + t.id, '')
            await this.transport.rename!(
              root,
              '#' + t.id + ' · ' + this.label(t) + '　' + short(this.title(t), 32)
            )
          })
          .catch(() => {}) // Older Feishu messages may no longer be editable.
      }
    } catch {
      this.finish(a, '失败', '无法启动，请检查 Codex CLI 兼容性和账号状态。')
    }
  }
  private operations = 0
  get busy() {
    return !!(this.operations || this.active.size || this.recordings.size || this.local.size)
  }
  private schedule<T>(op: () => Promise<T>) {
    this.operations++
    const result = this.chain.then(op).finally(() => {
      this.operations--
    })
    this.chain = result.then(
      () => {},
      () => {}
    )
    return result
  }
  desktop(project: string, id: number, text: string, write = false, mode?: 'full' | 'limited' | 'team') {
    return this.schedule(async () => {
      if (!this.validate(project) || !text.trim() || text.length > 12000)
        throw new Notice('请选择可用的项目，输入 1 至 12000 字。')
      const t = id
        ? this.db.task(id)
        : await this.create(project, undefined, this.channel === 'desktop' ? mode : undefined)
      if (!t || t.project !== project || this.recordings.has(id))
        throw new Notice('会话状态已变化，请重新选择。')
      await this.run(t, text.trim(), write, false, undefined, undefined, true)
      return t.id
    })
  }
  report(project: string, text: string) {
    return this.schedule(async () => {
      if (this.channel !== 'desktop' || !this.validate(project)) throw new Notice('工作区不可用，未发送')
      const t = await this.create(project, undefined, 'limited')
      let complete!: (value: string) => void
      const promise = new Promise<string>((resolve) => {
        complete = resolve
      })
      await this.run(t, text, false, false, undefined, undefined, true, complete)
      return { id: t.id, result: promise }
    })
  }
  stopFromDesktop(id: number) {
    return this.schedule(async () => {
      const recording = this.recordings.get(id)
      if (recording) {
        this.recordings.delete(id)
        recording.abort.abort()
        this.voiceMessage(recording, '已从桌面取消语音转写。')
      }
      const a = this.active.get(id)
      if (a) await this.stop(a, true)
      this.status('tasks')
    })
  }
  // Transfer by forking a completed thread. Later messages stay on their own platform.
  acceptCopy(source: Task, title: string, summary: string) {
    return this.schedule(async () => {
      if (!this.db.owner() || !this.validate(source.project)) throw new Notice('请先配对并授权同一项目。')
      const t = await this.create(source.project, source)
      this.db.put('title:' + t.id, title)
      this.db.put('topic:' + t.id, title)
      this.db.entry(t.id, 'notice', 'desktop', '已接续「' + title + '」，此后的对话独立保存。')
      if (summary) this.db.entry(t.id, 'answer', 'codex', summary)
      this.say(
        '已接续 #' +
          t.id +
          ' · ' +
          title +
          '\n发 #' +
          t.id +
          ' 加内容继续，或发 /result ' +
          t.id +
          ' 查看上次结果。',
        t
      )
      this.status('tasks')
      return t.id
    })
  }
  async openMac(id: number) {
    const t = this.db.task(id)
    if (!t || !this.validate(t.project)) throw Error()
    if (!this.active.has(id) && !this.local.has(t.thread)) await this.load(t)
    this.terminal(t, true)
  }
  private async handle(e: Event) {
    if (!e.user || !e.id || !e.tenant) return
    const o = this.db.owner()
    if (e.menu) {
      if (!o || e.chat || !['/choose', '/list', '/settings'].includes(e.text)) return
      e = { ...e, chat: o.chat }
    }
    if (!e.chat) return
    if (!o) {
      if (!this.pair || Date.now() > this.expires || this.failures >= 10 || !e.text.startsWith('/bind '))
        return
      if (e.text.trim() !== '/bind ' + this.pair) {
        this.failures++
        return
      }
      if (!this.db.claim(e.id)) return
      this.db.put('owner', JSON.stringify({ user: e.user, chat: e.chat, tenant: e.tenant }))
      this.pair = ''
      this.status('paired')
      this.say('配对成功。仅此账号的私聊可以执行任务。\n' + this.guide)
      return
    }
    if (o.user !== e.user || o.chat !== e.chat || o.tenant !== e.tenant || !this.db.claim(e.id)) return
    if (e.thread || e.origin || e.menu) await this.outbox
    const byThread = this.db.byThread(e.thread),
      byRoot = this.db.byRoot(e.root),
      parent = this.db.ref(e.ref)
    const room = byThread || byRoot
    const rootTask = this.db.ref(e.root),
      ref = parent || rootTask
    const conflict =
      room &&
      ((e.thread && room.tid && room.tid !== e.thread) ||
        (e.root && room.root !== e.root) ||
        (ref && room.task !== ref))
    const unbound = e.thread && !room && (!rootTask || rootTask !== ref || this.db.topic(ref))
    if (conflict || unbound) {
      this.status('话题未绑定或消息来源冲突，本次未执行')
      return
    }
    if (e.thread && !room && e.root && ref) {
      this.db.saveTopic({ task: ref, tid: e.thread, root: e.root, link: '' })
    } else if (e.thread && room && !room.tid) this.db.saveTopic({ ...room, tid: e.thread })
    const scoped = room?.task || (e.thread ? ref : 0)
    const scopeTask = this.db.task(scoped)
    if (scoped && (!scopeTask || !this.validate(scopeTask.project))) return
    let text = e.voice ? '' : e.text.trim()
    const alias = /^(状态|取消|结果)(?:\s+#?(\d+))?$/.exec(text)
    if (alias)
      text =
        ({ 状态: '/status', 取消: '/stop', 结果: '/result' } as Record<string, string>)[alias[1]] +
        (alias[2] ? ' ' + alias[2] : '')
    if (this.transport.plain && text.startsWith('继续 ')) text = text.slice(3).trim()
    if (!e.origin && !e.menu && !e.thread && !room) this.markMain(e.id)
    if (text.length > 12000) return this.say('请将指令缩短至 12000 个字符以内。', scopeTask)
    if (text === '/help' || text.startsWith('/bind ') || text === '帮助')
      return this.say(this.guide, scopeTask)
    if ((e.ref || e.root) && !scoped && !ref && !text.startsWith('/'))
      return this.say('未找到被引用的任务，请用 #编号 加内容指定。')
    if (text.toLowerCase() === 'clear' || text === '清空') text = '/clear'
    if (text === '模型') text = '/model'
    if (text === '进度') text = '/status'
    if (text === '终端') text = '/terminal'
    if (text === '设置') text = '/settings'
    if (text === '新建') text = '/choose'
    const parts = text.split(/\s+/)
    const cmd = parts[0]
    if (e.origin && ['/pick', '/page', '/settings', '/model', '/effort', '/use'].includes(cmd)) {
      if (e.origin !== this.db.get('nav150')) return
      const kind = this.db.get('nav-kind')
      if (kind !== (cmd === '/pick' ? 'new' : ['/use', '/page'].includes(cmd) ? 'directory' : 'settings'))
        return
    }
    if (this.transport.plain && ['/projects', '项目', '新建', '/choose', '切换项目'].includes(text))
      return this.say(
        this.projects.map((p, i) => i + 1 + ' · ' + projectName(p)).join('\n') +
          '\n/cd 1 切换项目，/new 1 任务内容 新建会话'
      )
    if (text === '/choose') return this.choose(e)
    if (['/projects', '项目', '切换项目', '会话', '/list'].includes(text)) {
      return this.switchProject(e, this.db.task(this.db.current())?.project || this.projects[0])
    }
    if (text === '/pwd' || text === '工作目录' || text === '当前目录') {
      const t = scopeTask || this.db.task(ref || this.db.current())
      return t && this.validate(t.project)
        ? this.say('#' + t.id + ' 当前会话\n' + this.path(t), scopeTask)
        : this.say('默认工作目录  ' + this.projects[0] + '\n用 /projects 选择其他目录。')
    }
    if (/^\/cd(?:\s|$)/.test(text)) {
      const slot = /^\/cd ([123])$/.exec(text)
      return this.switchProject(e, slot ? this.projects[Number(slot[1]) - 1] : undefined)
    }
    if (cmd === '/page') {
      const current = this.db.task(this.db.current())
      if (current?.project === this.projects[Number(parts[1]) - 1] && current && /^\d{1,6}$/.test(parts[2]))
        return this.directory(current, e.origin, Number(parts[2]))
      return
    }
    if (cmd === '/pick') {
      if (!e.origin || !/^\/pick [123]$/.test(text)) return
      const p = this.projects[Number(parts[1]) - 1]
      if (!p || !this.validate(p)) return this.say('该项目不可用。')
      const last = this.db.lastForProject(p)
      const fresh = await this.create(p)
      if (last) {
        await this.models.init(p)
        this.models.copy(last.id, fresh.id)
      }
      this.db.link(e.id, fresh.id)
      return this.openTopic(fresh, e.origin)
    }
    if (cmd === '/settings' && !this.db.current() && !scoped && parts.length === 1) {
      const p = this.projects[0]
      if (this.validate(p)) return this.settings(await this.create(p), e.origin)
      return
    }
    let id = scoped || ref || this.db.current()
    const explicit = /^#\d+$/.test(cmd)
      ? num(cmd)
      : cmd.startsWith('/') && cmd !== '/new' && /^#?\d+$/.test(parts[1])
        ? num(parts[1])
        : 0
    if (scoped && explicit && explicit !== scoped)
      return this.say('编号与本话题不符，请回到主聊天切换会话。', scopeTask)
    if (cmd === '/allow' || cmd === '/deny') {
      const p = this.pending.get(parts[1])
      if (p && scoped && scoped !== p.t.id) return
      this.pending.delete(parts[1])
      if (!p || p.expires < Date.now()) return this.say('此确认已失效。', scopeTask)
      if (cmd === '/deny') return this.say('已取消写入。', p.t)
      if (
        this.recordings.has(p.t.id) ||
        this.active.has(p.t.id) ||
        p.t.updated !== this.db.task(p.t.id)?.updated
      )
        return this.say('会话已变化，请重新申请。')
      return this.run(p.t, p.text, true)
    }
    let t: Task | undefined
    if (cmd === '/new' || (!id && !text.startsWith('/') && !text.startsWith('#'))) {
      const here = this.db.task(id)?.project
      const project =
        cmd === '/new' && /^\d+$/.test(parts[1])
          ? this.projects[Number(parts[1]) - 1]
          : here && this.projects.includes(here)
            ? here
            : this.projects[0]
      if (!project || !this.validate(project)) return this.say('项目不可用，使用 /projects 查看编号。')
      if (cmd === '/new') text = text.replace(/^\/new(?:\s+\d+(?=\s|$))?\s*/, '')
      t = await this.create(project)
    } else {
      if (cmd.startsWith('/') && /^#?\d+$/.test(parts[1])) id = num(parts[1])
      if (/^#\d+$/.test(cmd)) {
        id = num(cmd)
        text = text.slice(cmd.length).trim()
      }
      t = this.db.task(id)
    }
    if (!t || !this.validate(t.project))
      return this.say('会话不可用。用 /new 1 任务内容 新建会话，或发送 /help。')
    this.db.link(e.id, scoped || t.id)
    const a = this.active.get(t.id)
    if (e.voice) return this.record(t, e.id, e.voice)
    const recording = this.recordings.get(t.id)
    if (recording && cmd === '/stop' && (!parts[2] || parts[2] === recording.token || parts[2] === a?.turn)) {
      this.recordings.delete(t.id)
      recording.abort.abort()
      this.status('tasks')
      if (!a) {
        this.voiceMessage(recording, '已取消语音转写。')
        return
      }
    }
    if (recording && !['/status', '/terminal', '/stop'].includes(cmd))
      return this.say('语音正在转写。请稍后发送，或用 /stop ' + t.id + ' 取消。', t)
    if (cmd === '/settings') return this.settings(t, e.origin)
    if (cmd === '/clear') {
      if (a || this.local.has(t.thread)) return this.say('请先停止当前任务或等它完成，再清空上下文。', t)
      if (e.origin && this.db.ref(e.origin) !== t.id) return
      await this.models.init(t.project)
      const fresh = await this.create(t.project)
      this.models.copy(t.id, fresh.id)
      if (!scoped) this.db.link(e.id, fresh.id)
      this.terminal(fresh)
      return this.openTopic(fresh)
    }
    if (cmd === '/model' || cmd === '/effort') {
      if (e.origin && this.db.ref(e.origin) !== t.id) return
      await this.models.init(t.project)
      const c = this.models.get(t.id)
      const index = /^#?\d+$/.test(parts[1]) ? 2 : 1
      if (!c.model) return this.say('暂时无法读取模型列表，请稍后再试。', t)
      if (!parts[index]) return this.settings(t, e.origin)
      const ok =
        cmd === '/model'
          ? this.models.set(t.id, parts[index], parts[index + 1])
          : this.models.set(t.id, c.model, parts[index])
      if (!ok) return this.say('当前模型或推理强度不可用，请用 /model 查看支持的选项。', t)
      this.status('tasks')
      return this.settings(t, e.origin, true)
    }
    if (cmd === '/terminal') {
      if (
        e.origin &&
        (this.db.ref(e.origin) !== t.id ||
          this.db.get('nav150') !== e.origin ||
          this.db.get('nav-kind') !== 'settings')
      )
        return
      await this.openMac(t.id)
      if (e.origin) return
      return this.say('已请求 Mac 打开会话 #' + t.id + ' 的终端。\n' + this.path(t), t)
    }
    if (cmd === '/use') {
      this.db.select(t.id)
      this.status('tasks')
      if (e.origin) return this.openTopic(t, e.origin)
      return this.directory(t)
    }
    if (cmd === '/result') {
      const answer = this.db.latest(t.id)
      return this.say('#' + t.id + ' · ' + (answer ? '最近一次成功结果\n' + answer : '还没有结果。'), t)
    }
    if (cmd === '/status') {
      if (recording && !a) return this.say('正在确认语音内容。', t)
      if (a && a.card && this.transport.patch && !this.transport.plain) {
        this.publish(a)
        return
      }
      return this.say(this.summary(t), t)
    }
    if (cmd === '/stop') {
      if (!a || (parts[2] && parts[2] !== a.turn)) return this.say('该轮已经结束。', t)
      return this.stop(a, !!e.origin)
    }
    if (cmd === '/fork') {
      if (a) return this.say('请等本轮结束再分支。', t)
      const child = await this.create(t.project, t)
      this.models.copy(t.id, child.id)
      this.terminal(child)
      return this.say(
        '已从 #' + t.id + ' 分支，当前为 #' + child.id + '。共享同一项目文件。\n' + this.path(child),
        child
      )
    }
    if (cmd === '/compact') return this.run(t, '', false, true)
    if (cmd === '/file') {
      const name = text.replace(/^\/file\s+#?\d+\s+/, '')
      try {
        if (!this.transport.upload) throw Error()
        await this.outbox
        const topic = await this.route(t)
        const mid = await this.transport.upload(e.chat, name, exportFile(t, name), topic)
        if (topic) this.db.saveTopic(topic)
        if (mid) this.db.link(mid, t.id)
      } catch {
        this.say('取件失败。仅支持 RemoteExports 内不超过 20 MB 的常用图片、视频、PDF 和文本文件。', t)
      }
      return
    }
    if (cmd === '/write') {
      if (!this.allowWrite) return this.say('Mac 端未开启写入申请。', t)
      if (a || this.local.has(t.thread)) return this.say('请先结束本轮。', t)
      const task = text.replace(/^\/write\s+#?\d+\s+/, '').trim()
      if (!task || task === text || task.length > 1000)
        return this.say('用法 /write 任务编号 修改说明（不超过 1000 字）', t)
      if (this.full) return this.run(t, task)
      if (t.project === homedir()) return this.say('受限模式下，主目录只支持只读任务。', t)
      for (const [k, p] of this.pending) if (p.expires < Date.now() || p.t.id === t.id) this.pending.delete(k)
      const code = randomBytes(6).toString('hex')
      this.pending.set(code, { code, t, text: task, expires: Date.now() + 180000 })
      return this.say(
        '申请单轮写入 · #' +
          t.id +
          ' · ' +
          projectName(t.project) +
          '\n' +
          this.path(t) +
          '\n' +
          task +
          '\n\n可修改或删除本项目文件，3 分钟有效。\n/allow ' +
          code +
          ' 或 /deny ' +
          code,
        t,
        [
          { label: '允许本轮', cmd: '/allow ' + code, kind: 'primary' },
          { label: '取消', cmd: '/deny ' + code }
        ]
      )
    }
    if (cmd.startsWith('/') && cmd !== '/new') return this.say(this.guide, scopeTask)
    let image: string | undefined
    if (e.image && this.transport.image) {
      image = await this.transport.image(e.id, e.image)
      text = '解读这张图片并结合当前项目分析，等待进一步要求。'
    }
    if (!text) {
      await this.models.init(t.project)
      this.terminal(t)
      return this.openTopic(t)
    }
    await this.run(t, text, false, false, image)
  }
}
